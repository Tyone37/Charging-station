import mysql from "mysql2/promise";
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
export async function migrate(pool) {
  const c = await pool.getConnection();
  try {
    const [lock] = await c.query(
      "SELECT GET_LOCK('operations.migrations',60) AS acquired",
    );
    if (Number(lock[0].acquired) !== 1)
      throw new Error("Migration lock unavailable");
    const sql = await readFile(
      new URL("../migrations/001.sql", import.meta.url),
      "utf8",
    );
    for (const statement of sql
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean))
      await c.query(statement);
  } finally {
    await c.query("SELECT RELEASE_LOCK('operations.migrations')");
    c.release();
  }
  await transaction(pool, async (c) => {
    await rows(
      c,
      `INSERT IGNORE INTO station(station_id,name,address,latitude,longitude) VALUES
      ('station-1','Trạm sạc Quận 1','12 Nguyễn Huệ, Quận 1, TP.HCM',10.7731,106.7030),
      ('station-2','Trạm sạc Thủ Đức','1 Võ Văn Ngân, Thủ Đức, TP.HCM',10.8505,106.7717)`,
    );
    await rows(
      c,
      "INSERT IGNORE INTO station_grant VALUES ('manager-1','station-1')",
    );
    for (const id of ["station-1", "station-2"]) {
      for (let day = 0; day < 7; day++)
        await rows(c, "INSERT IGNORE INTO opening_window VALUES (?,?,0,1440)", [
          id,
          day,
        ]);
      await rows(c, "INSERT IGNORE INTO tariff VALUES (?,?,?, ?,?)", [
        `${id}-tariff-1`,
        id,
        "3500",
        sqlTime("2020-01-01T00:00:00Z"),
        "seed",
      ]);
    }
    await rows(
      c,
      `INSERT IGNORE INTO port(port_id,station_id,label,connector_type,rated_power_w,source_id,device_id) VALUES
      ('port-a-1','station-1','Cổng A1','Type2',7200,'charger-a','device-a-1'),
      ('port-b-1','station-1','Cổng B1','CCS2',50000,'charger-b','device-b-1'),
      ('port-b-2','station-2','Cổng B2','Type2',7200,'charger-b','device-b-2')`,
    );
  });
}
