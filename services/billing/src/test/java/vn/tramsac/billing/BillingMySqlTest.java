package vn.tramsac.billing;

import static org.junit.jupiter.api.Assertions.*;

import java.time.*;
import java.util.*;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/**
 * Run CollectionsTest and ReconciliationTest with BILLING_MYSQL_TEST=1 too: the same race cases use
 * InnoDB.
 */
@EnabledIfEnvironmentVariable(named = "BILLING_MYSQL_TEST", matches = "1")
class BillingMySqlTest extends P2TestSupport {
  @Test
  void actualMySqlUsesInnoDbAndMigrationRestartPreservesSnapshotsAndReceipt() {
    assertEquals(
        "MySQL",
        db.execute(
            (org.springframework.jdbc.core.ConnectionCallback<String>)
                c -> c.getMetaData().getDatabaseProductName()));
    assertEquals(
        "InnoDB",
        db.queryForObject(
            "SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND"
                + " TABLE_NAME='collections'",
            String.class));
    String invoice = invoice("38500", "mysql-" + scope), attempt = attempt(invoice);
    var before = billing.invoice(invoice);
    var attempts = billing.attempts(invoice);
    Long steps =
        db.queryForObject(
            "SELECT COUNT(*) FROM schema_migration_step WHERE version='002-p2'", Long.class);
    migrations.migrate();
    migrations.migrate();
    assertEquals(before, billing.invoice(invoice));
    assertEquals(attempts, billing.attempts(invoice));
    assertEquals(
        steps,
        db.queryForObject(
            "SELECT COUNT(*) FROM schema_migration_step WHERE version='002-p2'", Long.class));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM schema_migration WHERE version='002-p2'", Integer.class));
  }

  @Test
  void crashAfterDdlBeforeStepLedgerRecoversWithoutDuplicateAlterOrFalseDate() {
    String invoice = paid("10000", "mysql-legacy-" + scope, Instant.parse("2026-12-04T00:00:00Z"));
    db.update(
        "UPDATE collections SET recorded_success_at=NULL,recording_basis='LEGACY_UNKNOWN' WHERE"
            + " invoice_id=?",
        invoice);
    db.update("UPDATE payment_attempts SET verified_at=NULL WHERE invoice_id=?", invoice);
    // Remove only migration completion/step receipts: expanded columns remain, matching an
    // implicit-commit crash.
    db.update("DELETE FROM schema_migration WHERE version='002-p2'");
    db.update(
        "DELETE FROM schema_migration_step WHERE version='002-p2' AND step_id IN"
            + " ('invoice-version','collection-index','trusted-success-backfill-v1')");
    migrations.migrate();
    migrations.migrate();
    assertNull(
        db.queryForObject(
            "SELECT recorded_success_at FROM collections WHERE invoice_id=?",
            LocalDateTime.class,
            invoice));
    assertEquals(
        1,
        db.queryForObject(
            "SELECT COUNT(*) FROM schema_migration WHERE version='002-p2'", Integer.class));
    assertEquals("10000", billing.invoice(invoice).get("totalVnd"));
  }

  @Test
  void checksumMismatchFailsStartupInsteadOfSilentlySkippingChangedMigration() {
    String checksum =
        db.queryForObject(
            "SELECT checksum FROM schema_migration WHERE version='002-p2'", String.class);
    db.update("UPDATE schema_migration SET checksum=? WHERE version='002-p2'", "0".repeat(64));
    try {
      assertThrows(IllegalStateException.class, () -> migrations.migrate());
    } finally {
      db.update("UPDATE schema_migration SET checksum=? WHERE version='002-p2'", checksum);
    }
  }
}
