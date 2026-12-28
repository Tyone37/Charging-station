package vn.tramsac.billing;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.net.*;
import java.net.http.*;
import java.time.Duration;
import java.time.Instant;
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
  private final PaymentEvidenceService evidence;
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
    this.evidence = new PaymentEvidenceService(db, tx, service, source);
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

  @Scheduled(fixedDelay = 1000)
  void syncWallet() throws Exception {
    long now = System.currentTimeMillis();
    var jobs = db.queryForList("SELECT entry_id,amount FROM wallet_entries WHERE status='PENDING' AND next_at<=? ORDER BY next_at LIMIT 1", now);
    if (jobs.isEmpty()) return;
    var job = jobs.getFirst();
    String id = value(job,"entry_id");
    if (db.update("UPDATE wallet_entries SET next_at=? WHERE entry_id=? AND status='PENDING' AND next_at<=?",now+15000,id,now)==0) return;
    String path = "/internal/v1/simulated-charges/" + id;
    String body = json.writeValueAsString(Map.of("invoiceId",id,"amountVnd",value(job,"amount"),"currency","VND"));
    var request = HttpRequest.newBuilder(URI.create(url+path)).timeout(Duration.ofSeconds(5))
        .header("X-Internal-Key",key).header("Content-Type","application/json")
        .PUT(HttpRequest.BodyPublishers.ofString(body)).build();
    var result = client.send(request,HttpResponse.BodyHandlers.ofString());
    if (result.statusCode()!=200) return;
    var headers = result.headers();
    var proof = evidence.authenticate(headers.firstValue("X-Source-Id").orElse(null),
        headers.firstValue("X-Sent-At").orElse(null), headers.firstValue("X-Signature").orElse(null),
        "PUT",path,result.body(),id,id);
    tx.execute(t -> WalletService.credit(db,proof));
  }

  @Scheduled(fixedDelay=3000)
  void syncRefund() throws Exception {
    long now=System.currentTimeMillis();
    var jobs=db.queryForList("""
      SELECT e.entry_id,e.customer_id,e.amount,a.original_id FROM wallet_entries e
      JOIN wallet_refund_allocations a ON a.entry_id=e.entry_id
      WHERE e.status='PROCESSING' AND e.next_at<=? ORDER BY e.next_at LIMIT 1
      """,now);
    if(jobs.isEmpty()) return;
    var job=jobs.getFirst();
    String id=value(job,"entry_id"), original=value(job,"original_id"), user=value(job,"customer_id");
    long amount=-Long.parseLong(value(job,"amount"));
    if(db.update("UPDATE wallet_entries SET next_at=? WHERE entry_id=? AND next_at<=? AND status='PROCESSING'",now+30000,id,now)!=1) return;
    String path="/internal/v1/refunds/"+id;
    String body=json.writeValueAsString(Map.of("original",original,"amount",amount));
    var request=HttpRequest.newBuilder(URI.create(url+path)).timeout(Duration.ofSeconds(9))
      .header("X-Internal-Key",key).header("Content-Type","application/json")
      .PUT(HttpRequest.BodyPublishers.ofString(body)).build();
    var response=client.send(request,HttpResponse.BodyHandlers.ofString());
    if(response.statusCode()!=200) return;
    var headers=response.headers();
    source.verify(headers.firstValue("X-Source-Id").orElse(null),headers.firstValue("X-Sent-At").orElse(null),
      headers.firstValue("X-Signature").orElse(null),"PUT",path,response.body());
    var data=json.readTree(response.body());
    if(!id.equals(data.path("id").asText()) || !original.equals(data.path("original").asText())
        || amount!=data.path("amount").asLong()) throw Api.invalid();
    String status=data.path("state").asText(), ref=data.path("providerId").asText(null);
    if(!Set.of("PROCESSING","SUCCEEDED","FAILED","CANCELED").contains(status) ||
       ("SUCCEEDED".equals(status) && ref==null)) throw Api.invalid();
    tx.executeWithoutResult(t->{
      if(db.update("UPDATE wallet_entries SET status=? WHERE entry_id=? AND status='PROCESSING'",status,id)!=1) return;
      db.update("UPDATE wallet_refund_allocations SET provider_id=? WHERE entry_id=?",ref,id);
      if(status.equals("SUCCEEDED")) db.update("UPDATE wallets SET balance=balance-? WHERE customer_id=?",amount,user);
      if(!status.equals("PROCESSING")) WalletService.notifyWallet(db,id,user);
    });
  }

  @Scheduled(fixedDelay=60000)
  void reminders() {
    var delays=db.queryForObject("SELECT minutes_list FROM wallet_policy WHERE id=1",String.class).split(",");
    long now=System.currentTimeMillis();
    for(var row:db.queryForList("SELECT customer_id,invoice_id,created_at FROM invoices WHERE status='UNPAID'")) {
      String invoice=value(row,"invoice_id");
      long age=now-Instant.parse(value(row,"created_at")).toEpochMilli();
      int latest=Arrays.stream(delays).mapToInt(Integer::parseInt).filter(m->age>=m*60000L).max().orElse(0);
      if(latest>0) db.update("INSERT IGNORE INTO wallet_reminders(reminder_id,customer_id,invoice_id,notified_at) VALUES(?,?,?,?)",
        BillingService.hash(invoice+":"+latest),value(row,"customer_id"),invoice,now);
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
          String token = UUID.randomUUID().toString();
          db.update(
              "UPDATE payment_outbox SET lease_until=?,lease_token=? WHERE attempt_id=? AND"
                  + " done=FALSE",
              now + Math.max(lease, 15000),
              token,
              id);
          job.put("lease_token", token);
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
      if (Set.of("SUCCEEDED", "FAILED").contains(value(rows.getFirst(), "status"))) {
        db.update(
            "UPDATE payment_outbox SET done=TRUE WHERE attempt_id=? AND lease_token=? AND"
                + " done=FALSE",
            attempt,
            value(job, "lease_token"));
        return;
      }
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
        var proof = json.readValue(result.body(), new TypeReference<Map<String, Object>>() {});
        source.verify(
            result.headers().firstValue("X-Source-Id").orElse(null),
            result.headers().firstValue("X-Sent-At").orElse(null),
            result.headers().firstValue("X-Signature").orElse(null),
            method,
            path,
            result.body());
        if (!attempt.equals(proof.get("attemptId"))
            || !invoice.get("invoiceId").equals(proof.get("invoiceId"))) {
          service.rejectDelivery(attempt, proof, value(job, "lease_token"));
          return;
        }
        var applied =
            evidence.apply(
                result.headers().firstValue("X-Source-Id").orElse(null),
                result.headers().firstValue("X-Sent-At").orElse(null),
                result.headers().firstValue("X-Signature").orElse(null),
                method,
                path,
                result.body());
        if (applied.status() == 409) {
          db.update(
              "UPDATE payment_outbox SET done=TRUE WHERE attempt_id=? AND lease_token=? AND"
                  + " done=FALSE",
              attempt,
              value(job, "lease_token"));
        }
      }
    } catch (Exception e) {
      if (e instanceof InterruptedException) Thread.currentThread().interrupt();
    }
    final String nextKind = next;
    tx.executeWithoutResult(
        t -> {
          var current =
              db.queryForList(
                  "SELECT invoice_id FROM payment_attempts WHERE attempt_id=?", attempt);
          if (current.isEmpty()) return;
          db.queryForList(
              "SELECT invoice_id FROM invoices WHERE invoice_id=? FOR UPDATE",
              value(current.getFirst(), "invoice_id"));
          db.queryForList(
              "SELECT attempt_id FROM payment_attempts WHERE attempt_id=? FOR UPDATE", attempt);
          int owned =
              db.queryForObject(
                  "SELECT COUNT(*) FROM payment_outbox WHERE attempt_id=? AND lease_token=? AND"
                      + " done=FALSE",
                  Integer.class,
                  attempt,
                  value(job, "lease_token"));
          if (owned == 0) return;
          db.update(
              "UPDATE payment_attempts SET status='VERIFY_PENDING',version=version+1 WHERE"
                  + " attempt_id=? AND status='PENDING'",
              attempt);
          db.update(
              "UPDATE payment_outbox SET"
                  + " kind=?,next_at=?,lease_until=0,lease_token=NULL,failures=failures+1 WHERE"
                  + " attempt_id=? AND lease_token=? AND done=FALSE",
              nextKind,
              System.currentTimeMillis() + retry,
              attempt,
              value(job, "lease_token"));
        });
  }
}
