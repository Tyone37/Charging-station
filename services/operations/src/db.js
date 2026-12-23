import mysql from "mysql2/promise";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sqlTime } from "./domain.js";

export function createPool(env = process.env) {
  return mysql.createPool({
    host: env.DB_HOST || "localhost",
    port: Number(env.DB_PORT || 3306),
    database: env.DB_NAME || "operations",
    user: env.DB_USER || "operations_app",
    password: env.DB_PASSWORD || "local_operations_only",
    connectionLimit: 12,
    timezone: "Z",
    dateStrings: false,
    supportBigNumbers: true,
    bigNumberStrings: true,
    multipleStatements: false,
  });
}
export async function transaction(pool, fn) {
  for (let attempt = 0; ; attempt++) {
    const c = await pool.getConnection();
    try {
      // Lock waiters must observe the writer's committed price and receipt.
      // Port/customer row locks plus slot UNIQUE constraints protect writes.
      await c.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
      await c.beginTransaction();
      const result = await fn(c);
      await c.commit();
      return result;
    } catch (error) {
      await c.rollback();
      if (
        ["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT"].includes(error.code) &&
        attempt < 3
      )
        continue;
      throw error;
    } finally {
      c.release();
    }
  }
}
export const rows = async (c, sql, args = []) =>
  (await c.execute(sql, args))[0];
export const one = async (c, sql, args = []) => (await rows(c, sql, args))[0];
export const json = (value) =>
  typeof value === "string" ? JSON.parse(value) : value;
// MySQL DDL commits independently from the ledger. Re-check a completed ADD when
// resuming after a process exits between the DDL and its step receipt.
async function applyMigrationStatement(c, statement) {
  const column = statement.match(/^ALTER TABLE (\w+) ADD COLUMN (\w+) (.+)$/i);
  if (column) {
    const [, table, name, declaration] = column;
    const existing = await one(
      c,
      "SELECT COLUMN_TYPE,IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?",
      [table, name],
    );
    if (existing) {
      const type = declaration
        .match(/^([A-Z]+(?:\([^)]*\))?(?: UNSIGNED)?)/i)[1]
        .toLowerCase()
        .replace(/^boolean$/, "tinyint(1)");
      if (
        existing.COLUMN_TYPE.toLowerCase() !== type ||
        existing.IS_NULLABLE !==
          (declaration.includes("NOT NULL") ? "NO" : "YES")
      )
        throw new Error(`Migration schema mismatch: ${table}.${name}`);
      return;
    }
  }
  const index = statement.match(
    /^ALTER TABLE (\w+) ADD (?:UNIQUE )?KEY (\w+)\(([^)]+)\)$/i,
  );
  if (index) {
    const [, table, name, columns] = index;
    const existing = await rows(
      c,
      "SELECT COLUMN_NAME,NON_UNIQUE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND INDEX_NAME=? ORDER BY SEQ_IN_INDEX",
      [table, name],
    );
    if (existing.length) {
      if (
        existing.some(
          (i) =>
            Number(i.NON_UNIQUE) !== (statement.includes("ADD UNIQUE") ? 0 : 1),
        ) ||
        existing.map((i) => i.COLUMN_NAME).join(",") !==
          columns.replaceAll(" ", "")
      )
        throw new Error(`Migration index mismatch: ${table}.${name}`);
      return;
    }
  }
  await c.query(statement);
}
export async function migrate(pool) {
  const c = await pool.getConnection();
  try {
    const [lock] = await c.query(
      "SELECT GET_LOCK('operations.migrations',60) AS acquired",
    );
    if (Number(lock[0].acquired) !== 1)
      throw new Error("Migration lock unavailable");
    await c.query(
      "CREATE TABLE IF NOT EXISTS schema_migration_step (migration VARCHAR(120) NOT NULL,step INT NOT NULL,checksum CHAR(64) NOT NULL,applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),PRIMARY KEY(migration,step)) ENGINE=InnoDB",
    );
    for (const file of [
      "001.sql",
      "002-p2.sql",
      "003-incident-provenance.sql",
      "004-session-device-snapshot.sql",
      "005-readiness.sql",
    ]) {
      const sql = await readFile(
        new URL(`../migrations/${file}`, import.meta.url),
        "utf8",
      );
      const checksum = createHash("sha256").update(sql).digest("hex");
      const applied = await rows(
        c,
        "SELECT * FROM schema_migration_step WHERE migration=?",
        [file],
      );
      if (applied.some((s) => s.checksum !== checksum))
        throw new Error(`Migration checksum mismatch: ${file}`);
      const statements = sql
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      for (let step = 0; step < statements.length; step++) {
        if (applied.some((s) => s.step === step)) continue;
        await applyMigrationStatement(c, statements[step]);
        await rows(
          c,
          "INSERT INTO schema_migration_step(migration,step,checksum) VALUES(?,?,?)",
          [file, step, checksum],
        );
      }
    }
  } finally {
    await c.query("SELECT RELEASE_LOCK('operations.migrations')");
    c.release();
  }
  await pool.query(
    "CREATE TABLE IF NOT EXISTS bootstrap_seed(name VARCHAR(120) PRIMARY KEY) ENGINE=InnoDB",
  );
  await transaction(pool, async (c) => {
    await rows(
      c,
      "INSERT IGNORE INTO bootstrap_seed(name) VALUES('operations-p1-seed')",
    );
    const seed = await one(
      c,
      "SELECT * FROM bootstrap_seed WHERE name='operations-p1-seed' FOR UPDATE",
    );
    if (
      await one(
        c,
        "SELECT 1 FROM bootstrap_seed WHERE name='operations-p1-seed-complete'",
      )
    )
      return;
    await rows(
      c,
      `INSERT IGNORE INTO station(station_id,name,address,latitude,longitude) VALUES
      ('station-1','Trạm sạc VF988 Quy Nhơn Nam','29 Trần Văn Ơn, Quy Nhơn Nam, Gia Lai',13.7559,109.2155),
      ('station-2','Trạm sạc Thủ Đức','1 Võ Văn Ngân, Thủ Đức, TP.HCM',10.8505,106.7717)`,
    );
    await rows(
      c,
      "INSERT IGNORE INTO station_grant(account_id,station_id) VALUES ('manager-1','station-1')",
    );
    for (const id of ["station-1", "station-2"]) {
      for (let day = 0; day < 7; day++)
        await rows(
          c,
          "INSERT IGNORE INTO opening_window(station_id,day_of_week,start_minute,end_minute) VALUES (?,?,0,1440)",
          [id, day],
        );
      await rows(
        c,
        "INSERT IGNORE INTO tariff(tariff_version,station_id,price_vnd_per_kwh,effective_at,changed_by) VALUES (?,?,?, ?,?)",
        [`${id}-tariff-1`, id, "3500", sqlTime("2020-01-01T00:00:00Z"), "seed"],
      );
    }
    await rows(
      c,
      `INSERT IGNORE INTO port(port_id,station_id,label,connector_type,rated_power_w,source_id,device_id) VALUES
      ('port-a-1','station-1','Cổng A1','Type2',7200,'charger-a','device-a-1'),
      ('port-b-1','station-1','Cổng B1','CCS2',50000,'charger-b','device-b-1'),
      ('port-b-2','station-2','Cổng B2','Type2',7200,'charger-b','device-b-2')`,
    );
    await rows(c, "UPDATE station SET code=station_id WHERE code IS NULL");
    await rows(
      c,
      "INSERT IGNORE INTO pillar(pillar_id,station_id,code,label,service_status,version,created_at) SELECT CONCAT(station_id,'-legacy'),station_id,CONCAT(station_id,'-legacy'),'Legacy','AVAILABLE',1,created_at FROM station",
    );
    await rows(
      c,
      "UPDATE port SET pillar_id=CONCAT(station_id,'-legacy'),code=port_id WHERE pillar_id IS NULL",
    );
    await rows(
      c,
      "INSERT INTO bootstrap_seed(name) VALUES('operations-p1-seed-complete')",
    );
  });
}
