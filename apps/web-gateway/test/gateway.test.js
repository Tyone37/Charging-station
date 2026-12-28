import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";

test("gateway readiness waits for every discovered backend", async (t) => {
  const server = createApp({
    internalKey: "key",
    upstream: async (name) => ({ status: name === "operations" ? 503 : 200 }),
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => server.close());
  const response = await fetch(
    "http://127.0.0.1:" + server.address().port + "/health",
  );
  assert.equal(response.status, 503);
});

async function fixture(t, override = () => undefined) {
  const calls = [];
  const upstream = async (service, path, options = {}) => {
    calls.push({ service, path, ...options });
    const custom = override(service, path, options);
    if (custom !== undefined) return custom;
    if (path.endsWith("/auth/login"))
      return {
        status: 200,
        body: {
          accountId: "customer-1",
          role: "CUSTOMER",
          csrfToken: "csrf",
          token: "private-token",
          expiresAt: new Date(Date.now() + 86400000).toISOString(),
        },
      };
    if (path.endsWith("/sessions/validate"))
      return options.body.token === "private-token"
        ? {
            status: 200,
            body: {
              accountId: "customer-1",
              role: "CUSTOMER",
              csrfToken: "csrf",
            },
          }
        : { status: 401, body: { code: "SESSION_REQUIRED" } };
    if (path.endsWith("/auth/logout")) return { status: 204 };
    return { status: 200, body: { ok: true } };
  };
  const server = createApp({
    upstream,
    internalKey: "key",
    publicOrigin: "http://localhost:3000",
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = (path, options = {}) => fetch(url + path, options);
  return { call, calls };
}
test("login verifies source and uses HttpOnly SameSite cookie without exposing token", async (t) => {
  const { call } = await fixture(t);
  assert.equal(
    (
      await call("/api/v1/auth/login", {
        method: "POST",
        headers: {
          Origin: "http://evil.test",
          "Content-Type": "application/json",
        },
        body: "{}",
      })
    ).status,
    403,
  );
  const response = await call("/api/v1/auth/login", {
    method: "POST",
    headers: {
      Origin: "http://localhost:3000",
      "Content-Type": "application/json",
    },
    body: "{}",
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("set-cookie"), /HttpOnly/);
  assert.match(response.headers.get("set-cookie"), /SameSite=Strict/);
  assert.equal((await response.json()).token, undefined);
  assert.ok(response.headers.get("x-correlation-id"));
});
test("writes require origin and CSRF; proxy replaces supplied internal context", async (t) => {
  const { call, calls } = await fixture(t);
  const headers = {
    Origin: "http://localhost:3000",
    Cookie: "ev_session=private-token",
    "Content-Type": "application/json",
    "X-Internal-Key": "evil",
    "X-Account-Id": "customer-2",
    "X-Role": "MANAGER",
  };
  assert.equal(
    (await call("/api/v1/bookings", { method: "POST", headers, body: "{}" }))
      .status,
    403,
  );
  const response = await call("/api/v1/bookings", {
    method: "POST",
    headers: {
      ...headers,
      "X-CSRF-Token": "csrf",
      "Idempotency-Key": "stable-key",
    },
    body: "{}",
  });
  assert.equal(response.status, 200);
  const forwarded = calls.find((c) => c.service === "operations");
  assert.equal(forwarded.headers["X-Account-Id"], "customer-1");
  assert.equal(forwarded.headers["X-Role"], "CUSTOMER");
  assert.equal(forwarded.headers["X-Internal-Key"], "key");
  assert.equal(forwarded.headers.Cookie, undefined);
  assert.equal(forwarded.headers["Idempotency-Key"], "stable-key");
});
test("unknown and internal routes are unavailable publicly; revoked logout clears cookie", async (t) => {
  const { call } = await fixture(t);
  assert.equal((await call("/internal/v1/sessions/validate")).status, 404);
  assert.equal(
    (
      await call("/api/v1/unrecognized", {
        headers: { Cookie: "ev_session=private-token" },
      })
    ).status,
    404,
  );
  const response = await call("/api/v1/auth/logout", {
    method: "POST",
    headers: { Origin: "http://localhost:3000", Cookie: "ev_session=revoked" },
  });
  assert.equal(response.status, 204);
  assert.match(response.headers.get("set-cookie"), /Max-Age=0/);
});
test("booking detail reflects Billing availability and preserves booking status", async (t) => {
  let billing;
  const { call } = await fixture(t, (service) => {
    if (service === "billing") return billing;
    if (service === "operations")
      return {
        status: 200,
        body: {
          bookingId: "b1",
          stationId: "s1",
          sessionId: "session",
          status: "IN_USE",
          sessionStatus: "COMPLETED",
          finalizedAt: "2026-12-01T01:00:00Z",
        },
      };
  });
  for (const [result, expected] of [
    [{ status: 503 }, "TEMP_UNAVAILABLE"],
    [{ status: 200, body: { invoice: null } }, "PENDING_CREATION"],
    [{ status: 200, body: { invoice: { status: "PAID" } } }, "AVAILABLE"],
  ]) {
    billing = result;
    const response = await call("/api/v1/bookings/b1", {
      headers: { Cookie: "ev_session=private-token" },
    });
    const body = await response.json();
    assert.equal(body.invoiceState, expected);
    assert.equal(body.status, "IN_USE");
    assert.equal(body.invoice, undefined);
  }
});

test("invoice lookup verifies Operations ownership before looking up any Billing data", async (t) => {
  const { call, calls } = await fixture(t, (service, path) =>
    service === "operations" && path.includes("/sessions/")
      ? { status: 404, body: { code: "NOT_FOUND" } }
      : undefined,
  );
  const response = await call("/api/v1/sessions/foreign-session/invoice", {
    headers: { Cookie: "ev_session=private-token" },
  });
  assert.equal(response.status, 404);
  assert.equal(
    calls.some((c) => c.service === "billing"),
    false,
  );
});
test("unfinalized sessions do not request invoices even when their status is terminal", async (t) => {
  const { call, calls } = await fixture(t, (service, path) =>
    service === "operations" && path.includes("/sessions/")
      ? {
          status: 200,
          body: {
            sessionId: "session",
            status: "COMPLETED",
            finalizedAt: null,
          },
        }
      : undefined,
  );
  const response = await call("/api/v1/sessions/session/invoice", {
    headers: { Cookie: "ev_session=private-token" },
  });
  assert.equal((await response.json()).invoiceState, "NOT_ELIGIBLE");
  assert.equal(
    calls.some((c) => c.service === "billing"),
    false,
  );
});
test("operator aggregate uses Operations-authorized links and keeps Operations data when Billing is down", async (t) => {
  const { call, calls } = await fixture(t, (service, path) => {
    if (path.endsWith("/sessions/validate"))
      return { status: 200, body: { accountId: "manager", role: "MANAGER" } };
    if (
      service === "operations" &&
      path.startsWith("/internal/v1/operator/sales/")
    )
      return {
        status: 200,
        body: {
          booking: { bookingId: "booking-allowed" },
          session: {
            sessionId: "session-allowed",
            bookingId: "booking-allowed",
            stationId: "station-allowed",
            status: "COMPLETED",
            finalizedAt: "2026-12-01T00:00:00Z",
          },
        },
      };
    if (service === "billing")
      return { status: 503, body: { code: "DEPENDENCY_UNAVAILABLE" } };
  });
  const response = await call(
    "/api/v1/operator/sales/booking-allowed?stationId=station-forged",
    { headers: { Cookie: "ev_session=private-token" } },
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.booking.bookingId, "booking-allowed");
  assert.equal(body.invoiceState, "TEMP_UNAVAILABLE");
  const billing = calls.find((c) => c.service === "billing");
  assert.match(
    billing.path,
    /bookingId=booking-allowed&stationId=station-allowed/,
  );
  assert.equal(billing.path.includes("forged"), false);
});

test("reverse-geocode validates coordinate ranges and ip-locate is removed", async (t) => {
  const { call } = await fixture(t);
  assert.equal((await call("/reverse-geocode?lat=999&lng=109")).status, 400);
  assert.equal((await call("/reverse-geocode?lat=13.75&lng=-200")).status, 400);
  assert.equal((await call("/ip-locate")).status, 404);
});
