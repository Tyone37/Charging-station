import test from "node:test";
import assert from "node:assert/strict";
import mysql from "mysql2/promise";
import { migrate } from "../src/migrations.js";
import { createStore } from "../src/store.js";
import { hashPassword, hashToken } from "../src/security.js";

test(
  "MySQL P1 upgrade survives partial auto-committed DDL and rejects changed checksums",
  { skip: !process.env.IDENTITY_UPGRADE_DB },
  async () => {
    // This test resets only an explicitly named, disposable upgrade schema.
    const database = process.env.IDENTITY_UPGRADE_DB;
    assert.match(database, /^identity_[a-z0-9_]*upgrade$/);
    const pool = mysql.createPool({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database,
      timezone: "Z",
      allowPublicKeyRetrieval:
        process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true",
    });
    let store;
    try {
      for (const table of [
        "auth_sessions",
        "login_guards",
        "admin_request_receipt",
        "admin_request_guard",
        "audit_log",
        "accounts",
        "schema_migration_step",
        "schema_migration",
      ])
        await pool.query(`DROP TABLE IF EXISTS ${table}`);
      await pool.query(
        "CREATE TABLE accounts(account_id VARCHAR(80) PRIMARY KEY,identifier VARCHAR(120) NOT NULL UNIQUE,password_hash VARCHAR(255) NOT NULL,role VARCHAR(20) NOT NULL,active BOOLEAN NOT NULL DEFAULT TRUE) ENGINE=InnoDB",
      );
      await pool.query(
        "CREATE TABLE auth_sessions(token_hash CHAR(64) PRIMARY KEY,account_id VARCHAR(80) NOT NULL,csrf_token VARCHAR(80) NOT NULL,expires_at DATETIME(3) NOT NULL,revoked_at DATETIME(3) NULL,created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),FOREIGN KEY(account_id) REFERENCES accounts(account_id)) ENGINE=InnoDB",
      );
      const passwordHash = await hashPassword("p1-saved-password"),
        tokenHash = hashToken("legacy-token");
      await pool.execute(
        "INSERT INTO accounts(account_id,identifier,password_hash,role) VALUES('p1-customer','p1-customer',?,'CUSTOMER')",
        [passwordHash],
      );
      await pool.execute(
        "INSERT INTO auth_sessions(token_hash,account_id,csrf_token,expires_at) VALUES(?,'p1-customer','legacy-csrf',DATE_ADD(UTC_TIMESTAMP(3),INTERVAL 1 DAY))",
        [tokenHash],
      );
      // Simulate a crash between implicit DDL commit and recording its step.
      await pool.query(
        "ALTER TABLE accounts ADD COLUMN version BIGINT NOT NULL DEFAULT 1",
      );
      // A mismatched existing column must fail instead of being silently blessed.
      await pool.query(
        "ALTER TABLE accounts ADD COLUMN station_create VARCHAR(1) NOT NULL DEFAULT 'x'",
      );
      await assert.rejects(migrate(pool), /does not match expected schema/);
      const [[partial]] = await pool.query(
        "SELECT COUNT(*) AS n FROM schema_migration_step",
      );
      assert.equal(Number(partial.n), 2);
      await pool.query("ALTER TABLE accounts DROP COLUMN station_create");
      await migrate(pool);
      const [[version]] = await pool.query(
        "SELECT checksum FROM schema_migration WHERE version='002-p2'",
      );
      const [[before]] = await pool.query(
        "SELECT COUNT(*) AS n FROM schema_migration_step",
      );
      await migrate(pool);
      const [[after]] = await pool.query(
        "SELECT COUNT(*) AS n FROM schema_migration_step",
      );
      assert.equal(Number(before.n), 10);
      assert.equal(Number(after.n), Number(before.n));
      const [[account]] = await pool.query(
        "SELECT * FROM accounts WHERE account_id='p1-customer'",
      );
      assert.equal(account.password_hash, passwordHash);
      assert.equal(account.identifier, "p1-customer");
      assert.equal(Number(account.version), 1);
      assert.equal(Number(account.auth_version), 1);
      assert.equal(Number(account.station_create), 0);
      assert.equal(Number(account.audit_read), 0);
      await pool.query(
        "UPDATE schema_migration SET checksum=REPEAT('0',64) WHERE version='002-p2'",
      );
      await assert.rejects(migrate(pool), /checksum mismatch/);
      await pool.execute(
        "UPDATE schema_migration SET checksum=? WHERE version='002-p2'",
        [version.checksum],
      );
      store = await createStore({
        ...process.env,
        DB_NAME: database,
        ADMIN_IDENTIFIER: undefined,
        ADMIN_PASSWORD: undefined,
      });
      assert.deepEqual(await store.findSession(tokenHash), {
        accountId: "p1-customer",
        role: "CUSTOMER",
        csrfToken: "legacy-csrf",
        authVersion: 1,
        flags: { stationCreate: false, auditRead: false },
      });
      const [[audit]] = await pool.query("SELECT COUNT(*) AS n FROM audit_log");
      assert.equal(Number(audit.n), 0);
    } finally {
      if (store) await store.close();
      await pool.end();
    }
  },
);
