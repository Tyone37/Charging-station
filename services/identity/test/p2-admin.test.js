import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mysql from "mysql2/promise";
import { createStore } from "../src/store.js";
import { createApp } from "../src/app.js";
import {
  access,
  credentials,
  fingerprints,
  canonical,
  cursorDecode,
  instant,
} from "../src/admin.js";

const secret = "test-receipt-key-with-at-least-32-bytes";
test("credential fingerprints are canonical, domain separated and retain old key IDs", () => {
  const fp = fingerprints({ RECEIPT_HMAC_KEY: secret });
  assert.equal(
    fp.hash("CREATE_ACCOUNT", { password: "one", identifier: "x" }),
    fp.hash("CREATE_ACCOUNT", { identifier: "x", password: "one" }),
  );
  assert.notEqual(
    fp.hash("CREATE_ACCOUNT", { password: "one" }),
    fp.hash("CREATE_ACCOUNT", { password: "two" }),
  );
  assert.notEqual(fp.hash("CREATE_ACCOUNT", {}), fp.hash("ACCESS", {}));
  const rotated = fingerprints({
    RECEIPT_HMAC_KEY_ID: "v2",
    RECEIPT_HMAC_KEY: `${secret}new`,
    RECEIPT_HMAC_KEYS: JSON.stringify({ v1: secret }),
  });
  assert.equal(
    rotated.hash("CREATE_ACCOUNT", { password: "one" }, "v1"),
    fp.hash("CREATE_ACCOUNT", { password: "one" }),
  );
  assert.throws(() => fingerprints({ RECEIPT_HMAC_KEY: "short" }));
  assert.throws(() => fingerprints({}).hash("CREATE_ACCOUNT", {}), {
    code: "DEPENDENCY_UNAVAILABLE",
  });
});
test("role flags, identifier normalization and opaque cursors reject invalid input", () => {
  assert.equal(
    credentials({ identifier: "  MixedCase ", password: "test" }).identifier,
    "mixedcase",
  );
  for (const body of [
    { role: "ADMIN", flags: { stationCreate: false, auditRead: false } },
    { role: "CUSTOMER", flags: { stationCreate: true, auditRead: false } },
    { role: "MANAGER", flags: { stationCreate: false, auditRead: true } },
  ])
    assert.throws(() => access(body), { code: "VALIDATION_ERROR" });
  assert.doesNotThrow(() =>
    access(
      { role: "ADMIN", flags: { stationCreate: false, auditRead: true } },
      true,
    ),
  );
  assert.throws(() => cursorDecode("bad", "audit", {}), {
    code: "VALIDATION_ERROR",
  });
  assert.equal(canonical({ z: [2, 1], a: true }), '{"a":true,"z":[2,1]}');
  assert.deepEqual(instant("2026-12-04T08:30:01.123456+07:00"), {
    iso: "2026-12-04T01:30:01.123456Z",
    sql: "2026-12-04 01:30:01.123456",
  });
  assert.throws(() => instant("2026-02-30T00:00:00Z"), {
    code: "VALIDATION_ERROR",
  });
});

test(
  "MySQL P2 signup, admin CAS/receipt races, lock revocation, live flags and metadata audit",
  {
    skip:
      process.env.RUN_DB_TESTS !== "true" &&
      process.env.IDENTITY_DB_TESTS !== "true",
  },
  async (t) => {
    const prefix = `p2-${randomUUID()}`;
    const env = {
      ...process.env,
      RECEIPT_HMAC_KEY: secret,
      ADMIN_IDENTIFIER: `${prefix}-admin`,
      ADMIN_PASSWORD: "admin-test-password",
      ADMIN_AUDIT_READ: "false",
    };
    let store = await createStore(env);
    const connection = await mysql.createConnection({
      host: env.DB_HOST,
      port: Number(env.DB_PORT),
      user: env.DB_USER,
      password: env.DB_PASSWORD,
      database: env.DB_NAME,
      allowPublicKeyRetrieval: env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true",
    });
    const server = createApp({
      store,
      internalKey: "test-internal-key",
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    let adminId;
    async function request(
      path,
      body,
      {
        actor = adminId,
        key = randomUUID(),
        internal = "test-internal-key",
      } = {},
    ) {
      const response = await fetch(`${base}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Internal-Key": internal,
          "X-Service-Name": "gateway",
          ...(actor ? { "X-Account-Id": actor } : {}),
          "Idempotency-Key": key,
          "X-Correlation-Id": prefix,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const result = response.status === 204 ? null : await response.json();
      return { status: response.status, body: result };
    }
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
      await store.close();
      // Isolated test fixture cleanup; audit rows intentionally retain history.
      const [accounts] = await connection.execute(
        "SELECT account_id FROM accounts WHERE identifier LIKE ?",
        [`${prefix}%`],
      );
      for (const a of accounts) {
        await connection.execute(
          "DELETE FROM auth_sessions WHERE account_id=?",
          [a.account_id],
        );
        await connection.execute("DELETE FROM accounts WHERE account_id=?", [
          a.account_id,
        ]);
      }
      await connection.end();
    });
    const login = await request("/api/v1/auth/login", {
      identifier: env.ADMIN_IDENTIFIER,
      password: env.ADMIN_PASSWORD,
    });
    assert.equal(login.status, 200);
    adminId = login.body.accountId;
    const selfLock = await request(`/api/v1/admin/accounts/${adminId}/lock`, {
      expectedVersion: 1,
      reason: "Self lock",
    });
    assert.equal(selfLock.status, 409);
    assert.equal(selfLock.body.code, "SELF_LOCK");
    assert.equal(login.body.flags.auditRead, false);
    assert.equal(
      (
        await request("/api/v1/auth/register", {
          identifier: `${prefix}-injected`,
          password: "test",
          role: "ADMIN",
        })
      ).status,
      400,
    );
    const signupBody = {
      identifier: ` ${prefix.toUpperCase()}-customer `,
      password: "customer-password",
    };
    const signups = await Promise.all([
      request("/api/v1/auth/register", signupBody),
      request("/api/v1/auth/register", signupBody),
    ]);
    assert.deepEqual(signups.map((r) => r.status).sort(), [201, 409]);
    const customer = signups.find((r) => r.status === 201).body;
    assert.equal(customer.role, "CUSTOMER");
    const casRace = await Promise.all(
      [1, 2].map(() =>
        request(`/api/v1/admin/accounts/${customer.accountId}/lock`, {
          expectedVersion: 1,
          reason: "Concurrent CAS",
        }),
      ),
    );
    assert.deepEqual(casRace.map((r) => r.status).sort(), [200, 409]);
    const adminBody = {
      identifier: `${prefix}-manager`,
      password: "new-account-password",
      role: "MANAGER",
      flags: { stationCreate: true, auditRead: false },
      reason: "Test create",
    };
    assert.equal(
      (await request("/api/v1/admin/accounts", { ...adminBody, role: "ADMIN" }))
        .status,
      400,
    );
    const createKey = randomUUID();
    const creates = await Promise.all([
      request("/api/v1/admin/accounts", adminBody, { key: createKey }),
      request("/api/v1/admin/accounts", { ...adminBody }, { key: createKey }),
    ]);
    assert.equal(creates[0].status, 201);
    assert.deepEqual(creates[0], creates[1]);
    const manager = creates[0].body;
    assert.equal(
      (
        await request(
          "/api/v1/admin/accounts",
          { ...adminBody, password: "changed-only-password" },
          { key: createKey },
        )
      ).body.code,
      "KEY_REUSED",
    );
    assert.equal(
      (
        await request("/api/v1/admin/accounts", undefined, {
          actor: customer.accountId,
        })
      ).status,
      403,
    );
    const sessions = await Promise.all(
      [1, 2].map(() =>
        request("/api/v1/auth/login", {
          identifier: `${prefix}-manager`,
          password: adminBody.password,
        }),
      ),
    );
    assert.deepEqual(
      sessions.map((r) => r.status),
      [200, 200],
    );
    assert.equal(sessions[0].body.flags.stationCreate, true);
    const logoutSessions = await Promise.all(
      [1, 2].map(() =>
        request("/api/v1/auth/login", {
          identifier: `${prefix}-manager`,
          password: adminBody.password,
        }),
      ),
    );
    assert.deepEqual(
      logoutSessions.map((r) => r.status),
      [200, 200],
    );
    await request("/api/v1/auth/logout", {
      token: logoutSessions[0].body.token,
    });
    assert.equal(
      (
        await request("/internal/v1/sessions/validate", {
          token: logoutSessions[0].body.token,
        })
      ).status,
      401,
    );
    assert.equal(
      (
        await request("/internal/v1/sessions/validate", {
          token: logoutSessions[1].body.token,
        })
      ).status,
      200,
    );
    const lockBody = { expectedVersion: 1, reason: "Lock test" },
      lockKey = randomUUID();
    const locked = await request(
      `/api/v1/admin/accounts/${manager.accountId}/lock`,
      lockBody,
      { key: lockKey },
    );
    assert.equal(locked.status, 200);
    assert.equal(locked.body.active, false);
    assert.equal(locked.body.authVersion, 2);
    assert.deepEqual(
      await request(
        `/api/v1/admin/accounts/${manager.accountId}/lock`,
        lockBody,
        { key: lockKey },
      ),
      locked,
    );
    const stale = await request(
      `/api/v1/admin/accounts/${manager.accountId}/unlock`,
      lockBody,
    );
    assert.equal(stale.body.code, "VERSION_CONFLICT");
    assert.equal(stale.body.details.currentVersion, 2);
    await request(`/api/v1/admin/accounts/${manager.accountId}/unlock`, {
      expectedVersion: 2,
      reason: "Unlock test",
    });
    for (const session of sessions)
      assert.equal(
        (
          await request("/internal/v1/sessions/validate", {
            token: session.body.token,
          })
        ).status,
        401,
      );
    // Downgrade and global flag changes are visible through an already-live token.
    const fresh = await request("/api/v1/auth/login", {
      identifier: adminBody.identifier,
      password: adminBody.password,
    });
    const downgrade = await request(
      `/api/v1/admin/accounts/${manager.accountId}/access`,
      {
        expectedVersion: 3,
        role: "CUSTOMER",
        flags: { stationCreate: false, auditRead: false },
        reason: "Downgrade",
      },
    );
    assert.equal(downgrade.status, 200);
    const validated = await request("/internal/v1/sessions/validate", {
      token: fresh.body.token,
    });
    assert.equal(validated.body.role, "CUSTOMER");
    assert.equal(validated.body.flags.stationCreate, false);
    assert.equal(
      (
        await request(`/api/v1/admin/accounts/${manager.accountId}/access`, {
          expectedVersion: 4,
          role: "ADMIN",
          flags: { stationCreate: false, auditRead: false },
          reason: "Promote forbidden",
        })
      ).status,
      400,
    );
    const range = `from=2000-01-01T00:00:00Z&to=2100-01-01T00:00:00Z&actorId=${adminId}`;
    assert.equal((await request(`/internal/v1/audit?${range}`)).status, 403);
    const auditFlag = await request(
      `/api/v1/admin/accounts/${adminId}/access`,
      {
        expectedVersion: 1,
        role: "ADMIN",
        flags: { stationCreate: false, auditRead: true },
        reason: "Allow metadata audit",
      },
    );
    assert.equal(auditFlag.status, 200);
    assert.equal(
      (
        await request("/internal/v1/sessions/validate", {
          token: login.body.token,
        })
      ).body.flags.auditRead,
      true,
    );
    assert.equal(
      (
        await request(`/api/v1/admin/accounts/${adminId}/access`, {
          expectedVersion: 2,
          role: "MANAGER",
          flags: { stationCreate: false, auditRead: false },
          reason: "Forbidden admin role change",
        })
      ).status,
      400,
    );
    const audit1 = await request(`/internal/v1/audit?${range}&limit=1`);
    assert.equal(audit1.status, 200);
    assert.equal(audit1.body.items.length, 1);
    assert.ok(audit1.body.nextCursor);
    const audit2 = await request(
      `/internal/v1/audit?${range}&limit=1&cursor=${audit1.body.nextCursor}`,
    );
    assert.notEqual(audit1.body.items[0].auditId, audit2.body.items[0].auditId);
    assert.equal(audit1.body.items[0].correlationId, prefix);
    for (const item of audit1.body.items)
      assert.deepEqual(
        Object.keys(item).sort(),
        [
          "auditId",
          "source",
          "occurredAt",
          "actorId",
          "action",
          "resourceType",
          "resourceId",
          "stationId",
          "resultCode",
          "correlationId",
        ].sort(),
      );
    const [receipts] = await connection.execute(
      "SELECT payload_hash,fingerprint_key_id,response_json FROM admin_request_receipt WHERE actor=?",
      [adminId],
    );
    const serialized = JSON.stringify(receipts);
    for (const forbidden of [
      adminBody.password,
      env.ADMIN_PASSWORD,
      login.body.token,
      "password_hash",
      "passwordHash",
    ])
      assert.equal(serialized.includes(forbidden), false);
    assert.equal(
      receipts.every(
        (row) =>
          row.fingerprint_key_id === "v1" &&
          /^[a-f0-9]{64}$/.test(row.payload_hash),
      ),
      true,
    );
    const eligible = await request(
      `/internal/v1/accounts/${manager.accountId}/eligibility`,
    );
    assert.deepEqual(
      Object.keys(eligible.body).sort(),
      ["accountId", "role", "active", "version"].sort(),
    );
    assert.equal(eligible.body.role, "CUSTOMER");
    const page1 = await request("/api/v1/admin/accounts?role=CUSTOMER&limit=1");
    assert.equal(page1.status, 200);
    assert.equal(page1.body.items.length, 1);
    assert.equal(
      (await request("/api/v1/admin/accounts?limit=51")).status,
      400,
    );
    const error = await request("/api/v1/admin/accounts?limit=0");
    assert.equal(error.body.correlationId, prefix);
    // Migration rerun checks checksum/ledger and keeps IDs/sessions unchanged.
    const restarted = await createStore(env);
    try {
      assert.equal(
        (
          await restarted.findSession(
            (await import("../src/security.js")).hashToken(fresh.body.token),
          )
        ).role,
        "CUSTOMER",
      );
    } finally {
      await restarted.close();
    }
  },
);
