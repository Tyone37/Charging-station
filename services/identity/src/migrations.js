import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

// MySQL DDL commits implicitly. Every step is probed on resume, including a
// crash after DDL committed but before its ledger row was written.
export async function migrate(pool) {
  const connection = await pool.getConnection();
  const lockName = `identity:${createHash("sha256").update(connection.config.database).digest("hex").slice(0, 48)}`;
  let locked = false;
  try {
    const [[lock]] = await connection.query(
      "SELECT GET_LOCK(?,30) AS acquired",
      [lockName],
    );
    if (Number(lock.acquired) !== 1)
      throw new Error("Migration lock unavailable");
    locked = true;
    await connection.query(
      "CREATE TABLE IF NOT EXISTS schema_migration (version VARCHAR(80) PRIMARY KEY,checksum CHAR(64) NOT NULL,applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)) ENGINE=InnoDB",
    );
    await connection.query(
      "CREATE TABLE IF NOT EXISTS schema_migration_step (version VARCHAR(80) NOT NULL,step_id VARCHAR(80) NOT NULL,checksum CHAR(64) NOT NULL,applied_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),PRIMARY KEY(version,step_id)) ENGINE=InnoDB",
    );
    const sql = (
      await readFile(
        new URL("../migrations/002-p2.sql", import.meta.url),
        "utf8",
      )
    ).replace(/\r\n/g, "\n");
    const digest = (value) => createHash("sha256").update(value).digest("hex");
    const checksum = digest(sql);
    const [[applied]] = await connection.execute(
      "SELECT checksum FROM schema_migration WHERE version='002-p2'",
    );
    if (applied) {
      if (applied.checksum !== checksum)
        throw new Error("Migration checksum mismatch: 002-p2");
      return;
    }
    const steps = [
      ...sql.matchAll(/-- step: ([\w-]+)\r?\n([\s\S]*?)(?=-- step:|$)/g),
    ];
    for (const [, stepId, statement] of steps) {
      const stepChecksum = digest(statement);
      const [[done]] = await connection.execute(
        "SELECT checksum FROM schema_migration_step WHERE version='002-p2' AND step_id=?",
        [stepId],
      );
      if (done) {
        if (done.checksum !== stepChecksum)
          throw new Error(`Migration step checksum mismatch: ${stepId}`);
        continue;
      }
      const column = statement.match(/ALTER TABLE (\w+) ADD COLUMN (\w+)/);
      let exists = false;
      if (column) {
        const [[found]] = await connection.execute(
          "SELECT COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?",
          [column[1], column[2]],
        );
        exists = Boolean(found);
        if (found) {
          const expectedType = / BIGINT /.test(statement)
            ? "bigint"
            : / BOOLEAN /.test(statement)
              ? "tinyint(1)"
              : "datetime(6)";
          const expectedDefault =
            expectedType === "bigint"
              ? "1"
              : expectedType === "tinyint(1)"
                ? "0"
                : "current_timestamp(6)";
          if (
            found.COLUMN_TYPE.toLowerCase() !== expectedType ||
            found.IS_NULLABLE !== "NO" ||
            String(found.COLUMN_DEFAULT).toLowerCase() !== expectedDefault
          )
            throw new Error(
              `Migration column does not match expected schema: ${column[1]}.${column[2]}`,
            );
        }
      }
      if (!exists) await connection.query(statement.trim().replace(/;$/, ""));
      await connection.execute(
        "INSERT INTO schema_migration_step(version,step_id,checksum) VALUES('002-p2',?,?)",
        [stepId, stepChecksum],
      );
    }
    await connection.execute(
      "INSERT INTO schema_migration(version,checksum) VALUES('002-p2',?)",
      [checksum],
    );
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK(?)", [lockName]);
    connection.release();
  }
}
