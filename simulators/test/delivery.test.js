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
