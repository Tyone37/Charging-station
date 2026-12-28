import express from "express";
import {identityControl} from "./identity-control.js";
import { installGps } from "./gps.js";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { auditPage } from "./audit.js";
import { generateInvoicePdfBuffer } from "./invoice-pdf.js";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const uploadsDir = process.env.STATION_UPLOADS_DIR || fileURLToPath(new URL("../uploads/stations/", import.meta.url));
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
  ["GET", /^\/admin\/rfid\/requests$/],
  ["POST", /^\/admin\/rfid\/reset-lost$/],
  ["GET", /^\/my-card$/],
  ["POST", /^\/my-card\/(request|design|activate|lock|unlock|lost)$/],
  ["GET", /^\/iot\/monitor$/],
  ["GET", /^\/iot\/output\/[\w-]+$/],
  ["GET", /^\/ports\/[^/]+\/walk-in-quote$/],
  ["GET", /^\/stations(?:\/[^/]+)?$/],
  ["GET", /^\/bookings$/],
  ["POST", /^\/bookings$/],
  ["POST", /^\/waitlist$/],
  ["POST", /^\/bookings\/[^/]+\/(?:cancel|start|extend)$/],
  ["GET", /^\/bookings\/[^/]+\/(?:start|extension)-quote$/],
  ["GET", /^\/waitlist$/],
  ["POST", /^\/waitlist\/[^/]+\/cancel$/],
  ["GET", /^\/notifications$/],
  ["POST", /^\/notifications\/read-all$/],
  ["POST", /^\/notifications\/clear$/],
  ["POST", /^\/notifications\/[^/]+\/read$/],
  ["POST", /^\/notifications\/[^/]+\/delete$/],
  ["GET", /^\/sessions\/[^/]+$/],
  ["POST", /^\/sessions\/[^/]+\/(?:stop|report)$/],
  ["GET", /^\/operator\/reports$/],
  ["POST", /^\/operator\/reports\/[^/]+\/(?:acknowledge|respond|delete)$/],
  ["GET", /^\/operator\/analytics\/utilization$/],
  ["GET", /^\/operator\/stations$/],
  ["GET", /^\/operator\/stations\/[^/]+\/tariffs$/],
  ["POST", /^\/operator\/stations\/[^/]+\/tariffs$/],
  ["GET", /^\/operator\/sales$/],
  ["GET", /^\/admin\/stations\/[^/]+\/grants$/],
  ["GET", /^\/admin\/stations\/[^/]+\/config$/],
  ["GET", /^\/admin\/stations$/],
  ["POST", /^\/admin\/stations\/[^/]+\/(?:update|activate|pillars)$/],
  ["POST", /^\/admin\/pillars\/[^/]+\/(?:update|activate|ports)$/],
  ["POST", /^\/admin\/ports\/[^/]+\/(?:update|activate)$/],
  ["POST", /^\/admin\/changes\/(?:preview|commit)$/],
  ["POST", /^\/admin\/maintenance\/[^/]+\/restore$/],
  ["GET", /^\/admin\/rfid\/cards$/],
  ["POST", /^\/admin\/rfid\/pair(?:\/cancel)?$/],
  ["POST", /^\/admin\/rfid\/cards\/[^/]+\/(?:disable|enable|unlink)$/],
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
  ["POST", /^\/invoices\/[^/]+\/rating$/],
  ["GET", /^\/operator\/ratings$/],
  ["GET", /^\/wallet$/],
  ["POST", /^\/wallet\/(security|refunds)$/],
  ["GET", /^\/admin\/wallets$/],
  ["POST", /^\/admin\/wallets\/(status|reminders)$/],
  ["POST", /^\/wallet\/(topups|pay-all|pay\/[\w-]+)$/],
  ["GET", /^\/operator\/collections\/(?:summary|details)$/],
  [
    "POST",
    /^\/operator\/payment-attempts\/[^/]+\/(?:evidence\/refresh|reconcile)$/,
  ],
];
export function createApp({
  upstream,
  internalKey,
  paymentUrl = process.env.PAYMENT_SERVICE,
  publicOrigin = "http://localhost:3000",
  secureCookie = false,
  googleMapsApiKey = "",
}) {
  const allowedOrigins = new Set(
    publicOrigin.split(",").map((o) => new URL(o.trim()).origin),
  );
  async function routeFetch(path) {
    for (const host of ["https://routing.openstreetmap.de/routed-car", "https://router.project-osrm.org"]) {
      try {
        const r = await fetch(host + path,{signal:AbortSignal.timeout(7000)});
        const data = await r.json();
        if (r.ok && data.code === "Ok") return data;
      } catch {}
    }
    throw new Error("Routing unavailable");
  }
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
        "default-src 'self'; script-src 'self' https://maps.googleapis.com https://maps.gstatic.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https://*.googleapis.com https://*.gstatic.com https://*.google.com https://*.ggpht.com https://*.tile.openstreetmap.org https://tile.openstreetmap.org; connect-src 'self' https://maps.googleapis.com https://*.googleapis.com https://maps.gstatic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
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
  const jsonSmall = express.json({ limit: "32kb" });
  const jsonUpload = express.json({ limit: "6mb" });
  app.use((req, res, next) =>
    req.path === "/api/v1/operator/stations/upload-image" ||
    req.path === "/api/v1/admin/stations/upload-image"
      ? jsonUpload(req, res, next)
      : jsonSmall(req, res, next),
  );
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
  const canCreateStation = (user) =>
    user.role === "MANAGER" && user.flags?.stationCreate === true;
  const context = (req, user) => ({
    "X-Internal-Key": internalKey,
    "X-Account-Id": user.accountId,
    "X-Role": user.role,
    "X-Auth-Version": String(user.authVersion || 0),
    "X-Station-Create": canCreateStation(user) ? "true" : "false",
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
  app.post("/devices/:id/exchange", async (req,res) => {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(req.params.id)) return res.sendStatus(400);
    const result = await upstream("operations", "/devices/" + req.params.id + "/exchange", {
      method:"POST", headers:{"Authorization":req.get("Authorization") || ""}, body:req.body,
    });
    reply(req,res,result);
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
  let nextProbe = 0;
  const dockerIdentity=identityControl(upstream);
  app.post("/api/v1/operator/analytics/identity", async (req,res)=>{
    if (!["MANAGER","ADMIN"].includes(req.user.role)) return error(req,res,403,"ACCESS_DENIED","Không đủ quyền.");
    const {id,enabled}=req.body||{};
    if (typeof id!=="string" || typeof enabled!=="boolean")
      return error(req,res,400,"INVALID_INSTANCE","Thông tin instance không hợp lệ.");
    return reply(req,res,await dockerIdentity.change(req.user,{id,enabled}));
  });
  app.get("/api/v1/operator/analytics/traffic", async (req,res)=>{
    if (!["MANAGER","ADMIN"].includes(req.user.role)) return error(req,res,403,"ACCESS_DENIED","Không đủ quyền.");
    res.json(await dockerIdentity.status(req.user));
  });
  app.post("/api/v1/operator/analytics/probe", async (req,res)=>{
    if (!["MANAGER","ADMIN"].includes(req.user.role)) return error(req,res,403,"ACCESS_DENIED","Không đủ quyền.");
    if (Date.now()<nextProbe) return error(req,res,429,"PROBE_BUSY","Vui lòng chờ 5 giây trước khi thử lại.");
    nextProbe=Date.now()+5000;
    const results=await Promise.all(Array.from({length:10},async ()=>{
      const route=[];
      const result=await upstream("identity","/health",{onDispatch:id=>route.push(id)});
      return {route,ok:result.status===200};
    }));
    res.json({results});
  });
  app.get("/api/v1/operator/analytics/power", async(req,res)=>{
    if (!["MANAGER","ADMIN"].includes(req.user.role)) return error(req,res,403,"ACCESS_DENIED","Không đủ quyền.");
    const stationId=encodeURIComponent(req.query.stationId||"");
    return reply(req,res,await upstream("operations","/api/v1/operator/analytics/power?stationId="+stationId,
      {headers:context(req,req.user)}));
  });
  app.use("/api/v1/operator/sales", (req, res, next) => {
    if (req.user.role !== "MANAGER")
      return error(req, res, 403, "ACCESS_DENIED", "Chỉ quản lý được tra cứu giao dịch.");
    next();
  });
  app.locals.phone = installGps(app);
  app.get("/api/v1/driving-route", async (req,res) => {
    const values = ["lng","lat","toLng","toLat"].map(k=>Number(req.query[k]));
    if (!values.every(Number.isFinite) || values.some((v,i)=>Math.abs(v)>(i%2?90:180))) return res.sendStatus(400);
    try {
      const data = await routeFetch("/route/v1/driving/" + values.slice(0,2).join(",") + ";" + values.slice(2).join(",") + "?overview=full&geometries=geojson");
      res.json(data.routes[0]);
    } catch { res.status(503).json({message:"Chưa tải được tuyến đường. Hãy thử lại."}); }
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
  const handleUploadImage = (req, res) => {
    if (!["MANAGER", "ADMIN"].includes(req.user.role))
      return error(req, res, 403, "ACCESS_DENIED", "Chỉ người quản lý hoặc quản trị viên được tải ảnh trạm.");
    const dataUrl = typeof req.body?.dataUrl === "string" ? req.body.dataUrl : "";
    const match = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match)
      return error(req, res, 400, "VALIDATION_ERROR", "Chỉ hỗ trợ ảnh PNG, JPG hoặc WEBP.");
    const ext = match[1] === "jpeg" ? "jpg" : match[1];
    const buf = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
    if (!buf.length || buf.length > 3.5 * 1024 * 1024)
      return error(req, res, 400, "VALIDATION_ERROR", "Kích thước ảnh tối đa 3.5 MB.");
    try {
      mkdirSync(uploadsDir, { recursive: true });
      const filename = `st-${randomUUID().slice(0, 12)}.${ext}`;
      writeFileSync(join(uploadsDir, filename), buf);
      return res.status(201).json({ imageUrl: `/uploads/stations/${filename}` });
    } catch (err) {
      console.error("[upload-image] failed to save station image:", err?.code || err?.message || err);
      return error(req, res, 500, "UPLOAD_FAILED", "Không thể lưu ảnh trạm trên máy chủ.");
    }
  };
  app.post("/api/v1/operator/stations/upload-image", handleUploadImage);
  app.post("/api/v1/admin/stations/upload-image", handleUploadImage);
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
  app.get("/api/v1/sessions/:id/invoice/pdf", async (req, res) => {
    const result = await upstream(
      "operations",
      `/api/v1/sessions/${encodeURIComponent(req.params.id)}`,
      { headers: context(req, req.user) },
    );
    if (result.status !== 200) return reply(req, res, result);
    const view = await invoiceFor(req, result.body, true);
    if (view.failure) return reply(req, res, view.failure);
    if (view.invoiceState !== "AVAILABLE" || !view.invoice)
      return error(
        req,
        res,
        409,
        "INVOICE_NOT_READY",
        "Phiếu thanh toán chưa sẵn sàng để xuất PDF.",
      );
    const pdf = await generateInvoicePdfBuffer({
      invoice: view.invoice,
      session: result.body,
      paymentAttempts: view.paymentAttempts || [],
    });
    const safeName = String(view.invoice.invoiceId || "invoice").replace(/[^A-Za-z0-9_-]/g, "");
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="hoa-don-${safeName}.pdf"`,
      "Cache-Control": "no-store",
    });
    return res.send(pdf);
  });
  app.get("/api/v1/operator/sales/:id/invoice/pdf", async (req, res) => {
    const result = await upstream(
      "operations",
      `/internal/v1/operator/sales/${encodeURIComponent(req.params.id)}`,
      { headers: context(req, req.user) },
    );
    if (result.status !== 200) return reply(req, res, result);
    const view = await invoiceFor(req, result.body.session, true);
    if (view.failure) return reply(req, res, view.failure);
    if (view.invoiceState !== "AVAILABLE" || !view.invoice)
      return error(
        req,
        res,
        409,
        "INVOICE_NOT_READY",
        "Giao dịch này chưa có hóa đơn để xuất PDF.",
      );
    const pdf = await generateInvoicePdfBuffer({
      invoice: view.invoice,
      session: result.body.session,
      paymentAttempts: view.paymentAttempts || [],
    });
    const safeName = String(view.invoice.invoiceId || "invoice").replace(/[^A-Za-z0-9_-]/g, "");
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="hoa-don-${safeName}.pdf"`,
      "Cache-Control": "no-store",
    });
    return res.send(pdf);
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
  async function stripeInfo(path) {
    const response=await fetch(paymentUrl+path,{
      headers:{"X-Internal-Key":internalKey},signal:AbortSignal.timeout(2000),
      redirect:"error"
    });
    if(!response.ok)throw new Error("Payment unavailable");
    return response.json();
  }
  app.use("/api/v1", async (req, res) => {
    const suffix = req.path;
    const verifyEntry=suffix.match(/^\/admin\/wallets\/verify\/((?:wallet|refund)-[\w-]+)$/);
    if(verifyEntry && req.method==="GET"){
      if(req.user.role!=="ADMIN")return error(req,res,403,"ACCESS_DENIED","Chỉ quản trị viên.");
      const proof=await stripeInfo("/internal/v1/verify-wallet/"+verifyEntry[1]).catch(()=>null);
      if(!proof)return error(req,res,503,"VERIFY_FAILED","Chưa xác minh được giao dịch với Stripe.");
      return res.set("Cache-Control","no-store").json(proof);
    }
    const walletRead = suffix.match(/^\/notifications\/wallet(?:%3A|:)([\w-]+)\/read$/i);
    if (req.user.role === "CUSTOMER" && req.method === "POST" && walletRead) {
      return reply(req,res,await upstream("billing",
        `/api/v1/wallet/notifications/${walletRead[1]}/read`,
        {method:"POST",headers:context(req,req.user),body:{}}));
    }
    const walletDelete = suffix.match(/^\/notifications\/wallet(?:%3A|:)([\w-]+)\/delete$/i);
    if (req.user.role === "CUSTOMER" && req.method === "POST" && walletDelete) {
      return reply(req,res,await upstream("billing",
        `/api/v1/wallet/notifications/${walletDelete[1]}/delete`,
        {method:"POST",headers:context(req,req.user),body:{}}));
    }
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
    const sharedAnalytics = ["/operator/analytics/utilization", "/operator/ratings", "/operator/collections/details"].includes(suffix);
    if (suffix.startsWith("/admin/") && req.user.role !== "ADMIN" ||
        suffix.startsWith("/operator/") && req.user.role !== "MANAGER" &&
          !(sharedAnalytics && req.user.role === "ADMIN"))
      return error(req, res, 403, "ACCESS_DENIED", "Tài khoản không có quyền thực hiện thao tác này.");
    if (req.method === "POST" && suffix === "/operator/stations" && !canCreateStation(req.user))
      return error(req, res, 403, "ACCESS_DENIED", "Chưa được cấp quyền tạo trạm.");
    if (suffix.startsWith("/my-card") && req.user.role!=="CUSTOMER")
      return error(req,res,403,"ACCESS_DENIED","Chỉ khách hàng được quản lý thẻ cá nhân.");
    if (["/my-card/activate","/my-card/unlock"].includes(suffix) ||
        (suffix === "/wallet/security" && ["activate","reactivate","reset","unlock"].includes(req.body?.action))) {
      const check = await upstream("identity","/internal/v1/reauth",{
        method:"POST", headers:context(req,req.user),body:{password:req.body?.password}
      });
      if(check.status!==200 || !check.body?.verified)
        return error(req,res,check.status===429?429:403,"REAUTH_FAILED",check.body?.message || "Không thể xác nhận mật khẩu.");
      delete req.body.password;
    }
    const closingWallet=suffix==="/wallet/security" && req.body?.action==="close";
    if (suffix==="/wallet/refunds" || closingWallet) {
      const check=await upstream("operations","/internal/v1/wallet-check",{method:"GET",headers:context(req,req.user)});
      if(check.status!==200 || !check.body?.allowed)
        return error(req,res,409,closingWallet?"WALLET_BUSY":"REFUND_BLOCKED",
          closingWallet?"Hãy kết thúc phiên sạc và đợi lập hóa đơn trước khi đóng ví.":"Hãy kết thúc phiên sạc và thanh toán hóa đơn trước khi hoàn tiền.");
    }
    const paymentAttempt=paymentUrl && isBilling && suffix.startsWith("/invoices/") && suffix.endsWith("/payment-attempts");
    if((paymentAttempt || suffix==="/wallet/topups" || suffix==="/wallet/refunds") && req.method==="POST"){
      const info=await stripeInfo("/health").catch(()=>null);
      if(!info?.ready || info.provider!=="stripe")
        return error(req,res,503,"STRIPE_UNAVAILABLE","Stripe Test chưa sẵn sàng. Vui lòng thử lại sau.");
    }
    const query = req.originalUrl.includes("?")
      ? req.originalUrl.slice(req.originalUrl.indexOf("?"))
      : "";
    const includeWallet = req.user.role === "CUSTOMER" &&
      (suffix === "/notifications" || suffix === "/notifications/read-all" || suffix === "/notifications/clear");
    const walletFeed = includeWallet ? upstream("billing", "/api/v1/wallet"+suffix, {
      method:req.method, headers:context(req,req.user),
      ...(req.method === "POST" ? {body: suffix === "/notifications/clear" ? (req.body || {}) : {}} : {}),
    }).catch(() => null) : null;
    const result = await upstream(
      isBilling ? "billing" : isIdentity ? "identity" : "operations",
      `/api/v1${suffix}${query}`,
      {
        method: req.method,
        headers: context(req, req.user),
        ...(req.method === "POST" ? { body: req.body || {} } : {}),
      },
    );
    if (req.method === "GET" && suffix === "/bookings" && req.user.role === "CUSTOMER" && result.status === 200) {
      const completed = (result.body.items || []).filter(b => b.status === "COMPLETED");
      if (completed.length) {
        const ratings = await upstream("billing", "/internal/v1/billing/booking-ratings", {
          method:"POST", headers:context(req, req.user), body:completed.map(b=>b.bookingId),
        }).catch(()=>null);
        if (ratings?.status === 200) {
          const byId = new Map(ratings.body.items.map(r=>[r.bookingId,r]));
          for (const booking of completed) booking.rating = byId.get(booking.bookingId);
        }
      }
    }
    if (includeWallet && result.status === 200) {
      const wallet = await walletFeed;
      if (req.method === "POST" && wallet?.status !== 200)
        return error(
          req,
          res,
          503,
          "WALLET_UNAVAILABLE",
          suffix === "/notifications/clear"
            ? "Chưa thể xóa thông báo ví."
            : "Chưa thể đánh dấu thông báo ví đã đọc.",
        );
      if (req.method === "GET" && wallet?.status === 200 && Array.isArray(wallet.body.items)) {
        const limit = Math.min(50, Math.max(1, Math.trunc(Number(req.query.limit || 30)) || 30));
        result.body.items = [...result.body.items,...wallet.body.items]
          .sort((a,b) => Date.parse(b.createdAt)-Date.parse(a.createdAt)).slice(0,limit);
        result.body.unreadCount += Number(wallet.body.unreadCount);
      }
    }
    // Billing checks invoice ownership before we attach any checkout details.
    if (suffix === "/wallet" && result.status === 200) {
      res.set("Cache-Control","no-store");
      const info = await stripeInfo("/health").catch(() => null);
      result.body.ready = info?.provider === "stripe" && info.ready === true;
      if (result.body.ready) await Promise.all(result.body.items
        .filter(item => item.status === "PENDING")
        .map(async item => {
          const checkout = await stripeInfo("/internal/v1/checkout/"+encodeURIComponent(item.id)).catch(() => null);
          if (checkout?.checkoutUrl?.startsWith("https://checkout.stripe.com/"))
            item.url = checkout.checkoutUrl;
        }));
    }
    if(paymentAttempt && req.method==="GET" && result.status===200){
      res.set("Cache-Control","no-store");
      const pending=result.body.paymentAttempts.find(a=>["PENDING","VERIFY_PENDING"].includes(a.status));
      try{
        const info=await stripeInfo("/health");
        result.body.stripeReady=info.provider==="stripe" && info.ready===true;
        const last=result.body.paymentAttempts.at(-1);
        if(!pending && last?.status==="FAILED" && result.body.stripeReady){
          const failure=await stripeInfo("/internal/v1/checkout/"+encodeURIComponent(last.attemptId));
          if(failure.reason==="AMOUNT_TOO_SMALL")
            result.body.checkout={state:"FAILED",reason:failure.reason};
        }
        if(pending && result.body.stripeReady){
          const checkout=await stripeInfo("/internal/v1/checkout/"+encodeURIComponent(pending.attemptId));
          if(checkout.checkoutUrl && !checkout.checkoutUrl.startsWith("https://checkout.stripe.com/"))
            throw new Error("Invalid Stripe Checkout URL");
          result.body.checkout=checkout;
        }
      }catch{result.body.stripeReady=false;}
    }
    if (suffix === "/stations" && result.status === 200 && req.query.lat !== undefined && req.query.lng !== undefined) {
      try {
        const all = [...result.body.items];
        let cursor = result.body.nextCursor;
        while (cursor) {
          const q = new URLSearchParams(req.query);
          q.set("cursor", cursor);
          const page = await upstream("operations", "/api/v1/stations?" + q, { method: "GET", headers: context(req, req.user) });
          if (page.status !== 200) throw new Error();
          all.push(...page.body.items);
          cursor = page.body.nextCursor;
        }
        const origin = [Number(req.query.lng), Number(req.query.lat)];
        if (!origin.every(Number.isFinite) || all.length > 200) throw new Error();
        for (let start = 0; start < all.length; start += 40) {
          const batch = all.slice(start, start + 40);
          const points = [origin, ...batch.map(s => [s.longitude,s.latitude])].map(p => p.join(",")).join(";");
          const data = await routeFetch("/table/v1/driving/" + points + "?sources=0&annotations=distance,duration");
          batch.forEach((s,i) => {
            const meters=data.distances[0][i+1];
            s.straightLineKm = s.distanceKm;
            s.originOffsetM = Math.round(data.sources?.[0]?.distance ?? 0);
            s.distanceKm = Number.isFinite(meters) ? meters/1000 : null;
            s.drivingMinutes = data.durations[0][i+1] / 60;
          });
        }
        result.body.items = all.filter(s => s.distanceKm !== null).sort((a,b)=>a.distanceKm-b.distanceKm || a.stationId.localeCompare(b.stationId));
        result.body.nextCursor = null;
      } catch {
        return error(req,res,503,"ROUTING_UNAVAILABLE","Chưa tính được đường lái xe. Vui lòng thử lại sau.");
      }
    }
    reply(req, res, result);
  });
  const fallbackPlaces = [
    { label: "29 Trần Văn Ơn, Quy Nhơn Nam, Gia Lai", sublabel: "Khu vực Trạm VF988 Quy Nhơn Nam", lat: 13.7559, lng: 109.2155, aliases: ["vf988", "tran van on", "qn", "quy nhon nam"] },
    { label: "Phường Quy Nhơn Bắc, Gia Lai", sublabel: "Khu vực phía Bắc Quy Nhơn", lat: 13.7958, lng: 109.1716, aliases: ["qnb", "quy nhon bac"] },
    { label: "Phường Quy Nhơn Đông, Gia Lai", sublabel: "Khu vực phía Đông Quy Nhơn", lat: 13.8169, lng: 109.2775, aliases: ["qnd", "quy nhon dong", "nhon hoi"] },
    { label: "Phường Quy Nhơn Tây, Gia Lai", sublabel: "Khu vực phía Tây Quy Nhơn", lat: 13.7582, lng: 109.1524, aliases: ["qnt", "quy nhon tay"] },
    { label: "Đại học Quy Nhơn, An Dương Vương, Quy Nhơn", sublabel: "Trung tâm TP. Quy Nhơn", lat: 13.7591, lng: 109.2186, aliases: ["dhqn", "dai hoc", "an duong vuong"] },
    { label: "GO! Quy Nhơn, Ghềnh Ráng, Quy Nhơn", sublabel: "Khu đô thị Vũng Chua", lat: 13.7524, lng: 109.2089, aliases: ["go", "bigc", "vung chua", "ghenh rang"] },
    { label: "Bến xe trung tâm Quy Nhơn", sublabel: "71 Tây Sơn, Ghềnh Ráng", lat: 13.7501, lng: 109.2055, aliases: ["bxqn", "ben xe", "tay son"] },
    { label: "Biển Ghềnh Ráng · Hàn Mặc Tử, Quy Nhơn", sublabel: "Khu du lịch Ghềnh Ráng", lat: 13.7479, lng: 109.2188, aliases: ["bien", "ghenh rang", "han mac tu"] },
    { label: "Quảng trường Nguyễn Tất Thành, Quy Nhơn", sublabel: "Trung tâm biển Quy Nhơn", lat: 13.7689, lng: 109.2256, aliases: ["qt", "quang truong", "nguyen tat thanh"] },
    { label: "TP. Quy Nhơn, Gia Lai", sublabel: "Khu vực trung tâm Quy Nhơn", lat: 13.7829, lng: 109.2197, aliases: ["qn", "quy nhon", "binh dinh"] },
    { label: "Nguyễn Huệ, Quận 1, TP.HCM", sublabel: "Trung tâm TP. Hồ Chí Minh", lat: 10.7745, lng: 106.7035, aliases: ["q1", "hcm", "sg", "sai gon", "vincom", "dong khoi"] },
    { label: "Võ Văn Ngân, TP. Thủ Đức, TP.HCM", sublabel: "Khu vực Thủ Đức", lat: 10.8506, lng: 106.7719, aliases: ["td", "thu duc", "hcm", "sg"] },
    { label: "Quận Bình Thạnh, TP.HCM", sublabel: "TP. Hồ Chí Minh", lat: 10.8106, lng: 106.7091, aliases: ["bt", "binh thanh", "hcm", "sg"] },
    { label: "Quận 7, TP.HCM", sublabel: "Khu đô thị Phú Mỹ Hưng", lat: 10.734, lng: 106.7218, aliases: ["q7", "pmh", "phu my hung", "hcm"] },
    { label: "Sân bay Tân Sơn Nhất, Tân Bình, TP.HCM", sublabel: "Cảng hàng không quốc tế", lat: 10.8185, lng: 106.6588, aliases: ["tsn", "san bay", "tan binh", "hcm"] },
    { label: "Cầu Rồng, Quận Hải Châu, Đà Nẵng", sublabel: "Trung tâm TP. Đà Nẵng", lat: 16.0611, lng: 108.2275, aliases: ["dn", "da nang", "cau rong", "hai chau"] },
    { label: "Hồ Hoàn Kiếm, Quận Hoàn Kiếm, Hà Nội", sublabel: "Trung tâm Thủ đô Hà Nội", lat: 21.0285, lng: 105.8542, aliases: ["hn", "ha noi", "hoan kiem", "bo ho"] },
    { label: "Biển Trần Phú, TP. Nha Trang, Khánh Hòa", sublabel: "Trung tâm TP. Nha Trang", lat: 12.2388, lng: 109.1967, aliases: ["nt", "nha trang", "tran phu", "khanh hoa"] },
    { label: "Bến Ninh Kiều, TP. Cần Thơ", sublabel: "Trung tâm TP. Cần Thơ", lat: 10.0342, lng: 105.7876, aliases: ["ct", "can tho", "ninh kieu"] },
    { label: "TP. Huế, Thừa Thiên Huế", sublabel: "Khu vực trung tâm Huế", lat: 16.4637, lng: 107.5909, aliases: ["hue", "tth"] },
    { label: "TP. Đà Lạt, Lâm Đồng", sublabel: "Khu vực trung tâm Đà Lạt", lat: 11.9404, lng: 108.4583, aliases: ["dl", "da lat", "lam dong"] },
    { label: "TP. Vũng Tàu, Bà Rịa - Vũng Tàu", sublabel: "Khu vực trung tâm Vũng Tàu", lat: 10.346, lng: 107.0843, aliases: ["vt", "vung tau", "brvt"] },
    { label: "TP. Hải Phòng", sublabel: "Khu vực trung tâm Hải Phòng", lat: 20.8449, lng: 106.6881, aliases: ["hp", "hai phong"] },
    { label: "TP. Biên Hòa, Đồng Nai", sublabel: "Khu vực trung tâm Biên Hòa", lat: 10.9574, lng: 106.8427, aliases: ["bh", "bien hoa", "dong nai"] },
  ];
  const foldVi = (s) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d")
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const acronymOf = (s) =>
    foldVi(s)
      .split(" ")
      .filter(Boolean)
      .map((w) => w[0])
      .join("");
  const scoreMatch = (query, texts = []) => {
    const q = foldVi(query);
    if (!q) return 0;
    const tokens = q.split(" ").filter(Boolean);
    let best = 0;
    for (let idx = 0; idx < texts.length; idx++) {
      const hay = foldVi(texts[idx]);
      if (!hay) continue;
      const weight = idx === 0 ? 1.2 : 1;
      if (hay === q) best = Math.max(best, 130 * weight);
      else if (hay.startsWith(q)) best = Math.max(best, 110 * weight);
      else if (hay.includes(q)) best = Math.max(best, 92 * weight);
      else {
        const acr = acronymOf(texts[idx]);
        if (acr && q.length >= 2 && tokens.length === 1 && acr.includes(q)) {
          best = Math.max(best, 84 * weight);
        }
        if (tokens.length > 0 && tokens.every((t) => hay.includes(t))) {
          best = Math.max(best, 78 * weight);
        }
      }
    }
    return best;
  };
  const remoteGeocodeCache = new Map();
  async function searchNationwidePlaces(q) {
    const cacheKey = foldVi(q);
    if (!cacheKey || q.length < 2) return [];
    const cached = remoteGeocodeCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 5 * 60000) return cached.items;

    const photonPromise = (async () => {
      try {
        const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=6&bbox=102.1,8.1,109.5,23.4`;
        const r = await fetch(url, {
          headers: { "User-Agent": "TramSac-WebGateway/1.0" },
          signal: AbortSignal.timeout(2200),
        });
        if (!r.ok) return [];
        const data = await r.json();
        return (data?.features || [])
          .filter((f) => {
            const cc = String(f?.properties?.countrycode || "").toUpperCase();
            return !cc || cc === "VN";
          })
          .map((f) => {
            const p = f.properties || {};
            const [lng, lat] = f.geometry?.coordinates || [];
            const primary = [p.name, p.street && p.street !== p.name ? p.street : ""]
              .filter(Boolean)
              .join(", ");
            const region = [p.locality, p.district, p.city, p.state]
              .filter((v, idx, arr) => Boolean(v) && v !== p.name && arr.indexOf(v) === idx)
              .join(", ");
            return {
              kind: "place",
              label: primary || region || q,
              sublabel: region || p.country || "Việt Nam",
              lat: Number(lat),
              lng: Number(lng),
            };
          })
          .filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng));
      } catch {
        return [];
      }
    })();

    const nominatimPromise = (async () => {
      try {
        const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=vn&limit=6&addressdetails=1&q=${encodeURIComponent(q)}`;
        const r = await fetch(url, {
          headers: {
            "User-Agent": "TramSac-WebGateway/1.0",
            "Accept-Language": "vi,en;q=0.8",
          },
          signal: AbortSignal.timeout(2400),
        });
        if (!r.ok) return [];
        const data = await r.json();
        return (Array.isArray(data) ? data : [])
          .map((d) => {
            const parts = String(d.display_name || "")
              .split(",")
              .map((x) => x.trim())
              .filter(Boolean);
            const main = d.name || parts[0] || d.display_name;
            const rest = parts.filter((p) => p !== main && p !== "Việt Nam").slice(0, 3);
            return {
              kind: "place",
              label: rest.length ? `${main}, ${rest[0]}` : main,
              sublabel: rest.slice(1).join(", ") || "Địa điểm tại Việt Nam",
              lat: Number(d.lat),
              lng: Number(d.lon),
            };
          })
          .filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng));
      } catch {
        return [];
      }
    })();

    const [photonItems, nominatimItems] = await Promise.all([photonPromise, nominatimPromise]);
    const combined = [...nominatimItems, ...photonItems];
    if (remoteGeocodeCache.size > 200) remoteGeocodeCache.clear();
    remoteGeocodeCache.set(cacheKey, { at: Date.now(), items: combined });
    return combined;
  }
  let stationCatalogCache = { at: 0, items: [] };
  async function getStationSuggestionsCatalog(req) {
    const now = Date.now();
    if (now - stationCatalogCache.at < 30000 && stationCatalogCache.items.length) {
      return stationCatalogCache.items;
    }
    try {
      const result = await upstream(
        "operations",
        "/api/v1/stations?lat=13.7559&lng=109.2155&radiusKm=20000",
        {
          method: "GET",
          headers: {
            "X-Internal-Key": internalKey,
            "X-Account-Id": req.user?.accountId || "system",
            "X-Role": req.user?.role || "CUSTOMER",
            "X-Service-Name": "gateway",
            "X-Correlation-Id": req.correlationId,
          },
        },
      );
      if (result.status === 200 && Array.isArray(result.body?.items)) {
        stationCatalogCache = { at: now, items: result.body.items };
        return result.body.items;
      }
    } catch {}
    return stationCatalogCache.items;
  }
  app.get("/maps-config", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({
      googleMapsApiKey: String(googleMapsApiKey || "").trim(),
      defaultMapType: "hybrid",
    });
  });
  app.get("/geocode", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const q = String(req.query.q || "").trim();
    const [stations, remotePlaces] = await Promise.all([
      getStationSuggestionsCatalog(req),
      q.length >= 2 ? searchNationwidePlaces(q) : Promise.resolve([]),
    ]);
    if (!q) {
      const topStations = [...stations]
        .sort(
          (a, b) =>
            Number(Boolean(b.hasHardwareDemo)) - Number(Boolean(a.hasHardwareDemo)) ||
            Number(b.availablePorts || 0) - Number(a.availablePorts || 0),
        )
        .slice(0, 4)
        .map((s) => ({
          kind: "station",
          stationId: s.stationId,
          label: s.name,
          sublabel: s.address,
          lat: Number(s.latitude),
          lng: Number(s.longitude),
          availablePorts: s.availablePorts,
          totalPorts: s.totalPorts,
          priceVndPerKwh: s.currentPriceVndPerKwh,
          hasHardwareDemo: Boolean(s.hasHardwareDemo),
        }));
      const topPlaces = fallbackPlaces.slice(0, 5).map((p) => ({
        kind: "place",
        label: p.label,
        sublabel: p.sublabel || "Khu vực phổ biến",
        lat: p.lat,
        lng: p.lng,
      }));
      return res.json({ items: [...topStations, ...topPlaces] });
    }

    const stationMatches = stations
      .map((s) => {
        const base = scoreMatch(q, [s.name, s.address, s.code, (s.connectorTypes || []).join(" ")]);
        return { s, score: base > 0 ? base + (s.hasHardwareDemo ? 4 : 0) : 0 };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map(({ s }) => ({
        kind: "station",
        stationId: s.stationId,
        label: s.name,
        sublabel: s.address,
        lat: Number(s.latitude),
        lng: Number(s.longitude),
        availablePorts: s.availablePorts,
        totalPorts: s.totalPorts,
        priceVndPerKwh: s.currentPriceVndPerKwh,
        hasHardwareDemo: Boolean(s.hasHardwareDemo),
      }));

    const localPlaces = fallbackPlaces
      .map((p) => ({
        item: {
          kind: "place",
          label: p.label,
          sublabel: p.sublabel || "Khu vực gợi ý",
          lat: p.lat,
          lng: p.lng,
        },
        score: scoreMatch(q, [p.label, p.sublabel || "", ...(p.aliases || [])]),
      }))
      .filter((x) => x.score > 0);

    const scoredRemote = remotePlaces.map((item) => ({
      item,
      score: Math.max(55, scoreMatch(q, [item.label, item.sublabel || ""]) + 10),
    }));

    const placePool = [...scoredRemote, ...localPlaces]
      .sort((a, b) => b.score - a.score)
      .map((x) => x.item);

    const seenPlaces = new Set();
    const places = [];
    for (const item of placePool) {
      const coordKey = `${item.lat.toFixed(3)},${item.lng.toFixed(3)}`;
      const nameKey = foldVi(item.label).slice(0, 40);
      if (seenPlaces.has(nameKey) || seenPlaces.has(coordKey)) continue;
      seenPlaces.add(nameKey);
      seenPlaces.add(coordKey);
      places.push(item);
      if (places.length >= 6) break;
    }

    return res.json({ items: [...stationMatches, ...places] });
  });
  app.get("/reverse-geocode", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lng) ||
      Math.abs(lat) > 90 ||
      Math.abs(lng) > 180
    ) {
      return res.status(400).json({ label: "" });
    }
    // Prefer Nominatim (street/ward/district level) first, then BigDataCloud as fallback.
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&zoom=18&addressdetails=1`;
      const r = await fetch(url, {
        headers: {
          "User-Agent": "TramSac-WebGateway/1.0",
          "Accept-Language": "vi,en;q=0.8",
        },
        signal: AbortSignal.timeout(4500),
      });
      if (r.ok) {
        const d = await r.json();
        const a = d.address || {};
        const street = [a.house_number, a.road || a.pedestrian || a.neighbourhood]
          .filter(Boolean)
          .join(" ");
        const area =
          a.suburb || a.quarter || a.village || a.city_district || a.town || a.county;
        const city = a.city || a.province || a.state;
        const parts = [street, area, city].filter(
          (v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx,
        );
        const label = parts.length ? parts.join(", ") : d.display_name;
        if (label) return res.json({ label, countryCode: a.country_code });
      }
    } catch {}
    try {
      const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}&localityLanguage=vi`;
      const r = await fetch(bdcUrl, { signal: AbortSignal.timeout(4000) });
      if (r.ok) {
        const d = await r.json();
        const parts = [
          d.locality,
          d.city && d.city !== d.locality ? d.city : "",
          d.principalSubdivision && d.principalSubdivision !== d.city
            ? d.principalSubdivision
            : "",
        ].filter(Boolean);
        if (parts.length) return res.json({ label: parts.join(", "), countryCode: d.countryCode });
      }
    } catch {}
    return res.json({ label: "" });
  });
  app.use("/uploads/stations", express.static(uploadsDir, { maxAge: "1d" }));
  app.use(
    express.static(publicDir, {
      index: "index.html",
      maxAge: 0,
      setHeaders: (res) => res.setHeader("Cache-Control", "no-cache"),
    }),
  );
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
