package vn.tramsac.billing;

import static org.junit.jupiter.api.Assertions.*;

import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;

/** Populates the actual P1 schema before expansion, in an explicitly separate upgrade database. */
@EnabledIfEnvironmentVariable(named = "BILLING_MYSQL_TEST", matches = "1")
class BillingUpgradeMySqlTest {
  @Test
  void populatedP1UpgradeOnlyDatesReliablyVerifiedCollectionsAndKeepsOriginalIdsAndReceipts() {
    String url =
        P2TestSupport.env(
            "BILLING_UPGRADE_JDBC_URL",
            "jdbc:mysql://127.0.0.1:3308/billing_upgrade?useSSL=false&allowPublicKeyRetrieval=true&connectionTimeZone=UTC");
    var source =
        new DriverManagerDataSource(
            url,
            P2TestSupport.env("BILLING_TEST_DB_USER", "billing_app"),
            P2TestSupport.env("BILLING_TEST_DB_PASSWORD", "local_billing_only"));
    var db = new JdbcTemplate(source);
    assertEquals(
        "billing_upgrade",
        db.queryForObject("SELECT DATABASE()", String.class),
        "Upgrade tests must use their dedicated database");
    new ResourceDatabasePopulator(new ClassPathResource("schema.sql")).execute(source);
    String base = UUID.randomUUID().toString(),
        known = base + "-k",
        unknown = base + "-u",
        bad = base + "-b";
    for (String id : List.of(known, unknown, bad)) {
      db.update(
          "INSERT INTO"
              + " invoices(invoice_id,session_id,booking_id,station_id,customer_id,snapshot_json,snapshot_hash,total_vnd,status,created_at)"
              + " VALUES(?,?,?,?,?,?,?,?,?,?)",
          id,
          "session-" + id,
          "booking-" + id,
          "upgrade-station",
          "customer",
          "{\"historicalLabel\":\"Original P1\"}",
          "snapshot-hash",
          "38500",
          "PAID",
          "2026-12-03T16:00:00Z");
      db.update(
          "INSERT INTO"
              + " payment_attempts(attempt_id,invoice_id,status,payment_ref,created_at,verified_at)"
              + " VALUES(?,?,?,?,?,?)",
          "attempt-" + id,
          id,
          "SUCCEEDED",
          "ref-" + id,
          "2026-12-03T16:01:00Z",
          id.equals(unknown) ? null : "2026-12-03T17:01:00Z");
      db.update(
          "INSERT INTO collections(invoice_id,attempt_id,payment_ref,amount_vnd,collected_at)"
              + " VALUES(?,?,?,?,?)",
          id,
          "attempt-" + id,
          "ref-" + id,
          id.equals(bad) ? "1" : "38500",
          "2026-12-03T16:59:00Z");
    }
    db.update(
        "INSERT INTO idempotency_receipts(receipt_key,fingerprint,attempt_id) VALUES(?,?,?)",
        base,
        "original-fingerprint",
        "attempt-" + known);
    var before =
        db.queryForMap(
            "SELECT session_id,booking_id,snapshot_json,snapshot_hash,total_vnd,status FROM"
                + " invoices WHERE invoice_id=?",
            known);
    // On repeat executions, replay only the backfill while preserving every existing schema step.
    boolean expanded =
        db.queryForObject(
                "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND"
                    + " TABLE_NAME='schema_migration'",
                Integer.class)
            > 0;
    if (expanded) {
      db.update("DELETE FROM schema_migration WHERE version='002-p2'");
      db.update(
          "DELETE FROM schema_migration_step WHERE version='002-p2' AND"
              + " step_id='trusted-success-backfill-v1'");
    }
    var migrations = new BillingMigrations(db);
    migrations.migrate();
    migrations.migrate();
    assertEquals(
        LocalDateTime.parse("2026-12-03T17:01:00"),
        db.queryForObject(
            "SELECT recorded_success_at FROM collections WHERE invoice_id=?",
            LocalDateTime.class,
            known));
    assertEquals(
        "LEGACY_VERIFIED",
        db.queryForObject(
            "SELECT recording_basis FROM collections WHERE invoice_id=?", String.class, known));
    for (String id : List.of(unknown, bad)) {
      assertNull(
          db.queryForObject(
              "SELECT recorded_success_at FROM collections WHERE invoice_id=?",
              LocalDateTime.class,
              id));
      assertEquals(
          "LEGACY_UNKNOWN",
          db.queryForObject(
              "SELECT recording_basis FROM collections WHERE invoice_id=?", String.class, id));
    }
    assertEquals(
        before,
        db.queryForMap(
            "SELECT session_id,booking_id,snapshot_json,snapshot_hash,total_vnd,status FROM"
                + " invoices WHERE invoice_id=?",
            known));
    assertEquals(
        "original-fingerprint",
        db.queryForObject(
            "SELECT fingerprint FROM idempotency_receipts WHERE receipt_key=?",
            String.class,
            base));
    assertEquals(
        3,
        db.queryForObject(
            "SELECT COUNT(*) FROM collections WHERE invoice_id IN (?,?,?)",
            Integer.class,
            known,
            unknown,
            bad));
  }
}
