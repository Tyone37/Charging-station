import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  bookingInterval,
  coversOpening,
  isOpen,
  fee,
  verifySource,
  validateEvent,
  terminalProof,
  stableHash,
  acceptReading,
} from "../src/domain.js";

const now = Date.parse("2026-12-01T00:00:00Z");
test("booking bounds, explicit timezone, Vietnam 00/30 boundaries and exclusive slots", () => {
  const a = bookingInterval(
    "2026-12-01T07:30:00+07:00",
    "2026-12-01T08:30:00+07:00",
    now,
  );
  const b = bookingInterval(
    "2026-12-01T08:30:00+07:00",
    "2026-12-01T09:00:00+07:00",
    now,
  );
  assert.deepEqual(a.slots, [
    "2026-12-01T00:30:00.000Z",
    "2026-12-01T01:00:00.000Z",
  ]);
  assert.equal(
    a.slots.some((x) => b.slots.includes(x)),
    false,
  );
  for (const [start, end] of [
    ["2026-12-01T00:00:00Z", "2026-12-01T00:30:00Z"],
    ["2026-12-01T00:31:00Z", "2026-12-01T01:00:00Z"],
    ["2026-12-01T00:30:01Z", "2026-12-01T01:00:00Z"],
    ["2026-12-01T00:30:00", "2026-12-01T01:00:00"],
    ["2026-12-01T00:30:00Z", "2026-12-01T03:00:00Z"],
    ["2026-02-30T00:30:00Z", "2026-03-02T01:00:00Z"],
    ["2026-12-08T00:30:00Z", "2026-12-08T01:00:00Z"],
  ])
    assert.throws(() => bookingInterval(start, end, now), {
      code: "VALIDATION_ERROR",
    });
});
test("opening coverage handles Vietnam midnight and rejects any closed portion", () => {
  // Tuesday 23:30 through Wednesday 00:30.
  const windows = [
    { day_of_week: 2, start_minute: 1380, end_minute: 1440 },
    { day_of_week: 3, start_minute: 0, end_minute: 60 },
  ];
  assert.equal(
    coversOpening("2026-12-01T16:30:00Z", "2026-12-01T17:30:00Z", windows),
    true,
  );
  assert.equal(
    coversOpening("2026-12-01T16:00:00Z", "2026-12-01T18:30:00Z", windows),
    false,
  );
});
test("all uncertain states retain uniqueness and hold; billing requires stop plus final proof", () => {
  for (const status of [
    "START_PENDING",
    "CHARGING",
    "STOP_PENDING",
    "VERIFY_PENDING",
  ])
    assert.ok(isOpen(status));
  assert.equal(isOpen("COMPLETED"), false);
  const s = {
    started_at: "2026-12-01T00:30:00Z",
    stopped_at: "2026-12-01T01:00:00Z",
    final_energy_wh: "100",
    final_meter_at: "2026-12-01T01:00:00Z",
    needs_review: 0,
  };
  assert.equal(terminalProof(s), true);
  for (const key of [
    "started_at",
    "stopped_at",
    "final_energy_wh",
    "final_meter_at",
  ])
    assert.equal(terminalProof({ ...s, [key]: null }), false);
  assert.equal(terminalProof({ ...s, needs_review: 1 }), false);
  assert.equal(
    terminalProof({ ...s, final_meter_at: "2026-12-01T00:45:00Z" }),
    false,
  );
});
test("integer half up rounding cannot lose precision", () => {
  assert.equal(fee("11000", "3500"), "38500");
  assert.equal(fee("1", "1500"), "2");
  assert.equal(fee("0", "3500"), "0");
});
test("source verification binds exact raw bytes, method, path, source and freshness", () => {
  const key = "k".repeat(32),
    raw = Buffer.from('{"x":1}'),
    sent = "2026-12-01T00:00:00.000Z";
  const headers = {
    "x-source-id": "charger-a",
    "x-sent-at": sent,
    "x-signature": createHmac("sha256", key)
      .update(`${sent}\nPOST\n/internal/v1/charger/events\n`)
      .update(raw)
      .digest("hex"),
  };
  assert.equal(
    verifySource(
      headers,
      raw,
      "POST",
      "/internal/v1/charger/events",
      { "charger-a": key },
      now,
    ),
    "charger-a",
  );
  assert.throws(() =>
    verifySource(
      headers,
      Buffer.from('{ "x":1}'),
      "POST",
      "/internal/v1/charger/events",
      { "charger-a": key },
      now,
    ),
  );
  assert.throws(() =>
    verifySource(headers, raw, "POST", "/other", { "charger-a": key }, now),
  );
  assert.throws(() =>
    verifySource(
      headers,
      raw,
      "POST",
      "/internal/v1/charger/events",
      { "charger-a": key },
      now + 301000,
    ),
  );
});
test("event formats reject unsafe numeric conversions and incomplete command results", () => {
  const e = {
    eventId: "e",
    deviceId: "d",
    portId: "p",
    sessionId: "s",
    commandId: "c",
    eventType: "STOP_RESULT",
    outcome: "SUCCEEDED",
    occurredAt: "2026-12-01T00:00:00Z",
    energyWh: "0",
    final: true,
  };
  assert.equal(validateEvent(e).energyWh, "0");
  for (const patch of [
    { energyWh: 10 },
    { energyWh: "-1" },
    { powerW: "1.5" },
    { eventType: "NOPE" },
    { commandId: null },
    { outcome: "UNKNOWN" },
  ])
    assert.throws(() => validateEvent({ ...e, ...patch }));
});
test("out of order readings cannot decrease or invent cumulative energy", () => {
  const rows = [
    { sequence_no: 1, energy_wh: "10", occurred_at: "2026-12-01T00:01:00Z" },
    { sequence_no: 3, energy_wh: "30", occurred_at: "2026-12-01T00:03:00Z" },
  ];
  assert.equal(
    acceptReading(rows, {
      sequence: 2,
      energyWh: "20",
      occurredAt: "2026-12-01T00:02:00Z",
    }),
    true,
  );
  assert.equal(
    acceptReading(rows, {
      sequence: 2,
      energyWh: "40",
      occurredAt: "2026-12-01T00:02:00Z",
    }),
    false,
  );
  assert.equal(
    acceptReading(rows, {
      sequence: 1,
      energyWh: "11",
      occurredAt: "2026-12-01T00:01:00Z",
    }),
    false,
  );
  assert.equal(stableHash({ a: 1, b: 2 }), stableHash({ b: 2, a: 1 }));
});
