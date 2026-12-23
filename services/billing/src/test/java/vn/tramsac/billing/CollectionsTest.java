package vn.tramsac.billing;

import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;

class CollectionsTest extends P2TestSupport {
  @Test
  void invoiceSearchFiltersBeforePagingAndRespectsStationAndLocalDay() {
    String station = "filter-" + scope;
    String id = invoice("11000", station);
    attempt(id);
    invoice("12000", station);
    attempt(invoice("10000", station + "-other"));
    db.update(
        "UPDATE invoices SET created_at=? WHERE invoice_id=?", "2026-12-03T17:00:00.001Z", id);
    var filters =
        Map.of(
            "invoiceStatus",
            "UNPAID",
            "attemptStatus",
            "PENDING",
            "from",
            "2026-12-04",
            "to",
            "2026-12-04");
    var results = (List<?>) collections.invoices(List.of(station), filters).get("items");
    assertEquals(1, results.size());
    assertEquals(id, ((Map<?, ?>) results.getFirst()).get("invoiceId"));
    assertEquals(
        List.of(),
        collections.invoices(List.of(station), Map.of("invoiceStatus", "PAID")).get("items"));
    assertThrows(
        Api.Error.class,
        () -> collections.invoices(List.of(station), Map.of("attemptStatus", "BAD")));
  }

  @Test
  void sc05SumsUniqueCollectionsAndExcludesUnpaidPendingAndZero() {
    String station = "sc05-" + scope;
    String invoice = paid("38500", station, Instant.parse("2026-12-03T17:01:00Z"));
    paid("10000", station, Instant.parse("2026-12-04T10:00:00Z"));
    invoice("500000", station);
    String pending = invoice("500000", station);
    attempt(pending);
    invoice("0", station);
    var summary = collections.summary(List.of(station), "2026-12-04", "2026-12-04");
    assertEquals("48500", summary.get("totalVnd"));
    assertEquals(2L, summary.get("collectionCount"));
    assertEquals(true, summary.get("complete"));
    assertEquals("2026-12-03T17:00:00Z", summary.get("fromUtc"));
    assertEquals("2026-12-04T17:00:00Z", summary.get("toExclusiveUtc"));
    assertEquals("38500", billing.invoice(invoice).get("totalVnd"));
  }

  @Test
  void vietnamHalfOpenBoundariesAndStationIsolation() {
    String station = "boundary-" + scope;
    paid("1", station, Instant.parse("2026-12-03T16:59:59.999999Z"));
    paid("2", station, Instant.parse("2026-12-03T17:00:00Z"));
    paid("3", station, Instant.parse("2026-12-04T16:59:59.999999Z"));
    paid("4", station, Instant.parse("2026-12-04T17:00:00Z"));
    paid("999", station + "-foreign", Instant.parse("2026-12-04T00:00:00Z"));
    assertEquals(
        "5", collections.summary(List.of(station), "2026-12-04", "2026-12-04").get("totalVnd"));
    assertEquals("0", collections.summary(List.of(), "2026-12-04", "2026-12-04").get("totalVnd"));
    assertThrows(
        Api.Error.class, () -> collections.summary(List.of(station), "2026-12-05", "2026-12-04"));
  }

  @Test
  void successUsesLocalRecordingTimeAndReplayCannotMoveIt() {
    String invoice = invoice("10000", "recorded-" + scope), attempt = attempt(invoice);
    var proof = proof(invoice, attempt, "SUCCEEDED");
    Instant before = Instant.now().minusSeconds(1);
    billing.applyProof(proof);
    Instant after = Instant.now().plusSeconds(1);
    var recorded =
        db.queryForObject(
                "SELECT recorded_success_at FROM collections WHERE invoice_id=?",
                LocalDateTime.class,
                invoice)
            .toInstant(ZoneOffset.UTC);
    assertFalse(recorded.isBefore(before));
    assertFalse(recorded.isAfter(after));
    assertNotEquals(proof.get("occurredAt"), recorded.toString());
    billing.applyProof(proof);
    proof.put("eventId", "duplicate-" + UUID.randomUUID());
    billing.applyProof(proof);
    assertEquals(
        recorded,
        db.queryForObject(
                "SELECT recorded_success_at FROM collections WHERE invoice_id=?",
                LocalDateTime.class,
                invoice)
            .toInstant(ZoneOffset.UTC));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM collections WHERE invoice_id=?", Integer.class, invoice));
  }

  @Test
  void legacyOnlyBackfillsMatchingVerifiedSuccessAndReportsUnknownInEveryPeriod() {
    String station = "legacy-" + scope,
        known = paid("100", station, Instant.parse("2026-12-04T00:00:00Z")),
        unknown = paid("200", station, Instant.parse("2026-12-04T00:00:00Z"));
    db.update(
        "UPDATE collections SET recorded_success_at=NULL,recording_basis='LEGACY_UNKNOWN' WHERE"
            + " invoice_id IN (?,?)",
        known,
        unknown);
    db.update(
        "UPDATE payment_attempts SET verified_at='2026-12-03T17:02:00Z' WHERE invoice_id=?", known);
    db.update("UPDATE payment_attempts SET verified_at=NULL WHERE invoice_id=?", unknown);
    migrations.backfill(db);
    migrations.backfill(db);
    var result = collections.summary(List.of(station), "2026-12-04", "2026-12-04");
    assertEquals("100", result.get("totalVnd"));
    assertEquals(false, result.get("complete"));
    assertEquals(1L, result.get("legacyUnknownCount"));
    assertEquals(
        false, collections.summary(List.of(station), "2030-01-01", "2030-01-01").get("complete"));
    assertEquals(
        "LEGACY_VERIFIED",
        db.queryForObject(
            "SELECT recording_basis FROM collections WHERE invoice_id=?", String.class, known));
    assertNull(
        db.queryForObject(
            "SELECT recorded_success_at FROM collections WHERE invoice_id=?",
            LocalDateTime.class,
            unknown));
  }

  @Test
  void authorizationIsCurrentFailsClosedAndNeverGivesAdminAnImplicitGrant() throws Exception {
    var path = "/api/v1/operator/collections/summary?from=2026-12-04&to=2026-12-04";
    mvc.perform(
            get(path)
                .header("X-Internal-Key", "test-secret")
                .header("X-Account-Id", "admin")
                .header("X-Role", "ADMIN"))
        .andExpect(status().isForbidden());
    mvc.perform(
            get(path + "&stationId=foreign")
                .header("X-Internal-Key", "test-secret")
                .header("X-Account-Id", "manager-1")
                .header("X-Role", "MANAGER"))
        .andExpect(status().isNotFound());
    AUTH_STATUS.set(503);
    mvc.perform(
            get(path)
                .header("X-Internal-Key", "test-secret")
                .header("X-Account-Id", "manager-1")
                .header("X-Role", "MANAGER"))
        .andExpect(status().isServiceUnavailable());
    AUTH_STATUS.set(200);
    EMPTY_SCOPE.set(true);
    mvc.perform(
            get(path)
                .header("X-Internal-Key", "test-secret")
                .header("X-Account-Id", "manager-1")
                .header("X-Role", "MANAGER"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.totalVnd").value("0"));
  }
}
