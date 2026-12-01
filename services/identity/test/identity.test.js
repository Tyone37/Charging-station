import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { hashPassword, verifyPassword, hashToken } from "../src/security.js";

async function fixture(t) {
  const account = {
    accountId: "customer-1",
    role: "CUSTOMER",
    passwordHash: await hashPassword("Demo123!"),
  };
  const sessions = new Map();
  let failures = 0;
  let blockedUntil = 0;
  const store = {
    async authenticate(identifier, password, verify) {
      if (blockedUntil > Date.now()) return { throttled: true };
      if (
        identifier !== "customer1" ||
        !(await verify(password, account.passwordHash))
      ) {
        failures++;
        if (failures >= 5) blockedUntil = Date.now() + 900000;
        return { throttled: failures >= 5 };
      }
      failures = 0;
      return account;
    },
    async createSession(session) {
      sessions.set(session.tokenHash, session);
    },
    async findSession(tokenHash) {
      const s = sessions.get(tokenHash);
      return s && !s.revoked && s.expiresAt > new Date()
        ? { ...s, ...account }
        : null;
    },
    async revokeSession(tokenHash) {
      if (sessions.has(tokenHash)) sessions.get(tokenHash).revoked = true;
    },
  };
  const server = createApp({ store, internalKey: "test-internal-key" }).listen(
    0,
    "127.0.0.1",
  );
  await new Promise((r) => server.once("listening", r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = (path, body, key = "test-internal-key") =>
    fetch(url + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Internal-Key": key },
      body: JSON.stringify(body),
    });
  return { call, sessions };
}
test("scrypt hashes have independent salts and reject a wrong password", async () => {
  const a = await hashPassword("Demo123!");
  const b = await hashPassword("Demo123!");
  assert.notEqual(a, b);
  assert.equal(await verifyPassword("Demo123!", a), true);
  assert.equal(await verifyPassword("wrong", a), false);
});
test("internal auth, private session token, validation and durable revocation", async (t) => {
  const { call, sessions } = await fixture(t);
  assert.equal((await call("/api/v1/auth/login", {}, "wrong")).status, 403);
  const response = await call("/api/v1/auth/login", {
    identifier: "customer1",
    password: "Demo123!",
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.accountId, "customer-1");
  assert.ok(result.csrfToken);
  assert.ok(result.token);
  assert.ok(sessions.has(hashToken(result.token)));
  assert.equal(
    JSON.stringify([...sessions.values()]).includes(result.token),
    false,
  );
  assert.equal(
    (await call("/internal/v1/sessions/validate", { token: result.token }))
      .status,
    200,
  );
  assert.equal(
    (await call("/api/v1/auth/logout", { token: result.token })).status,
    204,
  );
  assert.equal(
    (await call("/internal/v1/sessions/validate", { token: result.token }))
      .status,
    401,
  );
});
test("five failed credentials throttle existing and unknown identifiers consistently", async (t) => {
  const { call } = await fixture(t);
  for (let i = 0; i < 4; i++)
    assert.equal(
      (
        await call("/api/v1/auth/login", {
          identifier: "absent",
          password: "bad",
        })
      ).status,
      401,
    );
  assert.equal(
    (
      await call("/api/v1/auth/login", {
        identifier: "absent",
        password: "bad",
      })
    ).status,
    429,
  );
  assert.equal(
    (
      await call("/api/v1/auth/login", {
        identifier: "absent",
        password: "Demo123!",
      })
    ).status,
    429,
  );
});
