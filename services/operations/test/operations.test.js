import test from "node:test";
import assert from "node:assert/strict";
import { Operations } from "../src/operations.js";
import { signalDisconnected, iso } from "../src/domain.js";
import { fields } from "../src/management.js";

const now = Date.parse("2026-12-01T00:00:00Z");
const actor = { id: "customer-1", role: "CUSTOMER" };
const session = {
  session_id: "session-1",
  customer_id: actor.id,
  port_id: "port-1",
  status: "VERIFY_PENDING",
  pending_reason: "METER_SEQUENCE_CONFLICT",
  started_at: iso(now - 60000),
  accepted_at: iso(now - 60000),
  last_energy_wh: "10",
  price_vnd_per_kwh: "3500",
};

test("port freshness treats missing/invalid/stale signals as disconnected and includes the exact boundary", () => {
  for (const value of [null, undefined, "invalid", iso(now - 120001)])
    assert.equal(signalDisconnected(value, now), true);
  for (const value of [iso(now), new Date(now - 120000)])
    assert.equal(signalDisconnected(value, now), false);
});

test("actual availability excludes disconnected ports without changing configured service status", async () => {
  const windows = Array.from({ length: 7 }, (_, day_of_week) => ({
    day_of_week,
    start_minute: 0,
    end_minute: 1440,
  }));
  const pool = {
    execute: async (sql) => {
      if (sql.includes("opening_window")) return [windows];
      if (sql.includes("port_hold") || sql.includes("booking_slot"))
        return [[]];
      assert.fail(`Unexpected query: ${sql}`);
    },
  };
  const ops = new Operations(pool, { now: () => now });
  for (const [signal, connected] of [
    [null, false],
    ["invalid", false],
    [iso(now - 120001), false],
    [iso(now - 120000), true],
    [iso(now), true],
  ]) {
    const a = await ops.availability(
      pool,
      {
        port_id: "port-1",
        service_status: "AVAILABLE",
        last_signal_at: signal,
      },
      { station_id: "station-1", service_status: "AVAILABLE" },
      iso(now + 1800000),
      iso(now + 3600000),
    );
    assert.equal(a.serviceStatus, "AVAILABLE");
    assert.equal(a.disconnected, !connected);
    assert.equal(a.readyToStart, connected);
    assert.equal(a.bookableIntervals.length, connected ? 1 : 0);
  }
});

test("session detail derives STOP capability from physical proof and actual command existence", async () => {
  for (const [patch, stopExists, canStop] of [
    [{}, false, true],
    [
      {
        pending_reason: "AWAITING_STOP_PROOF",
        stop_reason: "CUSTOMER_REQUEST",
      },
      false,
      true,
    ],
    [{}, true, false],
    [{ status: "CHARGING" }, true, false],
    [{ started_at: null }, false, false],
    [{ status: "START_PENDING", started_at: null }, false, false],
    [{ stopped_at: iso(now) }, false, false],
    [{ finalized_at: iso(now) }, false, false],
    [{ status: "COMPLETED" }, false, false],
  ]) {
    const pool = {
      execute: async (sql) => {
        if (sql.includes("FROM charging_session"))
          return [[{ ...session, ...patch }]];
        if (sql.includes("FROM port")) return [[{ last_signal_at: iso(now) }]];
        if (sql.includes("FROM device_command"))
          return [stopExists ? [{ command_id: "stop-1" }] : []];
        assert.fail(`Unexpected query: ${sql}`);
      },
    };
    const detail = await new Operations(pool, { now: () => now }).sessionDetail(
      actor,
      session.session_id,
    );
    assert.equal(detail.canRequestStop, canStop);
    assert.equal(detail.stopRequested, stopExists);
    assert.equal(detail.disconnected, false);
  }
});

test("STOP with verified stop proof cannot create a new command, but preserves an existing command", async () => {
  for (const existing of [null, { command_id: "original-stop" }]) {
    const writes = [];
    const connection = {
      query: async () => {},
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release: () => {},
      execute: async (sql, args) => {
        if (sql.includes("FROM request_receipt")) return [[]];
        if (sql.includes("FROM device_command"))
          return [existing ? [existing] : []];
        writes.push({ sql, args });
        return [{ affectedRows: 1 }];
      },
    };
    const ops = new Operations(
      { getConnection: async () => connection },
      { now: () => now },
    );
    ops.lockSession = async () => ({
      session: { ...session, stopped_at: iso(now) },
    });
    const result = await ops.stop(
      actor,
      session.session_id,
      "stop-after-proof",
      {},
    );
    assert.equal(result.status, existing ? 202 : 200);
    if (existing) assert.equal(result.body.commandId, existing.command_id);
    assert.equal(writes.length, 1);
    assert.ok(writes[0].sql.startsWith("INSERT INTO request_receipt"));
  }
});

test("stations() maps pillar/station maintenance statuses and honors includeUnavailable", async () => {
  const stationRows = [
    { station_id: "st-maint", code: "SM", config_version: 1, service_status: "MAINTENANCE", name: "Maint station", address: "A", latitude: 13.75, longitude: 109.21 },
    { station_id: "st-pillars-down", code: "SP", config_version: 1, service_status: "AVAILABLE", name: "Pillars down", address: "B", latitude: 13.76, longitude: 109.21 },
    { station_id: "st-ok", code: "SO", config_version: 1, service_status: "AVAILABLE", name: "OK station", address: "C", latitude: 13.77, longitude: 109.21 },
  ];
  const pillarRows = {
    "st-maint": [{ pillar_id: "pl-1", service_status: "AVAILABLE" }],
    "st-pillars-down": [{ pillar_id: "pl-2", service_status: "OUT_OF_SERVICE" }],
    "st-ok": [
      { pillar_id: "pl-3a", service_status: "AVAILABLE" },
      { pillar_id: "pl-3b", service_status: "MAINTENANCE" },
    ],
  };
  const portRows = {
    "st-maint": [{ port_id: "p-1", pillar_id: "pl-1", connector_type: "CCS2", service_status: "AVAILABLE", source_id: "charger-a", last_signal_at: new Date(now) }],
    "st-pillars-down": [{ port_id: "p-2", pillar_id: "pl-2", connector_type: "CCS2", service_status: "AVAILABLE", source_id: "charger-a", last_signal_at: new Date(now) }],
    "st-ok": [
      { port_id: "p-3a", pillar_id: "pl-3a", connector_type: "CCS2", service_status: "AVAILABLE", source_id: "charger-a", last_signal_at: new Date(now) },
      { port_id: "p-3b", pillar_id: "pl-3b", connector_type: "Type2", service_status: "AVAILABLE", source_id: "charger-a", last_signal_at: new Date(now) },
    ],
  };
  const windows = Array.from({ length: 7 }, (_, day_of_week) => ({ day_of_week, start_minute: 0, end_minute: 1440 }));
  const pool = {
    execute: async (sql, args) => {
      if (sql === "SELECT * FROM station") return [stationRows];
      if (sql.includes("FROM pillar WHERE station_id=?")) return [pillarRows[args[0]] || []];
      if (sql.startsWith("SELECT * FROM port WHERE station_id=?")) return [portRows[args[0]] || []];
      if (sql.startsWith("SELECT * FROM pillar WHERE pillar_id=?")) {
        const all = Object.values(pillarRows).flat();
        return [all.filter((p) => p.pillar_id === args[0])];
      }
      if (sql.includes("opening_window")) return [windows];
      if (sql.includes("FROM port_hold") || sql.includes("FROM booking_slot")) return [[]];
      if (sql.includes("FROM tariff")) return [[{ tariff_version: "t1", price_vnd_per_kwh: "3500", effective_at: new Date(now) }]];
      return [[]];
    },
  };
  const ops = new Operations(pool, { now: () => now });
  const baseQuery = {
    lat: "13.75",
    lng: "109.21",
    radiusKm: "20",
    startAt: iso(now + 1800000),
    endAt: iso(now + 3600000),
  };

  const withoutFlag = await ops.stations(baseQuery);
  assert.deepEqual(withoutFlag.items.map((s) => s.stationId), ["st-ok"]);

  const withFlag = await ops.stations({ ...baseQuery, includeUnavailable: "1" });
  const byId = new Map(withFlag.items.map((s) => [s.stationId, s]));
  assert.equal(byId.size, 3);
  assert.equal(byId.get("st-maint").serviceStatus, "MAINTENANCE");
  assert.equal(byId.get("st-maint").availablePorts, 0);
  assert.equal(byId.get("st-pillars-down").serviceStatus, "OUT_OF_SERVICE");
  assert.equal(byId.get("st-pillars-down").availablePorts, 0);
  assert.equal(byId.get("st-ok").serviceStatus, "AVAILABLE");
  assert.equal(byId.get("st-ok").availablePorts, 1);
  assert.deepEqual(byId.get("st-ok").pillarsSummary, { total: 2, available: 1, busy: 0, maintenance: 1, outOfService: 0, fault: 0, incident: 1 });
});

test("stations() marks full-port live station as availablePorts=0 and busy pillar incident flags", async () => {
  const now = Date.parse("2026-12-28T03:00:00.000Z");
  const pool = {
    async execute(sql, params) {
      if (sql.includes("FROM station WHERE")) return [[]];
      if (sql === "SELECT * FROM station") {
        return [[{
          station_id: "st-vf699", code: "VF699", config_version: 1, service_status: "AVAILABLE",
          name: "VF699", address: "QN", latitude: 13.75, longitude: 109.21,
        }]];
      }
      if (sql.includes("FROM pillar WHERE station_id=")) {
        return [[{ pillar_id: "pl-1", code: "P1", label: "Trụ 1", service_status: "AVAILABLE" }]];
      }
      if (sql.includes("FROM port WHERE station_id=")) {
        return [[{
          port_id: "p1", pillar_id: "pl-1", station_id: "st-vf699", code: "C1", label: "Cổng 1",
          connector_type: "CCS2", rated_power_w: 50000, service_status: "AVAILABLE",
          source_id: "charger-a", last_signal_at: new Date(now - 5000),
        }]];
      }
      if (sql.includes("FROM opening_window")) {
        return [[{ day_of_week: 1, start_minute: 0, end_minute: 1440 }]];
      }
      if (sql.includes("FROM port_hold")) {
        return [[{ session_id: "s1", end_at: new Date(now + 3600000), status: "CHARGING" }]];
      }
      if (sql.includes("FROM customer_incident_report")) {
        return [[{ report_id: "r1", pillar_id: "pl-1", port_id: "p1", category: "CONNECTOR_FAULT", description: "Lỏng đầu sạc", status: "OPEN" }]];
      }
      if (sql.includes("FROM tariff")) {
        return [[{ tariff_version: "t1", price_vnd_per_kwh: "3500" }]];
      }
      return [[]];
    },
  };
  const ops = new Operations(pool, { now: () => now });
  const res = await ops.stations({ lat: "13.75", lng: "109.21", radiusKm: "20", includeUnavailable: "1" });
  const st = res.items[0];
  assert.equal(st.availablePorts, 0);
  assert.equal(st.busyPorts, 1);
  assert.equal(st.pillars[0].status, "BUSY");
  assert.equal(st.pillars[0].hasIncident, true);
  assert.equal(st.pillars[0].incidentKind, "CUSTOMER_REPORT");
  assert.equal(st.openReportCount, 1);
  assert.equal(st.hasPillarIncident, true);
});

test("fields() accepts optional keys like imageUrl and rejects unknown keys", () => {
  assert.doesNotThrow(() =>
    fields({ name: "A", imageUrl: "/uploads/stations/x.png" }, ["name"], ["imageUrl"]),
  );
  assert.doesNotThrow(() => fields({ name: "A" }, ["name"], ["imageUrl"]));
  assert.throws(
    () => fields({ name: "A", extra: true }, ["name"], ["imageUrl"]),
    (err) => err.code === "VALIDATION_ERROR",
  );
});

test("stations() maps FIRE and SHORT_CIRCUIT telemetry and maintenance_job faults", async () => {
  const stationRows = [
    { station_id: "st-fire", code: "SF", config_version: 1, service_status: "AVAILABLE", name: "Fire station", address: "A", latitude: 13.75, longitude: 109.21 },
    { station_id: "st-short", code: "SS", config_version: 1, service_status: "AVAILABLE", name: "Short station", address: "B", latitude: 13.76, longitude: 109.21 },
    { station_id: "st-job-short", code: "SJ", config_version: 1, service_status: "AVAILABLE", name: "Job short", address: "C", latitude: 13.77, longitude: 109.21 },
  ];
  const pillarRows = {
    "st-fire": [
      { pillar_id: "pl-f1", code: "P1", label: "Trụ 1", service_status: "OUT_OF_SERVICE" },
      { pillar_id: "pl-f2", code: "P2", label: "Trụ 2", service_status: "AVAILABLE" },
    ],
    "st-short": [{ pillar_id: "pl-s1", code: "S1", label: "Trụ S1", service_status: "OUT_OF_SERVICE" }],
    "st-job-short": [{ pillar_id: "pl-j1", code: "J1", label: "Trụ J1", service_status: "OUT_OF_SERVICE" }],
  };
  const portRows = {
    "st-fire": [
      { port_id: "pf-1", pillar_id: "pl-f1", connector_type: "CCS2", service_status: "AVAILABLE", source_id: "esp-demo", device_id: "dev-fire", last_signal_at: new Date(now) },
      { port_id: "pf-2", pillar_id: "pl-f2", connector_type: "CCS2", service_status: "AVAILABLE", source_id: "charger-a", last_signal_at: new Date(now) },
    ],
    "st-short": [{ port_id: "ps-1", pillar_id: "pl-s1", connector_type: "CCS2", service_status: "AVAILABLE", source_id: "esp-demo", device_id: "dev-short", last_signal_at: new Date(now) }],
    "st-job-short": [{ port_id: "pj-1", pillar_id: "pl-j1", connector_type: "CCS2", service_status: "AVAILABLE", source_id: "charger-a", last_signal_at: new Date(now) }],
  };
  const fireRows = {
    "st-fire": [{ device_id: "dev-fire", fire_open: 1, payload: JSON.stringify({ type: "FIRE_DETECTED" }), maintenance_id: "m-fire", port_id: "pf-1", pillar_id: "pl-f1" }],
    "st-short": [{ device_id: "dev-short", fire_open: 1, payload: JSON.stringify({ type: "SHORT_CIRCUIT_SIMULATED" }), maintenance_id: null, port_id: "ps-1", pillar_id: "pl-s1" }],
  };
  const jobRows = {
    "st-fire": [{ job_id: "m-fire", target_type: "PILLAR", target_id: "pl-f1", mode: "MAINTENANCE", state: "ACTIVE", reason: "Phát hiện lửa tại cổng 1" }],
    "st-job-short": [{ job_id: "m-short", target_type: "PILLAR", target_id: "pl-j1", mode: "MAINTENANCE", state: "ACTIVE", reason: "Phát hiện ngắn mạch tại cổng J1" }],
  };
  const windows = Array.from({ length: 7 }, (_, day_of_week) => ({ day_of_week, start_minute: 0, end_minute: 1440 }));
  const pool = {
    execute: async (sql, args) => {
      if (sql === "SELECT * FROM station") return [stationRows];
      if (sql.includes("FROM pillar WHERE station_id=?")) return [pillarRows[args[0]] || []];
      if (sql.startsWith("SELECT * FROM port WHERE station_id=?")) return [portRows[args[0]] || []];
      if (sql.includes("FROM iot_telemetry t JOIN port p")) return [fireRows[args[0]] || []];
      if (sql.includes("FROM maintenance_job WHERE station_id=?")) return [jobRows[args[0]] || []];
      if (sql.includes("FROM customer_incident_report WHERE station_id=?")) return [[]];
      if (sql.startsWith("SELECT * FROM pillar WHERE pillar_id=?")) {
        const all = Object.values(pillarRows).flat();
        return [all.filter((p) => p.pillar_id === args[0])];
      }
      if (sql.includes("opening_window")) return [windows];
      if (sql.includes("FROM port_hold") || sql.includes("FROM booking_slot")) return [[]];
      if (sql.includes("FROM tariff")) return [[{ tariff_version: "t1", price_vnd_per_kwh: "3500", effective_at: new Date(now) }]];
      return [[]];
    },
  };
  const ops = new Operations(pool, { now: () => now });
  const res = await ops.stations({ lat: "13.75", lng: "109.21", radiusKm: "20", includeUnavailable: "1" });
  const byId = new Map(res.items.map((s) => [s.stationId, s]));

  assert.equal(byId.get("st-fire").serviceStatus, "FIRE");
  assert.equal(byId.get("st-fire").faultKind, "FIRE");
  assert.equal(byId.get("st-fire").pillars.find((p) => p.pillarId === "pl-f1").status, "FIRE");
  assert.equal(byId.get("st-fire").pillars.find((p) => p.pillarId === "pl-f1").ports[0].status, "FIRE");
  assert.equal(byId.get("st-fire").pillars.find((p) => p.pillarId === "pl-f2").status, "AVAILABLE");
  assert.equal(byId.get("st-fire").pillars.find((p) => p.pillarId === "pl-f2").ports[0].status, "AVAILABLE");
  assert.equal(byId.get("st-fire").pillarsSummary.fault, 1);

  assert.equal(byId.get("st-short").serviceStatus, "SHORT_CIRCUIT");
  assert.equal(byId.get("st-short").faultKind, "SHORT_CIRCUIT");
  assert.equal(byId.get("st-short").pillars[0].status, "SHORT_CIRCUIT");

  assert.equal(byId.get("st-job-short").serviceStatus, "SHORT_CIRCUIT");
  assert.equal(byId.get("st-job-short").faultKind, "SHORT_CIRCUIT");
});
