import express from "express";
import { installIoT } from "./iot.js";
import { randomUUID, timingSafeEqual, createHmac } from "node:crypto";
import { ApiError, fail, identifier, verifySource } from "./domain.js";
import { Operations } from "./operations.js";
import { DeviceEvents } from "./events.js";
import { installManagement, stationConfig, adminStations } from "./p2.js";
import { Workers } from "./workers.js";
import { SmartFeatures } from "./smart.js";
import { installRfidAdmin } from "./rfid.js";

export const sameSecret = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
export function createApp(
  pool,
  { env = process.env, now, fetchImpl = fetch } = {},
) {
  const ops = new Operations(pool, { now }),
    events = new DeviceEvents(ops),
    app = express();
  const management = installManagement(ops, events, { env, fetchImpl });
  management.workers = new Workers(ops, events, { env, fetchImpl });
  const smart = new SmartFeatures(ops);
  ops.smart = smart;
  ops.revenue = async (actor, stationIds, from, to, buckets) => {
    if (!stationIds.length) return new Map();
    try {
      const response = await fetchImpl((env.BILLING_URL || "http://billing:8081")+"/internal/v1/collections/revenue", {
        method:"POST",
        headers:{"Content-Type":"application/json","X-Internal-Key":env.INTERNAL_KEY,
          "X-Service-Name":"operations","X-Account-Id":actor.id,"X-Role":actor.role},
        body:JSON.stringify({stationIds,from,to,buckets}),signal:AbortSignal.timeout(5000)
      });
      if (!response.ok) throw Error();
      const result = new Map();
      const scope = new Set(stationIds);
      for (const row of await response.json()) {
        if (!scope.has(row.stationId) || result.has(row.stationId) ||
            !Array.isArray(row.buckets) || row.buckets.length !== buckets ||
            ![row.paid,row.debt,row.billed,...row.buckets].every(n=>/^\d+$/.test(n) && Number.isSafeInteger(Number(n))))
          throw Error();
        result.set(row.stationId,row);
      }
      return result;
    } catch {
      fail(503,"BILLING_UNAVAILABLE","Chưa lấy được số thực thu từ Billing. Vui lòng thử lại.");
    }
  };
  ops.debtCheck = async (id) => {
    try {
      const r = await fetchImpl((env.BILLING_URL || "http://billing:8081")+"/internal/v1/wallet/debt", {
        headers:{"X-Internal-Key":env.INTERNAL_KEY,"X-Account-Id":id,"X-Role":"CUSTOMER"},
        signal:AbortSignal.timeout(3000)
      });
      if (!r.ok) throw Error();
      const {blocked} = await r.json();
      if(typeof blocked !== "boolean") throw Error();
      return blocked;
    } catch {
      fail(503,"BILLING_UNAVAILABLE","Chưa kiểm tra được công nợ. Vui lòng thử lại sau.");
    }
  };
  const keys = {
    "charger-a": env.CHARGER_A_KEY,
    "charger-b": env.CHARGER_B_KEY,
  };
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    req.correlationId = req.get("X-Correlation-Id") || randomUUID();
    res.set("X-Correlation-Id", req.correlationId);
    next();
  });
  app.get("/health", async (req, res) => {
    await pool.query("SELECT 1");
    res.json({ status: "UP", service: "operations" });
  });
  app.use(
    express.json({
      limit: "128kb",
      verify: (req, res, buffer) => {
        req.rawBody = buffer;
      },
    }),
  );
  installIoT(app, ops, env, events);
  app.post("/internal/v1/charger/events", async (req, res) => {
    const source = verifySource(
      req.headers,
      req.rawBody || Buffer.alloc(0),
      req.method,
      req.path,
      keys,
      ops.now(),
    );
    const result = await events.process(source, req.body);
    res.status(result.status).json(result.body);
  });
  app.get("/internal/v1/device-bindings", async (req, res) => {
    const path = `/internal/v1/device-bindings?sourceId=${encodeURIComponent(req.query.sourceId || "")}`;
    if (req.originalUrl !== path) fail(400, "VALIDATION_ERROR");
    let source;
    try {
      source = verifySource(
        req.headers,
        Buffer.alloc(0),
        "GET",
        path,
        keys,
        ops.now(),
      );
    } catch (e) {
      if (e.status === 401) e.code = "SOURCE_AUTH_REQUIRED";
      throw e;
    }
    if (source !== req.query.sourceId) fail(403, "SOURCE_BINDING_MISMATCH");
    const raw = JSON.stringify(await management.bindings(source)),
      sentAt = new Date(ops.now()).toISOString();
    res
      .set({
        "X-Source-Id": source,
        "X-Sent-At": sentAt,
        "X-Signature": createHmac("sha256", keys[source])
          .update(`${sentAt}\nGET\n${path}\n${raw}`)
          .digest("hex"),
      })
      .type("json")
      .send(raw);
  });
  app.use((req, res, next) => {
    if (!sameSecret(req.get("X-Internal-Key"), env.INTERNAL_KEY))
      fail(401, "INTERNAL_UNAUTHORIZED", "Yêu cầu nội bộ chưa được xác thực.");
    req.actor = {
      id: req.get("X-Account-Id"),
      role: (req.get("X-Role") || "").toUpperCase(),
      stationCreate: req.get("X-Station-Create") === "true",
      auditRead: req.get("X-Audit-Read") === "true",
    };
    if (
      !req.actor.id ||
      !["CUSTOMER", "MANAGER", "ADMIN"].includes(req.actor.role)
    )
      fail(401, "SESSION_REQUIRED", "Vui lòng đăng nhập.");
    if (req.method === "POST") {
      req.body = req.body ?? {};
      if (typeof req.body !== "object" || Array.isArray(req.body))
        fail(400, "VALIDATION_ERROR", "Cần nội dung JSON hợp lệ.");
    }
    identifier(req.actor.id);
    next();
  });
  const get = (path, handler) =>
    app.get(path, async (req, res) => res.json(await handler(req)));
  const write = (path, handler) =>
    app.post(path, async (req, res) => {
      const result = await handler(req);
      res.status(result.status).json(result.body);
    });
  get("/internal/v1/wallet-check",async r=>{
    const [active]=await pool.execute("SELECT 1 FROM charging_session WHERE open_customer=?",[r.actor.id]);
    return {allowed: !active.length && !await ops.unsettled(pool,r.actor.id)};
  });
  get("/api/v1/iot/monitor",r=>ops.espMonitor(r.actor));
  get("/api/v1/iot/output/:id",r=>ops.demoOutput(r.params.id));
  const internalCaller = (r, allowed) => {
    if (!allowed.includes(r.get("X-Service-Name"))) fail(403, "ACCESS_DENIED");
  };
  get("/internal/v1/authorization/stations", (r) => {
    internalCaller(r, ["billing", "gateway"]);
    return management.authorizedStations(r.actor, r.query);
  });
  app.post("/internal/v1/authorization/check", async (r, res) => {
    internalCaller(r, ["billing", "gateway"]);
    res.json(await management.check(r.actor, r.body));
  });
  get("/internal/v1/audit", (r) => {
    internalCaller(r, ["gateway"]);
    return management.audit(r.actor, r.query);
  });
  installRfidAdmin(app, ops);
  get("/api/v1/admin/stations", (r) =>
    adminStations(management, r.actor, r.query),
  );
  get("/api/v1/admin/stations/:id/grants", (r) =>
    management.grants(r.actor, r.params.id, r.query),
  );
  write("/api/v1/admin/stations/:id/grants/:accountId", (r) =>
    management.setGrant(
      r.actor,
      r.params.id,
      r.params.accountId,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  get("/api/v1/operator/stations/:id/config", (r) =>
    stationConfig(management, r.actor, r.params.id),
  );
  get("/api/v1/admin/stations/:id/config", (r) =>
    stationConfig(management, r.actor, r.params.id, { allowAdmin: true }),
  );
  for (const [path, type] of [
    ["stations", "STATION"],
    ["pillars", "PILLAR"],
    ["ports", "PORT"],
  ]) {
    write(`/api/v1/admin/${path}/:id/update`, (r) =>
      management.updateCatalog(
        r.actor,
        type,
        r.params.id,
        r.get("Idempotency-Key"),
        r.body,
        r.correlationId,
        { allowAdmin: true },
      ),
    );
    write(`/api/v1/admin/${path}/:id/activate`, (r) =>
      management.activate(
        r.actor,
        type,
        r.params.id,
        r.get("Idempotency-Key"),
        r.body,
        r.correlationId,
        { allowAdmin: true },
      ),
    );
  }
  write("/api/v1/admin/stations/:id/pillars", (r) =>
    management.createChild(
      r.actor,
      "PILLAR",
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
      { allowAdmin: true },
    ),
  );
  write("/api/v1/admin/pillars/:id/ports", (r) =>
    management.createChild(
      r.actor,
      "PORT",
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
      { allowAdmin: true },
    ),
  );
  write("/api/v1/admin/changes/preview", (r) =>
    management.preview(
      r.actor,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
      { allowAdmin: true },
    ),
  );
  write("/api/v1/admin/changes/commit", (r) =>
    management.commit(
      r.actor,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
      { allowAdmin: true },
    ),
  );
  write("/api/v1/admin/maintenance/:id/restore", (r) =>
    management.restore(
      r.actor,
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
      { allowAdmin: true },
    ),
  );
  write("/api/v1/operator/stations", (r) =>
    management.createStation(
      r.actor,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  for (const [path, type] of [
    ["stations", "STATION"],
    ["pillars", "PILLAR"],
    ["ports", "PORT"],
  ]) {
    write(`/api/v1/operator/${path}/:id/update`, (r) =>
      management.updateCatalog(
        r.actor,
        type,
        r.params.id,
        r.get("Idempotency-Key"),
        r.body,
        r.correlationId,
      ),
    );
    write(`/api/v1/operator/${path}/:id/activate`, (r) =>
      management.activate(
        r.actor,
        type,
        r.params.id,
        r.get("Idempotency-Key"),
        r.body,
        r.correlationId,
      ),
    );
  }
  write("/api/v1/operator/stations/:id/pillars", (r) =>
    management.createChild(
      r.actor,
      "PILLAR",
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  write("/api/v1/operator/pillars/:id/ports", (r) =>
    management.createChild(
      r.actor,
      "PORT",
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  write("/api/v1/operator/changes/preview", (r) =>
    management.preview(
      r.actor,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  write("/api/v1/operator/changes/commit", (r) =>
    management.commit(
      r.actor,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  get("/api/v1/operator/maintenance", (r) =>
    management.maintenance(r.actor, r.query),
  );
  write("/api/v1/operator/maintenance/:id/restore", (r) =>
    management.restore(
      r.actor,
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  write("/api/v1/operator/bookings/:id/cancel", (r) =>
    management.operatorCancel(
      r.actor,
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  get("/api/v1/operator/incidents", (r) =>
    management.incidents(r.actor, r.query),
  );
  get("/api/v1/operator/incidents/:id", (r) =>
    management.incidentDetail(r.actor, r.params.id),
  );
  for (const [path, method] of [
    ["assign", "assign"],
    ["evidence", "evidence"],
    ["source-refresh", "sourceRefresh"],
    ["resolve", "resolve"],
  ])
    write(`/api/v1/operator/incidents/:id/${path}`, (r) =>
      management[method](
        r.actor,
        r.params.id,
        r.get("Idempotency-Key"),
        r.body,
        r.correlationId,
      ),
    );
  write("/api/v1/operator/sessions/:id/stop", (r) =>
    management.operatorStop(
      r.actor,
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  get("/api/v1/stations", (r) => ops.stations(r.query));
  get("/api/v1/stations/:id", (r) => ops.stationDetail(r.params.id, r.query));
  get("/api/v1/ports/:id/walk-in-quote", r => ops.walkInQuote(r.actor, r.params.id));
  get("/api/v1/bookings", async (r) => ({
    ...await ops.listBookings(r.actor, r.query), serverTime:new Date(ops.now()).toISOString(),
  }));
  get("/api/v1/bookings/:id", (r) => ops.bookingDetail(r.actor, r.params.id));
  write("/api/v1/bookings", (r) =>
    ops.createBooking(
      r.actor,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  write("/api/v1/waitlist", (r) =>
    smart.joinWaitlist(
      r.actor,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  get("/api/v1/waitlist", (r) => smart.listWaitlist(r.actor));
  write("/api/v1/waitlist/:id/cancel", (r) =>
    smart.cancelWaitlist(r.actor, r.params.id),
  );
  get("/api/v1/notifications", (r) => smart.listNotifications(r.actor, r.query));
  write("/api/v1/notifications/read-all", (r) =>
    smart.markAllNotificationsRead(r.actor),
  );
  write("/api/v1/notifications/clear", (r) =>
    smart.clearNotifications(r.actor, r.body || {}),
  );
  write("/api/v1/notifications/:id/read", (r) =>
    smart.markNotificationRead(r.actor, r.params.id),
  );
  write("/api/v1/notifications/:id/delete", (r) =>
    smart.deleteNotification(r.actor, r.params.id),
  );
  get("/api/v1/operator/analytics/power", r=>smart.livePower(r.actor,r.query));
  get("/api/v1/operator/analytics/utilization", (r) =>
    smart.utilizationAnalytics(r.actor, r.query),
  );
  write("/api/v1/bookings/:id/cancel", (r) =>
    ops.cancel(
      r.actor,
      r.params.id,
      r.get("Idempotency-Key"),
      r.body || {},
      r.correlationId,
    ),
  );
  get("/api/v1/bookings/:id/extension-quote", (r) =>
    ops.extendBooking(r.actor,r.params.id));
  write("/api/v1/bookings/:id/extend", (r) =>
    ops.extendBooking(r.actor,r.params.id,r.get("Idempotency-Key"),r.body || {},r.correlationId));
  get("/api/v1/bookings/:id/start-quote", (r) =>
    ops.startQuote(r.actor, r.params.id),
  );
  write("/api/v1/bookings/:id/start", (r) =>
    ops.start(
      r.actor,
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  get("/api/v1/sessions/:id", (r) => ops.sessionDetail(r.actor, r.params.id));
  write("/api/v1/sessions/:id/stop", (r) =>
    ops.stop(
      r.actor,
      r.params.id,
      r.get("Idempotency-Key"),
      r.body || {},
      r.correlationId,
    ),
  );
  write("/api/v1/sessions/:id/report", (r) =>
    smart.reportSessionIncident(r.actor, r.params.id, r.body || {}),
  );
  get("/api/v1/operator/reports", (r) =>
    smart.listCustomerReports(r.actor, r.query),
  );
  write("/api/v1/operator/reports/:id/acknowledge", (r) =>
    smart.acknowledgeCustomerReport(r.actor, r.params.id),
  );
  write("/api/v1/operator/reports/:id/respond", (r) =>
    smart.respondCustomerReport(
      r.actor,
      r.params.id,
      r.body || {},
      r.correlationId,
    ),
  );
  write("/api/v1/operator/reports/:id/delete", (r) =>
    smart.deleteCustomerReport(r.actor, r.params.id, r.correlationId),
  );
  get("/api/v1/operator/stations", (r) => ops.operatorStations(r.actor));
  get("/api/v1/operator/stations/:id/tariffs", (r) =>
    ops.tariffHistory(r.actor, r.params.id),
  );
  write("/api/v1/operator/stations/:id/tariffs", (r) =>
    ops.tariff(
      r.actor,
      r.params.id,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
  );
  get("/api/v1/operator/sales", (r) => ops.sales(r.actor, r.query));
  get("/api/v1/operator/sales/:id", (r) =>
    ops.saleDetail(r.actor, r.params.id),
  );
  get("/internal/v1/operator/sales/:id", (r) =>
    ops.saleDetail(r.actor, r.params.id),
  );
  app.use((req, res) =>
    res.status(404).json({
      code: "NOT_FOUND",
      message: "Không tìm thấy.",
      correlationId: req.correlationId,
    }),
  );
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof SyntaxError && error.status === 400)
      error = new ApiError(400, "VALIDATION_ERROR", "JSON không hợp lệ.");
    if (error.type === "entity.too.large")
      error = new ApiError(413, "VALIDATION_ERROR", "Nội dung quá lớn.");
    if (!(error instanceof ApiError)) {
      console.error(
        JSON.stringify({
          service: "operations",
          correlationId: req.correlationId,
          error: error.message,
        }),
      );
      error = new ApiError(
        503,
        "DEPENDENCY_UNAVAILABLE",
        "Dịch vụ tạm thời chưa sẵn sàng.",
      );
    }
    res.status(error.status).json({
      code: error.code,
      message: error.message,
      correlationId: req.correlationId,
      ...(error.details ? { details: error.details } : {}),
    });
  });
  return { app, ops, events, management };
}
