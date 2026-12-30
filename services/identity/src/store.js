import mysql from "mysql2/promise";
import { hashPassword, hashToken } from "./security.js";
import { migrate } from "./migrations.js";
import { administrativeStore } from "./admin-store.js";
import { ApiError, credentials } from "./admin.js";

export async function createStore(env = process.env) {
  const pool = mysql.createPool({
    host: env.DB_HOST || "localhost",
    port: Number(env.DB_PORT || 3306),
    user: env.DB_USER || "identity",
    password: env.DB_PASSWORD,
    database: env.DB_NAME || "identity",
    connectionLimit: 10,
    timezone: "Z",
    supportBigNumbers: true,
    bigNumberStrings: true,
    allowPublicKeyRetrieval: env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true",
    ...(env.DB_SSL === "true"
      ? {
          ssl: env.DB_CA_CERT
            ? { ca: env.DB_CA_CERT.replace(/\\n/g, "\n"), rejectUnauthorized: true }
            : { rejectUnauthorized: false },
        }
      : {}),
  });
  try {
    await pool.query(
      `CREATE TABLE IF NOT EXISTS accounts (account_id VARCHAR(80) PRIMARY KEY, identifier VARCHAR(120) NOT NULL UNIQUE, password_hash VARCHAR(255) NOT NULL, role VARCHAR(20) NOT NULL, active BOOLEAN NOT NULL DEFAULT TRUE)`,
    );
    await pool.query(
      `CREATE TABLE IF NOT EXISTS auth_sessions (token_hash CHAR(64) PRIMARY KEY, account_id VARCHAR(80) NOT NULL, csrf_token VARCHAR(80) NOT NULL, expires_at DATETIME(3) NOT NULL, revoked_at DATETIME(3) NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), FOREIGN KEY(account_id) REFERENCES accounts(account_id), INDEX(expires_at))`,
    );
    await pool.query(
      `CREATE TABLE IF NOT EXISTS login_guards (identifier_hash CHAR(64) PRIMARY KEY, failure_count INT NOT NULL DEFAULT 0, blocked_until DATETIME(3) NULL, updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))`,
    );
    await migrate(pool);
    for (const [accountId, identifier, role] of [
      ["customer-1", "customer1", "CUSTOMER"],
      ["customer-2", "customer2", "CUSTOMER"],
      ["manager-1", "manager", "MANAGER"],
    ]) {
      await pool.execute(
        "INSERT IGNORE INTO accounts(account_id,identifier,password_hash,role) VALUES(?,?,?,?)",
        [accountId, identifier, await hashPassword("Demo123!"), role],
      );
    }
    if (env.ADMIN_IDENTIFIER || env.ADMIN_PASSWORD) {
      const bootstrap = credentials({
        identifier: env.ADMIN_IDENTIFIER,
        password: env.ADMIN_PASSWORD,
      });
      const [[existing]] = await pool.execute(
        "SELECT role FROM accounts WHERE identifier=?",
        [bootstrap.identifier],
      );
      if (existing && existing.role !== "ADMIN")
        throw new Error("ADMIN_IDENTIFIER belongs to a non-admin account");
      await pool.execute(
        "INSERT IGNORE INTO accounts(account_id,identifier,password_hash,role,station_create,audit_read) VALUES(UUID(),?,?,'ADMIN',FALSE,?)",
        [
          bootstrap.identifier,
          await hashPassword(bootstrap.password),
          env.ADMIN_AUDIT_READ === "true",
        ],
      );
    }
    // Unknown accounts still perform the same expensive verification as known accounts.
    const dummyHash = await hashPassword("unusable-random-demo-credential");
    return {
      ...administrativeStore(pool, env),
      async identifierFor(accountId) {
        const [[row]] = await pool.execute("SELECT identifier FROM accounts WHERE account_id=? AND active=TRUE",[accountId]);
        return row?.identifier;
      },
      async authenticate(identifier, password, verify) {
        const connection = await pool.getConnection();
        try {
          await connection.beginTransaction();
          const identifierHash = hashToken(identifier);
          await connection.execute(
            "INSERT INTO login_guards(identifier_hash) VALUES(?) ON DUPLICATE KEY UPDATE identifier_hash=identifier_hash",
            [identifierHash],
          );
          const [[guard]] = await connection.execute(
            "SELECT failure_count,blocked_until FROM login_guards WHERE identifier_hash=? FOR UPDATE",
            [identifierHash],
          );
          if (guard.blocked_until && guard.blocked_until > new Date()) {
            await connection.commit();
            return { throttled: true };
          }
          const [[account]] = await connection.execute(
            "SELECT account_id,role,password_hash,active,auth_version,station_create,audit_read FROM accounts WHERE identifier=?",
            [identifier],
          );
          const valid = await verify(
            password,
            account?.password_hash || dummyHash,
          );
          if (!valid || !account?.active) {
            const failures = guard.blocked_until ? 1 : guard.failure_count + 1;
            const until =
              failures >= 5 ? new Date(Date.now() + 15 * 60000) : null;
            await connection.execute(
              "UPDATE login_guards SET failure_count=?,blocked_until=?,updated_at=UTC_TIMESTAMP(3) WHERE identifier_hash=?",
              [failures, until, identifierHash],
            );
            await connection.commit();
            return { throttled: failures >= 5 };
          }
          await connection.execute(
            "UPDATE login_guards SET failure_count=0,blocked_until=NULL,updated_at=UTC_TIMESTAMP(3) WHERE identifier_hash=?",
            [identifierHash],
          );
          await connection.commit();
          return {
            accountId: account.account_id,
            role: account.role,
            authVersion: Number(account.auth_version),
            flags: {
              stationCreate: Boolean(account.station_create),
              auditRead: Boolean(account.audit_read),
            },
          };
        } catch (error) {
          await connection.rollback();
          throw error;
        } finally {
          connection.release();
        }
      },
      async createSession({
        tokenHash,
        accountId,
        csrfToken,
        expiresAt,
        authVersion,
      }) {
        const c = await pool.getConnection();
        try {
          await c.beginTransaction();
          const [[account]] = await c.execute(
            "SELECT active,auth_version FROM accounts WHERE account_id=? FOR UPDATE",
            [accountId],
          );
          if (
            !account?.active ||
            (authVersion !== undefined &&
              authVersion !== Number(account.auth_version))
          )
            throw new ApiError(
              401,
              "SESSION_REQUIRED",
              "Vui lòng đăng nhập lại.",
            );
          await c.execute(
            "INSERT INTO auth_sessions(token_hash,account_id,csrf_token,expires_at,auth_version) VALUES(?,?,?,?,?)",
            [tokenHash, accountId, csrfToken, expiresAt, account.auth_version],
          );
          await c.commit();
        } catch (error) {
          await c.rollback();
          throw error;
        } finally {
          c.release();
        }
      },
      async findSession(tokenHash) {
        const [[session]] = await pool.execute(
          "SELECT a.account_id AS accountId,a.role,a.auth_version AS authVersion,a.station_create,a.audit_read,s.csrf_token AS csrfToken FROM auth_sessions s JOIN accounts a ON a.account_id=s.account_id WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>UTC_TIMESTAMP(3) AND a.active=TRUE AND a.auth_version=s.auth_version",
          [tokenHash],
        );
        return session
          ? {
              accountId: session.accountId,
              role: session.role,
              csrfToken: session.csrfToken,
              authVersion: Number(session.authVersion),
              flags: {
                stationCreate: Boolean(session.station_create),
                auditRead: Boolean(session.audit_read),
              },
            }
          : null;
      },
      async revokeSession(tokenHash) {
        await pool.execute(
          "UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE token_hash=? AND revoked_at IS NULL",
          [tokenHash],
        );
      },
      close: () => pool.end(),
    };
  } catch (error) {
    await pool.end();
    throw error;
  }
}
