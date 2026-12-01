import express from "express";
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
  app.use(express.json({ limit: "8kb" }));
  app.get("/health", (_req, res) => res.json({ status: "UP" }));
  app.use((req, res, next) =>
    equalSecret(req.get("X-Internal-Key"), internalKey)
      ? next()
      : res
          .status(403)
          .json({ code: "ACCESS_DENIED", message: "Không có quyền truy cập." }),
  );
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
      return res
        .status(400)
        .json({
          code: "VALIDATION_ERROR",
          message: "Vui lòng nhập tài khoản và mật khẩu hợp lệ.",
        });
    const account = await store.authenticate(
      identifier.trim().toLowerCase(),
      password,
      verifyPassword,
    );
    if (account?.throttled) {
      res.set("Retry-After", "900");
      return res
        .status(429)
        .json({
          code: "LOGIN_THROTTLED",
          message: "Đăng nhập sai quá 5 lần. Vui lòng thử lại sau 15 phút.",
        });
    }
    if (!account?.accountId)
      return res
        .status(401)
        .json({
          code: "INVALID_CREDENTIALS",
          message: "Tài khoản hoặc mật khẩu chưa đúng.",
        });
    const token = newSecret(),
      csrfToken = newSecret(),
      expiresAt = new Date(Date.now() + sessionTtlMs);
    await store.createSession({
      tokenHash: hashToken(token),
      accountId: account.accountId,
      csrfToken,
      expiresAt,
    });
    res
      .set("Cache-Control", "no-store")
      .json({
        token,
        accountId: account.accountId,
        role: account.role,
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
      return res
        .status(401)
        .json({
          code: "SESSION_REQUIRED",
          message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
        });
    res
      .set("Cache-Control", "no-store")
      .json({
        accountId: session.accountId,
        role: session.role,
        csrfToken: session.csrfToken,
      });
  });
  app.post("/api/v1/auth/logout", async (req, res) => {
    if (typeof req.body?.token === "string")
      await store.revokeSession(hashToken(req.body.token));
    res.status(204).end();
  });
  app.use((_req, res) =>
    res
      .status(404)
      .json({ code: "NOT_FOUND", message: "Không tìm thấy tài nguyên." }),
  );
  app.use((err, _req, res, _next) => {
    if (err.type === "entity.parse.failed" || err.type === "entity.too.large")
      return res
        .status(400)
        .json({
          code: "VALIDATION_ERROR",
          message: "Nội dung yêu cầu không hợp lệ.",
        });
    console.error("Identity request failed:", err.message);
    res
      .status(503)
      .json({
        code: "DEPENDENCY_UNAVAILABLE",
        message: "Dịch vụ tài khoản tạm thời chưa sẵn sàng.",
      });
  });
  return app;
}
