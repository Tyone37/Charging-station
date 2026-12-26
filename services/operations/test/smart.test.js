import test from "node:test";
import assert from "node:assert/strict";
import {
  computePriorityScore,
  SmartFeatures,
  classifyStationLoad,
} from "../src/smart.js";
import { validateEvent } from "../src/domain.js";

test("priority score prioritizes critically low battery EVs over high-battery EVs", () => {
  assert.ok(computePriorityScore(10) > computePriorityScore(20));
  assert.ok(computePriorityScore(20) > computePriorityScore(50));
  assert.ok(computePriorityScore(50) > computePriorityScore(85));
});

test("station load classification distinguishes overloaded, balanced, and underutilized stations", () => {
  assert.equal(
    classifyStationLoad({ utilizationPct: 85, waitlistCount: 0, totalBookings: 10 })
      .loadCategory,
    "OVERLOADED",
  );
  assert.equal(
    classifyStationLoad({ utilizationPct: 40, waitlistCount: 3, totalBookings: 5 })
      .loadCategory,
    "OVERLOADED",
  );
  assert.equal(
    classifyStationLoad({ utilizationPct: 45, waitlistCount: 0, totalBookings: 6 })
      .loadCategory,
    "BALANCED",
  );
  assert.equal(
    classifyStationLoad({ utilizationPct: 10, waitlistCount: 0, totalBookings: 1 })
      .loadCategory,
    "UNDERUTILIZED",
  );
  assert.equal(
    classifyStationLoad({ utilizationPct: 0, waitlistCount: 0, totalBookings: 0 })
      .loadCategory,
    "UNDERUTILIZED",
  );
});

test("METER event validation accepts valid socPct and rejects out-of-range values", () => {
  const base = {
    eventId: "evt-1",
    deviceId: "dev-1",
    portId: "port-1",
    sessionId: "sess-1",
    eventType: "METER",
    occurredAt: "2026-12-25T00:00:00Z",
    sequence: 1,
    energyWh: "1200",
    powerW: "7200",
  };
  assert.doesNotThrow(() => validateEvent({ ...base, socPct: 0 }));
  assert.doesNotThrow(() => validateEvent({ ...base, socPct: 80 }));
  assert.doesNotThrow(() => validateEvent({ ...base, socPct: 100 }));
  assert.throws(() => validateEvent({ ...base, socPct: -1 }));
  assert.throws(() => validateEvent({ ...base, socPct: 101 }));
  assert.throws(() => validateEvent({ ...base, socPct: 50.5 }));
});

test("analytics uses weekly port hours, preserves Wh and excludes stations without capacity from the average", async () => {
  const entries = [
    { station_id: "a", port_count: 2, weekly_minutes: 600, used_us: 600 * 60000000,
      valid_count: 4, completed_count: 4, wh: 13, hr: 23 },
    { station_id: "b", port_count: 1, weekly_minutes: 300, waiting_count: 2 },
    { station_id: "c", port_count: 0 },
  ];
  const report = new SmartFeatures({
    now: () => Date.UTC(2026, 11, 25),
    pool: { execute: async () => [entries] },
  });
  const { stations, summary } = await report.utilizationAnalytics({ role: "ADMIN", id: "admin" });
  assert.deepEqual(stations.map(s => s.utilizationPct), [50, 0, null]);
  assert.equal(stations[0].totalEnergyKwh, 0.013);
  assert.equal(stations[0].peakHour, "23:00 – 00:00");
  assert.equal(summary.avgUtilizationPct, 40);
  assert.equal(summary.unclassifiedCount, 1);
  assert.equal(summary.totalWaitlist, 2);
  await assert.rejects(report.utilizationAnalytics({ role: "CUSTOMER" }), { code: "ACCESS_DENIED" });
});
