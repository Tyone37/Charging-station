import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { MaintenanceMethods } from "../src/maintenance.js";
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

test("bounded scans reach session and booking 201 and draining job 51, then wrap", async () => {
  const seen = { session: [], booking: [], job: [] };
  const id = (i) => String(i).padStart(3, "0");
  const c = {
    async query() {},
    async beginTransaction() {},
    async commit() {},
    async rollback() {},
    release() {},
    async execute(sql, [job]) {
      assert.match(sql, /maintenance_job WHERE job_id=\? FOR UPDATE/);
      seen.job.push(job);
      return [[{ job_id: job, state: "DRAINING" }]];
    },
  };
  const pool = {
    getConnection: async () => c,
    async execute(sql, args) {
      const type = sql.includes("maintenance_job")
        ? "job"
        : sql.includes("charging_session")
          ? "session"
          : "booking";
      const n = type === "job" ? 50 : 200;
      assert.ok(
        sql.includes(type + "_id>? ORDER BY " + type + "_id LIMIT " + n),
      );
      return [
        Array.from({ length: n + 1 }, (_, i) => ({ [type + "_id"]: id(i + 1) }))
          .filter((row) => row[type + "_id"] > args.at(-1))
          .slice(0, n),
      ];
    },
  };
  const ops = {
    pool,
    now: () => at,
    async station() {},
    async lockSession(c, id) {
      seen.session.push(id);
      return { session: { status: "COMPLETED" } };
    },
    async lockBooking(c, id) {
      seen.booking.push(id);
      return { booking: { status: "IN_USE" } };
    },
  };
  const worker = new Workers(ops, {}, { env });
  const management = {
    ops,
    pool,
    async target() {},
    async impact() {
      return { sessions: [{}] };
    },
  };
  for (let i = 0; i < 3; i++) {
    await worker.deadlines();
    await MaintenanceMethods.drain.call(management);
  }
  for (const [type, ids] of Object.entries(seen)) {
    const n = type === "job" ? 50 : 200;
    assert.deepEqual(ids.slice(n - 1, n + 2), [id(n), id(n + 1), "001"]);
  }
});

test("an unresolved invoice request does not delay the next command or deadline check", async () => {
  const { worker } = fixture(async () => Response.json({}));
  let release;
  const stalled = new Promise((resolve) => {
    release = resolve;
  });
  let commands = 0,
    scans = 0;
  worker.heartbeat = async () => {};
  worker.deadlines = async () => {
    scans++;
  };
  worker.deliver = async (kind) => {
    if (kind === "COMMAND") commands++;
    else await stalled;
  };
  worker.start();
  try {
    await new Promise((resolve) => setTimeout(resolve, 650));
    assert.ok(commands >= 2 && scans >= 2);
  } finally {
    let stopped = false;
    const stopping = worker.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopped, false);
    release();
    await stopping;
    assert.equal(stopped, true);
  }
});

test("Billing 503 switches instance with identical event headers and snapshot, 422 requires review", async () => {
  for (const status of [503, 422]) {
    const calls = [];
    const { worker, writes } = fixture(async (url, opts) => {
      if (url.includes("/registry/"))
        return Response.json({
          instances: [{ baseUrl: "http://a" }, { baseUrl: "http://b" }],
        });
      calls.push({
        url,
        key: opts.headers["Idempotency-Key"],
        body: opts.body,
      });
      return Response.json({}, { status: calls.length === 1 ? status : 200 });
    });
    const payload = { eventId: "event-1", sessionId: "s" };
    await worker.deliverFinalized({ ...item, aggregate_id: "s", payload });
    const hosts = status === 503 ? ["a", "b"] : ["a"];
    assert.deepEqual(
      calls,
      hosts.map((host) => ({
        url: "http://" + host + "/internal/v1/invoices/by-session/s",
        key: payload.eventId,
        body: JSON.stringify(payload),
      })),
    );
    assert.equal(
      writes.at(-1).args[0],
      status === 503 ? "DELIVERED" : "REVIEW",
    );
  }
});
