import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Simulator } from "../src/simulator.js";

function fixture(source = "charger-a") {
  let now = Date.parse("2026-12-01T03:00:00Z");
  const file = join(mkdtempSync(join(tmpdir(), "ev-sim-")), "state.json");
  const sim = new Simulator({ source, file, now: () => now, speed: 60 });
  return {
    sim,
    file,
    advance: (ms) => {
      now += ms;
      sim.tick();
    },
  };
}
const command = {
  deviceId: "device-a-1",
  portId: "port-a-1",
  sessionId: "session-1",
  kind: "START",
  acceptedAt: "2026-12-01T03:00:00Z",
  startBefore: "2026-12-01T03:30:00Z",
  stopAt: "2026-12-01T03:30:00Z",
};

test("both sources respect a low power port on START and meter readings", () => {
  for (const source of ["charger-a", "charger-b"]) {
    const { sim, advance } = fixture(source);
    sim.command("low", { ...command, ratedPowerW: "1500" });
    advance(1200);
    const [start, meter] = sim.state.events.map((e) => e.body);
    assert.equal(start.powerW, "1500");
    assert.equal(meter.powerW, "1500");
    assert.equal(meter.energyWh, source === "charger-a" ? "30" : "27");
  }
});

test("independent A and B models yield their respective power profile", () => {
  const a = fixture("charger-a"),
    b = fixture("charger-b");
  a.sim.command("a", command);
  b.sim.command("b", command);
  a.advance(5000);
  b.advance(5000);
  assert.notEqual(
    a.sim.state.sessions["session-1"].energyWh,
    b.sim.state.sessions["session-1"].energyWh,
  );
});

test("duplicate command survives restart and changed payload is rejected", () => {
  const { sim, file } = fixture();
  const first = sim.command("start-1", command);
  const restored = new Simulator({
    source: "charger-a",
    file,
    now: sim.now,
    speed: 60,
  });
  assert.deepEqual(restored.command("start-1", command), first);
  assert.throws(
    () => restored.command("start-1", { ...command, portId: "port-2" }),
    /KEY_REUSED/,
  );
});
test("stop produces final meter and handover evidence with nonnegative energy", () => {
  const { sim, advance } = fixture();
  sim.command("start-1", command);
  advance(30000);
  sim.command("stop-1", { ...command, kind: "STOP" });
  advance(1000);
  const events = sim.state.events.map((x) => x.body);
  assert.ok(
    events.some(
      (x) => x.eventType === "STOP_RESULT" && x.outcome === "SUCCEEDED",
    ),
  );
  assert.ok(events.some((x) => x.final && BigInt(x.energyWh) > 0n));
  assert.ok(
    events.some(
      (x) => x.eventType === "HANDOVER" && x.connectorOccupied === false,
    ),
  );
});
test("start past deadline proves no energy and no occupied connector", () => {
  const { sim, advance } = fixture();
  advance(1800001);
  sim.command("start-1", command);
  const event = sim.state.events[0].body;
  assert.equal(event.outcome, "FAILED");
  assert.equal(event.didEnergize, false);
  assert.equal(event.connectorOccupied, false);
});
test("source B replays stepped measurements and auto stops at deadline", () => {
  const { sim, advance } = fixture("charger-b");
  sim.command("start-1", command);
  advance(1800000);
  assert.ok(
    sim.state.events.some((x) => x.body.eventType === "SESSION_SIGNAL"),
  );
  assert.equal(sim.state.sessions["session-1"].stopped, true);
  sim.command("stop-after-deadline", { ...command, kind: "STOP" });
  const result = sim.state.events.find(
    (x) => x.body.commandId === "stop-after-deadline",
  ).body;
  assert.equal(result.eventType, "STOP_RESULT");
  assert.equal(Date.parse(result.occurredAt), Date.parse(command.stopAt));
});
test("payment duplicate produces one reference across restart and rejects changed amount", () => {
  const { sim, file } = fixture("payment");
  const input = {
    invoiceId: "invoice-1",
    amountVnd: "2000",
    currency: "VND",
    correlationId: "c",
  };
  const proof = sim.charge("attempt-1", input);
  const restored = new Simulator({
    source: "payment",
    file,
    now: sim.now,
    speed: 60,
  });
  assert.deepEqual(restored.charge("attempt-1", input), proof);
  assert.throws(
    () => sim.charge("attempt-1", { ...input, amountVnd: "3000" }),
    /KEY_REUSED/,
  );
  assert.throws(() => sim.charge("attempt-2", input), /ALREADY_PAID/);
});

test("idle ticks skip writes and compaction preserves failed and session evidence", () => {
  const { sim, file } = fixture();
  const saved = sim.save.bind(sim);
  let writes = 0;
  sim.save = () => {
    writes++;
    saved();
  };
  sim.tick();
  assert.equal(writes, 0);
  for (const type of [
    "HEARTBEAT",
    "HEARTBEAT",
    "METER",
    "HEARTBEAT",
    "HEARTBEAT",
  ])
    sim.event({ sequence: 0 }, type);
  for (const e of sim.state.events.slice(0, 4)) e.delivered = true;
  sim.state.events[1].rejectedStatus = 409;
  sim.tick();
  sim.tick();
  assert.equal(writes, 1);
  const restored = new Simulator({ source: "charger-a", file });
  assert.deepEqual(
    restored.state.events.map((e) => e.body.eventType),
    ["HEARTBEAT", "METER", "HEARTBEAT", "HEARTBEAT"],
  );
  assert.equal(restored.state.events[0].rejectedStatus, 409);
  assert.equal(restored.state.events[3].delivered, false);
});
