package vn.tramsac.billing;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.math.*;
import java.nio.charset.StandardCharsets;
import java.security.*;
import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
@org.springframework.context.annotation.DependsOn("billingMigrations")
public class BillingService {
  private final JdbcTemplate db;
  private final TransactionTemplate tx;
  private final ObjectMapper json;

  BillingService(JdbcTemplate db, TransactionTemplate tx, ObjectMapper json) {
    this.db = db;
    this.tx = tx;
    this.json = json;
  }

  static String hash(String s) {
    try {
      return HexFormat.of()
          .formatHex(
              MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  String canonical(Object value) {
    try {
      return json.writeValueAsString(value instanceof Map<?, ?> m ? new TreeMap<>(m) : value);
    } catch (Exception e) {
      throw Api.invalid();
    }
  }

  static String text(Map<String, Object> m, String k) {
    Object v = m.get(k);
    int limit = k.equals("stationLabel") || k.equals("portLabel") ? 200 : 128;
    if (!(v instanceof String s) || s.isBlank() || s.length() > limit) throw Api.invalid();
    return s;
  }

  static String money(Map<String, Object> m, String k) {
    String s = text(m, k);
    if (!s.matches("0|[1-9][0-9]{0,17}")) throw Api.invalid();
    return s;
  }

  Map<String, Object> read(String raw) {
    try {
      return json.readValue(raw, new TypeReference<>() {});
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
  }

  Map<String, Object> row(String sql, Object... args) {
    var rows = db.queryForList(sql, args);
    return rows.isEmpty() ? null : rows.getFirst();
  }

  static String column(Map<String, Object> row, String k) {
    Object v = row.get(k);
    if (v == null) v = row.get(k.toUpperCase(Locale.ROOT));
    return v == null ? null : v.toString();
  }

  static boolean flag(Map<String, Object> row, String k) {
    return "true".equalsIgnoreCase(column(row, k)) || "1".equals(column(row, k));
  }

  private static String now() {
    return Instant.now().toString();
  }

  private void audit(
      String actor,
      String action,
      String type,
      String resource,
      String station,
      String result,
      String correlation) {
    db.update(
        "INSERT INTO"
            + " audit_log(occurred_at,actor,action,resource_type,resource_id,station_id,result_code,correlation_id)"
            + " VALUES(?,?,?,?,?,?,?,?)",
        LocalDateTime.now(ZoneOffset.UTC),
        actor,
        action,
        type,
        resource,
        station,
        result,
        correlation);
  }

  void markReview(String id, String kind, Map<String, Object> payload) {
    db.update("UPDATE invoices SET needs_review=TRUE,version=version+1 WHERE invoice_id=?", id);
    db.update(
        "INSERT INTO conflicts(conflict_id,invoice_id,kind,payload_json,created_at)"
            + " VALUES(?,?,?,?,?)",
        UUID.randomUUID().toString(),
        id,
        kind,
        canonical(payload),
        now());
    var invoice = id == null ? null : row("SELECT station_id FROM invoices WHERE invoice_id=?", id);
    Object correlation =
        payload.getOrDefault(
            "correlationId", payload.getOrDefault("eventId", UUID.randomUUID().toString()));
    audit(
        "billing",
        "INVOICE_REVIEW_REQUIRED",
        "INVOICE",
        id == null ? "unknown" : id,
        invoice == null ? null : column(invoice, "station_id"),
        kind,
        correlation.toString());
  }

  public Api.Result finalizeSession(String session, Map<String, Object> input) {
    var data = new TreeMap<String, Object>();
    for (String k :
        List.of(
            "eventId",
            "correlationId",
            "sessionId",
            "bookingId",
            "stationId",
            "customerId",
            "portId",
            "stationLabel",
            "portLabel",
            "startedAt",
            "endedAt",
            "energyWh",
            "tariffVersion",
            "priceVndPerKwh",
            "currency",
            "finalizedAt")) data.put(k, text(input, k));
    if (!session.equals(data.get("sessionId")) || !"VND".equals(data.get("currency")))
      throw Api.invalid();
    Instant start = Instant.parse(text(data, "startedAt")),
        end = Instant.parse(text(data, "endedAt")),
        finalized = Instant.parse(text(data, "finalizedAt"));
    if (end.isBefore(start) || finalized.isBefore(end)) throw Api.invalid();
    String total =
        new BigDecimal(money(data, "energyWh"))
            .multiply(new BigDecimal(money(data, "priceVndPerKwh")))
            .divide(BigDecimal.valueOf(1000), 0, RoundingMode.HALF_UP)
            .toPlainString();
    if (total.length() > 18) throw Api.invalid();
    var snapshot = new TreeMap<>(data);
    snapshot.remove("eventId");
    snapshot.remove("correlationId");
    String snapHash = hash(canonical(snapshot)), eventHash = hash(canonical(data));
    return tx.execute(
        t -> {
          db.update(
              "INSERT INTO invoice_guards(session_id) VALUES(?) ON DUPLICATE KEY UPDATE"
                  + " session_id=session_id",
              session);
          db.queryForList(
              "SELECT session_id FROM invoice_guards WHERE session_id=? FOR UPDATE", session);
          var existing = row("SELECT * FROM invoices WHERE session_id=? FOR UPDATE", session);
          var event = row("SELECT * FROM billing_inbox WHERE event_id=?", data.get("eventId"));
          if (event != null
              && (!eventHash.equals(column(event, "payload_hash"))
                  || !session.equals(column(event, "session_id")))) {
            String reviewInvoice = existing == null ? null : column(existing, "invoice_id");
            if (reviewInvoice == null) {
              var original =
                  row(
                      "SELECT invoice_id FROM invoices WHERE session_id=?",
                      column(event, "session_id"));
              if (original != null) reviewInvoice = column(original, "invoice_id");
            }
            markReview(reviewInvoice, "SNAPSHOT_CONFLICT", data);
            return Api.conflict("SNAPSHOT_CONFLICT", "Sự kiện không khớp bản chụp đã chốt");
          }
          if (existing != null && !snapHash.equals(column(existing, "snapshot_hash"))) {
            markReview(column(existing, "invoice_id"), "SNAPSHOT_CONFLICT", data);
            return Api.conflict("SNAPSHOT_CONFLICT", "Bản chụp phiên đã tồn tại với dữ liệu khác");
          }
          if (event == null)
            db.update(
                "INSERT INTO billing_inbox(event_id,session_id,payload_hash,received_at)"
                    + " VALUES(?,?,?,?)",
                data.get("eventId"),
                session,
                eventHash,
                now());
          if (existing != null) return Api.ok(200, invoice(column(existing, "invoice_id")));
          String id = UUID.randomUUID().toString();
          db.update(
              "INSERT INTO"
                  + " invoices(invoice_id,session_id,booking_id,station_id,customer_id,snapshot_json,snapshot_hash,total_vnd,status,created_at)"
                  + " VALUES(?,?,?,?,?,?,?,?,?,?)",
              id,
              session,
              data.get("bookingId"),
              data.get("stationId"),
              data.get("customerId"),
              canonical(snapshot),
              snapHash,
              total,
              "0".equals(total) ? "NO_PAYMENT_REQUIRED" : "UNPAID",
              now());
          audit(
              "operations",
              "INVOICE_CREATED",
              "INVOICE",
              id,
              (String) data.get("stationId"),
              "CREATED",
              (String) data.get("correlationId"));
          return Api.ok(201, invoice(id));
        });
  }

  Map<String, Object> rate(String account, String id, Map<String,Object> body) {
    if (!(body.get("score") instanceof Integer score) || score < 1 || score > 6
        || !(body.getOrDefault("feedback", "") instanceof String text) || text.length() > 1000)
      throw Api.invalid();
    return tx.execute(status -> {
      var invoice = row("SELECT * FROM invoices WHERE invoice_id=? AND customer_id=? FOR UPDATE", id, account);
      if (invoice == null) throw Api.absent();
      if (!"PAID".equals(column(invoice,"status")) || flag(invoice,"needs_review"))
        throw new Api.Error(409,"PAYMENT_REQUIRED","Chỉ đánh giá sau khi thanh toán thành công.");
      var existing = row("SELECT score,feedback FROM service_ratings WHERE invoice_id=?",id);
      if (existing == null) {
        db.update("INSERT INTO service_ratings(invoice_id,score,feedback,submitted_ms) VALUES(?,?,?,?)",
            id, score, text.strip(), System.currentTimeMillis());
      } else if (!score.toString().equals(column(existing,"score")) || !text.strip().equals(column(existing,"feedback"))) {
        throw new Api.Error(409,"ALREADY_RATED","Bạn đã đánh giá phiên sạc này.");
      }
      return Map.of("score", score);
    });
  }

  List<Map<String,Object>> bookingRatings(String account, List<String> ids) {
    if (ids.isEmpty()) return List.of();
    if (ids.size()>500) throw Api.invalid();
    var args = new ArrayList<String>();
    args.add(account);
    args.addAll(ids);
    return db.query("SELECT i.booking_id,i.invoice_id,COALESCE(r.score,0) FROM invoices i "
        + "LEFT JOIN service_ratings r ON r.invoice_id=i.invoice_id "
        + "WHERE i.customer_id=? AND i.status='PAID' AND i.needs_review=FALSE AND i.booking_id IN ("
        + String.join(",",Collections.nCopies(ids.size(),"?")) + ")",
        (rs,n) -> Map.<String,Object>of("bookingId",rs.getString(1),"invoiceId",rs.getString(2),
            "score",rs.getInt(3)), args.toArray());
  }

  List<Map<String,Object>> ratings(List<String> stations) {
    if (stations != null && stations.isEmpty()) return List.of();
    var args = new ArrayList<Object>();
    args.add(LocalDate.now(ZoneId.of("Asia/Ho_Chi_Minh")).minusDays(89)
        .atStartOfDay(ZoneId.of("Asia/Ho_Chi_Minh")).toInstant().toEpochMilli());
    String scope = "";
    if (stations != null) {
      scope = " AND i.station_id IN (" + String.join(",", Collections.nCopies(stations.size(), "?")) + ")";
      args.addAll(stations);
    }
    return db.query("SELECT i.station_id,r.score,r.feedback,r.submitted_ms FROM service_ratings r "
        + "JOIN invoices i ON i.invoice_id=r.invoice_id WHERE r.submitted_ms>=?" + scope
        + " ORDER BY r.submitted_ms DESC",
        (rs,n) -> Map.<String,Object>of("stationId",rs.getString(1),"score",rs.getInt(2),
            "feedback",rs.getString(3),"submittedAt",rs.getLong(4)), args.toArray());
  }

  public Map<String, Object> invoice(String id) {
    var r = row("SELECT * FROM invoices WHERE invoice_id=?", id);
    if (r == null) throw Api.absent();
    var v = new LinkedHashMap<>(read(column(r, "snapshot_json")));
    v.put("invoiceId", id);
    v.put("version", Long.parseLong(column(r, "version")));
    v.put("totalVnd", column(r, "total_vnd"));
    v.put("status", column(r, "status"));
    if ("PAID".equals(v.get("status"))) {
      var rating = row("SELECT score FROM service_ratings WHERE invoice_id=?",id);
      if (rating != null) v.put("serviceScore", Integer.parseInt(column(rating,"score")));
    }
    v.put("needsReview", flag(r, "needs_review"));
    v.put("createdAt", column(r, "created_at"));
    return v;
  }

  public Map<String, Object> bySession(String session) {
    var r = row("SELECT invoice_id FROM invoices WHERE session_id=?", session);
    return r == null ? null : invoice(column(r, "invoice_id"));
  }

  public void owner(String id, String account) {
    var invoice = invoice(id);
    if (!account.equals(invoice.get("customerId"))) throw Api.absent();
  }

  public List<Map<String, Object>> attempts(String invoice) {
    return db.query(
        "SELECT * FROM payment_attempts WHERE invoice_id=? ORDER BY created_at,attempt_id",
        (rs, n) -> {
          var out = new LinkedHashMap<String, Object>();
          out.put("attemptId", rs.getString("attempt_id"));
          out.put("version", rs.getLong("version"));
          out.put("invoiceId", rs.getString("invoice_id"));
          out.put("status", rs.getString("status"));
          out.put("createdAt", rs.getString("created_at"));
          out.put("verifiedAt", rs.getString("verified_at"));
          out.put("paymentRef", rs.getString("payment_ref"));
          return out;
        },
        invoice);
  }

  public Api.Result newAttempt(String id, String account, String key, String body) {
    return newAttempt(id, account, key, body, UUID.randomUUID().toString());
  }

  public Api.Result newAttempt(
      String id, String account, String key, String body, String correlation) {
    if (key == null || key.isBlank() || key.length() > 128) throw Api.invalid();
    final String auditCorrelation =
        correlation == null || correlation.isBlank() || correlation.length() > 128
            ? UUID.randomUUID().toString()
            : correlation;
    return tx.execute(
        t -> {
          // Every payment mutation locks the invoice before its attempts.
          var inv = row("SELECT * FROM invoices WHERE invoice_id=? FOR UPDATE", id);
          if (inv == null || !account.equals(column(inv, "customer_id"))) throw Api.absent();
          String receiptKey = hash(account + "\n" + id + "\n" + key), fp = hash(body);
          var old = row("SELECT * FROM idempotency_receipts WHERE receipt_key=?", receiptKey);
          if (old != null) {
            if (!fp.equals(column(old, "fingerprint")))
              return Api.conflict("KEY_REUSED", "Khóa đã dùng với nội dung khác");
            return Api.ok(202, Map.of("attemptId", column(old, "attempt_id"), "status", "PENDING"));
          }
          if (flag(inv, "needs_review"))
            return Api.conflict("PAYMENT_REVIEW_REQUIRED", "Phiếu cần đối chiếu");
          if (!"UNPAID".equals(column(inv, "status")))
            return Api.conflict(
                "PAID".equals(column(inv, "status"))
                    ? "INVOICE_ALREADY_PAID"
                    : "NO_PAYMENT_REQUIRED",
                "Phiếu không cần thanh toán");
          var pending = row("SELECT attempt_id FROM payment_attempts WHERE open_invoice_id=?", id);
          if (pending != null)
            return Api.ok(
                409,
                Map.of(
                    "code",
                    "PAYMENT_IN_PROGRESS",
                    "message",
                    "Đang xác minh thanh toán",
                    "attemptId",
                    column(pending, "attempt_id")));
          String attempt = UUID.randomUUID().toString();
          db.update(
              "INSERT INTO"
                  + " payment_attempts(attempt_id,invoice_id,status,open_invoice_id,created_at)"
                  + " VALUES(?,?,?,?,?)",
              attempt,
              id,
              "PENDING",
              id,
              now());
          db.update(
              "INSERT INTO idempotency_receipts(receipt_key,fingerprint,attempt_id) VALUES(?,?,?)",
              receiptKey,
              fp,
              attempt);
          db.update(
              "INSERT INTO payment_outbox(attempt_id,kind,next_at,lease_until,done,failures)"
                  + " VALUES(?,?,?,0,FALSE,0)",
              attempt,
              "SEND",
              System.currentTimeMillis());
          audit(
              account,
              "PAYMENT_ATTEMPT_CREATED",
              "PAYMENT_ATTEMPT",
              attempt,
              column(inv, "station_id"),
              "PENDING",
              auditCorrelation);
          return Api.ok(202, Map.of("attemptId", attempt, "status", "PENDING"));
        });
  }

  void rejectDelivery(String attemptId, Map<String, Object> proof, String leaseToken) {
    tx.executeWithoutResult(
        t -> {
          var attempt =
              row("SELECT invoice_id FROM payment_attempts WHERE attempt_id=?", attemptId);
          if (attempt == null) return;
          String invoiceId = column(attempt, "invoice_id");
          db.queryForList(
              "SELECT invoice_id FROM invoices WHERE invoice_id=? FOR UPDATE", invoiceId);
          markReview(invoiceId, "PAYMENT_DELIVERY_CONFLICT", proof);
          db.update(
              "UPDATE payment_outbox SET done=TRUE WHERE attempt_id=? AND lease_token=? AND"
                  + " done=FALSE",
              attemptId,
              leaseToken);
        });
  }

  // A rejected event is a committed receipt too: retries must retain the rejection.
  private Api.Result rejectProof(String invoiceId, String kind, Map<String, Object> proof) {
    markReview(invoiceId, kind, proof);
    db.update(
        "INSERT INTO payment_rejections(event_id,code) VALUES(?,?)",
        proof.get("eventId"),
        "PAYMENT_CONFLICT");
    return Api.conflict("PAYMENT_CONFLICT", "Kết quả thanh toán cần đối chiếu");
  }

  void lockPaymentEvent(String eventId) {
    db.update(
        "INSERT INTO payment_event_guards(source_id,event_id) VALUES('payment',?) ON DUPLICATE KEY"
            + " UPDATE event_id=event_id",
        eventId);
    db.queryForList(
        "SELECT event_id FROM payment_event_guards WHERE source_id='payment' AND event_id=? FOR"
            + " UPDATE",
        eventId);
  }

  Map<String, Object> normalizedProof(Map<String, Object> proof) {
    var p = new TreeMap<String, Object>();
    for (String k :
        List.of(
            "eventId",
            "attemptId",
            "invoiceId",
            "paymentRef",
            "amountVnd",
            "currency",
            "outcome",
            "occurredAt")) p.put(k, text(proof, k));
    money(p, "amountVnd");
    Instant.parse(text(p, "occurredAt"));
    String outcome = text(p, "outcome");
    if (!Set.of("SUCCEEDED", "FAILED", "UNKNOWN").contains(outcome)) throw Api.invalid();
    return p;
  }

  public Api.Result applyProof(Map<String, Object> proof) {
    var p = normalizedProof(proof);
    String outcome = text(p, "outcome");
    String digest = hash(canonical(p));
    return tx.execute(
        t -> {
          lockPaymentEvent(text(p, "eventId"));
          String requestedId = text(p, "invoiceId"), attempt = text(p, "attemptId");
          var link = row("SELECT invoice_id FROM payment_attempts WHERE attempt_id=?", attempt);
          if (link == null) throw Api.absent();
          String id = column(link, "invoice_id");
          // Resolve the actual immutable link before locking invoice -> attempt.
          var inv = row("SELECT * FROM invoices WHERE invoice_id=? FOR UPDATE", id);
          var a = row("SELECT * FROM payment_attempts WHERE attempt_id=? FOR UPDATE", attempt);
          if (inv == null || a == null) throw Api.absent();
          var event = row("SELECT * FROM payment_inbox WHERE event_id=?", p.get("eventId"));
          if (event != null) {
            if (digest.equals(column(event, "payload_hash"))) {
              var rejected =
                  row("SELECT code FROM payment_rejections WHERE event_id=?", p.get("eventId"));
              if (rejected != null)
                return Api.conflict("PAYMENT_CONFLICT", "Kết quả thanh toán cần đối chiếu");
              return Api.ok(200, Map.of("accepted", true));
            }
            markReview(id, "PAYMENT_EVENT_CONFLICT", p);
            return Api.conflict("PAYMENT_CONFLICT", "Mã kết quả có nội dung mâu thuẫn");
          }
          db.update(
              "INSERT INTO payment_inbox(event_id,attempt_id,payload_hash,received_at)"
                  + " VALUES(?,?,?,?)",
              p.get("eventId"),
              attempt,
              digest,
              now());
          boolean mismatch =
              !requestedId.equals(id)
                  || !"VND".equals(p.get("currency"))
                  || !column(inv, "total_vnd").equals(p.get("amountVnd"))
                  || (column(a, "payment_ref") != null
                      && !column(a, "payment_ref").equals(p.get("paymentRef")));
          String state = column(a, "status");
          boolean terminal = Set.of("SUCCEEDED", "FAILED").contains(state);
          var immutableProof = new TreeMap<>(p);
          immutableProof.remove("eventId");
          String terminalHash = hash(canonical(immutableProof));
          var priorProof =
              row("SELECT proof_hash FROM payment_terminal_proofs WHERE attempt_id=?", attempt);
          boolean finalChanged =
              terminal
                  && !"UNKNOWN".equals(outcome)
                  && (!state.equals(outcome)
                      || (priorProof != null
                          && !terminalHash.equals(column(priorProof, "proof_hash"))));
          if (mismatch || finalChanged) {
            return rejectProof(id, "PAYMENT_CONFLICT", p);
          }
          if (terminal) return Api.ok(200, Map.of("accepted", true));
          if (flag(inv, "needs_review")) return rejectProof(id, "PAYMENT_REVIEW_REQUIRED", p);
          if ("SUCCEEDED".equals(outcome)) {
            if ("0".equals(column(inv, "total_vnd"))) return rejectProof(id, "ZERO_COLLECTION", p);
            // Serialize a provider reference across invoices as well as unique invoice collection.
            db.update(
                "INSERT INTO payment_ref_guards(payment_ref,invoice_id) VALUES(?,?) ON DUPLICATE"
                    + " KEY UPDATE payment_ref=payment_ref",
                p.get("paymentRef"),
                id);
            var reference =
                row(
                    "SELECT invoice_id FROM payment_ref_guards WHERE payment_ref=? FOR UPDATE",
                    p.get("paymentRef"));
            if (!id.equals(column(reference, "invoice_id")) || "PAID".equals(column(inv, "status")))
              return rejectProof(id, "DUPLICATE_COLLECTION", p);
            var ref =
                row(
                    "SELECT * FROM collections WHERE payment_ref=? OR invoice_id=?",
                    p.get("paymentRef"),
                    id);
            if (ref != null) {
              return rejectProof(id, "DUPLICATE_COLLECTION", p);
            }
            db.update(
                "INSERT INTO"
                    + " collections(invoice_id,attempt_id,payment_ref,amount_vnd,collected_at,recorded_success_at,recording_basis)"
                    + " VALUES(?,?,?,?,?,?,'CURRENT_VERIFIED')",
                id,
                attempt,
                p.get("paymentRef"),
                p.get("amountVnd"),
                p.get("occurredAt"),
                LocalDateTime.now(ZoneOffset.UTC));
            db.update("UPDATE invoices SET status='PAID',version=version+1 WHERE invoice_id=?", id);
          }
          String next = "UNKNOWN".equals(outcome) ? "VERIFY_PENDING" : outcome;
          db.update(
              "UPDATE payment_attempts SET"
                  + " status=?,payment_ref=?,verified_at=?,open_invoice_id=?,version=version+1"
                  + " WHERE attempt_id=?",
              next,
              p.get("paymentRef"),
              "UNKNOWN".equals(outcome) ? null : now(),
              "UNKNOWN".equals(outcome) ? id : null,
              attempt);
          if (!"UNKNOWN".equals(outcome)) {
            db.update(
                "INSERT INTO payment_terminal_proofs(attempt_id,proof_hash) VALUES(?,?)",
                attempt,
                terminalHash);
            db.update("UPDATE payment_outbox SET done=TRUE WHERE attempt_id=?", attempt);
          }
          db.update(
              "INSERT INTO"
                  + " audit_log(occurred_at,actor,action,resource_type,resource_id,station_id,result_code,correlation_id)"
                  + " VALUES(?,?,'PAYMENT_PROOF_APPLIED','PAYMENT_ATTEMPT',?,?,?,?)",
              LocalDateTime.now(ZoneOffset.UTC),
              "payment-source",
              attempt,
              column(inv, "station_id"),
              next,
              text(p, "eventId"));
          return Api.ok(200, Map.of("accepted", true));
        });
  }
}
