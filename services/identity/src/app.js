import express from "express";
import { randomUUID } from "node:crypto";
import {
  ApiError,
  credentials,
  fields,
  access,
  writeInput,
  invalid,
} from "./admin.js";
import {
  equalSecret,
  hashToken,
  newSecret,
  verifyPassword,
} from "./security.js";

export function createApp({ store, internalKey, sessionTtlMs = 86400000 }) {
  if (!internalKey) throw new Error("INTERNAL_KEY is required");
  const app = express();
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    const supplied = req.get("X-Correlation-Id");
    req.correlationId =
      supplied && /^[\w.-]{1,128}$/.test(supplied) ? supplied : randomUUID();
    res.set("X-Correlation-Id", req.correlationId);
    res.set("Cache-Control", "no-store");
    next();
  });
  app.use(express.json({ limit: "8kb" }));
  app.get("/health", (_req, res) => res.json({ status: "UP" }));
  app.use((req, res, next) =>
    equalSecret(req.get("X-Internal-Key"), internalKey)
      ? next()
      : res
          .status(403)
          .json({
            code: "ACCESS_DENIED",
            message: "Không có quyền truy cập.",
            correlationId: req.correlationId,
          }),
  );
  // Gateway owns browser Origin/CSRF verification. Identity accepts only the
  // authenticated internal caller and independently reloads account authority.
  app.post("/api/v1/auth/register", async (req, res) => {
    fields(req.body, ["identifier", "password"]);
    res
      .status(201)
      .json(await store.register(credentials(req.body), req.correlationId));
  });
  app.get("/api/v1/admin/accounts", async (req, res) => {
    res.json(await store.listAccounts(req.get("X-Account-Id"), req.query));
  });
  app.post("/api/v1/admin/accounts", async (req, res) => {
    const key = writeInput(req, [
      "identifier",
      "password",
      "role",
      "flags",
      "reason",
    ]);
    access(req.body);
    const result = await store.createAccount({
      actorId: req.get("X-Account-Id"),
      key,
      body: { ...req.body, ...credentials(req.body) },
      correlationId: req.correlationId,
    });
    res.status(result.status).json(result.body);
  });
  for (const operation of ["access", "lock", "unlock"])
    app.post(`/api/v1/admin/accounts/:id/${operation}`, async (req, res) => {
      if (!req.params.id || req.params.id.length > 128) throw invalid();
      const key = writeInput(
        req,
        operation === "access"
          ? ["expectedVersion", "role", "flags", "reason"]
          : ["expectedVersion", "reason"],
      );
      if (operation === "access") access(req.body, true);
      const result = await store.changeAccount({
        actorId: req.get("X-Account-Id"),
        operation: operation.toUpperCase(),
        resourceId: req.params.id,
        key,
        body: req.body,
        correlationId: req.correlationId,
      });
      res.status(result.status).json(result.body);
    });
  app.get("/internal/v1/accounts/:id/eligibility", async (req, res) => {
    if (!req.params.id || req.params.id.length > 128) throw invalid();
    const account = await store.findAccount(req.params.id);
    if (!account)
      throw new ApiError(404, "NOT_FOUND", "Không tìm thấy tài nguyên.");
    res.json({
      accountId: account.accountId,
      role: account.role,
      active: account.active,
      version: account.version,
    });
  });
  app.get("/internal/v1/audit", async (req, res) => {
    if (req.get("X-Service-Name") !== "gateway")
      throw new ApiError(403, "ACCESS_DENIED", "Không có quyền truy cập.");
    res.json(await store.listAudit(req.get("X-Account-Id"), req.query));
  });
  app.post("/internal/v1/reauth", async (req,res) => {
    const id = req.get("X-Account-Id"), password = req.body?.password;
    if (!id || typeof password !== "string" || !password || password.length>256) throw invalid();
    const identifier = await store.identifierFor(id);
    const account = identifier && await store.authenticate(identifier,password,verifyPassword);
    if (account?.throttled) throw new ApiError(429,"LOGIN_THROTTLED","Thử lại sau 15 phút.");
    if (account?.accountId !== id) throw new ApiError(403,"PASSWORD_INVALID","Mật khẩu tài khoản không đúng.");
    res.json({verified:true});
  });
  app.post("/api/v1/auth/login", async (req, res) => {
    const { identifier, password } = req.body || {};
    if (
      typeof identifier !== "string" ||
      !identifier.trim() ||
      identifier.length > 120 ||
      typeof password !== "string" ||
      !password ||
      password.length > 256
    )
      return res.status(400).json({
        code: "VALIDATION_ERROR",
        message: "Vui lòng nhập tài khoản và mật khẩu hợp lệ.",
        correlationId: req.correlationId,
      });
    const account = await store.authenticate(
      identifier.trim().toLowerCase(),
      password,
      verifyPassword,
    );
    if (account?.throttled) {
      res.set("Retry-After", "900");
      return res.status(429).json({
        code: "LOGIN_THROTTLED",
        message: "Đăng nhập sai quá 5 lần. Vui lòng thử lại sau 15 phút.",
        correlationId: req.correlationId,
      });
    }
    if (!account?.accountId)
      return res.status(401).json({
        code: "INVALID_CREDENTIALS",
        message: "Tài khoản hoặc mật khẩu chưa đúng.",
        correlationId: req.correlationId,
      });
    const token = newSecret(),
      csrfToken = newSecret(),
      expiresAt = new Date(Date.now() + sessionTtlMs);
    await store.createSession({
      tokenHash: hashToken(token),
      accountId: account.accountId,
      csrfToken,
      expiresAt,
      authVersion: account.authVersion,
    });
    res.set("Cache-Control", "no-store").json({
      token,
      accountId: account.accountId,
      role: account.role,
      authVersion: account.authVersion || 1,
      flags: account.flags || { stationCreate: false, auditRead: false },
      csrfToken,
      expiresAt: expiresAt.toISOString(),
    });
  });
  app.post("/internal/v1/sessions/validate", async (req, res) => {
    const token = req.body?.token;
    const session =
      typeof token === "string" && token.length <= 200
        ? await store.findSession(hashToken(token))
        : null;
    if (!session)
      return res.status(401).json({
        code: "SESSION_REQUIRED",
        message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
        correlationId: req.correlationId,
      });
    res.set("Cache-Control", "no-store").json({
      accountId: session.accountId,
      role: session.role,
      csrfToken: session.csrfToken,
      authVersion: session.authVersion || 1,
      flags: session.flags || { stationCreate: false, auditRead: false },
    });
  });
  app.post("/api/v1/auth/logout", async (req, res) => {
    if (typeof req.body?.token === "string")
      await store.revokeSession(hashToken(req.body.token));
    res.status(204).end();
  });
  app.use((req, res) =>
    res
      .status(404)
      .json({
        code: "NOT_FOUND",
        message: "Không tìm thấy tài nguyên.",
        correlationId: req.correlationId,
      }),
  );
  app.use((err, req, res, _next) => {
    if (err instanceof ApiError)
      return res
        .status(err.status)
        .json({
          code: err.code,
          message: err.message,
          correlationId: req.correlationId,
          ...(err.details ? { details: err.details } : {}),
        });
    if (err.type === "entity.parse.failed" || err.type === "entity.too.large")
      return res.status(400).json({
        code: "VALIDATION_ERROR",
        message: "Nội dung yêu cầu không hợp lệ.",
        correlationId: req.correlationId,
      });
    console.error(
      "Identity request failed:",
      err.code || err.name,
      req.correlationId,
    );
    res.status(503).json({
      code: "DEPENDENCY_UNAVAILABLE",
      message: "Dịch vụ tài khoản tạm thời chưa sẵn sàng.",
      correlationId: req.correlationId,
    });
  });
  return app;
}
