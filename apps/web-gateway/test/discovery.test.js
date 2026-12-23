import test from "node:test";
import assert from "node:assert/strict";
import { createUpstream } from "../src/upstream.js";
import { createDiscovery } from "../../../shared/discovery.mjs";

test("fails over reads and keyed writes, but never replays login or a denial", async () => {
  for (const [path, method, headers, status, count] of [
    ["/health", "GET", {}, 503, 2],
    ["/api/v1/bookings", "POST", { "Idempotency-Key": "same" }, 503, 2],
    ["/api/v1/bookings", "POST", {}, 503, 1],
    ["/api/v1/auth/login", "POST", { "Idempotency-Key": "test" }, 503, 1],
    ["/api/v1/bookings", "GET", {}, 403, 1],
  ]) {
    const seen = [];
    const call = createUpstream({
      registryUrl: "http://registry",
      internalKey: "test",
      fetchImpl: async (url, opts) => {
        if (url.startsWith("http://registry"))
          return Response.json({
            instances: [{ baseUrl: "http://a" }, { baseUrl: "http://b" }],
          });
        seen.push([url, opts.body, opts.headers["Idempotency-Key"]]);
        return Response.json(
          {},
          { status: url.startsWith("http://a") ? status : 200 },
        );
      },
    });
    const result = await call("operations", path, {
      method,
      headers,
      body: method === "POST" ? { id: 123 } : undefined,
    });
    assert.equal(result.status, count === 2 ? 200 : status);
    assert.equal(seen.length, count);
    if (count === 1 && status === 503) {
      const next = await call("operations", path, {
        method,
        headers,
        body: { id: 124 },
      });
      assert.equal(next.status, 200);
      assert.equal(seen[1][0], "http://b" + path);
    }
    if (count === 2) {
      assert.deepEqual(seen[0].slice(1), seen[1].slice(1));
      await call("operations", "/health");
      await call("operations", "/health");
      assert.deepEqual(seen.slice(2).map(([url]) => url), [
        "http://b/health",
        "http://b/health",
      ]);
    }
  }
});

test("never serves a cached address past its lease", async () => {
  let clock = 1000;
  const call = createDiscovery({
    now: () => clock,
    registryUrl: "http://registry",
    fetchImpl: async (url) =>
      url.startsWith("http://registry")
        ? Response.json({
            instances: [
              { baseUrl: "http://a", expiresAt: new Date(1500).toISOString() },
              { baseUrl: "http://b", expiresAt: new Date(2500).toISOString() },
            ],
          })
        : Response.json(url),
  });
  assert.equal(
    await (await call("billing", "/health")).json(),
    "http://a/health",
  );
  clock = 1500;
  assert.equal(
    await (await call("billing", "/health")).json(),
    "http://b/health",
  );
  clock = 2500;
  await assert.rejects(call("billing", "/health"), /No ready/);
});
