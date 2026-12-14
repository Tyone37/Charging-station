import express from "express";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { auditPage } from "./audit.js";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const sameSecret = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
function tokenFrom(req) {
  const value = req.headers.cookie
    ?.split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith("ev_session="))
    ?.slice("ev_session=".length);
  return value && /^[A-Za-z0-9_-]{1,200}$/.test(value) ? value : null;
}
const operationsRoutes = [
  ["GET", /^\/stations(?:\/[^/]+)?$/],
  ["GET", /^\/bookings$/],
  ["POST", /^\/bookings$/],
  ["POST", /^\/bookings\/[^/]+\/(?:cancel|start)$/],
  ["GET", /^\/bookings\/[^/]+\/start-quote$/],
  ["GET", /^\/sessions\/[^/]+$/],
  ["POST", /^\/sessions\/[^/]+\/stop$/],
  ["GET", /^\/operator\/stations$/],
  ["POST", /^\/operator\/stations\/[^/]+\/tariffs$/],
  ["GET", /^\/operator\/sales$/],
  ["GET", /^\/admin\/stations\/[^/]+\/grants$/],
  ["GET", /^\/admin\/stations$/],
  ["GET", /^\/operator\/stations\/[^/]+\/config$/],
  ["POST", /^\/admin\/stations\/[^/]+\/grants\/[^/]+$/],
  ["POST", /^\/operator\/stations$/],
  ["POST", /^\/operator\/stations\/[^/]+\/(?:update|activate|pillars)$/],
  ["POST", /^\/operator\/pillars\/[^/]+\/(?:update|activate|ports)$/],
  ["POST", /^\/operator\/ports\/[^/]+\/(?:update|activate)$/],
  ["POST", /^\/operator\/changes\/(?:preview|commit)$/],
  ["GET", /^\/operator\/maintenance$/],
  ["POST", /^\/operator\/maintenance\/[^/]+\/restore$/],
  ["POST", /^\/operator\/bookings\/[^/]+\/cancel$/],
  ["GET", /^\/operator\/incidents(?:\/[^/]+)?$/],
  [
    "POST",
    /^\/operator\/incidents\/[^/]+\/(?:assign|evidence|source-refresh|resolve)$/,
  ],
  ["POST", /^\/operator\/sessions\/[^/]+\/stop$/],
];
const identityRoutes = [
  ["GET", /^\/admin\/accounts$/],
  ["POST", /^\/admin\/accounts$/],
  ["POST", /^\/admin\/accounts\/[^/]+\/(?:access|lock|unlock)$/],
];
const billingRoutes = [
  ["GET", /^\/operator\/collections\/summary$/],
  [
    "POST",
    /^\/operator\/payment-attempts\/[^/]+\/(?:evidence\/refresh|reconcile)$/,
  ],
];
export function createApp({
  upstream,
  internalKey,
  publicOrigin = "http://localhost:3000",
  secureCookie = false,
}) {
  const allowedOrigins = new Set(
    publicOrigin.split(",").map((o) => new URL(o.trim()).origin),
  );
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    req.correlationId = randomUUID();
    res.set({
      "X-Correlation-Id": req.correlationId,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    // No caller-controlled identity headers survive the public boundary.
    for (const key of Object.keys(req.headers))
      if (
        key.startsWith("x-internal-") ||
        key === "x-account-id" ||
        [
          "x-role",
          "x-auth-version",
          "x-station-create",
          "x-audit-read",
          "x-correlation-id",
          "x-service-name",
        ].includes(key)
      )
        delete req.headers[key];
    next();
  });
  app.use(express.json({ limit: "32kb" }));
  const error = (req, res, status, code, message) =>
    res
      .status(status)
      .json({ code, message, correlationId: req.correlationId });
  const reply = (req, res, result) => {
    if (result.status === 204) return res.status(204).end();
    const body = result.body || {};
    return res
      .status(result.status)
      .json(
        result.status >= 400
          ? { ...body, correlationId: req.correlationId }
          : body,
      );
  };
  function sourceOkay(req) {
    let origin = req.get("Origin");
    if (!origin && req.get("Referer")) {
      try {
        origin = new URL(req.get("Referer")).origin;
      } catch {}
    }
    return (
      !!origin &&
      allowedOrigins.has(origin) &&
      req.get("Sec-Fetch-Site") !== "cross-site"
    );
  }
  const cookie = (token, expiresAt) =>
    `ev_session=${token}; Path=/; HttpOnly; SameSite=Strict${secureCookie ? "; Secure" : ""}; ${token ? `Expires=${new Date(expiresAt).toUTCString()}` : "Max-Age=0"}`;
  const context = (req, user) => ({
    "X-Internal-Key": internalKey,
    "X-Account-Id": user.accountId,
    "X-Role": user.role,
    "X-Auth-Version": String(user.authVersion || 0),
    "X-Station-Create": user.flags?.stationCreate === true ? "true" : "false",
    "X-Audit-Read": user.flags?.auditRead === true ? "true" : "false",
    "X-Service-Name": "gateway",
    "X-Correlation-Id": req.correlationId,
    ...(req.get("Idempotency-Key")
      ? { "Idempotency-Key": req.get("Idempotency-Key") }
      : {}),
  });
  const identity = (req, path, body) =>
    upstream("identity", path, {
      method: "POST",
      body,
      headers: {
        "X-Internal-Key": internalKey,
        "X-Correlation-Id": req.correlationId,
      },
    });
  app.get("/health", async (_req, res) => {
    const checks = await Promise.all(
      ["identity", "operations", "billing"].map((service) =>
        upstream(service, "/health"),
      ),
    );
    const ready = checks.every((result) => result.status === 200);
    res.status(ready ? 200 : 503).json({ status: ready ? "UP" : "STARTING" });
  });
  app.post("/api/v1/auth/login", async (req, res) => {
    if (!sourceOkay(req))
      return error(
        req,
        res,
        403,
        "SOURCE_REJECTED",
        "Nguồn yêu cầu không hợp lệ.",
      );
    const result = await identity(req, "/api/v1/auth/login", req.body);
    res.set("Cache-Control", "no-store");
    if (result.status !== 200) return reply(req, res, result);
    const { token, expiresAt, accountId, role, csrfToken, authVersion, flags } =
      result.body;
    res.set("Set-Cookie", cookie(token, expiresAt));
    return res.json({ accountId, role, csrfToken, authVersion, flags });
  });
  app.post("/api/v1/auth/register", async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!sourceOkay(req))
      return error(
        req,
        res,
        403,
        "SOURCE_REJECTED",
        "Nguồn yêu cầu không hợp lệ.",
      );
    return reply(
      req,
      res,
      await identity(req, "/api/v1/auth/register", req.body),
    );
  });
  app.use("/api/v1", async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const write = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    if (write && !sourceOkay(req))
      return error(
        req,
        res,
        403,
        "SOURCE_REJECTED",
        "Nguồn yêu cầu không hợp lệ.",
      );
    const token = tokenFrom(req);
    const result = token
      ? await identity(req, "/internal/v1/sessions/validate", { token })
      : { status: 401 };
    if (result.status !== 200) {
      if (
        req.method === "POST" &&
        req.path === "/auth/logout" &&
        result.status === 401
      ) {
        res.set("Set-Cookie", cookie("", 0));
        return res.status(204).end();
      }
      if (result.status === 503) return reply(req, res, result);
      return error(
        req,
        res,
        401,
        "SESSION_REQUIRED",
        "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
      );
    }
    req.user = result.body;
    req.sessionToken = token;
    if (write && !sameSecret(req.get("X-CSRF-Token"), req.user.csrfToken))
      return error(
        req,
        res,
        403,
        "CSRF_REJECTED",
        "Phiên bảo mật không hợp lệ. Vui lòng tải lại trang.",
      );
    next();
  });
  app.get("/api/v1/auth/me", (req, res) => res.json(req.user));
  app.post("/api/v1/auth/logout", async (req, res) => {
    const result = await identity(req, "/api/v1/auth/logout", {
      token: req.sessionToken,
    });
    if (result.status < 400) res.set("Set-Cookie", cookie("", 0));
    reply(req, res, result);
  });
  app.get("/api/v1/admin/audit", async (req, res) => {
    if (req.user.role !== "ADMIN" || req.user.flags?.auditRead !== true)
      return error(
        req,
        res,
        403,
        "ACCESS_DENIED",
        "Bạn chưa được cấp quyền tra cứu nhật ký.",
      );
    try {
      res.json(
        await auditPage({
          query: req.query,
          actorId: req.user.accountId,
          internalKey,
          read: (service, query) =>
            upstream(service, `/internal/v1/audit?${query}`, {
              headers: context(req, req.user),
            }),
        }),
      );
    } catch (e) {
      return error(
        req,
        res,
        e.status || 503,
        e.code || "DEPENDENCY_UNAVAILABLE",
        e.message,
      );
    }
  });
  async function invoiceFor(req, session, includeAttempts = false) {
    const eligible =
      session &&
      session.finalizedAt &&
      ["COMPLETED", "INTERRUPTED"].includes(session.status);
    if (!eligible) return { invoiceState: "NOT_ELIGIBLE" };
    const query = new URLSearchParams({
      bookingId: session.bookingId,
      stationId: session.stationId,
    });
    const result = await upstream(
      "billing",
      `/internal/v1/billing/by-session/${encodeURIComponent(session.sessionId)}?${query}`,
      { headers: context(req, req.user) },
    );
    if (result.status === 503 || result.status >= 500)
      return { invoiceState: "TEMP_UNAVAILABLE" };
    if (result.status !== 200) return { failure: result };
    return result.body.invoice
      ? {
          invoiceState: "AVAILABLE",
          invoice: result.body.invoice,
          ...(includeAttempts
            ? { paymentAttempts: result.body.paymentAttempts || [] }
            : {}),
        }
      : { invoiceState: "PENDING_CREATION" };
  }
  app.get("/api/v1/bookings/:id", async (req, res) => {
    const result = await upstream(
      "operations",
      `/api/v1/bookings/${encodeURIComponent(req.params.id)}`,
      { headers: context(req, req.user) },
    );
    if (result.status !== 200) return reply(req, res, result);
    const { sessionStatus, finalizedAt, ...booking } = result.body;
    const view = await invoiceFor(req, { ...booking, status: sessionStatus, finalizedAt });
    if (view.failure) return reply(req, res, view.failure);
    res.json({ ...booking, invoiceState: view.invoiceState });
  });
  app.get("/api/v1/sessions/:id/invoice", async (req, res) => {
    const result = await upstream(
      "operations",
      `/api/v1/sessions/${encodeURIComponent(req.params.id)}`,
      { headers: context(req, req.user) },
    );
    if (result.status !== 200) return reply(req, res, result);
    const view = await invoiceFor(req, result.body);
    return view.failure ? reply(req, res, view.failure) : res.json(view);
  });
  app.get("/api/v1/operator/sales/:id", async (req, res) => {
    const result = await upstream(
      "operations",
      `/internal/v1/operator/sales/${encodeURIComponent(req.params.id)}`,
      { headers: context(req, req.user) },
    );
    if (result.status !== 200) return reply(req, res, result);
    const view = await invoiceFor(req, result.body.session, true);
    return view.failure
      ? reply(req, res, view.failure)
      : res.json({ ...result.body, ...view });
  });
  app.use("/api/v1", async (req, res) => {
    const suffix = req.path;
    const isBilling =
      (["GET", "POST"].includes(req.method) &&
        /^\/invoices\/[^/]+\/payment-attempts$/.test(suffix)) ||
      billingRoutes.some(
        ([method, pattern]) => method === req.method && pattern.test(suffix),
      );
    const isIdentity = identityRoutes.some(
      ([method, pattern]) => method === req.method && pattern.test(suffix),
    );
    const isOperations = operationsRoutes.some(
      ([method, pattern]) => method === req.method && pattern.test(suffix),
    );
    if (!isBilling && !isOperations && !isIdentity)
      return error(req, res, 404, "NOT_FOUND", "Không tìm thấy tài nguyên.");
    const query = req.originalUrl.includes("?")
      ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
      : "";
    const result = await upstream(
      isBilling ? "billing" : isIdentity ? "identity" : "operations",
      `/api/v1${suffix}${query}`,
      {
        method: req.method,
        headers: context(req, req.user),
        ...(req.method === "POST" ? { body: req.body || {} } : {}),
      },
    );
    reply(req, res, result);
  });
  app.use(express.static(publicDir, { index: "index.html", maxAge: 0 }));
  app.use((req, res) =>
    error(req, res, 404, "NOT_FOUND", "Không tìm thấy tài nguyên."),
  );
  app.use((err, req, res, _next) => {
    if (err.type === "entity.parse.failed" || err.type === "entity.too.large")
      return error(
        req,
        res,
        400,
        "VALIDATION_ERROR",
        "Nội dung yêu cầu không hợp lệ.",
      );
    console.error("Gateway request failed:", err.message);
    error(
      req,
      res,
      503,
      "DEPENDENCY_UNAVAILABLE",
      "Dịch vụ tạm thời chưa sẵn sàng.",
    );
  });
  return app;
}
