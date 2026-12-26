package vn.tramsac.billing;

import java.time.*;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
class PaymentEvidenceService {
  record Evidence(String id, Map<String, Object> proof, boolean conflict) {}

  private final JdbcTemplate db;
  private final TransactionTemplate tx;
  private final BillingService billing;
  private final SourceAuth source;

  PaymentEvidenceService(
      JdbcTemplate db, TransactionTemplate tx, BillingService billing, SourceAuth source) {
    this.db = db;
    this.tx = tx;
    this.billing = billing;
    this.source = source;
  }

  Evidence receive(
      String sourceId, String sent, String signature, String method, String path, String raw) {
    return receiveFor(sourceId, sent, signature, method, path, raw, null, null);
  }

  Evidence receiveFor(
      String sourceId,
      String sent,
      String signature,
      String method,
      String path,
      String raw,
      String expectedAttempt,
      String expectedInvoice) {
    var proof =
        authenticate(
            sourceId, sent, signature, method, path, raw, expectedAttempt, expectedInvoice);
    return recordEvidence(sourceId, sent, signature, method, path, raw, proof);
  }

  private Evidence recordEvidence(String sourceId, String sent, String signature, String method, String path, String raw, Map<String,Object> proof) {
    return tx.execute(
        t -> {
          billing.lockPaymentEvent(BillingService.text(proof, "eventId"));
          var link =
              billing.row(
                  "SELECT invoice_id FROM payment_attempts WHERE attempt_id=?",
                  proof.get("attemptId"));
          if (link == null) throw Api.absent();
          String invoice = BillingService.column(link, "invoice_id");
          var inv = billing.row("SELECT * FROM invoices WHERE invoice_id=? FOR UPDATE", invoice);
          db.queryForList(
              "SELECT attempt_id FROM payment_attempts WHERE attempt_id=? FOR UPDATE",
              proof.get("attemptId"));
          String rawHash = BillingService.hash(raw);
          var prior =
              billing.row(
                  "SELECT * FROM payment_evidence WHERE source_id=? AND source_event_id=? AND"
                      + " raw_hash=?",
                  sourceId,
                  proof.get("eventId"),
                  rawHash);
          if (prior != null)
            return new Evidence(
                BillingService.column(prior, "evidence_id"),
                proof,
                conflicted(sourceId, (String) proof.get("eventId")));
          // Different raw contents under one source event must never become a manual override.
          boolean conflict =
              db.queryForObject(
                      "SELECT COUNT(*) FROM payment_evidence WHERE source_id=? AND"
                          + " source_event_id=?",
                      Integer.class,
                      sourceId,
                      proof.get("eventId"))
                  > 0;
          String id = UUID.randomUUID().toString();
          db.update(
              "INSERT INTO"
                  + " payment_evidence(evidence_id,source_id,source_event_id,attempt_id,invoice_id,payment_ref,raw_body,raw_hash,signature_metadata,sent_at,received_at,verification_status,outcome,provider_occurred_at)"
                  + " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
              id,
              sourceId,
              proof.get("eventId"),
              proof.get("attemptId"),
              proof.get("invoiceId"),
              proof.get("paymentRef"),
              raw,
              rawHash,
              billing.canonical(
                  Map.of(
                      "algorithm",
                      "HMAC-SHA256",
                      "method",
                      method,
                      "path",
                      path,
                      "signature",
                      signature)),
              sent,
              LocalDateTime.now(ZoneOffset.UTC),
              conflict ? "CONFLICT" : "VERIFIED",
              proof.get("outcome"),
              proof.get("occurredAt"));
          if (conflict)
            billing.markReview(invoice, "PAYMENT_EVIDENCE_CONFLICT", Map.of("evidenceId", id));
          return new Evidence(id, proof, conflict);
        });
  }

  Map<String, Object> authenticate(
      String sourceId,
      String sent,
      String signature,
      String method,
      String path,
      String raw,
      String expectedAttempt,
      String expectedInvoice) {
    source.verify(sourceId, sent, signature, method, path, raw);
    Map<String, Object> proof;
    try {
      proof = billing.read(raw);
    } catch (Exception e) {
      throw Api.invalid();
    }
    for (String key :
        List.of(
            "eventId", "attemptId", "invoiceId", "paymentRef", "currency", "outcome", "occurredAt"))
      BillingService.text(proof, key);
    BillingService.money(proof, "amountVnd");
    Instant.parse(BillingService.text(proof, "occurredAt"));
    if (!Set.of("UNKNOWN", "FAILED", "SUCCEEDED").contains(proof.get("outcome")))
      throw Api.invalid();
    if (expectedAttempt != null
        && (!expectedAttempt.equals(proof.get("attemptId"))
            || !expectedInvoice.equals(proof.get("invoiceId"))))
      throw new Api.Error(409, "PAYMENT_CONFLICT", "Chứng cứ không khớp lần thanh toán");
    return proof;
  }

  boolean conflicted(String sourceId, String eventId) {
    return db.queryForObject(
            "SELECT COUNT(*) FROM payment_evidence WHERE source_id=? AND source_event_id=?",
            Integer.class,
            sourceId,
            eventId)
        > 1;
  }

  Api.Result apply(
      String sourceId, String sent, String signature, String method, String path, String raw) {
    return tx.execute(
        t -> {
          var proof = authenticate(sourceId, sent, signature, method, path, raw, null, null);
          if (proof.get("attemptId").toString().startsWith("wallet-"))
            return WalletService.credit(db, proof);
          var evidence = recordEvidence(sourceId, sent, signature, method, path, raw, proof);
          if (evidence.conflict())
            return Api.conflict("PAYMENT_CONFLICT", "Chứng cứ thanh toán mâu thuẫn");
          return billing.applyProof(evidence.proof());
        });
  }
}
