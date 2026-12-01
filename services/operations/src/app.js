import express from "express";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { ApiError, fail, identifier, verifySource } from "./domain.js";
import { Operations } from "./operations.js";
import { DeviceEvents } from "./events.js";

export const sameSecret = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
export function createApp(pool, { env = process.env, now } = {}) {
  const ops = new Operations(pool, { now }),
    events = new DeviceEvents(ops),
    app = express();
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
  app.use((req, res, next) => {
    if (!sameSecret(req.get("X-Internal-Key"), env.INTERNAL_KEY))
      fail(401, "INTERNAL_UNAUTHORIZED", "Yêu cầu nội bộ chưa được xác thực.");
    req.actor = {
      id: req.get("X-Account-Id"),
      role: (req.get("X-Role") || "").toUpperCase(),
    };
    if (!req.actor.id || !["CUSTOMER", "MANAGER"].includes(req.actor.role))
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
  get("/api/v1/stations", (r) => ops.stations(r.query));
  get("/api/v1/stations/:id", (r) => ops.stationDetail(r.params.id, r.query));
  get("/api/v1/bookings", (r) => ops.listBookings(r.actor, r.query));
  get("/api/v1/bookings/:id", (r) => ops.bookingDetail(r.actor, r.params.id));
  write("/api/v1/bookings", (r) =>
    ops.createBooking(
      r.actor,
      r.get("Idempotency-Key"),
      r.body,
      r.correlationId,
    ),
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
  get("/api/v1/operator/stations", (r) => ops.operatorStations(r.actor));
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
    res
      .status(404)
      .json({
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
    res
      .status(error.status)
      .json({
        code: error.code,
        message: error.message,
        correlationId: req.correlationId,
        ...(error.details ? { details: error.details } : {}),
      });
  });
  return { app, ops, events };
}
