package vn.tramsac.billing;

import java.net.*;
import java.net.http.*;
import java.time.*;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
class ReconciliationService {
  private final JdbcTemplate db;
  private final TransactionTemplate tx;
  private final BillingService billing;
  private final PaymentEvidenceService evidence;
  private final OperatorAuthorization auth;
  private final String url, key;
  private final HttpClient client =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();

  ReconciliationService(
      JdbcTemplate db,
      TransactionTemplate tx,
      BillingService billing,
      PaymentEvidenceService evidence,
      OperatorAuthorization auth,
      @Value("${payment.url}") String url,
      @Value("${internal.key}") String key) {
    this.db = db;
    this.tx = tx;
    this.billing = billing;
    this.evidence = evidence;
    this.auth = auth;
    this.url = url.replaceAll("/$", "");
    this.key = key;
  }

  private record State(Map<String, Object> invoice, Map<String, Object> attempt) {}

  private State state(String attempt, boolean lock) {
    var link = billing.row("SELECT invoice_id FROM payment_attempts WHERE attempt_id=?", attempt);
    if (link == null) throw Api.absent();
    String suffix = lock ? " FOR UPDATE" : "";
    var invoice =
        billing.row(
            "SELECT * FROM invoices WHERE invoice_id=?" + suffix,
            BillingService.column(link, "invoice_id"));
    var row = billing.row("SELECT * FROM payment_attempts WHERE attempt_id=?" + suffix, attempt);
    return new State(invoice, row);
  }

  private State authorize(OperatorAuthorization.Actor actor, String attempt) {
    var state = state(attempt, false);
    auth.check(actor, BillingService.column(state.invoice(), "station_id"), "VERIFY_PAYMENT");
    return state;
  }

  private void validate(String key, Map<String, Object> body, boolean reconcile) {
    if (key == null || key.isBlank() || key.length() > 128) throw Api.invalid();
    var allowed =
        reconcile
            ? Set.of(
                "expectedInvoiceVersion",
                "expectedAttemptVersion",
                "evidenceId",
                "decision",
                "reason")
            : Set.of("expectedInvoiceVersion", "expectedAttemptVersion", "reason");
    if (!allowed.equals(body.keySet())) throw Api.invalid();
    Object reason = body.get("reason");
    if (!(reason instanceof String s) || s.isBlank() || s.length() > 2000) throw Api.invalid();
    version(body, "expectedInvoiceVersion");
    version(body, "expectedAttemptVersion");
    if (reconcile
        && (!(body.get("decision") instanceof String decision)
            || !Set.of("SUCCEEDED", "FAILED").contains(decision))) throw Api.invalid();
    if (reconcile) BillingService.text(body, "evidenceId");
  }

  private long version(Map<String, Object> body, String key) {
    Object value = body.get(key);
    if (!(value instanceof Integer || value instanceof Long)) throw Api.invalid();
    long number = ((Number) value).longValue();
    if (number <= 0 || number > 9007199254740991L) throw Api.invalid();
    return number;
  }

  private boolean versions(State state, Map<String, Object> body) {
    return version(body, "expectedInvoiceVersion")
            == Long.parseLong(BillingService.column(state.invoice(), "version"))
        && version(body, "expectedAttemptVersion")
            == Long.parseLong(BillingService.column(state.attempt(), "version"));
  }

  private Api.Result replay(
      OperatorAuthorization.Actor actor,
      String attempt,
      String operation,
      String key,
      Map<String, Object> body) {
    var old =
        billing.row(
            "SELECT * FROM billing_request_receipt WHERE actor=? AND operation=? AND resource_id=?"
                + " AND idempotency_key=?",
            actor.id(),
            operation,
            attempt,
            key);
    if (old == null) return null;
    if (!BillingService.hash(billing.canonical(body))
        .equals(BillingService.column(old, "payload_hash")))
      return Api.conflict("KEY_REUSED", "Khóa đã dùng với nội dung khác");
    return Api.ok(
        Integer.parseInt(BillingService.column(old, "response_status")),
        billing.read(BillingService.column(old, "response_json")));
  }

  private Api.Result receipt(
      OperatorAuthorization.Actor actor,
      String attempt,
      String operation,
      String key,
      Map<String, Object> body,
      Api.Result result) {
    db.update(
        "INSERT INTO"
            + " billing_request_receipt(actor,operation,resource_id,idempotency_key,payload_hash,response_status,response_json,occurred_at)"
            + " VALUES(?,?,?,?,?,?,?,?)",
        actor.id(),
        operation,
        attempt,
        key,
        BillingService.hash(billing.canonical(body)),
        result.status(),
        billing.canonical(result.body()),
        LocalDateTime.now(ZoneOffset.UTC));
    return result;
  }

  private void audit(OperatorAuthorization.Actor actor, State state, String action, String result) {
    db.update(
        "INSERT INTO"
            + " audit_log(occurred_at,actor,action,resource_type,resource_id,station_id,result_code,correlation_id)"
            + " VALUES(?, ?,?,'PAYMENT_ATTEMPT',?,?,?,?)",
        LocalDateTime.now(ZoneOffset.UTC),
        actor.id(),
        action,
        BillingService.column(state.attempt(), "attempt_id"),
        BillingService.column(state.invoice(), "station_id"),
        result,
        actor.correlationId());
  }

  private Api.Result failure(
      OperatorAuthorization.Actor actor,
      State state,
      String operation,
      String requestKey,
      Map<String, Object> body,
      String code,
      String message) {
    audit(
        actor,
        state,
        operation.equals("REFRESH") ? "PAYMENT_EVIDENCE_REFRESH" : "PAYMENT_RECONCILE",
        code);
    return receipt(
        actor,
        BillingService.column(state.attempt(), "attempt_id"),
        operation,
        requestKey,
        body,
        Api.conflict(code, message));
  }

  void recordFailure(
      OperatorAuthorization.Actor actor, String attempt, String action, String code) {
    var separate = new TransactionTemplate(tx.getTransactionManager());
    separate.setPropagationBehavior(
        org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    separate.executeWithoutResult(
        t -> {
          var link =
              billing.row(
                  "SELECT i.station_id FROM payment_attempts a JOIN invoices i ON"
                      + " i.invoice_id=a.invoice_id WHERE a.attempt_id=?",
                  attempt);
          db.update(
              "INSERT INTO"
                  + " audit_log(occurred_at,actor,action,resource_type,resource_id,station_id,result_code,correlation_id)"
                  + " VALUES(?,?,?,'PAYMENT_ATTEMPT',?,?,?,?)",
              LocalDateTime.now(ZoneOffset.UTC),
              actor.id(),
              action,
              attempt,
              link == null ? null : BillingService.column(link, "station_id"),
              code,
              actor.correlationId());
        });
  }

  Api.Result refresh(
      OperatorAuthorization.Actor actor,
      String attempt,
      String requestKey,
      Map<String, Object> body) {
    validate(requestKey, body, false);
    var initial = authorize(actor, attempt);
    var pre =
        tx.execute(
            t -> {
              var state = state(attempt, true);
              var old = replay(actor, attempt, "REFRESH", requestKey, body);
              if (old != null) return old;
              return versions(state, body)
                  ? null
                  : failure(
                      actor,
                      state,
                      "REFRESH",
                      requestKey,
                      body,
                      "VERSION_CONFLICT",
                      "Dữ liệu đã thay đổi");
            });
    if (pre != null) return pre;
    String path =
        "/internal/v1/simulated-charges/"
            + URLEncoder.encode(attempt, java.nio.charset.StandardCharsets.UTF_8);
    HttpResponse<String> response;
    try {
      response =
          client.send(
              HttpRequest.newBuilder(URI.create(url + path))
                  .timeout(Duration.ofSeconds(5))
                  .header("X-Internal-Key", key)
                  .GET()
                  .build(),
              HttpResponse.BodyHandlers.ofString());
    } catch (Exception e) {
      if (e instanceof InterruptedException) Thread.currentThread().interrupt();
      throw new Api.Error(503, "DEPENDENCY_UNAVAILABLE", "Không tra cứu được nguồn thanh toán");
    }
    if (response.statusCode() != 404 && response.statusCode() / 100 != 2)
      throw new Api.Error(503, "DEPENDENCY_UNAVAILABLE", "Không tra cứu được nguồn thanh toán");
    // A revocation during network I/O takes effect before storing proof or the receipt.
    authorize(actor, attempt);
    var authenticated =
        response.statusCode() == 404
            ? null
            : evidence.authenticate(
                response.headers().firstValue("X-Source-Id").orElse(null),
                response.headers().firstValue("X-Sent-At").orElse(null),
                response.headers().firstValue("X-Signature").orElse(null),
                "GET",
                path,
                response.body(),
                attempt,
                BillingService.column(initial.invoice(), "invoice_id"));
    return tx.execute(
        t -> {
          if (authenticated != null)
            billing.lockPaymentEvent(BillingService.text(authenticated, "eventId"));
          var state = state(attempt, true);
          var old = replay(actor, attempt, "REFRESH", requestKey, body);
          if (old != null) return old;
          boolean found = response.statusCode() != 404;
          List<String> ids = List.of();
          String outcome = "UNKNOWN";
          if (found) {
            var proof =
                evidence.receiveFor(
                    response.headers().firstValue("X-Source-Id").orElse(null),
                    response.headers().firstValue("X-Sent-At").orElse(null),
                    response.headers().firstValue("X-Signature").orElse(null),
                    "GET",
                    path,
                    response.body(),
                    attempt,
                    BillingService.column(state.invoice(), "invoice_id"));
            ids = List.of(proof.id());
            if (!attempt.equals(proof.proof().get("attemptId"))
                || !BillingService.column(state.invoice(), "invoice_id")
                    .equals(proof.proof().get("invoiceId"))) {
              billing.markReview(
                  BillingService.column(state.invoice(), "invoice_id"),
                  "PAYMENT_LINK_CONFLICT",
                  Map.of("evidenceId", proof.id()));
              audit(actor, state, "PAYMENT_EVIDENCE_REFRESH", "PAYMENT_CONFLICT");
              return receipt(
                  actor,
                  attempt,
                  "REFRESH",
                  requestKey,
                  body,
                  Api.conflict("PAYMENT_CONFLICT", "Chứng cứ không khớp lần thanh toán"));
            }
            outcome = proof.conflict() ? "UNKNOWN" : (String) proof.proof().get("outcome");
          }
          state = state(attempt, true);
          var result =
              Api.ok(
                  200,
                  Map.of(
                      "found",
                      found,
                      "evidenceIds",
                      ids,
                      "invoiceVersion",
                      Long.parseLong(BillingService.column(state.invoice(), "version")),
                      "attemptVersion",
                      Long.parseLong(BillingService.column(state.attempt(), "version")),
                      "outcome",
                      outcome));
          audit(actor, state, "PAYMENT_EVIDENCE_REFRESH", found ? "FOUND" : "UNKNOWN");
          return receipt(actor, attempt, "REFRESH", requestKey, body, result);
        });
  }

  Api.Result reconcile(
      OperatorAuthorization.Actor actor,
      String attempt,
      String requestKey,
      Map<String, Object> body) {
    validate(requestKey, body, true);
    authorize(actor, attempt);
    return tx.execute(
        t -> {
          var proofRow =
              billing.row(
                  "SELECT * FROM payment_evidence WHERE evidence_id=?", body.get("evidenceId"));
          if (proofRow != null)
            billing.lockPaymentEvent(BillingService.column(proofRow, "source_event_id"));
          var state = state(attempt, true);
          var old = replay(actor, attempt, "RECONCILE", requestKey, body);
          if (old != null) return old;

          if (proofRow == null || !attempt.equals(BillingService.column(proofRow, "attempt_id")))
            return failure(
                actor,
                state,
                "RECONCILE",
                requestKey,
                body,
                "EVIDENCE_REQUIRED",
                "Cần chứng cứ đúng lần thanh toán");
          String invoice = BillingService.column(state.invoice(), "invoice_id");
          var proof = billing.read(BillingService.column(proofRow, "raw_body"));
          boolean valid =
              "VERIFIED".equals(BillingService.column(proofRow, "verification_status"))
                  && "payment".equals(BillingService.column(proofRow, "source_id"))
                  && !evidence.conflicted(
                      "payment", BillingService.column(proofRow, "source_event_id"))
                  && invoice.equals(proof.get("invoiceId"))
                  && attempt.equals(proof.get("attemptId"))
                  && "VND".equals(proof.get("currency"))
                  && BillingService.column(state.invoice(), "total_vnd")
                      .equals(proof.get("amountVnd"))
                  && body.get("decision").equals(proof.get("outcome"))
                  && (BillingService.column(state.attempt(), "payment_ref") == null
                      || BillingService.column(state.attempt(), "payment_ref")
                          .equals(proof.get("paymentRef")));
          if (!valid)
            return failure(
                actor,
                state,
                "RECONCILE",
                requestKey,
                body,
                "EVIDENCE_REQUIRED",
                "Chứng cứ chưa đủ hoặc mâu thuẫn");
          String terminal = BillingService.column(state.attempt(), "status");
          // Concurrent callback/worker with the same final proof is an equivalent success, not an
          // override.
          var immutable = new TreeMap<>(billing.normalizedProof(proof));
          immutable.remove("eventId");
          var prior =
              billing.row(
                  "SELECT proof_hash FROM payment_terminal_proofs WHERE attempt_id=?", attempt);
          boolean equivalent =
              body.get("decision").equals(terminal)
                  && prior != null
                  && BillingService.hash(billing.canonical(immutable))
                      .equals(BillingService.column(prior, "proof_hash"));
          if (!versions(state, body) && !equivalent)
            return failure(
                actor,
                state,
                "RECONCILE",
                requestKey,
                body,
                "VERSION_CONFLICT",
                "Dữ liệu đã thay đổi");
          if (BillingService.flag(state.invoice(), "needs_review"))
            return failure(
                actor,
                state,
                "RECONCILE",
                requestKey,
                body,
                "PAYMENT_CONFLICT",
                "Phiếu đang có chứng cứ mâu thuẫn");
          var applied = billing.applyProof(proof);
          if (applied.status() != 200) {
            audit(actor, state, "PAYMENT_RECONCILE", "PAYMENT_CONFLICT");
            return receipt(actor, attempt, "RECONCILE", requestKey, body, applied);
          }
          String id = UUID.randomUUID().toString();
          db.update(
              "INSERT INTO"
                  + " payment_reconciliation(reconciliation_id,invoice_id,attempt_id,evidence_id,actor,decision,reason,prior_version,created_at)"
                  + " VALUES(?,?,?,?,?,?,?,?,?)",
              id,
              invoice,
              attempt,
              body.get("evidenceId"),
              actor.id(),
              body.get("decision"),
              body.get("reason"),
              Long.parseLong(BillingService.column(state.attempt(), "version")),
              LocalDateTime.now(ZoneOffset.UTC));
          state = state(attempt, true);
          var out = new LinkedHashMap<String, Object>();
          out.put("reconciliationId", id);
          out.put("invoiceId", invoice);
          out.put("attemptId", attempt);
          out.put(
              "invoiceVersion", Long.parseLong(BillingService.column(state.invoice(), "version")));
          out.put(
              "attemptVersion", Long.parseLong(BillingService.column(state.attempt(), "version")));
          out.put("attemptStatus", BillingService.column(state.attempt(), "status"));
          out.put("invoiceStatus", BillingService.column(state.invoice(), "status"));
          var collection = billing.row("SELECT * FROM collections WHERE invoice_id=?", invoice);
          if (collection != null) {
            var c = new LinkedHashMap<String, Object>();
            c.put("invoiceId", invoice);
            c.put("attemptId", BillingService.column(collection, "attempt_id"));
            c.put("paymentRef", BillingService.column(collection, "payment_ref"));
            c.put("amountVnd", BillingService.column(collection, "amount_vnd"));
            c.put("providerOccurredAt", BillingService.column(collection, "collected_at"));
            var recorded =
                db.queryForObject(
                    "SELECT recorded_success_at FROM collections WHERE invoice_id=?",
                    LocalDateTime.class,
                    invoice);
            c.put(
                "recordedSuccessAt",
                recorded == null ? null : recorded.toInstant(ZoneOffset.UTC).toString());
            out.put("collection", c);
          }
          audit(actor, state, "PAYMENT_RECONCILE", (String) body.get("decision"));
          return receipt(actor, attempt, "RECONCILE", requestKey, body, Api.ok(200, out));
        });
  }
}
