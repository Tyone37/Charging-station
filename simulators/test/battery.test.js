import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Simulator } from "../src/simulator.js";

test("battery SoC rises and charging stops at full capacity", () => {
  const dir = mkdtempSync(join(tmpdir(), "sim-bat-"));
  try {
    let clock = Date.parse("2026-12-25T01:00:00Z");
    const sim = new Simulator({
      source: "charger-a",
      file: join(dir, "state.json"),
      now: () => clock,
      speed: 60,
    });
    sim.command("cmd-1", {
      deviceId: "device-a-1",
      portId: "port-a-1",
      sessionId: "sess-bat-1",
      kind: "START",
      acceptedAt: new Date(clock).toISOString(),
      startBefore: new Date(clock + 1800000).toISOString(),
      stopAt: new Date(clock + 3600000).toISOString(),
      ratedPowerW: "50000",
    });

    clock += 10000;
    sim.tick();
    const meterEvents = sim.state.events
      .map((e) => e.body)
      .filter((e) => e.eventType === "METER");
    assert.ok(meterEvents.length >= 1);
    assert.equal(typeof meterEvents[0].socPct, "number");
    assert.equal(meterEvents[0].powerW, "3600");
    clock += 900000;
    sim.tick();

    const fullSignal = sim.state.events
      .map((e) => e.body)
      .find((e) => e.eventType === "SESSION_SIGNAL" && e.reason === "VEHICLE_FULL");
    assert.ok(fullSignal, "Expected VEHICLE_FULL signal when reaching target SoC");

  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
