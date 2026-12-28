import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Simulator } from "../src/simulator.js";
import { flushEvents } from "../src/delivery.js";

test("one rejected proof is retained without blocking other ports or heartbeats", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "ev-delivery-")), "state.json");
  const sim = new Simulator({ source: "charger-b", file });
  sim.state.events = [
    { body: { eventId: "conflict" }, delivered: false },
    { body: { eventId: "heartbeat" }, delivered: false },
  ];
  await flushEvents(sim, async (body) => ({
    status: body.eventId === "conflict" ? 409 : 200,
  }));
  const restored = new Simulator({ source: "charger-b", file });
  assert.equal(restored.state.events[0].rejectedStatus, 409);
  assert.equal(restored.state.events[1].delivered, true);
});

test("an obsolete binding heartbeat is quarantined while later heartbeat and STOP proof progress", async () => {
  const file = join(
    mkdtempSync(join(tmpdir(), "ev-binding-delivery-")),
    "state.json",
  );
  const sim = new Simulator({ source: "charger-a", file });
  const bodies = [
    {
      eventId: "obsolete",
      eventType: "HEARTBEAT",
      portId: "removed-port",
      deviceId: "removed-device",
    },
    {
      eventId: "current",
      eventType: "HEARTBEAT",
      portId: "current-port",
      deviceId: "current-device",
    },
    {
      eventId: "stop-proof",
      eventType: "STOP_RESULT",
      portId: "current-port",
      deviceId: "current-device",
      sessionId: "session",
      commandId: "stop",
      outcome: "SUCCEEDED",
      energyWh: "25",
      final: true,
    },
  ];
  sim.state.events = bodies.map((body) => ({ body, delivered: false }));
  const sent = [];
  await flushEvents(sim, async (body) => {
    sent.push(body.eventId);
    return new Response(
      JSON.stringify(
        body.eventId === "obsolete"
          ? { code: "SOURCE_BINDING_MISMATCH" }
          : { accepted: true },
      ),
      { status: body.eventId === "obsolete" ? 403 : 200 },
    );
  });
  assert.deepEqual(sent, ["obsolete", "current", "stop-proof"]);
  const restored = new Simulator({ source: "charger-a", file });
  assert.deepEqual(
    restored.state.events.map((e) => e.body),
    bodies,
  );
  assert.deepEqual(
    restored.state.events.map((e) => e.delivered),
    [true, true, true],
  );
  assert.equal(restored.state.events[0].rejectedStatus, 403);
  assert.equal(restored.state.events[1].rejectedStatus, undefined);
  assert.equal(restored.state.events[2].rejectedStatus, undefined);
});

test("unknown binding authorization failures remain pending and retain the remaining queue", async () => {
  for (const [status, raw] of [
    [403, JSON.stringify({ code: "ACCESS_DENIED" })],
    [403, JSON.stringify({})],
    [403, "not-json"],
    [401, JSON.stringify({ code: "SOURCE_BINDING_MISMATCH" })],
  ]) {
    const file = join(
      mkdtempSync(join(tmpdir(), "ev-auth-delivery-")),
      "state.json",
    );
    const sim = new Simulator({ source: "charger-a", file });
    sim.state.events = [
      { body: { eventId: "retry" }, delivered: false },
      { body: { eventId: "later" }, delivered: false },
    ];
    sim.save();
    const sent = [];
    await flushEvents(sim, async (body) => {
      sent.push(body.eventId);
      return new Response(raw, { status });
    });
    assert.deepEqual(sent, ["retry"]);
    const restored = new Simulator({ source: "charger-a", file });
    assert.deepEqual(restored.state.events, [
      { body: { eventId: "retry" }, delivered: false },
      { body: { eventId: "later" }, delivered: false },
    ]);
  }
});

test("flushEvents coalesces superseded undelivered non-final METER events and prunes delivered ones", async () => {
  const file = join(
    mkdtempSync(join(tmpdir(), "ev-compact-delivery-")),
    "state.json",
  );
  const sim = new Simulator({ source: "charger-a", file });
  sim.state.events = [
    { body: { eventId: "m-old-1", sessionId: "s1", eventType: "METER", final: false, energyWh: "10" }, delivered: true },
    { body: { eventId: "start-1", sessionId: "s1", eventType: "START_RESULT", outcome: "SUCCEEDED" }, delivered: true },
    { body: { eventId: "m-new-1", sessionId: "s1", eventType: "METER", final: false, energyWh: "20" }, delivered: false },
    { body: { eventId: "m-new-2", sessionId: "s1", eventType: "METER", final: false, energyWh: "30" }, delivered: false },
    { body: { eventId: "m-old-s2", sessionId: "s2", eventType: "METER", final: false, energyWh: "5" }, delivered: false },
    { body: { eventId: "m-final-s2", sessionId: "s2", eventType: "METER", final: true, energyWh: "50" }, delivered: false },
    { body: { eventId: "handover-s2", sessionId: "s2", eventType: "HANDOVER" }, delivered: false },
  ];
  const sent = [];
  await flushEvents(sim, async (body) => {
    sent.push(body.eventId);
    return new Response(JSON.stringify({ accepted: true }), { status: 200 });
  });
  assert.deepEqual(sent, ["m-new-2", "m-final-s2", "handover-s2"]);
  const restored = new Simulator({ source: "charger-a", file });
  assert.deepEqual(
    restored.state.events.map((e) => e.body.eventId),
    ["start-1", "m-final-s2", "handover-s2"],
  );
});
