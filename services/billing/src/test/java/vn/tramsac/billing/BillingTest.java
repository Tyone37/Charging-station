package vn.tramsac.billing;

import static org.junit.jupiter.api.Assertions.*;

import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

@SpringBootTest(
    properties = {
      "spring.datasource.url=jdbc:h2:mem:billing;MODE=MySQL;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=10000",
      "spring.datasource.driver-class-name=org.h2.Driver",
      "spring.datasource.username=sa",
      "spring.datasource.password=",
      "worker.enabled=false",
      "registry.url=",
      "internal.key=test-secret",
      "payment.key=01234567890123456789012345678901"
    })
@org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc
class BillingTest {
  @Autowired org.springframework.test.web.servlet.MockMvc mvc;
  @Autowired org.springframework.transaction.support.TransactionTemplate tx;
  @Autowired com.fasterxml.jackson.databind.ObjectMapper json;
  @Autowired SourceAuth source;
  @Autowired BillingService service;
  @Autowired JdbcTemplate db;

  Map<String, Object> snapshot(String id) {
    return new LinkedHashMap<>(
        Map.ofEntries(
            Map.entry("eventId", "event-" + id),
            Map.entry("correlationId", "corr"),
            Map.entry("sessionId", id),
            Map.entry("bookingId", "booking-" + id),
            Map.entry("stationId", "station-1"),
            Map.entry("customerId", "customer-1"),
            Map.entry("portId", "port-1"),
            Map.entry("stationLabel", "Tram"),
            Map.entry("portLabel", "Cong"),
            Map.entry("startedAt", "2026-01-01T00:00:00Z"),
            Map.entry("endedAt", "2026-01-01T01:00:00Z"),
            Map.entry("energyWh", "1001"),
            Map.entry("tariffVersion", "tariff-1"),
            Map.entry("priceVndPerKwh", "1500"),
            Map.entry("currency", "VND"),
            Map.entry("finalizedAt", "2026-01-01T01:00:01Z")));
  }

  String create(String id) {
    return (String) service.finalizeSession(id, snapshot(id)).body().get("invoiceId");
  }

  @Test
  void acceptsFullCatalogLabelsWithoutRelaxingIdentifiers() {
    var data = snapshot("labels");
    data.put("stationLabel", "Đ".repeat(200));
    data.put("portLabel", "A".repeat(129));
    assertEquals(201, service.finalizeSession("labels", data).status());
    assertEquals(data.get("stationLabel"), service.bySession("labels").get("stationLabel"));
    data.put("portLabel", "A".repeat(201));
    assertThrows(Api.Error.class, () -> service.finalizeSession("labels", data));
    data.put("portLabel", "A");
    data.put("portId", "B".repeat(129));
    assertThrows(Api.Error.class, () -> service.finalizeSession("labels", data));
  }

  @Test
  void roundsOnceAndRejectsConflictingSnapshotDurably() {
    String id = create("round");
    assertEquals("1502", service.invoice(id).get("totalVnd"));
    assertEquals(200, service.finalizeSession("round", snapshot("round")).status());
    var conflict = snapshot("round");
    conflict.put("energyWh", "1002");
    assertEquals(409, service.finalizeSession("round", conflict).status());
    assertEquals(true, service.invoice(id).get("needsReview"));
    assertEquals(
        1,
        db.queryForObject("SELECT COUNT(*) FROM invoices WHERE session_id='round'", Integer.class));
  }

  @Test
  void concurrentAttemptsHaveExactlyOneOpenAndIdempotencyChecksContent() throws Exception {
    String id = create("race");
    try (var pool = Executors.newFixedThreadPool(8)) {
      var jobs = new ArrayList<Callable<Integer>>();
      for (int i = 0; i < 8; i++) {
        final int n = i;
        jobs.add(() -> service.newAttempt(id, "customer-1", "key" + n, "{}").status());
      }
      var results = pool.invokeAll(jobs);
      assertEquals(
          1,
          results.stream()
              .filter(
                  f -> {
                    try {
                      return f.get() == 202;
                    } catch (Exception e) {
                      throw new RuntimeException(e);
                    }
                  })
              .count());
    }
    assertEquals(1, service.attempts(id).size());
  }

  @Test
  void duplicateAndContradictoryProofCannotCollectTwice() {
    String id = create("proof");
    var receipt = service.newAttempt(id, "customer-1", "one", "{}");
    String attempt = (String) receipt.body().get("attemptId");
    assertEquals(receipt.body(), service.newAttempt(id, "customer-1", "one", "{}").body());
    assertEquals(409, service.newAttempt(id, "customer-1", "one", "{x:1}").status());
    var proof =
        new LinkedHashMap<String, Object>(
            Map.of(
                "eventId",
                "pay-1",
                "attemptId",
                attempt,
                "invoiceId",
                id,
                "paymentRef",
                "ref-1",
                "amountVnd",
                "1502",
                "currency",
                "VND",
                "outcome",
                "SUCCEEDED",
                "occurredAt",
                "2026-01-01T02:00:00Z"));
    assertEquals(200, service.applyProof(proof).status());
    assertEquals(200, service.applyProof(proof).status());
    proof.put("eventId", "pay-2");
    proof.put("outcome", "FAILED");
    assertEquals(409, service.applyProof(proof).status());
    assertEquals("PAID", service.invoice(id).get("status"));
    assertEquals(true, service.invoice(id).get("needsReview"));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM collections WHERE invoice_id=?", Integer.class, id));
  }

  @Test
  void unknownBlocksRetryAndBadAmountFlagsReview() {
    String id = create("unknown");
    String attempt =
        (String) service.newAttempt(id, "customer-1", "a", "{}").body().get("attemptId");
    var proof =
        new LinkedHashMap<String, Object>(
            Map.of(
                "eventId",
                "unknown-1",
                "attemptId",
                attempt,
                "invoiceId",
                id,
                "paymentRef",
                "ref-u",
                "amountVnd",
                "1502",
                "currency",
                "VND",
                "outcome",
                "UNKNOWN",
                "occurredAt",
                "2026-01-01T02:00:00Z"));
    service.applyProof(proof);
    assertEquals("VERIFY_PENDING", service.attempts(id).getFirst().get("status"));
    assertEquals(409, service.newAttempt(id, "customer-1", "b", "{}").status());
    proof.put("eventId", "unknown-2");
    proof.put("amountVnd", "1");
    assertEquals(409, service.applyProof(proof).status());
    assertEquals(true, service.invoice(id).get("needsReview"));
    assertEquals(409, service.applyProof(proof).status());
  }

  @Test
  void rejectsOutOfScopeBeforeReplayingReceipt() {
    String id = create("scope");
    service.newAttempt(id, "customer-1", "x", "{}");
    assertThrows(Api.Error.class, () -> service.newAttempt(id, "customer-2", "x", "{}"));
  }

  @Test
  void httpBoundaryRejectsUnsignedProofAndForeignInvoice() throws Exception {
    String id = create("http-scope");
    mvc.perform(
            org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(
                    "/api/v1/invoices/" + id + "/payment-attempts")
                .header("X-Internal-Key", "test-secret")
                .header("X-Account-Id", "customer-2")
                .header("X-Role", "CUSTOMER")
                .header("Idempotency-Key", "one")
                .contentType("application/json")
                .content("{}"))
        .andExpect(
            org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                .isNotFound());
    mvc.perform(
            org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(
                    "/internal/v1/payment-results")
                .contentType("application/json")
                .content("{}"))
        .andExpect(
            org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                .isUnauthorized());
    mvc.perform(
            org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get(
                    "/internal/v1/billing/by-session/http-scope?bookingId=wrong&stationId=station-1")
                .header("X-Internal-Key", "test-secret")
                .header("X-Account-Id", "manager-1")
                .header("X-Role", "MANAGER"))
        .andExpect(
            org.springframework.test.web.servlet.result.MockMvcResultMatchers.status()
                .isNotFound());
  }

  @Test
  void lostPutReplyRecoversFromSignedGetWithoutAnotherCollection() throws Exception {
    String invoice = create("recovery");
    String attempt =
        (String) service.newAttempt(invoice, "customer-1", "recover", "{}").body().get("attemptId");
    // Isolate this test's worker from other cases' deliberately unfinished payments.
    db.update("UPDATE payment_outbox SET next_at=? WHERE attempt_id<>?", Long.MAX_VALUE, attempt);
    java.util.concurrent.atomic.AtomicInteger
        puts = new java.util.concurrent.atomic.AtomicInteger(),
        gets = new java.util.concurrent.atomic.AtomicInteger();
    var server =
        com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
    String path = "/internal/v1/simulated-charges/" + attempt;
    String proof =
        json.writeValueAsString(
            Map.of(
                "eventId",
                "recovery-proof",
                "attemptId",
                attempt,
                "invoiceId",
                invoice,
                "paymentRef",
                "recovery-ref",
                "amountVnd",
                "1502",
                "currency",
                "VND",
                "outcome",
                "SUCCEEDED",
                "occurredAt",
                "2026-01-01T02:00:00Z"));
    server.createContext(
        path,
        exchange -> {
          try {
            if (exchange.getRequestMethod().equals("PUT")) {
              puts.incrementAndGet();
              exchange.getRequestBody().readAllBytes();
              exchange.close();
              return;
            }
            gets.incrementAndGet();
            String sent = java.time.Instant.now().toString();
            var mac = javax.crypto.Mac.getInstance("HmacSHA256");
            mac.init(
                new javax.crypto.spec.SecretKeySpec(
                    "01234567890123456789012345678901"
                        .getBytes(java.nio.charset.StandardCharsets.UTF_8),
                    "HmacSHA256"));
            String signature =
                java.util.HexFormat.of()
                    .formatHex(
                        mac.doFinal(
                            (sent + "\nGET\n" + path + "\n" + proof)
                                .getBytes(java.nio.charset.StandardCharsets.UTF_8)));
            exchange.getResponseHeaders().add("X-Source-Id", "payment");
            exchange.getResponseHeaders().add("X-Sent-At", sent);
            exchange.getResponseHeaders().add("X-Signature", signature);
            byte[] bytes = proof.getBytes(java.nio.charset.StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
          } catch (Exception e) {
            throw new RuntimeException(e);
          } finally {
            exchange.close();
          }
        });
    server.start();
    try {
      var worker =
          new PaymentWorker(
              db,
              tx,
              service,
              source,
              json,
              "http://127.0.0.1:" + server.getAddress().getPort(),
              "test-secret",
              0,
              15000);
      worker.tick();
      assertEquals("PAID", service.invoice(invoice).get("status"));
      assertTrue(puts.get() >= 1);
      assertEquals(1, gets.get());
      assertEquals(
          1,
          db.queryForObject(
              "SELECT COUNT(*) FROM collections WHERE invoice_id=?", Integer.class, invoice));
    } finally {
      server.stop(0);
    }
  }

  @Test
  void concurrentFinalizationHasOneInvoice() throws Exception {
    try (var pool = Executors.newFixedThreadPool(6)) {
      var jobs = new ArrayList<Callable<Integer>>();
      for (int n = 0; n < 6; n++)
        jobs.add(
            () -> service.finalizeSession("finalize-race", snapshot("finalize-race")).status());
      var results = pool.invokeAll(jobs);
      assertEquals(
          1,
          results.stream()
              .filter(
                  f -> {
                    try {
                      return f.get() == 201;
                    } catch (Exception e) {
                      throw new RuntimeException(e);
                    }
                  })
              .count());
      assertEquals(
          1,
          db.queryForObject(
              "SELECT COUNT(*) FROM invoices WHERE session_id='finalize-race'", Integer.class));
    }
  }

  @Test
  void equivalentNewEventUsesSameInvoiceAndEventCollisionIsRecorded() {
    String invoice = create("equivalent");
    var next = snapshot("equivalent");
    next.put("eventId", "equivalent-second-event");
    assertEquals(invoice, service.finalizeSession("equivalent", next).body().get("invoiceId"));
    var wrong = snapshot("other-session");
    wrong.put("eventId", "equivalent-second-event");
    assertEquals(409, service.finalizeSession("other-session", wrong).status());
    assertEquals(true, service.invoice(invoice).get("needsReview"));
  }

  @Test
  void sourceSignaturesBindTheMethodPathTimestampAndRawBody() throws Exception {
    String sent = java.time.Instant.now().toString(),
        path = "/internal/v1/payment-results",
        raw = "{}";
    var mac = javax.crypto.Mac.getInstance("HmacSHA256");
    mac.init(
        new javax.crypto.spec.SecretKeySpec(
            "01234567890123456789012345678901".getBytes(java.nio.charset.StandardCharsets.UTF_8),
            "HmacSHA256"));
    String signature =
        java.util.HexFormat.of()
            .formatHex(
                mac.doFinal(
                    (sent + "\nPOST\n" + path + "\n" + raw)
                        .getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    assertDoesNotThrow(() -> source.verify("payment", sent, signature, "POST", path, raw));
    assertThrows(
        Api.Error.class, () -> source.verify("payment", sent, signature, "POST", path, "{x:1}"));
    assertThrows(
        Api.Error.class, () -> source.verify("payment", sent, signature, "GET", path, raw));
    assertThrows(
        Api.Error.class, () -> source.verify("charger-a", sent, signature, "POST", path, raw));
    assertThrows(
        Api.Error.class,
        () -> source.verify("payment", "2026-01-01T00:00:00Z", signature, "POST", path, raw));
  }

  @Test
  void zeroAmountRequiresNoPaymentAndNegativeEnergyIsInvalid() {
    var data = snapshot("zero");
    data.put("energyWh", "0");
    String id = (String) service.finalizeSession("zero", data).body().get("invoiceId");
    assertEquals("NO_PAYMENT_REQUIRED", service.invoice(id).get("status"));
    assertEquals(
        "NO_PAYMENT_REQUIRED",
        service.newAttempt(id, "customer-1", "zero", "{}").body().get("code"));
    data = snapshot("negative");
    data.put("energyWh", "-1");
    final var invalid = data;
    assertThrows(Api.Error.class, () -> service.finalizeSession("negative", invalid));
  }
}
