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
    classifyStationLoad({ utilizationPct: 65, waitlistCount: 0, totalBookings: 10 })
      .loadCategory,
    "OVERLOADED",
  );
  assert.equal(
    classifyStationLoad({ utilizationPct: 30, waitlistCount: 1, totalBookings: 5 })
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
    { station_id: "b", port_count: 1, weekly_minutes: 300, waiting_count: 1 },
    { station_id: "c", port_count: 0 },
  ];
  const report = new SmartFeatures({
    now: () => Date.UTC(2026, 11, 25),
    revenue: async (_,ids,from,to,count) => {
      assert.deepEqual(ids,["a","b","c"]);
      return new Map([["a",{paid:"500",debt:"900",billed:"1400",buckets:["200",...Array(count-1).fill("0")]}]]);
    },
    pool: { execute: async sql => sql.includes("FROM power_plan")
      ? [[{payload:{summary:[{stationId:"a",allocated:3000,limit:6000,reserved:0}]}}]]
      : [entries] },
  });
  const { stations, summary, window: win } = await report.utilizationAnalytics({ role: "ADMIN", id: "admin" }, { window: "7d" });
  assert.equal(win, "7d");
  assert.equal(stations[0].power.allocated,3000);
  assert.deepEqual(stations.map(s => s.utilizationPct), [50, 0, null]);
  assert.equal(stations[0].totalEnergyKwh, 0.013);
  assert.equal(stations[0].peakHour, "23:00 – 00:00");
  assert.equal(summary.avgUtilizationPct, 40);
  assert.equal(summary.unclassifiedCount, 1);
  assert.equal(summary.totalWaitlist, 1);
  assert.equal(stations[1].loadCategory, "OVERLOADED");

  const live = await report.utilizationAnalytics({ role: "ADMIN", id: "admin" }, { window: "2h" });
  const demo = await report.utilizationAnalytics({role:"ADMIN",id:"admin"}, {window:"2h",loadMode:"demo"});
  assert.deepEqual(demo.thresholds,{lowPct:2,highPct:10,waitlistHigh:1});
  assert.equal(demo.summary.totalActualRevenueVnd,live.summary.totalActualRevenueVnd);
  assert.equal(live.window, "2h");
  assert.equal(live.summary.totalActualRevenueVnd,500);
  assert.equal(live.summary.totalDebtVnd,900);
  assert.equal(live.summary.totalBilledVnd,1400);
  assert.equal(live.summary.totalWindowActualRevenueVnd,200);
  assert.deepEqual(live.revenueTimeline.map(t=>t.actualVnd),[200,0,0,0]);
  assert.equal(live.stations[0].capacityMinutes, 240);
  assert.equal(Array.isArray(live.revenueTimeline), true);
  assert.equal(live.revenueTimeline.length, 4);
  assert.equal(typeof live.summary.totalExpectedRevenueVnd, "number");
  await assert.rejects(report.utilizationAnalytics({ role: "CUSTOMER" }), { code: "ACCESS_DENIED" });
});

test("deleteCustomerReport enforces responded-only rule and deleteNotification/clearNotifications scope by owner", async () => {
  const deletedSql = [];
  const reports = new Map([
    ["rep-open", { report_id: "rep-open", station_id: "s1", status: "OPEN", manager_reply: null }],
    ["rep-done", { report_id: "rep-done", station_id: "s1", status: "RESOLVED", manager_reply: "Đã xử lý" }],
  ]);
  const pool = {
    async execute(sql, params) {
      if (sql.includes("DELETE FROM user_notification")) {
        deletedSql.push({ sql, params });
        return [{ affectedRows: params[0] === "missing" ? 0 : 1 }];
      }
      return [[]];
    },
    async getConnection() {
      return {
        async query() { return [[]]; },
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
        async execute(sql, params) {
          if (sql.includes("FROM customer_incident_report WHERE report_id=? FOR UPDATE")) {
            const row = reports.get(params[0]);
            return [row ? [row] : []];
          }
          if (sql.includes("FROM station_grant")) return [[{ enabled: 1 }]];
          if (sql.includes("DELETE FROM customer_incident_report")) {
            reports.delete(params[0]);
            return [{ affectedRows: 1 }];
          }
          return [[]];
        },
      };
    },
  };
  const smart = new SmartFeatures({
    pool,
    now: () => Date.parse("2026-12-28T03:00:00Z"),
    async granted() { return true; },
    async audit() {},
  });
  await assert.rejects(
    () => smart.deleteCustomerReport({ id: "m1", role: "MANAGER" }, "rep-open"),
    { code: "REPORT_NOT_RESPONDED" },
  );
  const del = await smart.deleteCustomerReport({ id: "m1", role: "MANAGER" }, "rep-done");
  assert.equal(del.status, 200);
  assert.equal(reports.has("rep-done"), false);

  await assert.rejects(
    () => smart.deleteNotification({ id: "u1", role: "CUSTOMER" }, "missing"),
    { code: "NOT_FOUND" },
  );
  const delNotif = await smart.deleteNotification({ id: "u1", role: "CUSTOMER" }, "n-1");
  assert.equal(delNotif.body.deleted, true);
  const clearAll = await smart.clearNotifications({ id: "u1", role: "CUSTOMER" }, { all: true });
  assert.equal(clearAll.body.cleared, true);
  assert.equal(deletedSql.at(-1).sql.includes("is_read=TRUE"), false);
});

test("demo load thresholds preserve utilization, unknown capacity and queue priority",()=>{
  const category=(utilizationPct,waitlistCount=0)=>classifyStationLoad({utilizationPct,waitlistCount,demo:true}).loadCategory;
  assert.equal(category(null),"UNKNOWN");
  assert.equal(category(1.99),"UNDERUTILIZED");
  assert.equal(category(2),"BALANCED");
  assert.equal(category(6.25),"BALANCED");
  assert.equal(category(10),"OVERLOADED");
  assert.equal(category(0,1),"OVERLOADED");
  assert.equal(classifyStationLoad({utilizationPct:6.25,waitlistCount:0}).loadCategory,"UNDERUTILIZED");
});
