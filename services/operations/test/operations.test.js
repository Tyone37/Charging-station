import test from "node:test";
import assert from "node:assert/strict";
import { Operations } from "../src/operations.js";
import { signalDisconnected, iso } from "../src/domain.js";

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
  let port;
  const pool = {
    execute: async (sql) => {
      if (sql.includes("opening_window")) return [windows];
      if (sql.includes("port_hold") && sql.includes("booking_slot"))
        return [[{ ...port, blocked: "0", held: "0", conflict: "0" }]];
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
    port = {
      port_id: "port-1",
      service_status: "AVAILABLE",
      last_signal_at: signal,
    };
    const a = await ops.availability(
      pool,
      port,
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
        if (sql.includes("FROM outbox")) return [[]];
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
