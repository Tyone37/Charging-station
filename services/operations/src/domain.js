import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export class ApiError extends Error {
  constructor(status, code, message = code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
export const fail = (status, code, message, details) => {
  throw new ApiError(status, code, message, details);
};
export const iso = (value) =>
  value == null ? null : new Date(value).toISOString();
export const sqlTime = (value) => iso(value)?.slice(0, 23).replace("T", " ");
export function timestamp(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) ||
    !Number.isFinite(Date.parse(value))
  )
    fail(400, "VALIDATION_ERROR", "Thời điểm phải có múi giờ ISO 8601.");
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  if (day > new Date(Date.UTC(year, month, 0)).getUTCDate())
    fail(400, "VALIDATION_ERROR", "Ngày không hợp lệ.");
  return Date.parse(value);
}
export function integer(
  value,
  { positive = false, max = 1000000000000n } = {},
) {
  if (
    typeof value !== "string" ||
    !/^(0|[1-9]\d*)$/.test(value) ||
    BigInt(value) > max ||
    (positive && BigInt(value) === 0n)
  )
    fail(400, "VALIDATION_ERROR", "Giá trị phải là chuỗi số nguyên hợp lệ.");
  return value;
}
export function identifier(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.:-]{1,128}$/.test(value))
    fail(400, "VALIDATION_ERROR", "Mã định danh không hợp lệ.");
  return value;
}
export function bookingInterval(start, end, now = Date.now()) {
  const a = timestamp(start),
    b = timestamp(end);
  if (
    a % 1800000 ||
    b % 1800000 ||
    b - a < 1800000 ||
    b - a > 7200000 ||
    a <= now ||
    a - now > 168 * 3600000
  )
    fail(
      400,
      "VALIDATION_ERROR",
      "Đặt từ 30 đến 120 phút, theo mốc 00/30 giờ Việt Nam, trong 168 giờ tới.",
    );
  return {
    startAt: iso(a),
    endAt: iso(b),
    slots: Array.from({ length: (b - a) / 1800000 }, (_, i) =>
      iso(a + i * 1800000),
    ),
  };
}
export function coversOpening(start, end, windows) {
  let at = new Date(start).getTime() + 7 * 3600000,
    stop = new Date(end).getTime() + 7 * 3600000;
  while (at < stop) {
    const date = new Date(at),
      midnight = Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate(),
      );
    const segmentEnd = Math.min(stop, midnight + 86400000),
      from = (at - midnight) / 60000,
      to = (segmentEnd - midnight) / 60000;
    const intervals = windows
      .filter((w) => Number(w.day_of_week) === date.getUTCDay())
      .sort((a, b) => a.start_minute - b.start_minute);
    let covered = from;
    for (const w of intervals) {
      if (Number(w.start_minute) <= covered)
        covered = Math.max(covered, Number(w.end_minute));
    }
    if (covered < to) return false;
    at = segmentEnd;
  }
  return true;
}
export const isOpen = (status) =>
  ["START_PENDING", "CHARGING", "STOP_PENDING", "VERIFY_PENDING"].includes(
    status,
  );
export function signalDisconnected(lastSignalAt, now = Date.now()) {
  const last = lastSignalAt == null ? NaN : new Date(lastSignalAt).getTime();
  return !Number.isFinite(last) || now - last > 120000;
}
export const fee = (wh, price) =>
  ((BigInt(wh) * BigInt(price) + 500n) / 1000n).toString();
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  return value;
}
export const stableHash = (value) =>
  createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
export const rawHash = (value) =>
  createHash("sha256").update(value).digest("hex");
export function verifySource(
  headers,
  raw,
  method,
  path,
  keys,
  now = Date.now(),
) {
  const source = headers["x-source-id"],
    sent = headers["x-sent-at"],
    signature = headers["x-signature"],
    key = keys[source];
  if (
    !key ||
    typeof sent !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(
      sent,
    ) ||
    !Number.isFinite(Date.parse(sent)) ||
    Math.abs(now - Date.parse(sent)) > 300000 ||
    typeof signature !== "string" ||
    !/^[a-f0-9]{64}$/i.test(signature)
  )
    fail(401, "SOURCE_UNAUTHORIZED", "Nguồn thiết bị chưa được xác thực.");
  const expected = createHmac("sha256", key)
    .update(`${sent}\n${method}\n${path}\n`)
    .update(raw)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex")))
    fail(401, "SOURCE_UNAUTHORIZED", "Chữ ký thiết bị không hợp lệ.");
  return source;
}
export function validateEvent(e) {
  if (!e || typeof e !== "object" || Array.isArray(e))
    fail(400, "VALIDATION_ERROR");
  for (const k of ["eventId", "deviceId", "portId"]) identifier(e[k]);
  if (
    ![
      "HEARTBEAT",
      "START_RESULT",
      "STOP_RESULT",
      "METER",
      "HANDOVER",
      "SESSION_SIGNAL",
    ].includes(e.eventType)
  )
    fail(400, "VALIDATION_ERROR");
  timestamp(e.occurredAt);
  if (e.eventType !== "HEARTBEAT") identifier(e.sessionId);
  if (["START_RESULT", "STOP_RESULT"].includes(e.eventType)) {
    identifier(e.commandId);
    if (!["SUCCEEDED", "FAILED"].includes(e.outcome))
      fail(400, "VALIDATION_ERROR");
  }
  if (
    e.eventType === "SESSION_SIGNAL" &&
    !["VEHICLE_FULL", "DEVICE_FAULT"].includes(e.reason)
  )
    fail(400, "VALIDATION_ERROR");
  if (e.eventType === "HANDOVER" && e.connectorOccupied !== false)
    fail(400, "VALIDATION_ERROR");
  if (e.eventType === "METER") {
    integer(e.energyWh, { max: 1000000000n });
    if (!Number.isSafeInteger(e.sequence) || e.sequence < 0)
      fail(400, "VALIDATION_ERROR");
  }
  if (e.energyWh !== undefined) integer(e.energyWh, { max: 1000000000n });
  if (e.powerW !== undefined) integer(e.powerW, { max: 1000000n });
  if (e.socPct !== undefined) {
    if (!Number.isInteger(e.socPct) || e.socPct < 0 || e.socPct > 100)
      fail(400, "VALIDATION_ERROR");
  }
  for (const field of ["final", "didEnergize", "connectorOccupied"])
    if (e[field] !== undefined && typeof e[field] !== "boolean")
      fail(400, "VALIDATION_ERROR");
  return e;
}
export function acceptReading(rows, e) {
  const n = Number(e.sequence),
    wh = BigInt(e.energyWh),
    at = Date.parse(e.occurredAt);
  for (const r of rows) {
    const seq = Number(r.sequence_no),
      value = BigInt(r.energy_wh),
      time = new Date(r.occurred_at).getTime();
    if (seq === n && (wh !== value || at !== time)) return false;
    if (
      (seq < n && (value > wh || time > at)) ||
      (seq > n && (value < wh || time < at))
    )
      return false;
  }
  return true;
}
export function terminalProof(s) {
  return Boolean(
    s.started_at &&
      s.stopped_at &&
      s.final_energy_wh != null &&
      s.final_meter_at &&
      !s.needs_review &&
      new Date(s.stopped_at) >= new Date(s.started_at) &&
      Math.abs(new Date(s.final_meter_at) - new Date(s.stopped_at)) <= 5000,
  );
}
