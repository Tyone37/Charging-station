package vn.tramsac.billing;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.Test;

class ReconciliationTest extends P2TestSupport {
  @Test
  void refreshOnlyQueriesExistingAttemptAndDoesNotApplyProofUntilReconcile() throws Exception {
    String invoice = invoice("38500", "station-1"), attempt = attempt(invoice);
    var proof = proof(invoice, attempt, "SUCCEEDED");
    PROOFS.put(attempt, proof);
    var request = versions(invoice, attempt);
    var refreshed = reconciliation.refresh(manager, attempt, "refresh", request);
    assertEquals(200, refreshed.status());
    assertEquals(1, SOURCE_GETS.get());
    assertEquals(0, SOURCE_PUTS.get());
    assertEquals("UNPAID", billing.invoice(invoice).get("status"));
    assertEquals(1, billing.attempts(invoice).size());
    String evidenceId = (String) ((List<?>) refreshed.body().get("evidenceIds")).getFirst();
    var decision = versions(invoice, attempt);
    decision.put("evidenceId", evidenceId);
    decision.put("decision", "SUCCEEDED");
    var result = reconciliation.reconcile(manager, attempt, "reconcile", decision);
    assertEquals(200, result.status());
    assertEquals("PAID", result.body().get("invoiceStatus"));
    assertEquals(
        billing.canonical(result.body()),
        billing.canonical(
            reconciliation.reconcile(manager, attempt, "reconcile", decision).body()));
    assertEquals(
        billing.canonical(refreshed.body()),
        billing.canonical(reconciliation.refresh(manager, attempt, "refresh", request).body()));
    assertEquals(1, SOURCE_GETS.get());
    var changed = new LinkedHashMap<>(decision);
    changed.put("reason", "Nội dung khác");
    assertEquals(
        "KEY_REUSED",
        reconciliation.reconcile(manager, attempt, "reconcile", changed).body().get("code"));
    VERIFY_ALLOWED.set(false);
    assertEquals(
        403,
        assertThrows(
                Api.Error.class,
                () -> reconciliation.reconcile(manager, attempt, "reconcile", decision))
            .status);
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM payment_reconciliation WHERE attempt_id=?",
            Integer.class,
            attempt));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM audit_log WHERE action='PAYMENT_RECONCILE' AND resource_id=?",
            Integer.class,
            attempt));
  }

  @Test
  void missingOrUnknownProofCannotMarkPaidOrAllowAnotherAttempt() throws Exception {
    String invoice = invoice("10000", "station-1"), attempt = attempt(invoice);
    var missing = reconciliation.refresh(manager, attempt, "missing", versions(invoice, attempt));
    assertEquals(false, missing.body().get("found"));
    assertEquals("UNKNOWN", missing.body().get("outcome"));
    assertEquals(0, SOURCE_PUTS.get());
    var unknown = proof(invoice, attempt, "UNKNOWN");
    String evidenceId = receive(unknown);
    var decision = versions(invoice, attempt);
    decision.put("evidenceId", evidenceId);
    decision.put("decision", "SUCCEEDED");
    assertEquals(
        "EVIDENCE_REQUIRED",
        reconciliation.reconcile(manager, attempt, "unknown", decision).body().get("code"));
    assertEquals(409, billing.newAttempt(invoice, "customer-1", "new", "{}").status());
    assertEquals("UNPAID", billing.invoice(invoice).get("status"));
    unknown.put("eventId", UUID.randomUUID().toString());
    unknown.put("outcome", "FAILED");
    String failed = receive(unknown);
    decision = versions(invoice, attempt);
    decision.put("evidenceId", failed);
    decision.put("decision", "FAILED");
    assertEquals(200, reconciliation.reconcile(manager, attempt, "failed", decision).status());
    assertEquals(202, billing.newAttempt(invoice, "customer-1", "retry", "{}").status());
  }

  @Test
  void sourceSignatureAmountCurrencyInvoiceAndAttemptMustAllMatch() throws Exception {
    String invoice = invoice("10000", "station-1"), attempt = attempt(invoice);
    var proof = proof(invoice, attempt, "SUCCEEDED");
    PROOFS.put(attempt, proof);
    BAD_SIGNATURE.set(true);
    assertEquals(
        401,
        assertThrows(
                Api.Error.class,
                () ->
                    reconciliation.refresh(
                        manager, attempt, "bad-signature", versions(invoice, attempt)))
            .status);
    BAD_SIGNATURE.set(false);
    for (String field : List.of("amountVnd", "currency", "invoiceId")) {
      var wrong = new TreeMap<>(proof);
      wrong.put("eventId", UUID.randomUUID().toString());
      wrong.put(
          field,
          field.equals("amountVnd") ? "1" : field.equals("currency") ? "USD" : "foreign-invoice");
      var decision = versions(invoice, attempt);
      decision.put("evidenceId", receive(wrong));
      decision.put("decision", "SUCCEEDED");
      assertEquals(
          "EVIDENCE_REQUIRED",
          reconciliation
              .reconcile(manager, attempt, "wrong-" + field, decision)
              .body()
              .get("code"));
    }
    String otherInvoice = invoice("10000", "station-1"), otherAttempt = attempt(otherInvoice);
    var other = proof(otherInvoice, otherAttempt, "SUCCEEDED");
    var decision = versions(invoice, attempt);
    decision.put("evidenceId", receive(other));
    decision.put("decision", "SUCCEEDED");
    assertEquals(
        "EVIDENCE_REQUIRED",
        reconciliation.reconcile(manager, attempt, "wrong-attempt", decision).body().get("code"));
    assertEquals("UNPAID", billing.invoice(invoice).get("status"));
    assertEquals(
        0,
        db.queryForObject(
            "SELECT COUNT(*) FROM collections WHERE invoice_id=?", Integer.class, invoice));
  }

  @Test
  void terminalConflictNeverOverwritesAndChangedEventInvalidatesEarlierEvidence() throws Exception {
    String invoice = invoice("10000", "station-1"), attempt = attempt(invoice);
    var success = proof(invoice, attempt, "SUCCEEDED");
    String evidenceId = receive(success);
    billing.applyProof(success);
    var changed = new TreeMap<>(success);
    changed.put("outcome", "FAILED");
    String conflicting = receive(changed);
    assertNotEquals(evidenceId, conflicting);
    assertEquals(true, billing.invoice(invoice).get("needsReview"));
    var request = versions(invoice, attempt);
    request.put("evidenceId", evidenceId);
    request.put("decision", "SUCCEEDED");
    assertEquals(409, reconciliation.reconcile(manager, attempt, "conflict", request).status());
    assertEquals("PAID", billing.invoice(invoice).get("status"));
    assertEquals("SUCCEEDED", billing.attempts(invoice).getFirst().get("status"));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM collections WHERE invoice_id=?", Integer.class, invoice));
  }

  @Test
  void manualCallbackAndWorkerRaceCollectsOnceAndReplayDoesNotMoveTheRecordingDate()
      throws Exception {
    String invoice = invoice("38500", "station-1"), attempt = attempt(invoice);
    var proof = proof(invoice, attempt, "SUCCEEDED");
    PROOFS.put(attempt, proof);
    String evidenceId = receive(proof);
    var request = versions(invoice, attempt);
    request.put("evidenceId", evidenceId);
    request.put("decision", "SUCCEEDED");
    db.update("UPDATE payment_outbox SET next_at=? WHERE attempt_id<>?", Long.MAX_VALUE, attempt);
    var worker =
        new PaymentWorker(
            db,
            tx,
            billing,
            source,
            json,
            "http://127.0.0.1:" + server.getAddress().getPort(),
            "test-secret",
            10000,
            15000);
    try (var pool = Executors.newFixedThreadPool(3)) {
      var start = new CountDownLatch(1);
      var manual =
          pool.submit(
              () -> {
                start.await();
                return reconciliation.reconcile(manager, attempt, "race", request);
              });
      var callback =
          pool.submit(
              () -> {
                start.await();
                String raw = json.writeValueAsString(proof), sent = Instant.now().toString();
                return evidence.apply(
                    "payment",
                    sent,
                    sign(sent, "POST", "/internal/v1/payment-results", raw),
                    "POST",
                    "/internal/v1/payment-results",
                    raw);
              });
      var job =
          pool.submit(
              () -> {
                start.await();
                worker.tick();
                return true;
              });
      start.countDown();
      assertEquals(200, manual.get(20, TimeUnit.SECONDS).status());
      assertEquals(200, callback.get(20, TimeUnit.SECONDS).status());
      assertTrue(job.get(20, TimeUnit.SECONDS));
    }
    var recorded =
        db.queryForObject(
            "SELECT recorded_success_at FROM collections WHERE invoice_id=?",
            LocalDateTime.class,
            invoice);
    assertEquals(200, reconciliation.reconcile(manager, attempt, "race", request).status());
    assertEquals(
        recorded,
        db.queryForObject(
            "SELECT recorded_success_at FROM collections WHERE invoice_id=?",
            LocalDateTime.class,
            invoice));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM collections WHERE invoice_id=?", Integer.class, invoice));
    assertEquals(
        true,
        db.queryForObject(
            "SELECT done FROM payment_outbox WHERE attempt_id=?", Boolean.class, attempt));
  }

  @Test
  void reusedPaymentReferenceAcrossConcurrentInvoicesIsAConflictNotADuplicateCollection()
      throws Exception {
    String invoice1 = invoice("10000", "station-1"),
        invoice2 = invoice("10000", "station-1"),
        attempt1 = attempt(invoice1),
        attempt2 = attempt(invoice2);
    var proof1 = proof(invoice1, attempt1, "SUCCEEDED");
    var proof2 = proof(invoice2, attempt2, "SUCCEEDED");
    proof2.put("paymentRef", proof1.get("paymentRef"));
    try (var pool = Executors.newFixedThreadPool(2)) {
      var jobs =
          pool.invokeAll(
              List.<Callable<Api.Result>>of(
                  () -> billing.applyProof(proof1), () -> billing.applyProof(proof2)));
      var statuses = List.of(jobs.get(0).get().status(), jobs.get(1).get().status());
      assertTrue(statuses.contains(200));
      assertTrue(statuses.contains(409));
    }
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM collections WHERE payment_ref=?",
            Integer.class,
            proof1.get("paymentRef")));
  }

  @Test
  void staleVersionsAndRevokedGrantsCannotApplyEvidence() throws Exception {
    String invoice = invoice("10000", "station-1"), attempt = attempt(invoice);
    var proof = proof(invoice, attempt, "SUCCEEDED");
    var request = versions(invoice, attempt);
    request.put("evidenceId", receive(proof));
    request.put("decision", "SUCCEEDED");
    db.update("UPDATE payment_attempts SET version=version+1 WHERE attempt_id=?", attempt);
    assertEquals(
        "VERSION_CONFLICT",
        reconciliation.reconcile(manager, attempt, "stale", request).body().get("code"));
    VERIFY_ALLOWED.set(false);
    assertEquals(
        403,
        assertThrows(
                Api.Error.class,
                () -> reconciliation.reconcile(manager, attempt, "revoked", request))
            .status);
    assertEquals("UNPAID", billing.invoice(invoice).get("status"));
  }

  @Test
  void auditOnlyReturnsMetadataAndAdvancesStableCursor() throws Exception {
    String invoice = invoice("10000", "station-1"), attempt = attempt(invoice);
    PROOFS.put(attempt, proof(invoice, attempt, "SUCCEEDED"));
    var refreshed =
        reconciliation.refresh(manager, attempt, "audit-refresh", versions(invoice, attempt));
    var request = versions(invoice, attempt);
    request.put("evidenceId", ((List<?>) refreshed.body().get("evidenceIds")).getFirst());
    request.put("decision", "SUCCEEDED");
    request.put("reason", "free text secret must never be returned");
    reconciliation.reconcile(manager, attempt, "audit-reconcile", request);
    String path =
        "/internal/v1/audit?from=2020-01-01T00:00:00Z&to=2030-01-01T00:00:00Z&resourceId="
            + attempt
            + "&limit=1";
    mvc.perform(
            get(path)
                .header("X-Internal-Key", "test-secret")
                .header("X-Service-Name", "gateway")
                .header("X-Account-Id", "admin")
                .header("X-Role", "ADMIN"))
        .andExpect(status().isForbidden());
    var result =
        mvc.perform(
                get(path)
                    .header("X-Internal-Key", "test-secret")
                    .header("X-Service-Name", "gateway")
                    .header("X-Account-Id", "admin")
                    .header("X-Role", "ADMIN")
                    .header("X-Audit-Read", "true"))
            .andExpect(status().isOk())
            .andReturn();
    var body = json.readTree(result.getResponse().getContentAsString());
    assertNotNull(body.get("nextCursor").textValue());
    var fields = new HashSet<String>();
    body.get("items").get(0).fieldNames().forEachRemaining(fields::add);
    assertEquals(
        Set.of(
            "auditId",
            "source",
            "occurredAt",
            "actorId",
            "action",
            "resourceType",
            "resourceId",
            "stationId",
            "resultCode",
            "correlationId"),
        fields);
    assertFalse(result.getResponse().getContentAsString().contains("free text secret"));
    mvc.perform(
            get(path + "&cursor=" + body.get("nextCursor").textValue())
                .header("X-Internal-Key", "test-secret")
                .header("X-Service-Name", "gateway")
                .header("X-Account-Id", "admin")
                .header("X-Role", "ADMIN")
                .header("X-Audit-Read", "true"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.items.length()").value(1));
  }

  @Test
  void simultaneousFirstSignedDeliveriesCommitOneEvidenceAndOneCollection() throws Exception {
    String invoice = invoice("10000", "station-1"), attempt = attempt(invoice);
    var proof = proof(invoice, attempt, "SUCCEEDED");
    String raw = json.writeValueAsString(proof),
        sent = Instant.now().toString(),
        signature = sign(sent, "POST", "/internal/v1/payment-results", raw);
    try (var pool = Executors.newFixedThreadPool(6)) {
      var start = new CountDownLatch(1);
      var jobs = new ArrayList<Future<Api.Result>>();
      for (int n = 0; n < 6; n++)
        jobs.add(
            pool.submit(
                () -> {
                  start.await();
                  return evidence.apply(
                      "payment", sent, signature, "POST", "/internal/v1/payment-results", raw);
                }));
      start.countDown();
      for (var job : jobs) assertEquals(200, job.get(20, TimeUnit.SECONDS).status());
    }
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM payment_evidence WHERE attempt_id=?", Integer.class, attempt));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM collections WHERE invoice_id=?", Integer.class, invoice));
  }

  @Test
  void lateWorkerResponseCannotReopenReconciledAttemptOrOverwriteAnotherLease() throws Exception {
    for (boolean reconcile : List.of(true, false)) {
      String invoice = invoice("10000", "station-1"), attempt = attempt(invoice);
      var proof = proof(invoice, attempt, "SUCCEEDED");
      String proofId = receive(proof);
      db.update("UPDATE payment_outbox SET next_at=? WHERE attempt_id<>?", Long.MAX_VALUE, attempt);
      db.update("UPDATE payment_outbox SET kind='QUERY' WHERE attempt_id=?", attempt);
      var entered = new CountDownLatch(1);
      var release = new CountDownLatch(1);
      var delayed =
          com.sun.net.httpserver.HttpServer.create(
              new java.net.InetSocketAddress("127.0.0.1", 0), 0);
      delayed.createContext(
          "/internal/v1/simulated-charges/",
          exchange -> {
            try {
              entered.countDown();
              release.await(10, TimeUnit.SECONDS);
              exchange.sendResponseHeaders(404, -1);
            } catch (InterruptedException e) {
              Thread.currentThread().interrupt();
            } finally {
              exchange.close();
            }
          });
      delayed.start();
      try (var pool = Executors.newSingleThreadExecutor()) {
        var worker =
            new PaymentWorker(
                db,
                tx,
                billing,
                source,
                json,
                "http://127.0.0.1:" + delayed.getAddress().getPort(),
                "test-secret",
                10000,
                15000);
        var job = pool.submit(() -> worker.tick());
        assertTrue(entered.await(10, TimeUnit.SECONDS));
        if (reconcile) {
          var request = versions(invoice, attempt);
          request.put("evidenceId", proofId);
          request.put("decision", "SUCCEEDED");
          assertEquals(
              200, reconciliation.reconcile(manager, attempt, "late-worker", request).status());
        } else
          db.update(
              "UPDATE payment_outbox SET lease_token='replacement-owner',next_at=? WHERE"
                  + " attempt_id=?",
              Long.MAX_VALUE,
              attempt);
        var before =
            db.queryForMap(
                "SELECT kind,done,failures,lease_token,next_at FROM payment_outbox WHERE"
                    + " attempt_id=?",
                attempt);
        release.countDown();
        job.get(10, TimeUnit.SECONDS);
        assertEquals(
            before,
            db.queryForMap(
                "SELECT kind,done,failures,lease_token,next_at FROM payment_outbox WHERE"
                    + " attempt_id=?",
                attempt));
        assertEquals(
            reconcile ? "SUCCEEDED" : "PENDING",
            billing.attempts(invoice).getFirst().get("status"));
      } finally {
        release.countDown();
        delayed.stop(0);
      }
    }
  }

  @Test
  void ownerAuditPreservesCorrelationAndReceiptsDoNotAddAnotherMutationEvent() {
    String invoice = invoice("10000", "station-1");
    assertEquals(
        "p2-test",
        db.queryForObject(
            "SELECT correlation_id FROM audit_log WHERE action='INVOICE_CREATED' AND resource_id=?",
            String.class,
            invoice));
    var first =
        billing.newAttempt(invoice, "customer-1", "audit-key", "{}", "correlation-across-services");
    var replay = billing.newAttempt(invoice, "customer-1", "audit-key", "{}", "another-request");
    assertEquals(first.body(), replay.body());
    String attempt = (String) first.body().get("attemptId");
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM audit_log WHERE action='PAYMENT_ATTEMPT_CREATED' AND"
                + " resource_id=?",
            Integer.class,
            attempt));
    assertEquals(
        "correlation-across-services",
        db.queryForObject(
            "SELECT correlation_id FROM audit_log WHERE action='PAYMENT_ATTEMPT_CREATED' AND"
                + " resource_id=?",
            String.class,
            attempt));
  }

  @Test
  void conflictingSourceEventAcrossConcurrentInvoicesKeepsBothProofsAndReturnsConflict()
      throws Exception {
    String invoice1 = invoice("10000", "station-1"),
        invoice2 = invoice("10000", "station-2"),
        attempt1 = attempt(invoice1),
        attempt2 = attempt(invoice2);
    var proof1 = proof(invoice1, attempt1, "SUCCEEDED");
    var proof2 = proof(invoice2, attempt2, "SUCCEEDED");
    proof2.put("eventId", proof1.get("eventId"));
    var start = new CountDownLatch(1);
    try (var pool = Executors.newFixedThreadPool(2)) {
      var jobs = new ArrayList<Future<Api.Result>>();
      for (var proof : List.of(proof1, proof2))
        jobs.add(
            pool.submit(
                () -> {
                  String raw = json.writeValueAsString(proof), sent = Instant.now().toString();
                  String signature = sign(sent, "POST", "/internal/v1/payment-results", raw);
                  start.await();
                  return evidence.apply(
                      "payment", sent, signature, "POST", "/internal/v1/payment-results", raw);
                }));
      start.countDown();
      var results =
          List.of(jobs.get(0).get(20, TimeUnit.SECONDS), jobs.get(1).get(20, TimeUnit.SECONDS));
      assertEquals(
          Set.of(200, 409), new HashSet<>(results.stream().map(Api.Result::status).toList()));
    }
    assertEquals(
        2,
        db.queryForObject(
            "SELECT COUNT(*) FROM payment_evidence WHERE source_event_id=?",
            Integer.class,
            proof1.get("eventId")));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM payment_evidence WHERE source_event_id=? AND"
                + " verification_status='CONFLICT'",
            Integer.class,
            proof1.get("eventId")));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM collections WHERE invoice_id IN (?,?)",
            Integer.class,
            invoice1,
            invoice2));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM invoices WHERE invoice_id IN (?,?) AND needs_review=TRUE",
            Integer.class,
            invoice1,
            invoice2));
  }

  @Test
  void versionsMustBePositiveJsonSafeIntegersAndDependencyErrorsUseTheSharedContract() {
    String invoice = invoice("10000", "station-1"), attempt = attempt(invoice);
    for (Object value : List.of("1", 1.0, 0, -1, 9007199254740992L)) {
      var body = versions(invoice, attempt);
      body.put("expectedInvoiceVersion", value);
      assertEquals(
          400,
          assertThrows(
                  Api.Error.class,
                  () -> reconciliation.refresh(manager, attempt, "invalid-version-" + value, body))
              .status);
    }
    AUTH_STATUS.set(503);
    assertEquals(
        "DEPENDENCY_UNAVAILABLE",
        assertThrows(
                Api.Error.class,
                () ->
                    reconciliation.refresh(
                        manager, attempt, "dependency", versions(invoice, attempt)))
            .code);
  }
}
