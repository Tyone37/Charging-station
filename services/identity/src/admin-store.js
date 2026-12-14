import { randomUUID } from "node:crypto";
import { hashPassword } from "./security.js";
import {
  ApiError,
  accountDto,
  guardKey,
  page,
  cursorDecode,
  cursorEncode,
  invalid,
  fingerprints,
  instant,
} from "./admin.js";

const accountColumns =
  "account_id,identifier,role,active,version,auth_version,station_create,audit_read";
const dateColumn = (name) => `DATE_FORMAT(${name},'%Y-%m-%d %H:%i:%s.%f')`;
const missing = () =>
  new ApiError(404, "NOT_FOUND", "Không tìm thấy tài nguyên.");
const denied = () =>
  new ApiError(403, "ACCESS_DENIED", "Không có quyền truy cập.");
const duplicate = () =>
  new ApiError(409, "IDENTIFIER_EXISTS", "Định danh đã được sử dụng.");

export function administrativeStore(pool, env) {
  const fingerprint = fingerprints(env);
  async function transact(action) {
    const c = await pool.getConnection();
    try {
      await c.beginTransaction();
      const result = await action(c);
      await c.commit();
      return result;
    } catch (error) {
      await c.rollback();
      if (error.code === "ER_DUP_ENTRY") throw duplicate();
      throw error;
    } finally {
      c.release();
    }
  }
  async function audit(
    c,
    actor,
    operation,
    resource,
    correlationId,
    details = null,
  ) {
    await c.execute(
      "INSERT INTO audit_log(actor,action,resource_type,resource_id,result_code,correlation_id,details_json) VALUES(?,?,'ACCOUNT',?,'SUCCESS',?,?)",
      [
        actor,
        operation,
        resource,
        correlationId,
        details ? JSON.stringify(details) : null,
      ],
    );
  }
  async function requireAdmin(actorId, auditRead = false) {
    if (!actorId)
      throw new ApiError(401, "SESSION_REQUIRED", "Vui lòng đăng nhập lại.");
    const [[actor]] = await pool.execute(
      `SELECT ${accountColumns} FROM accounts WHERE account_id=?`,
      [actorId],
    );
    if (
      !actor?.active ||
      actor.role !== "ADMIN" ||
      (auditRead && !actor.audit_read)
    )
      throw denied();
    return accountDto(actor);
  }
  async function findAccount(id) {
    const [[row]] = await pool.execute(
      `SELECT ${accountColumns} FROM accounts WHERE account_id=?`,
      [id],
    );
    return row ? accountDto(row) : null;
  }
  async function receipt(c, { actorId, operation, resourceId, key, body }) {
    const [[row]] = await c.execute(
      "SELECT payload_hash,fingerprint_key_id,response_status,response_json FROM admin_request_receipt WHERE actor=? AND operation=? AND resource_id=? AND idempotency_key=?",
      [actorId, operation, resourceId, key],
    );
    if (!row) return null;
    if (
      row.payload_hash !==
      fingerprint.hash(operation, body, row.fingerprint_key_id)
    )
      throw new ApiError(
        409,
        "KEY_REUSED",
        "Mã yêu cầu đã được dùng cho nội dung khác.",
      );
    return {
      status: row.response_status,
      body:
        typeof row.response_json === "string"
          ? JSON.parse(row.response_json)
          : row.response_json,
    };
  }
  async function save(c, request, result) {
    await c.execute(
      "INSERT INTO admin_request_receipt(actor,operation,resource_id,idempotency_key,payload_hash,fingerprint_key_id,response_status,response_json) VALUES(?,?,?,?,?,?,?,?)",
      [
        request.actorId,
        request.operation,
        request.resourceId,
        request.key,
        fingerprint.hash(request.operation, request.body),
        fingerprint.keyId,
        result.status,
        JSON.stringify(result.body),
      ],
    );
    await audit(
      c,
      request.actorId,
      request.operation,
      result.body.accountId,
      request.correlationId,
      { reason: request.body.reason.trim() },
    );
    return result;
  }
  return {
    requireAdmin,
    findAccount,
    async register(body, correlationId) {
      const passwordHash = await hashPassword(body.password);
      return transact(async (c) => {
        const accountId = randomUUID();
        await c.execute(
          "INSERT INTO accounts(account_id,identifier,password_hash,role,active,station_create,audit_read) VALUES(?,?,?,'CUSTOMER',TRUE,FALSE,FALSE)",
          [accountId, body.identifier, passwordHash],
        );
        await audit(c, accountId, "REGISTER", accountId, correlationId);
        return { accountId, role: "CUSTOMER" };
      });
    },
    async createAccount(request) {
      await requireAdmin(request.actorId);
      request = {
        ...request,
        operation: "CREATE_ACCOUNT",
        resourceId: "accounts",
      };
      // Fail before holding database locks if key configuration is missing.
      fingerprint.hash(request.operation, request.body);
      return transact(async (c) => {
        const guard = guardKey(request.actorId, request.operation);
        await c.execute(
          "INSERT INTO admin_request_guard(guard_key) VALUES(?) ON DUPLICATE KEY UPDATE guard_key=guard_key",
          [guard],
        );
        await c.execute(
          "SELECT guard_key FROM admin_request_guard WHERE guard_key=? FOR UPDATE",
          [guard],
        );
        const replay = await receipt(c, request);
        if (replay) return replay;
        const b = request.body,
          id = randomUUID();
        await c.execute(
          "INSERT INTO accounts(account_id,identifier,password_hash,role,station_create,audit_read) VALUES(?,?,?,?,?,?)",
          [
            id,
            b.identifier,
            await hashPassword(b.password),
            b.role,
            b.flags.stationCreate,
            b.flags.auditRead,
          ],
        );
        const [[row]] = await c.execute(
          `SELECT ${accountColumns} FROM accounts WHERE account_id=?`,
          [id],
        );
        return save(c, request, { status: 201, body: accountDto(row) });
      });
    },
    async changeAccount(request) {
      await requireAdmin(request.actorId);
      const b = request.body;
      fingerprint.hash(request.operation, b);
      return transact(async (c) => {
        // Lock both rows in a stable order. A concurrent lock cannot remove
        // the acting admin between the authority check and commit.
        if (request.operation === "LOCK") {
          const [admins] = await c.execute(
            "SELECT account_id FROM accounts WHERE account_id IN (?,?) AND role='ADMIN' AND active=TRUE ORDER BY account_id FOR UPDATE",
            [request.actorId, request.resourceId],
          );
          if (!admins.some((a) => a.account_id === request.actorId)) throw denied();
        }
        const [[row]] = await c.execute(
          `SELECT ${accountColumns} FROM accounts WHERE account_id=? FOR UPDATE`,
          [request.resourceId],
        );
        if (!row) throw missing();
        const replay = await receipt(c, request);
        if (replay) return replay;
        if (Number(row.version) !== b.expectedVersion)
          throw new ApiError(
            409,
            "VERSION_CONFLICT",
            "Dữ liệu đã thay đổi. Vui lòng tải lại.",
            { currentVersion: Number(row.version) },
          );
        if (request.operation === "ACCESS") {
          if (
            (row.role === "ADMIN" &&
              (b.role !== "ADMIN" || b.flags.stationCreate)) ||
            (row.role !== "ADMIN" && b.role === "ADMIN")
          )
            throw new ApiError(
              400,
              "VALIDATION_ERROR",
              "Không thể thay đổi vai trò quản trị viên.",
            );
          await c.execute(
            "UPDATE accounts SET role=?,station_create=?,audit_read=?,version=version+1,updated_at=UTC_TIMESTAMP(6) WHERE account_id=?",
            [b.role, b.flags.stationCreate, b.flags.auditRead, row.account_id],
          );
          Object.assign(row, {
            role: b.role,
            station_create: b.flags.stationCreate,
            audit_read: b.flags.auditRead,
          });
        } else if (request.operation === "LOCK") {
          if (row.account_id === request.actorId)
            throw new ApiError(409, "SELF_LOCK", "Không thể tự khóa tài khoản đang sử dụng.");
          await c.execute(
            "UPDATE accounts SET active=FALSE,auth_version=auth_version+1,version=version+1,updated_at=UTC_TIMESTAMP(6) WHERE account_id=?",
            [row.account_id],
          );
          await c.execute(
            "UPDATE auth_sessions SET revoked_at=UTC_TIMESTAMP(3) WHERE account_id=? AND revoked_at IS NULL",
            [row.account_id],
          );
          row.active = false;
          row.auth_version = Number(row.auth_version) + 1;
        } else {
          await c.execute(
            "UPDATE accounts SET active=TRUE,version=version+1,updated_at=UTC_TIMESTAMP(6) WHERE account_id=?",
            [row.account_id],
          );
          row.active = true;
        }
        row.version = Number(row.version) + 1;
        return save(c, request, { status: 200, body: accountDto(row) });
      });
    },
    async listAccounts(actorId, query) {
      await requireAdmin(actorId);
      const limit = page(query, ["identifier", "role", "active"]);
      const where = [],
        args = [],
        filters = {};
      if (query.identifier !== undefined) {
        if (
          typeof query.identifier !== "string" ||
          query.identifier.length > 120
        )
          throw invalid();
        filters.identifier = query.identifier.trim().toLowerCase();
        where.push("identifier=?");
        args.push(filters.identifier);
      }
      if (query.role !== undefined) {
        if (!["CUSTOMER", "MANAGER", "ADMIN"].includes(query.role))
          throw invalid();
        filters.role = query.role;
        where.push("role=?");
        args.push(query.role);
      }
      if (query.active !== undefined) {
        if (!["true", "false"].includes(query.active)) throw invalid();
        filters.active = query.active;
        where.push("active=?");
        args.push(query.active === "true");
      }
      const after = cursorDecode(query.cursor, "accounts", filters);
      if (after) {
        where.push("(created_at>? OR (created_at=? AND account_id>?))");
        args.push(after.at, after.at, after.id);
      }
      const [rows] = await pool.execute(
        `SELECT ${accountColumns},${dateColumn("created_at")} AS page_at,account_id AS page_id FROM accounts ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at,account_id LIMIT ${limit + 1}`,
        args,
      );
      return {
        items: rows.slice(0, limit).map(accountDto),
        nextCursor:
          rows.length > limit
            ? cursorEncode("accounts", filters, rows[limit - 1])
            : null,
      };
    },
    async listAudit(actorId, query) {
      await requireAdmin(actorId, true);
      const limit = page(query, [
        "from",
        "to",
        "actorId",
        "action",
        "resourceId",
        "stationId",
      ]);
      const where = [],
        args = [],
        filters = {};
      for (const [name, op] of [
        ["from", ">="],
        ["to", "<"],
      ]) {
        const parsed = instant(query[name]);
        filters[name] = parsed.iso;
        where.push(`occurred_at${op}?`);
        args.push(parsed.sql);
      }
      if (filters.from >= filters.to) throw invalid();
      for (const [name, column] of [
        ["actorId", "actor"],
        ["action", "action"],
        ["resourceId", "resource_id"],
      ])
        if (query[name] !== undefined) {
          if (
            typeof query[name] !== "string" ||
            !query[name] ||
            query[name].length > 128
          )
            throw invalid();
          filters[name] = query[name];
          where.push(`${column}=?`);
          args.push(query[name]);
        }
      if (query.stationId !== undefined) {
        if (
          typeof query.stationId !== "string" ||
          !query.stationId ||
          query.stationId.length > 128
        )
          throw invalid();
        filters.stationId = query.stationId;
        where.push("1=0");
      }
      const after = cursorDecode(query.cursor, "audit", filters);
      if (after) {
        if (!/^\d+$/.test(after.id)) throw invalid();
        where.push("(occurred_at>? OR (occurred_at=? AND audit_id>?))");
        args.push(after.at, after.at, after.id);
      }
      const [rows] = await pool.execute(
        `SELECT audit_id,${dateColumn("occurred_at")} AS page_at,audit_id AS page_id,actor,action,resource_type,resource_id,result_code,correlation_id FROM audit_log WHERE ${where.join(" AND ")} ORDER BY occurred_at,audit_id LIMIT ${limit + 1}`,
        args,
      );
      return {
        items: rows
          .slice(0, limit)
          .map((r) => ({
            auditId: String(r.audit_id),
            source: "identity",
            occurredAt: `${r.page_at.replace(" ", "T")}Z`,
            actorId: r.actor,
            action: r.action,
            resourceType: r.resource_type,
            resourceId: r.resource_id,
            stationId: null,
            resultCode: r.result_code,
            correlationId: r.correlation_id,
          })),
        nextCursor:
          rows.length > limit
            ? cursorEncode("audit", filters, rows[limit - 1])
            : null,
      };
    },
  };
}
