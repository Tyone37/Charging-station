import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { Workers } from "../src/workers.js";

const at = Date.parse("2026-12-01T00:00:00Z");
const env = {
  INTERNAL_KEY: "i".repeat(32),
  CHARGER_A_KEY: "a".repeat(32),
  CHARGER_B_KEY: "b".repeat(32),
  REGISTRY_URL: "http://registry",
  CHARGER_A_URL: "http://charger-a",
};
function signed(body, method, path, source = "charger-a") {
  const raw = JSON.stringify(body),
    sent = new Date(at).toISOString(),
    key = source === "charger-a" ? env.CHARGER_A_KEY : env.CHARGER_B_KEY;
  return new Response(raw, {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "X-Source-Id": source,
      "X-Sent-At": sent,
      "X-Signature": createHmac("sha256", key)
        .update(`${sent}\n${method}\n${path}\n${raw}`)
        .digest("hex"),
    },
  });
}
function fixture(fetchImpl, state = { status: "PENDING", kind: "START" }) {
  const writes = [];
  const pool = {
    execute: async (sql, args) => {
      if (sql.startsWith("SELECT")) return [[{ ...state }]];
      writes.push({ sql, args });
      return [{ affectedRows: 1 }];
    },
  };
  const seen = [];
  const events = {
    process: async (source, event) => {
      seen.push({ source, event });
      if (event.eventType === "START_RESULT") state.status = "RESOLVED";
      return { status: 200 };
    },
  };
  const ops = { pool, now: () => at };
  return {
    worker: new Workers(ops, events, { env, fetchImpl }),
    seen,
    writes,
    state,
  };
}
const command = {
  deviceId: "device-a-1",
  portId: "port-a-1",
  sessionId: "session-1",
  kind: "START",
  acceptedAt: new Date(at).toISOString(),
  startBefore: "2026-12-01T01:00:00.000Z",
  stopAt: "2026-12-01T01:00:00.000Z",
};
const item = {
  outbox_id: "work-1",
  aggregate_id: "command-1",
  lease_token: "lease-1",
  attempts: 2,
  payload: { commandId: "command-1", sourceId: "charger-a", command },
};
test("a lost command reply is recovered by authenticated GET of the original immutable command", async () => {
  const calls = [];
  const event = {
    eventId: "event-1",
    sessionId: command.sessionId,
    deviceId: command.deviceId,
    portId: command.portId,
    eventType: "START_RESULT",
    commandId: "command-1",
    outcome: "SUCCEEDED",
  };
  const f = fixture(async (url, options) => {
    calls.push({ url, options });
    return signed(
      { commandId: "command-1", command, events: [event] },
      options.method,
      new URL(url).pathname,
    );
  });
  await f.worker.deliverCommand(item);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.method, "GET");
  assert.equal(calls[0].options.headers["X-Internal-Key"], env.INTERNAL_KEY);
  assert.equal(f.seen[0].event.eventId, "event-1");
  assert.equal(f.writes.at(-1).args[0], "DELIVERED");
});
test("wrong-source responses and changed original commands never supply evidence", async () => {
  for (const malicious of ["source", "body"]) {
    const f = fixture(async (url, options) =>
      signed(
        {
          commandId: "command-1",
          command: {
            ...command,
            ...(malicious === "body" ? { portId: "foreign-port" } : {}),
          },
          events: [],
        },
        options.method,
        new URL(url).pathname,
        malicious === "source" ? "charger-b" : "charger-a",
      ),
    );
    await assert.rejects(() => f.worker.deliverCommand(item));
    assert.equal(f.seen.length, 0);
  }
});
test("resolved STOP keeps polling until delayed final meter and handover are both verified", async () => {
  let calls = 0;
  const stopCommand = { ...command, kind: "STOP" };
  const f = fixture(
    async (url, options) => {
      calls++;
      return signed(
        { commandId: "command-1", command: stopCommand, events: [] },
        options.method,
        new URL(url).pathname,
      );
    },
    {
      status: "RESOLVED",
      kind: "STOP",
      finalized_at: null,
      handover_at: null,
      stopped_at: new Date(at),
    },
  );
  const stopItem = {
    ...item,
    payload: { ...item.payload, command: stopCommand },
  };
  await f.worker.deliverCommand(stopItem);
  assert.equal(calls, 1);
  assert.equal(f.writes.at(-1).args[0], "RETRY");
  f.state.finalized_at = new Date(at);
  await f.worker.deliverCommand(stopItem);
  assert.equal(calls, 2);
  f.state.handover_at = new Date(at);
  await f.worker.deliverCommand(stopItem);
  assert.equal(calls, 2);
  assert.equal(f.writes.at(-1).args[0], "DELIVERED");
});
test("billing discovery invalidates on failure and retry preserves the exact committed snapshot", async () => {
  let generation = 0;
  const snapshots = [],
    lookups = [];
  const f = fixture(async (url, options) => {
    if (url.includes("/registry/")) {
      generation++;
      lookups.push(url);
      return Response.json({
        instances: [{ baseUrl: `http://billing-${generation}` }],
      });
    }
    snapshots.push(options.body);
    if (url.startsWith("http://billing-1")) throw new Error("Lost response");
    return Response.json(
      { invoice: { invoiceId: "invoice-1" } },
      { status: 201 },
    );
  });
  const snapshot = {
    ...item,
    aggregate_id: "session-1",
    payload: {
      eventId: "snapshot-1",
      correlationId: "correlation-1",
      sessionId: "session-1",
      energyWh: "123",
    },
  };
  await assert.rejects(
    () => f.worker.deliverFinalized(snapshot),
    /Lost response/,
  );
  assert.equal(f.worker.discovery, null);
  await f.worker.deliverFinalized(snapshot);
  assert.equal(lookups.length, 2);
  assert.equal(snapshots[0], snapshots[1]);
  assert.equal(f.writes.at(-1).args[0], "DELIVERED");
});
test("conflicting finalized snapshot is retained for review rather than overwritten or acknowledged", async () => {
  const f = fixture(async (url) =>
    url.includes("/registry/")
      ? Response.json({ instances: [{ baseUrl: "http://billing" }] })
      : Response.json({ code: "SNAPSHOT_CONFLICT" }, { status: 409 }),
  );
  await f.worker.deliverFinalized({
    ...item,
    payload: { eventId: "snapshot-1", correlationId: "correlation-1" },
  });
  assert.equal(f.writes.at(-1).args[0], "REVIEW");
});

test("a missing source proof is accepted only from an authenticated signed response", async () => {
  const path = "/internal/v1/charger/commands/missing";
  const response = signed({ code: "NOT_FOUND" }, "GET", path);
  const f = fixture(
    async () =>
      new Response(JSON.stringify({ code: "NOT_FOUND" }), {
        status: 404,
        headers: response.headers,
      }),
  );
  assert.equal(
    await f.worker.chargerRequest("charger-a", "missing", "GET"),
    null,
  );
  const unsigned = fixture(async () => new Response("{}", { status: 404 }));
  await assert.rejects(
    unsigned.worker.chargerRequest("charger-a", "missing", "GET"),
  );
});

test("no-show booking reminds once at +15m, revokes port and clears slots at +25m", async () => {
  let now = Date.parse("2026-12-25T19:45:00.000Z"); // start_at + 15m (02:45 VN)
  const booking = {
    booking_id: "bk-1",
    booking_code: "BK001",
    customer_id: "customer-1",
    station_id: "station-1",
    station_label: "Trạm 1",
    port_label: "Cổng Type2 · 7 kW",
    booking_mode: "ADVANCE",
    start_at: "2026-12-25T19:30:00.000Z", // 02:30 VN
    end_at: "2026-12-25T20:00:00.000Z",   // 03:00 VN
    status: "CONFIRMED",
  };
  let hasSession = false;
  const notifications = [];
  const audits = [];
  const deletedSlots = [];
  const promoted = [];
  const conn = {
    query: async () => {},
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
    execute: async (sql, args) => {
      if (sql.includes("FROM charging_session WHERE booking_id=?"))
        return [hasSession ? [{ 1: 1 }] : []];
      if (sql.includes("FROM user_notification WHERE booking_id=?"))
        return [
          notifications.some(
            (n) =>
              n.bookingId === args[0] && n.kind === "BOOKING_NO_SHOW_REMINDER",
          )
            ? [{ 1: 1 }]
            : [],
        ];
      if (sql.startsWith("UPDATE booking SET version=version+1,status='EXPIRED'")) {
        booking.status = "EXPIRED";
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("DELETE FROM booking_slot")) {
        deletedSlots.push(args[0]);
        return [{ affectedRows: 1 }];
      }
      return [[]];
    },
  };
  const pool = {
    getConnection: async () => conn,
    execute: async (sql) => {
      if (sql.includes("FROM charging_session WHERE open_customer")) return [[]];
      if (sql.includes("FROM booking WHERE status='CONFIRMED'"))
        return [booking.status === "CONFIRMED" ? [{ booking_id: booking.booking_id }] : []];
      return [[]];
    },
  };
  const ops = {
    pool,
    now: () => now,
    lockBooking: async () => ({ booking }),
    audit: async (_c, _actor, action, id, detail) =>
      audits.push({ action, id, detail }),
    smart: {
      notify: async (_c, n) => notifications.push(n),
      promoteNextWaitlist: async (_c, st, s, e) => promoted.push({ st, s, e }),
    },
  };
  const worker = new Workers(ops, {}, { env });

  // +15m: first reminder sent once, slot still held
  await worker.deadlines();
  await worker.deadlines();
  assert.equal(booking.status, "CONFIRMED");
  assert.equal(deletedSlots.length, 0);
  assert.equal(notifications.length, 1);
  assert.equal(notifications[0].kind, "BOOKING_NO_SHOW_REMINDER");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, "BOOKING_NO_SHOW_REMINDER");

  // If session already started, +25m does NOT revoke
  now = Date.parse("2026-12-25T19:55:00.000Z"); // +25m (02:55 VN)
  hasSession = true;
  await worker.deadlines();
  assert.equal(booking.status, "CONFIRMED");
  assert.equal(deletedSlots.length, 0);

  // Without session at +25m: revokes port, clears booking_slot, notifies & promotes waitlist
  hasSession = false;
  await worker.deadlines();
  assert.equal(booking.status, "EXPIRED");
  assert.deepEqual(deletedSlots, ["bk-1"]);
  assert.equal(notifications.length, 2);
  assert.equal(notifications[1].kind, "BOOKING_NO_SHOW_REVOKED");
  assert.equal(promoted.length, 1);
  assert.equal(audits.at(-1).action, "BOOKING_EXPIRED");
  assert.equal(audits.at(-1).detail.reason, "NO_SHOW_REVOKED");
});
