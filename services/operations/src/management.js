import { createDiscovery } from "../../../shared/discovery.mjs";
import { randomUUID } from "node:crypto";
import { rows, one, json, transaction } from "./db.js";
import {
  fail,
  identifier,
  integer,
  timestamp,
  sqlTime,
  iso,
  stableHash,
  signalDisconnected,
  coversOpening,
  isOpen,
} from "./domain.js";
export function fields(body, allowed) {
  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).some((k) => !allowed.includes(k))
  )
    fail(400, "VALIDATION_ERROR");
}
export function text(value, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max)
    fail(400, "VALIDATION_ERROR");
  return value.trim();
}
export function version(value, zero = false) {
  if (!Number.isSafeInteger(value) || value < (zero ? 0 : 1))
    fail(400, "VALIDATION_ERROR");
  return value;
}
export function cas(expected, actual) {
  version(expected);
  if (expected !== Number(actual))
    fail(409, "VERSION_CONFLICT", "Phiên bản đã thay đổi.", {
      currentVersion: Number(actual),
    });
}
export function windows(value) {
  if (!Array.isArray(value) || !value.length || value.length > 100)
    fail(400, "VALIDATION_ERROR");
  const result = value
    .map((w) => {
      fields(w, ["dayOfWeek", "startMinute", "endMinute"]);
      if (
        !Number.isInteger(w.dayOfWeek) ||
        w.dayOfWeek < 0 ||
        w.dayOfWeek > 6 ||
        !Number.isInteger(w.startMinute) ||
        !Number.isInteger(w.endMinute) ||
        w.startMinute < 0 ||
        w.endMinute > 1440 ||
        w.startMinute >= w.endMinute
      )
        fail(400, "VALIDATION_ERROR");
      return { ...w };
    })
    .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startMinute - b.startMinute);
  for (let i = 1; i < result.length; i++)
    if (
      result[i].dayOfWeek === result[i - 1].dayOfWeek &&
      result[i].startMinute < result[i - 1].endMinute
    )
      fail(400, "VALIDATION_ERROR");
  return result;
}
export function page(
  data,
  query = {},
  id = "id",
  at = "created_at",
  desc = false,
) {
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50)
    fail(400, "VALIDATION_ERROR");
  data = [...data].sort(
    (a, b) =>
      (desc
        ? new Date(b[at]) - new Date(a[at])
        : new Date(a[at]) - new Date(b[at])) ||
      (desc
        ? String(b[id]).localeCompare(String(a[id]))
        : String(a[id]).localeCompare(String(b[id]))),
  );
  if (query.cursor) {
    let cur;
    try {
      cur = JSON.parse(Buffer.from(query.cursor, "base64url"));
    } catch {
      fail(400, "VALIDATION_ERROR");
    }
    if (
      !Array.isArray(cur) ||
      cur.length !== 2 ||
      !Number.isFinite(cur[0]) ||
      typeof cur[1] !== "string"
    )
      fail(400, "VALIDATION_ERROR");
    data = data.filter((r) => {
      const t = new Date(r[at]).getTime(),
        k = String(r[id]);
      return desc
        ? t < cur[0] || (t === cur[0] && k < cur[1])
        : t > cur[0] || (t === cur[0] && k > cur[1]);
    });
  }
  const items = data.slice(0, limit),
    last = items.at(-1);
  return {
    items,
    nextCursor:
      data.length > limit
        ? Buffer.from(
            JSON.stringify([new Date(last[at]).getTime(), String(last[id])]),
          ).toString("base64url")
        : null,
  };
}
export class Management {
  constructor(ops, { env = process.env, fetchImpl = fetch } = {}) {
    this.ops = ops;
    this.pool = ops.pool;
    this.env = env;
    this.handoverWait = Number(env.HANDOVER_WAIT_MS || 10000);
    if (!Number.isSafeInteger(this.handoverWait) || this.handoverWait < 0)
      throw new Error("Invalid HANDOVER_WAIT_MS");
    this.fetch = fetchImpl;
    if (env.REGISTRY_URL && !env.IDENTITY_URL)
      this.discover = createDiscovery({
        registryUrl: env.REGISTRY_URL,
        internalKey: env.INTERNAL_KEY,
        fetchImpl,
      });
  }
  async grant(c, actor, stationId, cap) {
    if (actor.role !== "MANAGER") fail(403, "ACCESS_DENIED");
    const g = await one(
      c,
      "SELECT * FROM station_grant WHERE account_id=? AND station_id=? AND enabled=TRUE",
      [actor.id, stationId],
    );
    if (!g) fail(404, "NOT_FOUND");
    if (cap && !g[cap]) fail(403, "ACCESS_DENIED");
    return g;
  }
  admin(actor) {
    if (actor.role !== "ADMIN") fail(403, "ACCESS_DENIED");
  }
  async check(actor, { stationId, action }) {
    identifier(stationId);
    if (!["READ_BILLING", "VERIFY_PAYMENT"].includes(action))
      fail(400, "VALIDATION_ERROR");
    const g = await this.grant(
      this.pool,
      actor,
      stationId,
      action === "VERIFY_PAYMENT" ? "can_verify_payment" : null,
    );
    return {
      allowed: true,
      stationId,
      action,
      grantVersion: g.version,
      checkedAt: iso(this.ops.now()),
    };
  }
  async authorizedStations(actor, query = {}) {
    if (query.action !== "READ_BILLING") fail(400, "VALIDATION_ERROR");
    if (actor.role !== "MANAGER") fail(403, "ACCESS_DENIED");
    const gs = await rows(
      this.pool,
      "SELECT station_id,version FROM station_grant WHERE account_id=? AND enabled=TRUE ORDER BY station_id",
      [actor.id],
    );
    return {
      stationIds: gs.map((g) => g.station_id),
      grants: gs.map((g) => ({ stationId: g.station_id, version: g.version })),
      checkedAt: iso(this.ops.now()),
    };
  }
  grantView(g) {
    return {
      accountId: g.account_id,
      stationId: g.station_id,
      enabled: Boolean(g.enabled),
      canResolveSession: Boolean(g.can_resolve_session),
      canVerifyPayment: Boolean(g.can_verify_payment),
      version: g.version,
      changedAt: iso(g.changed_at),
      changedBy: g.changed_by,
    };
  }
  async grants(actor, id, query) {
    this.admin(actor);
    await this.ops.station(this.pool, id);
    const p = page(
      await rows(this.pool, "SELECT * FROM station_grant WHERE station_id=?", [
        id,
      ]),
      query,
      "account_id",
      "changed_at",
    );
    return { ...p, items: p.items.map((g) => this.grantView(g)) };
  }
  async eligibility(id) {
    try {
      const path =
        "/internal/v1/accounts/" + encodeURIComponent(id) + "/eligibility";
      const headers = {
        "X-Internal-Key": this.env.INTERNAL_KEY,
        "X-Service-Name": "operations",
      };
      const response = this.discover
        ? await this.discover("identity", path, { headers }, true)
        : await this.fetch(
            (this.env.IDENTITY_URL || "http://identity:3001").replace(
              /\/$/,
              "",
            ) + path,
            { headers, signal: AbortSignal.timeout(5000) },
          );
      if (response.status === 404) fail(404, "NOT_FOUND");
      if (!response.ok) throw new Error("identity");
      const data = await response.json();
      if (data.accountId !== id) throw new Error("identity binding");
      return data;
    } catch (e) {
      if (e.status) throw e;
      fail(503, "DEPENDENCY_UNAVAILABLE");
    }
  }
  async setGrant(actor, stationId, accountId, key, body, correlation) {
    this.admin(actor);
    identifier(accountId);
    fields(body, [
      "expectedVersion",
      "enabled",
      "canResolveSession",
      "canVerifyPayment",
      "reason",
    ]);
    version(body.expectedVersion, true);
    text(body.reason);
    for (const k of ["enabled", "canResolveSession", "canVerifyPayment"])
      if (typeof body[k] !== "boolean") fail(400, "VALIDATION_ERROR");
    const prior = await this.prior(
      actor,
      "GRANT",
      `${stationId}:${accountId}`,
      key,
      body,
    );
    if (prior) return prior;
    const target = await this.eligibility(accountId);
    return transaction(this.pool, async (c) => {
      await this.ops.station(c, stationId);
      return this.ops.receipt(
        c,
        actor,
        "GRANT",
        `${stationId}:${accountId}`,
        key,
        body,
        async () => {
          if (target.role !== "MANAGER") fail(409, "ACCOUNT_NOT_MANAGER");
          const g = await one(
            c,
            "SELECT * FROM station_grant WHERE station_id=? AND account_id=? FOR UPDATE",
            [stationId, accountId],
          );
          if (body.expectedVersion !== Number(g?.version || 0))
            fail(409, "VERSION_CONFLICT", "Phiên bản đã thay đổi.", {
              currentVersion: Number(g?.version || 0),
            });
          await rows(
            c,
            "INSERT INTO station_grant(account_id,station_id,enabled,can_resolve_session,can_verify_payment,version,changed_at,changed_by) VALUES(?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE enabled=VALUES(enabled),can_resolve_session=VALUES(can_resolve_session),can_verify_payment=VALUES(can_verify_payment),version=VALUES(version),changed_at=VALUES(changed_at),changed_by=VALUES(changed_by)",
            [
              accountId,
              stationId,
              body.enabled,
              body.canResolveSession,
              body.canVerifyPayment,
              Number(g?.version || 0) + 1,
              sqlTime(this.ops.now()),
              actor.id,
            ],
          );
          await this.ops.audit(
            c,
            actor.id,
            "GRANT_CHANGED",
            stationId,
            { stationId, accountId },
            correlation,
          );
          return {
            status: 200,
            body: this.grantView(
              await one(
                c,
                "SELECT * FROM station_grant WHERE station_id=? AND account_id=?",
                [stationId, accountId],
              ),
            ),
          };
        },
      );
    });
  }
  async prior(actor, operation, resource, key, body) {
    if (typeof key !== "string" || !/^[\x21-\x7e]{1,128}$/.test(key))
      fail(400, "VALIDATION_ERROR");
    const r = await one(
      this.pool,
      "SELECT * FROM request_receipt WHERE actor=? AND operation=? AND resource_id=? AND idempotency_key=?",
      [actor.id, operation, resource, key],
    );
    if (!r) return null;
    if (r.payload_hash !== stableHash(body)) fail(409, "KEY_REUSED");
    return { status: r.response_status, body: json(r.response) };
  }
  async requestGuard(c, actor, operation) {
    await rows(
      c,
      "INSERT IGNORE INTO request_guard(actor,operation) VALUES(?,?)",
      [actor.id, operation],
    );
    await one(
      c,
      "SELECT * FROM request_guard WHERE actor=? AND operation=? FOR UPDATE",
      [actor.id, operation],
    );
  }
  async target(c, type, id, lock = false) {
    const types = {
      STATION: ["station", "station_id"],
      PILLAR: ["pillar", "pillar_id"],
      PORT: ["port", "port_id"],
    };
    if (!types[type]) fail(400, "VALIDATION_ERROR");
    identifier(id);
    const [table, pk] = types[type],
      row = await one(
        c,
        `SELECT * FROM ${table} WHERE ${pk}=?${lock ? " FOR UPDATE" : ""}`,
        [id],
      );
    if (!row) fail(404, "NOT_FOUND");
    return {
      type,
      id,
      row,
      table,
      pk,
      stationId: row.station_id,
      version: Number(type === "STATION" ? row.config_version : row.version),
    };
  }
  async lockTarget(c, actor, type, id, cap) {
    const initial = await this.target(c, type, id);
    await this.ops.station(c, initial.stationId);
    await this.grant(c, actor, initial.stationId, cap);
    return this.target(c, type, id, true);
  }
  async ports(c, t) {
    return rows(
      c,
      `SELECT * FROM port WHERE ${t.type === "STATION" ? "station_id" : t.type === "PILLAR" ? "pillar_id" : "port_id"}=? ORDER BY port_id`,
      [t.id],
    );
  }
  async bump(c, t, status) {
    await rows(
      c,
      `UPDATE ${t.table} SET ${t.type === "STATION" ? "config_version" : "version"}=${t.type === "STATION" ? "config_version" : "version"}+1${status ? ",service_status=?" : ""} WHERE ${t.pk}=?`,
      status ? [status, t.id] : [t.id],
    );
    if (status)
      await rows(
        c,
        "UPDATE binding_revision SET revision=revision+1 WHERE singleton=1",
      );
    return t.version + 1;
  }
  async jobsForPort(c, p, exclude = null) {
    return rows(
      c,
      "SELECT * FROM maintenance_job WHERE station_id=? AND state<>'RESTORED' AND (target_type='STATION' OR (target_type='PILLAR' AND target_id=?) OR (target_type='PORT' AND target_id=?)) AND (? IS NULL OR job_id<>?)",
      [p.station_id, p.pillar_id, p.port_id, exclude, exclude],
    );
  }
  async bindings(sourceId) {
    if (!["charger-a", "charger-b"].includes(sourceId))
      fail(400, "VALIDATION_ERROR");
    return transaction(this.pool, async (c) => {
      const rev = await one(
        c,
        "SELECT revision FROM binding_revision WHERE singleton=1 FOR SHARE",
      );
      const ps = await rows(
        c,
        "SELECT * FROM port WHERE source_id=? ORDER BY device_id",
        [sourceId],
      );
      return {
        sourceId,
        revision: String(rev.revision),
        bindings: ps.map((p) => ({
          deviceId: p.device_id,
          portId: p.port_id,
          stationId: p.station_id,
          pillarId: p.pillar_id,
          serviceStatus: p.service_status,
        })),
      };
    });
  }
  async audit(actor, query) {
    this.admin(actor);
    if (!actor.auditRead) fail(403, "ACCESS_DENIED");
    fields(query, [
      "from",
      "to",
      "actorId",
      "action",
      "resourceId",
      "stationId",
      "limit",
      "cursor",
    ]);
    // Date keeps milliseconds; preserve the remaining three digits separately.
    const instant = (value) => {
      const match =
        typeof value === "string" &&
        value.match(
          /^(\d{4}-\d\d-\d\d)T\d\d:\d\d:\d\d(?:\.(\d{1,6}))?(?:Z|[+-]\d\d:\d\d)$/,
        );
      const millis = match ? Date.parse(value) : NaN;
      if (
        !Number.isFinite(millis) ||
        new Date(`${match[1]}T00:00:00Z`).toISOString().slice(0, 10) !==
          match[1]
      )
        fail(400, "VALIDATION_ERROR");
      if (
        new Date(millis).getUTCFullYear() < 1000 ||
        new Date(millis).getUTCFullYear() > 9999
      )
        fail(400, "VALIDATION_ERROR");
      const fraction = (match[2] || "").padEnd(6, "0");
      return `${new Date(millis).toISOString().slice(0, 19).replace("T", " ")}.${fraction}`;
    };
    const from = instant(query.from),
      to = instant(query.to);
    if (from >= to) fail(400, "VALIDATION_ERROR");
    const limit = query.limit === undefined ? 50 : Number(query.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      fail(400, "VALIDATION_ERROR");
    const filters = { from, to };
    for (const name of ["actorId", "action", "resourceId", "stationId"])
      if (query[name] !== undefined) filters[name] = text(query[name], 128);
    const filterHash = stableHash(filters);
    const station = `COALESCE(NULLIF(CASE WHEN JSON_TYPE(JSON_EXTRACT(a.details,'$.stationId'))='STRING' THEN JSON_UNQUOTE(JSON_EXTRACT(a.details,'$.stationId')) END,''),st.station_id,b.station_id,s.station_id,p.station_id,pl.station_id,j.station_id,i.station_id)`;
    const args = [from, to];
    let sql = `SELECT a.*,DATE_FORMAT(a.occurred_at,'%Y-%m-%d %H:%i:%s.%f') AS page_at,${station} AS resource_station_id,
      CASE WHEN st.station_id IS NOT NULL THEN 'STATION' WHEN b.booking_id IS NOT NULL THEN 'BOOKING' WHEN s.session_id IS NOT NULL THEN 'SESSION' WHEN p.port_id IS NOT NULL THEN 'PORT' WHEN pl.pillar_id IS NOT NULL THEN 'PILLAR' WHEN j.job_id IS NOT NULL THEN 'MAINTENANCE' WHEN i.incident_id IS NOT NULL THEN 'INCIDENT' ELSE 'OPERATIONS' END AS derived_resource_type
      FROM audit_log a LEFT JOIN station st ON st.station_id=a.resource_id LEFT JOIN booking b ON b.booking_id=a.resource_id LEFT JOIN charging_session s ON s.session_id=a.resource_id LEFT JOIN port p ON p.port_id=a.resource_id LEFT JOIN pillar pl ON pl.pillar_id=a.resource_id LEFT JOIN maintenance_job j ON j.job_id=a.resource_id LEFT JOIN incident i ON i.incident_id=a.resource_id WHERE a.occurred_at>=? AND a.occurred_at<?`;
    for (const [q, col] of [
      ["actorId", "actor"],
      ["action", "action"],
      ["resourceId", "resource_id"],
    ])
      if (filters[q] !== undefined) {
        sql += ` AND a.${col}=?`;
        args.push(filters[q]);
      }
    if (filters.stationId !== undefined) {
      sql += ` AND ${station}=?`;
      args.push(filters.stationId);
    }
    if (query.cursor !== undefined) {
      let cursor;
      try {
        if (
          typeof query.cursor !== "string" ||
          query.cursor.length > 2000 ||
          !/^[\w-]+$/.test(query.cursor)
        )
          throw new Error();
        cursor = JSON.parse(Buffer.from(query.cursor, "base64url").toString());
      } catch {
        fail(400, "VALIDATION_ERROR");
      }
      if (
        !cursor ||
        cursor.filterHash !== filterHash ||
        typeof cursor.at !== "string" ||
        !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{6}$/.test(cursor.at) ||
        typeof cursor.id !== "string" ||
        !/^[1-9]\d{0,19}$/.test(cursor.id) ||
        BigInt(cursor.id) > 18446744073709551615n
      )
        fail(400, "VALIDATION_ERROR");
      if (instant(`${cursor.at.replace(" ", "T")}Z`) !== cursor.at)
        fail(400, "VALIDATION_ERROR");
      sql +=
        " AND (a.occurred_at>? OR (a.occurred_at=? AND a.audit_id>CAST(? AS UNSIGNED)))";
      args.push(cursor.at, cursor.at, cursor.id);
    }
    // The database compares DATETIME(6) and unsigned BIGINT directly. Neither
    // Date conversion nor lexicographic ID comparison can change owner order.
    sql += ` ORDER BY a.occurred_at ASC,a.audit_id ASC LIMIT ${limit + 1}`;
    const data = await rows(this.pool, sql, args),
      items = data.slice(0, limit),
      last = items.at(-1);
    return {
      nextCursor:
        data.length > limit
          ? Buffer.from(
              JSON.stringify({
                at: last.page_at,
                id: String(last.audit_id),
                filterHash,
              }),
            ).toString("base64url")
          : null,
      items: items.map((r) => ({
        auditId: String(r.audit_id),
        source: "operations",
        occurredAt: `${r.page_at.replace(" ", "T")}Z`,
        actorId: r.actor,
        action: r.action,
        resourceType: json(r.details)?.resourceType || r.derived_resource_type,
        resourceId: r.resource_id,
        stationId: r.resource_station_id || null,
        resultCode: "OK",
        correlationId: r.correlation_id,
      })),
    };
  }
}
