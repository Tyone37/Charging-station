import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { auditPage } from "../src/audit.js";

async function fixture(
  t,
  user = {
    accountId: "admin-1",
    role: "ADMIN",
    authVersion: 4,
    flags: { auditRead: true, stationCreate: false },
    csrfToken: "csrf",
  },
  custom = () => null,
) {
  const calls = [];
  const upstream = async (service, path, options = {}) => {
    calls.push({ service, path, ...options });
    if (path.endsWith("sessions/validate")) return { status: 200, body: user };
    return (
      (await custom(service, path, options)) || {
        status: 200,
        body: { ok: true },
      }
    );
  };
  const server = createApp({ upstream, internalKey: "internal-key" }).listen(
    0,
    "127.0.0.1",
  );
  await new Promise((r) => server.once("listening", r));
  t.after(() => server.close());
  const call = (path, options = {}) =>
    fetch(`http://127.0.0.1:${server.address().port}/api/v1${path}`, {
      ...options,
      headers: {
        cookie: "ev_session=token",
        origin: "http://localhost:3000",
        "X-CSRF-Token": "csrf",
        "Content-Type": "application/json",
        "Idempotency-Key": "stable-key",
        ...options.headers,
      },
    });
  return { call, calls };
}
test("P2 registration is public but same-origin and never sets a session cookie", async (t) => {
  const { call, calls } = await fixture(t, undefined, (service, path) =>
    path.endsWith("auth/register")
      ? { status: 201, body: { accountId: "new", role: "CUSTOMER" } }
      : null,
  );
  const good = await call("/auth/register", {
    method: "POST",
    body: JSON.stringify({ identifier: "new", password: "Password!1" }),
    headers: { cookie: "" },
  });
  assert.equal(good.status, 201);
  assert.equal(good.headers.get("set-cookie"), null);
  assert.equal(
    calls.some((c) => c.path.endsWith("sessions/validate")),
    false,
  );
  const bad = await call("/auth/register", {
    method: "POST",
    body: "{}",
    headers: { origin: "https://evil.test" },
  });
  assert.equal(bad.status, 403);
});
test("P2 context flags and versions are rebuilt from current validation, not browser headers", async (t) => {
  const { call, calls } = await fixture(t);
  const result = await call("/admin/accounts/account-1/lock", {
    method: "POST",
    body: JSON.stringify({ expectedVersion: 1, reason: "Khóa" }),
    headers: {
      "X-Role": "MANAGER",
      "X-Station-Create": "true",
      "X-Audit-Read": "false",
      "X-Auth-Version": "999",
      "X-Service-Name": "billing",
    },
  });
  assert.equal(result.status, 200);
  const forwarded = calls.find((c) => c.path.endsWith("account-1/lock"));
  assert.equal(forwarded.service, "identity");
  assert.equal(forwarded.headers["X-Role"], "ADMIN");
  assert.equal(forwarded.headers["X-Station-Create"], "false");
  assert.equal(forwarded.headers["X-Audit-Read"], "true");
  assert.equal(forwarded.headers["X-Auth-Version"], "4");
  assert.equal(forwarded.headers["X-Service-Name"], "gateway");
});
test("P2 proxy admits only declared methods and paths and dispatches to correct owner", async (t) => {
  const { call, calls } = await fixture(t);
  const manager = await fixture(t, { role: "MANAGER", accountId: "m", csrfToken: "csrf" });
  for (const [path, service] of [
    ["/operator/changes/commit", "operations"],
    ["/admin/stations/s/grants/m", "operations"],
    ["/operator/payment-attempts/a/evidence/refresh", "billing"],
  ]) {
    const client = path.startsWith("/admin/") ? { call, calls } : manager;
    assert.equal(
      (await client.call(path, { method: "POST", body: "{}" })).status,
      200,
    );
    assert.equal(client.calls.at(-1).service, service);
  }
  assert.equal(
    (await call("/operator/arbitrary", { method: "POST", body: "{}" })).status,
    404,
  );
  assert.equal(
    (await call("/admin/accounts", { method: "DELETE" })).status,
    404,
  );
  assert.equal(
    (
      await call("/internal/v1/authorization/check", {
        method: "POST",
        body: "{}",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await call("/operator/changes/commit", {
        method: "POST",
        body: "{}",
        headers: { "X-CSRF-Token": "wrong" },
      })
    ).status,
    403,
  );
});
test("audit requires explicit ADMIN audit flag at Gateway, before any source is read", async (t) => {
  const { call, calls } = await fixture(t, {
    accountId: "manager",
    role: "MANAGER",
    flags: { auditRead: true },
  });
  assert.equal(
    (
      await call(
        "/admin/audit?from=2026-01-01T00:00:00Z&to=2027-01-01T00:00:00Z",
      )
    ).status,
    403,
  );
  assert.equal(calls.length, 1);
});
const filters = {
  from: "2026-01-01T00:00:00Z",
  to: "2027-01-01T00:00:00Z",
  limit: "2",
};
const item = (id, minute) => ({
  auditId: String(id),
  occurredAt: `2026-01-02T00:0${minute}:00.000Z`,
  actorId: "admin",
  action: "TEST",
  details: "secret",
  password: "secret",
});
function ownerReader(data, calls = []) {
  return async (source, query) => {
    const params = new URLSearchParams(query);
    assert.equal(params.get("limit"), "1");
    const cursor = params.get("cursor");
    const offset = cursor ? Number(cursor.slice("offset-".length)) : 0;
    calls.push({ source, cursor });
    const rows = data[source] || [];
    return {
      status: 200,
      body: {
        items: rows.slice(offset, offset + 1),
        nextCursor: offset + 1 < rows.length ? `offset-${offset + 1}` : null,
      },
    };
  };
}
async function allAuditPages(read, query = filters) {
  const items = [],
    pages = [];
  let cursor;
  do {
    assert.ok(pages.length < 200, "pagination must terminate");
    const page = await auditPage({
      query: { ...query, ...(cursor ? { cursor } : {}) },
      actorId: "admin",
      internalKey: "key",
      read,
    });
    items.push(...page.items);
    pages.push(page);
    cursor = page.nextCursor;
  } while (cursor);
  return { items, pages };
}
test("audit merge retains every unconsumed owner item across pages", async () => {
  const data = {
    identity: [item(1, 1), item(2, 4)],
    operations: [item(1, 2), item(2, 5)],
    billing: [item(1, 3), item(2, 6)],
  };
  const read = ownerReader(data);
  const seen = [];
  let cursor;
  do {
    const page = await auditPage({
      query: { ...filters, ...(cursor ? { cursor } : {}) },
      actorId: "admin",
      internalKey: "key",
      read,
    });
    for (const i of page.items) {
      assert.equal(i.details, undefined);
      assert.equal(i.password, undefined);
      seen.push(`${i.source}:${i.auditId}`);
    }
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(new Set(seen).size, 6);
  assert.deepEqual(seen, [
    "identity:1",
    "operations:1",
    "billing:1",
    "identity:2",
    "operations:2",
    "billing:2",
  ]);
});
test("audit marks failed sources partial and retries them without advancing their cursor", async () => {
  let failed = true;
  const owner = ownerReader(
    Object.fromEntries(
      ["identity", "operations", "billing"].map((source) => [
        source,
        [item(1, 1)],
      ]),
    ),
  );
  const read = async (source, query) =>
    source === "billing" && failed ? { status: 503 } : owner(source, query);
  const first = await auditPage({
    query: filters,
    actorId: "admin",
    internalKey: "key",
    read,
  });
  assert.equal(first.partial, true);
  assert.deepEqual(first.unavailableSources, ["billing"]);
  failed = false;
  const second = await auditPage({
    query: { ...filters, cursor: first.nextCursor },
    actorId: "admin",
    internalKey: "key",
    read,
  });
  assert.equal(second.partial, false);
  assert.deepEqual(
    second.items.map((i) => i.source),
    ["billing"],
  );
});
test("audit rejects modified and cross-query/cross-account cursors", async () => {
  const read = ownerReader(
    Object.fromEntries(
      ["identity", "operations", "billing"].map((source) => [
        source,
        [item(1, 1), item(2, 2)],
      ]),
    ),
  );
  const first = await auditPage({
    query: filters,
    actorId: "admin",
    internalKey: "key",
    read,
  });
  for (const [query, actorId] of [
    [{ ...filters, cursor: first.nextCursor + "x" }, "admin"],
    [{ ...filters, cursor: first.nextCursor, action: "OTHER" }, "admin"],
    [{ ...filters, cursor: first.nextCursor }, "other"],
  ])
    await assert.rejects(
      auditPage({ query, actorId, internalKey: "key", read }),
      (e) => e.status === 400,
    );
});

test("audit refills owner lookahead before selecting the next merged item", async () => {
  const timed = (id, seconds) => ({
    ...item(id, 1),
    occurredAt: new Date(Date.UTC(2026, 0, 2, 0, 0, seconds)).toISOString(),
  });
  const calls = [];
  const { items, pages } = await allAuditPages(
    ownerReader(
      {
        identity: [timed(1, 1), timed(2, 3), timed(3, 4)],
        operations: [timed(1, 2), timed(2, 9), timed(3, 10)],
      },
      calls,
    ),
  );
  assert.deepEqual(
    pages.map((page) =>
      page.items.map((row) => `${row.source}:${row.auditId}`),
    ),
    [
      ["identity:1", "operations:1"],
      ["identity:2", "identity:3"],
      ["operations:2", "operations:3"],
    ],
  );
  assert.equal(
    new Set(items.map((row) => `${row.source}:${row.auditId}`)).size,
    6,
  );
  // An unconsumed head must be read again with its last consumed owner cursor.
  assert.equal(
    calls.filter(
      (call) => call.source === "operations" && call.cursor === "offset-1",
    ).length,
    2,
  );
});

test("audit limit 50 keeps continuation cursors compact despite large metadata", async () => {
  const large = Object.fromEntries(
    [
      "actorId",
      "action",
      "resourceType",
      "resourceId",
      "stationId",
      "resultCode",
      "correlationId",
    ].map((key) => [key, `${key}-${"x".repeat(80)}`]),
  );
  const data = Object.fromEntries(
    ["identity", "operations", "billing"].map((source, sourceIndex) => [
      source,
      Array.from({ length: 50 }, (_, index) => ({
        ...item(index + 1, 1),
        ...large,
        occurredAt: new Date(
          Date.UTC(2026, 0, 2, 0, 0, 0, index * 3 + sourceIndex),
        ).toISOString(),
      })),
    ]),
  );
  const calls = [],
    read = ownerReader(data, calls);
  const first = await auditPage({
    query: { ...filters, limit: "50" },
    actorId: "admin",
    internalKey: "key",
    read,
  });
  assert.equal(first.items.length, 50);
  assert.ok(calls.length <= 53);
  assert.ok(Buffer.byteLength(first.nextCursor) < 4000);
  const cursorState = JSON.parse(
    Buffer.from(first.nextCursor.split(".")[0], "base64url").toString(),
  );
  for (const state of Object.values(cursorState.state))
    assert.deepEqual(Object.keys(state).sort(), ["cursor", "done"]);
  assert.equal(JSON.stringify(cursorState).includes(large.actorId), false);
  const rest = await allAuditPages(read, {
    ...filters,
    limit: "50",
    cursor: first.nextCursor,
  });
  const combined = [...first.items, ...rest.items];
  assert.equal(combined.length, 150);
  assert.equal(
    new Set(combined.map((row) => `${row.source}:${row.auditId}`)).size,
    150,
  );
  for (const page of rest.pages)
    if (page.nextCursor) assert.ok(Buffer.byteLength(page.nextCursor) < 4000);
});

test("audit compares mixed fractional precision as instants and preserves microsecond order", async () => {
  const precise = (id, fraction) => ({
    ...item(id, 1),
    occurredAt: `2026-01-02T00:00:00.${fraction}Z`,
  });
  const { items } = await allAuditPages(
    ownerReader({
      identity: [
        precise(1, "123000"),
        precise(2, "123001"),
        precise(3, "123999"),
      ],
      operations: [precise(1, "123"), precise(2, "123002")],
      billing: [precise(2, "123"), precise(10, "123000")],
    }),
  );
  assert.deepEqual(
    items.map((row) => `${row.source}:${row.auditId}`),
    [
      "billing:2",
      "billing:10",
      "identity:1",
      "operations:1",
      "identity:2",
      "operations:2",
      "identity:3",
    ],
  );
});

test("audit retries a mid-page owner failure from its last consumed cursor and fails closed when all owners fail", async () => {
  let failed = true;
  const calls = [],
    owner = ownerReader(
      { identity: [item(1, 1), item(2, 2), item(3, 3)] },
      calls,
    );
  const read = async (source, query) =>
    failed && new URLSearchParams(query).get("cursor") === "offset-1"
      ? { status: 503 }
      : owner(source, query);
  const query = { ...filters, source: "identity", limit: "3" };
  const first = await auditPage({
    query,
    actorId: "admin",
    internalKey: "key",
    read,
  });
  assert.deepEqual(
    first.items.map((row) => row.auditId),
    ["1"],
  );
  assert.equal(first.partial, true);
  assert.deepEqual(first.unavailableSources, ["identity"]);
  failed = false;
  const next = await auditPage({
    query: { ...query, cursor: first.nextCursor },
    actorId: "admin",
    internalKey: "key",
    read,
  });
  assert.deepEqual(
    next.items.map((row) => row.auditId),
    ["2", "3"],
  );
  assert.equal(next.partial, false);
  assert.equal(next.nextCursor, null);
  assert.equal(calls[1].cursor, "offset-1");
  await assert.rejects(
    auditPage({
      query: filters,
      actorId: "admin",
      internalKey: "key",
      read: async () => ({ status: 503 }),
    }),
    (error) => error.status === 503 && error.code === "DEPENDENCY_UNAVAILABLE",
  );
});

test("only a manager explicitly granted station creation can create stations", async (t) => {
  for (const [role, stationCreate, expected] of [
    ["CUSTOMER", false, 403], ["CUSTOMER", true, 403],
    ["ADMIN", true, 403], ["MANAGER", false, 403],
    ["MANAGER", true, 200],
  ]) {
    const { call, calls } = await fixture(t, {
      accountId: "actor", role, flags: { stationCreate }, csrfToken: "csrf",
    });
    const response = await call("/operator/stations", {
      method: "POST", body: "{}", headers: { "X-Station-Create": "true", "X-Role": "MANAGER" },
    });
    assert.equal(response.status, expected);
    assert.equal(calls.some(c => c.service === "operations"), expected === 200);
  }
});

test("customer management requests stop at gateway, customer services remain accessible", async (t) => {
  const { call, calls } = await fixture(t, {
    accountId: "c", role: "CUSTOMER", csrfToken: "csrf",
  });
  for (const path of ["/operator/stations", "/operator/stations/s/config",
    "/operator/maintenance", "/operator/incidents", "/operator/sales/b",
    "/operator/collections/summary", "/admin/accounts", "/admin/stations",
    "/operator/analytics/utilization"]) {
    assert.equal((await call(path)).status, 403, path);
  }
  for (const path of ["/operator/stations/upload-image", "/operator/changes/commit",
    "/operator/stations/s/pillars", "/operator/ports/p/update", "/operator/stations/s/tariffs",
    "/operator/payment-attempts/a/reconcile", "/admin/stations/s/grants/m"]) {
    assert.equal((await call(path, { method: "POST", body: "{}" })).status, 403, path);
  }
  assert.ok(calls.every(c => c.path.endsWith("sessions/validate")));
  for (const path of ["/stations", "/bookings", "/notifications"])
    assert.equal((await call(path)).status, 200, path);
});

for (const role of ["CUSTOMER", "MANAGER", "ADMIN"]) {
  test(role + " cannot use retired simulation or allocation routes", async (t) => {
    const { call, calls } = await fixture(t, { accountId: "u", role, csrfToken: "csrf" });
    assert.equal((await call("/simulator/state")).status, 404);
    for (const path of ["/simulator/config", "/simulator/trigger", "/operator/load-balancing/simulate", "/bookings/smart"])
      assert.equal((await call(path, { method: "POST", body: "{}" })).status, 404, path);
    assert.ok(calls.every(c => c.path.endsWith("sessions/validate")));
  });
}
