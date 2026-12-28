import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Simulator } from "../src/simulator.js";
import { fetchBindings, applyBindings, signBindings } from "../src/bindings.js";
const key = "a".repeat(32),
  source = "charger-a",
  at = Date.parse("2026-12-01T01:00:00Z");
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "p2-bindings-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return new Simulator({
    source,
    file: join(dir, "state.json"),
    now: () => at,
    speed: 1,
  });
}
const snapshot = (revision = "1", serviceStatus = "OUT_OF_SERVICE") => ({
  sourceId: source,
  revision,
  bindings: [
    {
      deviceId: "new-device",
      portId: "new-port",
      stationId: "new-station",
      pillarId: "new-pillar",
      serviceStatus,
    },
  ],
});
test("authenticated binding fetch binds exact query, response raw bytes, source and freshness", async () => {
  const path = "/internal/v1/device-bindings?sourceId=charger-a",
    raw = JSON.stringify(snapshot()),
    headers = signBindings(source, key, new Date(at).toISOString(), path, raw);
  let called;
  const fetchImpl = async (url, options) => {
    called = { url, options };
    return new Response(raw, { headers });
  };
  assert.deepEqual(
    await fetchBindings({
      source,
      key,
      url: "http://ops",
      fetchImpl,
      now: () => at,
    }),
    snapshot(),
  );
  assert.equal(called.url, `http://ops${path}`);
  assert.equal(
    called.options.headers["X-Signature"],
    signBindings(source, key, new Date(at).toISOString(), path)["X-Signature"],
  );
  for (const bad of [
    new Response(raw + " ", { headers }),
    new Response(raw, { headers: { ...headers, "X-Source-Id": "charger-b" } }),
    new Response(raw, {
      headers: { ...headers, "X-Sent-At": new Date(at - 300001).toISOString() },
    }),
  ])
    await assert.rejects(
      fetchBindings({
        source,
        key,
        url: "http://ops",
        now: () => at,
        fetchImpl: async () => bad,
      }),
    );
});
test("binding snapshots are atomic, survive restart and reject older or changed revisions", (t) => {
  const s = fixture(t);
  assert.equal(applyBindings(s, snapshot("2")), true);
  assert.equal(applyBindings(s, snapshot("2")), false);
  assert.equal(applyBindings(s, snapshot("1")), false);
  assert.throws(() => applyBindings(s, snapshot("2", "AVAILABLE")));
  assert.throws(() =>
    applyBindings(s, {
      ...snapshot("3"),
      bindings: [...snapshot().bindings, ...snapshot().bindings],
    }),
  );
  const restarted = new Simulator({ source, file: s.file, now: () => at });
  assert.equal(restarted.state.bindingSnapshot.revision, "2");
  assert.equal(applyBindings(restarted, snapshot("3", "MAINTENANCE")), true);
});
test("maintenance service status keeps heartbeat, STOP and immutable original proofs alive", (t) => {
  const s = fixture(t);
  applyBindings(s, snapshot("1", "AVAILABLE"));
  const command = {
    deviceId: "new-device",
    portId: "new-port",
    sessionId: "session",
    kind: "START",
    acceptedAt: new Date(at).toISOString(),
    startBefore: new Date(at + 60000).toISOString(),
    stopAt: new Date(at + 60000).toISOString(),
  };
  s.command("start", command);
  applyBindings(s, snapshot("2", "MAINTENANCE"));
  s.event(
    { deviceId: "new-device", portId: "new-port", sequence: 0 },
    "HEARTBEAT",
  );
  s.command("stop", { ...command, kind: "STOP" });
  assert.ok(s.state.events.some((e) => e.body.eventType === "HEARTBEAT"));
  assert.ok(s.state.events.some((e) => e.body.eventType === "STOP_RESULT"));
  assert.deepEqual(s.command("start", command), {
    commandId: "start",
    status: "ACCEPTED",
  });
  assert.ok(s.state.commands.start.command);
});
