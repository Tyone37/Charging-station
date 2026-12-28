package vn.tramsac.billing;

import jakarta.annotation.PostConstruct;
import java.nio.charset.StandardCharsets;
import java.sql.*;
import java.time.*;
import java.util.*;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.*;
import org.springframework.jdbc.datasource.SingleConnectionDataSource;
import org.springframework.stereotype.Component;

/** MySQL DDL commits implicitly. Each checked, resumable step gets its own durable ledger entry. */
@Component("billingMigrations")
@DependsOnDatabaseInitialization
class BillingMigrations {
  private final JdbcTemplate db;

  BillingMigrations(JdbcTemplate db) {
    this.db = db;
  }

  @PostConstruct
  void migrate() {
    db.execute(
        (ConnectionCallback<Void>)
            connection -> {
              boolean mysql = connection.getMetaData().getDatabaseProductName().equals("MySQL");
              var jdbc = new JdbcTemplate(new SingleConnectionDataSource(connection, true));
              if (mysql
                  && !Integer.valueOf(1)
                      .equals(
                          jdbc.queryForObject(
                              "SELECT GET_LOCK('billing-p2-migration',30)", Integer.class)))
                throw new IllegalStateException("Billing migration lock unavailable");
              try {
                jdbc.execute(
                    "CREATE TABLE IF NOT EXISTS schema_migration(version VARCHAR(64) PRIMARY"
                        + " KEY,checksum VARCHAR(64) NOT NULL,applied_at DATETIME(6) NOT NULL)");
                jdbc.execute(
                    "CREATE TABLE IF NOT EXISTS schema_migration_step(version VARCHAR(64) NOT"
                        + " NULL,step_id VARCHAR(64) NOT NULL,checksum VARCHAR(64) NOT"
                        + " NULL,applied_at DATETIME(6) NOT NULL,PRIMARY KEY(version,step_id))");
                migrateResource(connection, jdbc, "002-p2");
                migrateResource(connection, jdbc, "003-payment-event-guard");
              } finally {
                if (mysql)
                  jdbc.queryForObject("SELECT RELEASE_LOCK('billing-p2-migration')", Integer.class);
              }
              return null;
            });
  }

  private void migrateResource(Connection connection, JdbcTemplate jdbc, String version)
      throws SQLException {
    String raw;
    try (var in = new ClassPathResource("migrations/" + version + ".sql").getInputStream()) {
      raw = new String(in.readAllBytes(), StandardCharsets.UTF_8).replace("\r\n", "\n");
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
    String checksum = BillingService.hash(raw);
    var applied =
        jdbc.queryForList(
            "SELECT checksum FROM schema_migration WHERE version=?", String.class, version);
    if (!applied.isEmpty()) {
      if (!checksum.equals(applied.getFirst()))
        throw new IllegalStateException("Billing migration checksum mismatch");
      return;
    }
    for (String block : raw.split("-- step: ")) {
      if (block.isBlank()) continue;
      int newline = block.indexOf('\n');
      String id = block.substring(0, newline).trim(), sql = block.substring(newline + 1).trim();
      String stepHash = BillingService.hash(block);
      var done =
          jdbc.queryForList(
              "SELECT checksum FROM schema_migration_step WHERE version=? AND" + " step_id=?",
              String.class,
              version,
              id);
      if (!done.isEmpty()) {
        if (!stepHash.equals(done.getFirst()))
          throw new IllegalStateException("Billing migration step checksum mismatch");
        continue;
      }
      if (id.equals("trusted-success-backfill-v1")) backfill(jdbc);
      else if (!alreadyExpanded(connection, sql)) jdbc.execute(sql);
      jdbc.update(
          "INSERT INTO schema_migration_step(version,step_id,checksum,applied_at)"
              + " VALUES(?,?,?,?)",
          version,
          id,
          stepHash,
          LocalDateTime.now(ZoneOffset.UTC));
    }
    jdbc.update(
        "INSERT INTO schema_migration(version,checksum,applied_at)" + " VALUES(?,?,?)",
        version,
        checksum,
        LocalDateTime.now(ZoneOffset.UTC));
  }

  private boolean alreadyExpanded(Connection connection, String sql) throws SQLException {
    if (sql.startsWith("ALTER TABLE")) {
      String[] tokens = sql.split("\\s+");
      // JDBC metadata casing differs between H2 and MySQL.
      try (var columns =
          connection.getMetaData().getColumns(connection.getCatalog(), null, null, null)) {
        while (columns.next())
          if (tokens[2].equalsIgnoreCase(columns.getString("TABLE_NAME"))
              && tokens[5].equalsIgnoreCase(columns.getString("COLUMN_NAME"))) return true;
      }
    }
    if (sql.startsWith("CREATE INDEX")) {
      String table = sql.substring(sql.indexOf(" ON ") + 4).split("\\(")[0];
      for (String name : List.of(table, table.toUpperCase(Locale.ROOT))) {
        try (var indexes =
            connection
                .getMetaData()
                .getIndexInfo(connection.getCatalog(), null, name, false, false)) {
          while (indexes.next())
            if ("idx_collection_recorded".equalsIgnoreCase(indexes.getString("INDEX_NAME")))
              return true;
        }
      }
    }
    return false;
  }

  void backfill(JdbcTemplate jdbc) {
    jdbc.query(
        "SELECT"
            + " c.invoice_id,c.attempt_id,c.payment_ref,c.amount_vnd,a.status,a.verified_at,a.invoice_id"
            + " AS attempt_invoice,a.payment_ref AS attempt_ref,i.total_vnd FROM collections c LEFT"
            + " JOIN payment_attempts a ON a.attempt_id=c.attempt_id LEFT JOIN invoices i ON"
            + " i.invoice_id=c.invoice_id WHERE c.recorded_success_at IS NULL",
        rs -> {
          if (!"SUCCEEDED".equals(rs.getString("status"))
              || !rs.getString("invoice_id").equals(rs.getString("attempt_invoice"))
              || !rs.getString("payment_ref").equals(rs.getString("attempt_ref"))
              || !rs.getString("amount_vnd").equals(rs.getString("total_vnd"))
              || "0".equals(rs.getString("amount_vnd"))) return;
          try {
            Instant verified = Instant.parse(rs.getString("verified_at"));
            jdbc.update(
                "UPDATE collections SET recorded_success_at=?,recording_basis='LEGACY_VERIFIED'"
                    + " WHERE invoice_id=? AND recorded_success_at IS NULL",
                LocalDateTime.ofInstant(verified, ZoneOffset.UTC),
                rs.getString("invoice_id"));
          } catch (DateTimeException | NullPointerException ignored) {
            /* Unknown history stays unknown. */
          }
        });
  }
}
