import { createHmac, createHash } from "node:crypto";

export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    Object.assign(this, { status, code, details });
  }
}
export const invalid = () =>
  new ApiError(400, "VALIDATION_ERROR", "Nội dung yêu cầu không hợp lệ.");
export function fields(value, allowed) {
  if (
    !value ||
    Array.isArray(value) ||
    typeof value !== "object" ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw invalid();
}
export function credentials(body) {
  if (
    typeof body.identifier !== "string" ||
    !body.identifier.trim() ||
    body.identifier.length > 120 ||
    typeof body.password !== "string" ||
    !body.password ||
    body.password.length > 256
  )
    throw invalid();
  return {
    identifier: body.identifier.trim().toLowerCase(),
    password: body.password,
  };
}
export function access(body, admin = false) {
  fields(body.flags, ["stationCreate", "auditRead"]);
  const { stationCreate, auditRead } = body.flags;
  if (
    typeof stationCreate !== "boolean" ||
    typeof auditRead !== "boolean" ||
    !["CUSTOMER", "MANAGER", ...(admin ? ["ADMIN"] : [])].includes(body.role) ||
    (body.role === "CUSTOMER" && (stationCreate || auditRead)) ||
    (body.role === "MANAGER" && auditRead) ||
    (body.role === "ADMIN" && stationCreate)
  )
    throw invalid();
}
export function writeInput(req, allowed) {
  fields(req.body, allowed);
  const key = req.get("Idempotency-Key");
  if (
    !key ||
    !/^[\x20-\x7e]{1,128}$/.test(key) ||
    typeof req.body.reason !== "string" ||
    !req.body.reason.trim() ||
    req.body.reason.trim().length > 200
  )
    throw invalid();
  if (
    allowed.includes("expectedVersion") &&
    (!Number.isSafeInteger(req.body.expectedVersion) ||
      req.body.expectedVersion < 1)
  )
    throw invalid();
  return key;
}
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export function fingerprints(env) {
  const keyId = env.RECEIPT_HMAC_KEY_ID || "v1";
  let keys = {};
  if (env.RECEIPT_HMAC_KEYS) keys = JSON.parse(env.RECEIPT_HMAC_KEYS);
  if (env.RECEIPT_HMAC_KEY) keys[keyId] = env.RECEIPT_HMAC_KEY;
  for (const [id, key] of Object.entries(keys))
    if (
      !/^[\w.-]{1,80}$/.test(id) ||
      typeof key !== "string" ||
      Buffer.byteLength(key) < 32
    )
      throw new Error(
        "Receipt HMAC keys require at least 32 bytes and valid key IDs",
      );
  return {
    keyId,
    hash(operation, body, id = keyId) {
      // All administrative receipts use the protected fingerprint. No password
      // digest, canonical body, or secret is persisted in receipt/audit tables.
      if (!keys[id])
        throw new ApiError(
          503,
          "DEPENDENCY_UNAVAILABLE",
          "Khóa xác minh yêu cầu chưa sẵn sàng.",
        );
      return createHmac("sha256", keys[id])
        .update(`identity:p2:${operation}\0${canonical(body)}`)
        .digest("hex");
    },
  };
}
export const guardKey = (actor, operation) =>
  createHash("sha256")
    .update(canonical([actor, operation]))
    .digest("hex");
export function accountDto(row) {
  return {
    accountId: row.account_id,
    identifier: row.identifier,
    role: row.role,
    active: Boolean(row.active),
    flags: {
      stationCreate: Boolean(row.station_create),
      auditRead: Boolean(row.audit_read),
    },
    version: Number(row.version),
    authVersion: Number(row.auth_version),
  };
}
export function page(query, allowed) {
  if (
    Object.keys(query).some(
      (key) => ![...allowed, "limit", "cursor"].includes(key),
    )
  )
    throw invalid();
  const limit = query.limit === undefined ? 25 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw invalid();
  return limit;
}
export function cursorDecode(value, kind, filters) {
  if (!value) return null;
  try {
    if (
      typeof value !== "string" ||
      value.length > 2000 ||
      !/^[\w-]+$/.test(value)
    )
      throw invalid();
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString());
    if (
      parsed.kind !== kind ||
      parsed.filters !== canonical(filters) ||
      typeof parsed.at !== "string" ||
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{6}$/.test(parsed.at) ||
      typeof parsed.id !== "string" ||
      parsed.id.length > 128
    )
      throw invalid();
    return parsed;
  } catch {
    throw invalid();
  }
}
export const cursorEncode = (kind, filters, row) =>
  Buffer.from(
    JSON.stringify({
      kind,
      filters: canonical(filters),
      at: row.page_at,
      id: String(row.page_id),
    }),
  ).toString("base64url");
export function instant(value) {
  const match =
    typeof value === "string" &&
    value.match(
      /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(Z|[+-]\d\d:\d\d)$/,
    );
  if (!match || Number(value.slice(0, 4)) < 1000) throw invalid();
  const day = new Date(`${match[1]}T00:00:00Z`);
  const parsed = new Date(`${match[1]}T${match[2]}${match[4]}`);
  if (
    !Number.isFinite(day.getTime()) ||
    day.toISOString().slice(0, 10) !== match[1] ||
    !Number.isFinite(parsed.getTime()) ||
    parsed.getUTCFullYear() < 1000 ||
    parsed.getUTCFullYear() > 9999
  )
    throw invalid();
  const utc = `${parsed.toISOString().slice(0, 19)}.${(match[3] || "").padEnd(6, "0")}`;
  return { iso: `${utc}Z`, sql: utc.replace("T", " ") };
}
