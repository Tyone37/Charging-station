package vn.tramsac.billing;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.*;
import java.net.http.*;
import java.time.Duration;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

@Component
@ConditionalOnProperty(name = "worker.enabled", havingValue = "true", matchIfMissing = true)
class PaymentWorker {
  private final JdbcTemplate db;
  private final TransactionTemplate tx;
  private final BillingService service;
  private final SourceAuth source;
  private final ObjectMapper json;
  private final HttpClient client =
      HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
  private final String url, key;
  private final long retry, lease;

  PaymentWorker(
      JdbcTemplate db,
      TransactionTemplate tx,
      BillingService service,
      SourceAuth source,
      ObjectMapper json,
      @Value("${payment.url}") String url,
      @Value("${internal.key}") String key,
      @Value("${worker.retry-ms:2000}") long retry,
      @Value("${worker.lease-ms:15000}") long lease) {
    this.db = db;
    this.tx = tx;
    this.service = service;
    this.source = source;
    this.json = json;
    this.url = url.replaceAll("/$", "");
    this.key = key;
    this.retry = retry;
    this.lease = lease;
  }

  @Scheduled(fixedDelayString = "${worker.tick-ms:500}")
  void tick() {
    for (int n = 0; n < 8; n++) {
      var job = claim();
      if (job == null) return;
      deliver(job);
    }
  }

  private Map<String, Object> claim() {
    return tx.execute(
        t -> {
          long now = System.currentTimeMillis();
          var jobs =
              db.queryForList(
                  "SELECT attempt_id,kind FROM payment_outbox WHERE done=FALSE AND next_at<=? AND"
                      + " lease_until<=? ORDER BY next_at LIMIT 1 FOR UPDATE",
                  now,
                  now);
          if (jobs.isEmpty()) return null;
          var job = jobs.getFirst();
          String id = value(job, "attempt_id");
          db.update(
              "UPDATE payment_outbox SET lease_until=? WHERE attempt_id=?",
              now + Math.max(lease, 15000),
              id);
          return job;
        });
  }

  private static String value(Map<String, Object> m, String k) {
    Object v = m.get(k);
    if (v == null) v = m.get(k.toUpperCase(Locale.ROOT));
    return String.valueOf(v);
  }

  private void deliver(Map<String, Object> job) {
    String attempt = value(job, "attempt_id"), kind = value(job, "kind"), next = "QUERY";
    try {
      var rows =
          db.queryForList(
              "SELECT invoice_id,status FROM payment_attempts WHERE attempt_id=?", attempt);
      if (rows.isEmpty()) return;
      var a = rows.getFirst();
      var invoice = service.invoice(value(a, "invoice_id"));
      String path = "/internal/v1/simulated-charges/" + attempt,
          method = "SEND".equals(kind) ? "PUT" : "GET";
      var builder =
          HttpRequest.newBuilder(URI.create(url + path))
              .timeout(Duration.ofSeconds(5))
              .header("X-Internal-Key", key)
              .header("Content-Type", "application/json");
      if ("PUT".equals(method)) {
        String body =
            json.writeValueAsString(
                Map.of(
                    "invoiceId",
                    invoice.get("invoiceId"),
                    "amountVnd",
                    invoice.get("totalVnd"),
                    "currency",
                    "VND",
                    "correlationId",
                    attempt));
        builder.PUT(HttpRequest.BodyPublishers.ofString(body));
      } else builder.GET();
      var result = client.send(builder.build(), HttpResponse.BodyHandlers.ofString());
      if (result.statusCode() == 404) {
        next = "SEND";
      } else if (result.statusCode() / 100 == 2) {
        source.verify(
            result.headers().firstValue("X-Source-Id").orElse(null),
            result.headers().firstValue("X-Sent-At").orElse(null),
            result.headers().firstValue("X-Signature").orElse(null),
            method,
            path,
            result.body());
        var proof = json.readValue(result.body(), new TypeReference<Map<String, Object>>() {});
        if (!attempt.equals(proof.get("attemptId"))
            || !invoice.get("invoiceId").equals(proof.get("invoiceId"))) {
          service.rejectDelivery(attempt, proof);
          return;
        }
        var applied = service.applyProof(proof);
        if (applied.status() == 409) {
          db.update("UPDATE payment_outbox SET done=TRUE WHERE attempt_id=?", attempt);
        }
      }
    } catch (Exception e) {
      if (e instanceof InterruptedException) Thread.currentThread().interrupt();
    }
    final String nextKind = next;
    tx.executeWithoutResult(
        t -> {
          db.update(
              "UPDATE payment_attempts SET status='VERIFY_PENDING' WHERE attempt_id=? AND"
                  + " status='PENDING'",
              attempt);
          db.update(
              "UPDATE payment_outbox SET kind=?,next_at=?,lease_until=0,failures=failures+1 WHERE"
                  + " attempt_id=? AND done=FALSE",
              nextKind,
              System.currentTimeMillis() + retry,
              attempt);
        });
  }
}
