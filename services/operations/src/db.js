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
    ...(env.DB_SSL === "true"
      ? {
          ssl: env.DB_CA_CERT
            ? { ca: env.DB_CA_CERT.replace(/\\n/g, "\n"), rejectUnauthorized: true }
            : { rejectUnauthorized: false },
        }
      : {}),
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
    /^ALTER TABLE (\w+) ADD UNIQUE KEY (\w+)\(([^)]+)\)$/i,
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
        existing.some((i) => Number(i.NON_UNIQUE) !== 0) ||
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
      "005-smart-features.sql",
      "006-station-image.sql",
      "007-walk-in.sql",
      "008-iot.sql",
      "009-iot-completion.sql",
      "010-iot-card.sql",
      "011-customer-reports.sql",
      "012-fix-report-collation.sql",
      "013-iot-card-status.sql",
      "014-power-plan.sql",
      "015-device-incident.sql",
      "016-card-service.sql",
      "017-lost-card-reset.sql",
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
  await transaction(pool, async (c) => {
    await rows(
      c,
      "INSERT IGNORE INTO bootstrap_seed(name) VALUES('operations-p3-stations-seed')",
    );
    await one(
      c,
      "SELECT * FROM bootstrap_seed WHERE name='operations-p3-stations-seed' FOR UPDATE",
    );
    if (
      await one(
        c,
        "SELECT 1 FROM bootstrap_seed WHERE name='operations-p3-stations-seed-complete'",
      )
    )
      return;
    const extraStations = [
      [
        "station-3",
        "Trạm sạc Vincom Đồng Khởi Q1",
        "72 Lê Thánh Tôn, Bến Nghé, Quận 1, TP.HCM",
        10.778,
        106.7019,
        "3900",
      ],
      [
        "station-4",
        "Trạm sạc Cầu Rồng Đà Nẵng",
        "Trần Hưng Đạo, An Hải Tây, Sơn Trà, Đà Nẵng",
        16.0611,
        108.227,
        "3600",
      ],
      [
        "station-5",
        "Trạm sạc Hồ Hoàn Kiếm Hà Nội",
        "18 Lê Thái Tổ, Hàng Trống, Hoàn Kiếm, Hà Nội",
        21.0285,
        105.8542,
        "3800",
      ],
      [
        "station-6",
        "Trạm sạc Biển Trần Phú Nha Trang",
        "44 Trần Phú, Lộc Thọ, Nha Trang, Khánh Hòa",
        12.2388,
        109.1967,
        "3500",
      ],
      [
        "station-7",
        "Trạm sạc Bến Ninh Kiều Cần Thơ",
        "106 Hai Bà Trưng, Tân An, Ninh Kiều, Cần Thơ",
        10.0341,
        105.7882,
        "3400",
      ],
    ];
    for (const [id, name, address, lat, lng, price] of extraStations) {
      await rows(
        c,
        "INSERT IGNORE INTO station(station_id,code,name,address,latitude,longitude,service_status,config_version) VALUES (?,?,?,?,?,?,'AVAILABLE',1)",
        [id, id, name, address, lat, lng],
      );
      await rows(
        c,
        "INSERT IGNORE INTO station_grant(account_id,station_id,enabled,can_resolve_session,can_verify_payment,version,changed_at,changed_by) VALUES ('manager-1',?,TRUE,TRUE,TRUE,1,CURRENT_TIMESTAMP(6),'seed')",
        [id],
      );
      for (let day = 0; day < 7; day++) {
        await rows(
          c,
          "INSERT IGNORE INTO opening_window(station_id,day_of_week,start_minute,end_minute) VALUES (?,?,0,1440)",
          [id, day],
        );
      }
      await rows(
        c,
        "INSERT IGNORE INTO tariff(tariff_version,station_id,price_vnd_per_kwh,effective_at,changed_by) VALUES (?,?,?,?,?)",
        [`${id}-tariff-1`, id, price, sqlTime("2020-01-01T00:00:00Z"), "seed"],
      );
      await rows(
        c,
        "INSERT IGNORE INTO pillar(pillar_id,station_id,code,label,service_status,version) VALUES (?,?,?,?,'AVAILABLE',1)",
        [`${id}-p1`, id, `${id}-p1`, "Trụ sạc nhanh 01"],
      );
      await rows(
        c,
        "INSERT IGNORE INTO pillar(pillar_id,station_id,code,label,service_status,version) VALUES (?,?,?,?,'AVAILABLE',1)",
        [`${id}-p2`, id, `${id}-p2`, "Trụ sạc tiêu chuẩn 02"],
      );
    }
    const extraPorts = [
      ["port-a-31", "station-3", "station-3-p1", "Cổng DC-01", "CCS2", 120000, "charger-a", "device-a-31"],
      ["port-b-32", "station-3", "station-3-p1", "Cổng DC-02", "CCS2", 60000, "charger-b", "device-b-32"],
      ["port-a-33", "station-3", "station-3-p2", "Cổng AC-03", "Type2", 11000, "charger-a", "device-a-33"],
      ["port-a-41", "station-4", "station-4-p1", "Cổng DC-01", "CCS2", 150000, "charger-a", "device-a-41"],
      ["port-b-42", "station-4", "station-4-p1", "Cổng CHA-02", "CHAdeMO", 50000, "charger-b", "device-b-42"],
      ["port-b-43", "station-4", "station-4-p2", "Cổng AC-03", "Type2", 22000, "charger-b", "device-b-43"],
      ["port-a-51", "station-5", "station-5-p1", "Cổng DC-01", "CCS2", 120000, "charger-a", "device-a-51"],
      ["port-b-52", "station-5", "station-5-p1", "Cổng DC-02", "CCS2", 60000, "charger-b", "device-b-52"],
      ["port-a-53", "station-5", "station-5-p2", "Cổng AC-03", "Type2", 11000, "charger-a", "device-a-53"],
      ["port-a-61", "station-6", "station-6-p1", "Cổng DC-01", "CCS2", 60000, "charger-a", "device-a-61"],
      ["port-b-62", "station-6", "station-6-p2", "Cổng AC-02", "Type2", 7200, "charger-b", "device-b-62"],
      ["port-a-71", "station-7", "station-7-p1", "Cổng DC-01", "CCS2", 50000, "charger-a", "device-a-71"],
      ["port-b-72", "station-7", "station-7-p2", "Cổng AC-02", "Type2", 11000, "charger-b", "device-b-72"],
    ];
    for (const [portId, stationId, pillarId, label, connectorType, ratedPowerW, sourceId, deviceId] of extraPorts) {
      await rows(
        c,
        "INSERT IGNORE INTO port(port_id,station_id,pillar_id,code,label,connector_type,rated_power_w,source_id,device_id,service_status,version) VALUES (?,?,?,?,?,?,?,?,?,'AVAILABLE',1)",
        [portId, stationId, pillarId, portId, label, connectorType, ratedPowerW, sourceId, deviceId],
      );
    }
    await rows(
      c,
      "UPDATE binding_revision SET revision=revision+1 WHERE singleton=1",
    );
    await rows(
      c,
      "INSERT INTO bootstrap_seed(name) VALUES('operations-p3-stations-seed-complete')",
    );
  });
  await transaction(pool, async (c) => {
    await rows(
      c,
      "INSERT IGNORE INTO bootstrap_seed(name) VALUES('operations-p4-quynhon-seed')",
    );
    await one(
      c,
      "SELECT * FROM bootstrap_seed WHERE name='operations-p4-quynhon-seed' FOR UPDATE",
    );
    if (
      await one(
        c,
        "SELECT 1 FROM bootstrap_seed WHERE name='operations-p4-quynhon-seed-complete'",
      )
    )
      return;
    const qnStations = [
      [
        "station-qn-1",
        "Trạm sạc Đại học Quy Nhơn",
        "170 An Dương Vương, Nguyễn Văn Cừ, Quy Nhơn Nam, Gia Lai",
        13.7586,
        109.2179,
        "3500",
      ],
      [
        "station-qn-2",
        "Trạm sạc GO! Quy Nhơn",
        "Khu đô thị Vũng Chua, Ghềnh Ráng, Quy Nhơn Nam, Gia Lai",
        13.7524,
        109.2088,
        "3700",
      ],
      [
        "station-qn-3",
        "Trạm sạc Bến xe Quy Nhơn",
        "71 Tây Sơn, Ghềnh Ráng, Quy Nhơn Nam, Gia Lai",
        13.7541,
        109.2052,
        "3400",
      ],
      [
        "station-qn-4",
        "Trạm sạc Biển Ghềnh Ráng",
        "Đường Hàn Mặc Tử, Ghềnh Ráng, Quy Nhơn Nam, Gia Lai",
        13.7462,
        109.2116,
        "3600",
      ],
      [
        "station-qn-5",
        "Trạm sạc Quảng trường Nguyễn Tất Thành",
        "Nguyễn Tất Thành, Lý Thường Kiệt, Quy Nhơn, Gia Lai",
        13.7662,
        109.2248,
        "3800",
      ],
    ];
    for (const [id, name, address, lat, lng, price] of qnStations) {
      await rows(
        c,
        "INSERT IGNORE INTO station(station_id,code,name,address,latitude,longitude,service_status,config_version) VALUES (?,?,?,?,?,?,'AVAILABLE',1)",
        [id, id, name, address, lat, lng],
      );
      await rows(
        c,
        "INSERT IGNORE INTO station_grant(account_id,station_id,enabled,can_resolve_session,can_verify_payment,version,changed_at,changed_by) VALUES ('manager-1',?,TRUE,TRUE,TRUE,1,CURRENT_TIMESTAMP(6),'seed')",
        [id],
      );
      for (let day = 0; day < 7; day++) {
        await rows(
          c,
          "INSERT IGNORE INTO opening_window(station_id,day_of_week,start_minute,end_minute) VALUES (?,?,0,1440)",
          [id, day],
        );
      }
      await rows(
        c,
        "INSERT IGNORE INTO tariff(tariff_version,station_id,price_vnd_per_kwh,effective_at,changed_by) VALUES (?,?,?,?,?)",
        [`${id}-tariff-1`, id, price, sqlTime("2020-01-01T00:00:00Z"), "seed"],
      );
      await rows(
        c,
        "INSERT IGNORE INTO pillar(pillar_id,station_id,code,label,service_status,version) VALUES (?,?,?,?,'AVAILABLE',1)",
        [`${id}-p1`, id, `${id}-p1`, "Trụ sạc nhanh DC-01"],
      );
      await rows(
        c,
        "INSERT IGNORE INTO pillar(pillar_id,station_id,code,label,service_status,version) VALUES (?,?,?,?,'AVAILABLE',1)",
        [`${id}-p2`, id, `${id}-p2`, "Trụ sạc tiêu chuẩn AC-02"],
      );
    }
    const qnPorts = [
      ["port-a-qn11", "station-qn-1", "station-qn-1-p1", "Cổng DC-01", "CCS2", 120000, "charger-a", "device-a-qn11"],
      ["port-b-qn12", "station-qn-1", "station-qn-1-p2", "Cổng AC-02", "Type2", 11000, "charger-b", "device-b-qn12"],
      ["port-a-qn21", "station-qn-2", "station-qn-2-p1", "Cổng DC-01", "CCS2", 150000, "charger-a", "device-a-qn21"],
      ["port-b-qn22", "station-qn-2", "station-qn-2-p1", "Cổng DC-02", "CCS2", 60000, "charger-b", "device-b-qn22"],
      ["port-a-qn23", "station-qn-2", "station-qn-2-p2", "Cổng AC-03", "Type2", 22000, "charger-a", "device-a-qn23"],
      ["port-b-qn31", "station-qn-3", "station-qn-3-p1", "Cổng DC-01", "CCS2", 60000, "charger-b", "device-b-qn31"],
      ["port-a-qn32", "station-qn-3", "station-qn-3-p2", "Cổng CHA-02", "CHAdeMO", 50000, "charger-a", "device-a-qn32"],
      ["port-a-qn41", "station-qn-4", "station-qn-4-p1", "Cổng DC-01", "CCS2", 60000, "charger-a", "device-a-qn41"],
      ["port-b-qn42", "station-qn-4", "station-qn-4-p2", "Cổng AC-02", "Type2", 11000, "charger-b", "device-b-qn42"],
      ["port-a-qn51", "station-qn-5", "station-qn-5-p1", "Cổng DC-01", "CCS2", 120000, "charger-a", "device-a-qn51"],
      ["port-b-qn52", "station-qn-5", "station-qn-5-p2", "Cổng AC-02", "Type2", 22000, "charger-b", "device-b-qn52"],
    ];
    for (const [portId, stationId, pillarId, label, connectorType, ratedPowerW, sourceId, deviceId] of qnPorts) {
      await rows(
        c,
        "INSERT IGNORE INTO port(port_id,station_id,pillar_id,code,label,connector_type,rated_power_w,source_id,device_id,service_status,version) VALUES (?,?,?,?,?,?,?,?,?,'AVAILABLE',1)",
        [portId, stationId, pillarId, portId, label, connectorType, ratedPowerW, sourceId, deviceId],
      );
    }
    await rows(
      c,
      "UPDATE binding_revision SET revision=revision+1 WHERE singleton=1",
    );
    await rows(
      c,
      "INSERT INTO bootstrap_seed(name) VALUES('operations-p4-quynhon-seed-complete')",
    );
  });
}
