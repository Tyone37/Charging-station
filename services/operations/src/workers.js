import { createDiscovery } from "../../../shared/discovery.mjs";
import { randomUUID } from "node:crypto";
import { rows, one, json, transaction } from "./db.js";
import { iso, sqlTime, verifySource, stableHash, isOpen } from "./domain.js";

export class Workers {
  constructor(ops, events, { env = process.env, fetchImpl = fetch } = {}) {
    this.ops = ops;
    this.events = events;
    this.pool = ops.pool;
    this.env = env;
    if (ops.management) ops.management.workers = this;
    this.fetch = fetchImpl;
    this.instanceId = env.INSTANCE_ID || `operations-${randomUUID()}`;
    this.registry = (env.REGISTRY_URL || "http://registry:8082").replace(
      /\/$/,
      "",
    );
    this.discover = createDiscovery({
      registryUrl: this.registry,
      internalKey: env.INTERNAL_KEY,
      fetchImpl,
      now: ops.now,
    });
    this.running = false;
    this.keys = {
      "charger-a": env.CHARGER_A_KEY,
      "charger-b": env.CHARGER_B_KEY,
    };
  }
  headers() {
    return {
      "X-Internal-Key": this.env.INTERNAL_KEY,
      "X-Service-Name": "operations",
      "Content-Type": "application/json",
    };
  }
  async request(url, options = {}) {
    return this.fetch(url, {
      ...options,
      headers: { ...this.headers(), ...options.headers },
      signal: AbortSignal.timeout(5000),
    });
  }
  async heartbeat() {
    await this.pool.query("SELECT 1");
    const url = `${this.registry}/internal/v1/registry/services/operations/instances/${encodeURIComponent(this.instanceId)}`;
    const response = await this.request(url, {
      method: "PUT",
      headers: {
        "X-Internal-Key":
          this.env.REGISTRY_OPERATIONS_KEY || this.env.INTERNAL_KEY,
      },
      body: JSON.stringify({
        baseUrl: this.env.BASE_URL || "http://operations:3002",
      }),
    });
    if (!response.ok)
      throw new Error(`Registry heartbeat HTTP ${response.status}`);
  }
  async claim(kind = null) {
    return transaction(this.pool, async (c) => {
      const at = sqlTime(this.ops.now());
      const item = await one(
        c,
        `SELECT * FROM outbox WHERE ${kind ? "kind=? AND " : ""}((status IN ('PENDING','RETRY') AND next_attempt_at<=?) OR (status='LEASED' AND lease_until<=?)) ORDER BY ${kind === "COMMAND" ? "(payload->>'$.command.kind'='STOP') DESC," : ""}next_attempt_at,outbox_id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        kind ? [kind, at, at] : [at, at],
      );
      if (!item) return null;
      const token = randomUUID();
      await rows(
        c,
        "UPDATE outbox SET status='LEASED',lease_token=?,lease_until=?,attempts=attempts+1 WHERE outbox_id=?",
        [token, sqlTime(this.ops.now() + 15000), item.outbox_id],
      );
      return {
        ...item,
        payload: json(item.payload),
        lease_token: token,
        attempts: item.attempts + 1,
      };
    });
  }
  async complete(item, status, error = null, delay = 1000) {
    await rows(
      this.pool,
      "UPDATE outbox SET status=?,last_error=?,next_attempt_at=?,lease_token=NULL,lease_until=NULL WHERE outbox_id=? AND lease_token=?",
      [
        status,
        error?.slice(0, 500) || null,
        sqlTime(this.ops.now() + delay),
        item.outbox_id,
        item.lease_token,
      ],
    );
  }
  sourceUrl(source) {
    return (
      source === "charger-a"
        ? this.env.CHARGER_A_URL || "http://chargers-a:4001"
        : this.env.CHARGER_B_URL || "http://chargers-b:4002"
    ).replace(/\/$/, "");
  }
  async chargerRequest(source, commandId, method, payload) {
    const path = `/internal/v1/charger/commands/${encodeURIComponent(commandId)}`;
    const response = await this.request(`${this.sourceUrl(source)}${path}`, {
      method,
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    if (!response.ok && response.status !== 404)
      throw new Error(`Charger ${method} HTTP ${response.status}`);
    const raw = Buffer.from(await response.arrayBuffer()),
      headers = Object.fromEntries(response.headers.entries());
    const actual = verifySource(
      headers,
      raw,
      method,
      path,
      this.keys,
      this.ops.now(),
    );
    if (actual !== source) throw new Error("Charger response source mismatch");
    if (response.status === 404) return null;
    return JSON.parse(raw.toString("utf8"));
  }
  async deliverCommand(item) {
    const { sourceId, commandId, command } = item.payload;
    const existing = await one(
      this.pool,
      "SELECT d.status,d.kind,s.status AS session_status,s.finalized_at,s.handover_at,s.stopped_at,s.needs_review FROM device_command d JOIN charging_session s ON s.session_id=d.session_id WHERE d.command_id=?",
      [commandId],
    );
    const reconciled = (state) =>
      state &&
      ((state.kind === "START" && state.status === "RESOLVED") ||
        (state.kind === "STOP" &&
          state.finalized_at &&
          state.handover_at &&
          state.stopped_at &&
          new Date(state.handover_at) >= new Date(state.stopped_at) &&
          !state.needs_review));
    if (reconciled(existing)) {
      await this.complete(item, "DELIVERED");
      return;
    }
    let evidence = null;
    if (item.attempts > 1)
      evidence = await this.chargerRequest(sourceId, commandId, "GET");
    if (!evidence) {
      const accepted = await this.chargerRequest(
        sourceId,
        commandId,
        "PUT",
        command,
      );
      if (!accepted || accepted.commandId !== commandId)
        throw new Error("Charger command receipt mismatch");
      // Query after acceptance, even if the response is lost on an earlier attempt.
      evidence = await this.chargerRequest(sourceId, commandId, "GET");
    }
    if (evidence) {
      if (
        evidence.commandId !== commandId ||
        !evidence.command ||
        stableHash(evidence.command) !== stableHash(command)
      )
        throw new Error("Immutable original command mismatch");
      const priority = {
        START_RESULT: 0,
        METER: 1,
        SESSION_SIGNAL: 2,
        STOP_RESULT: 3,
        HANDOVER: 4,
      };
      const events = [...(evidence.events || [])].sort(
        (a, b) =>
          (priority[a.eventType] ?? 5) - (priority[b.eventType] ?? 5) ||
          new Date(a.occurredAt) - new Date(b.occurredAt),
      );
      for (const event of events) {
        if (
          event.sessionId !== command.sessionId ||
          event.portId !== command.portId ||
          event.deviceId !== command.deviceId
        )
          throw new Error("Queried event binding mismatch");
        await this.events.process(sourceId, event);
      }
    }
    const result = await one(
      this.pool,
      "SELECT d.status,d.kind,s.finalized_at,s.handover_at,s.stopped_at,s.needs_review FROM device_command d JOIN charging_session s ON s.session_id=d.session_id WHERE d.command_id=?",
      [commandId],
    );
    await this.complete(
      item,
      reconciled(result) ? "DELIVERED" : "RETRY",
      null,
      1000,
    );
  }
  async deliverFinalized(item) {
    const response = await this.discover(
      "billing",
      `/internal/v1/invoices/by-session/${encodeURIComponent(item.aggregate_id)}`,
      {
        method: "PUT",
        headers: {
          ...this.headers(),
          "Idempotency-Key": item.payload.eventId,
          "X-Correlation-Id": item.payload.correlationId,
          "X-Event-Type": "SessionFinalized.v1",
        },
        body: JSON.stringify(item.payload),
      },
      true,
    );
    if (response.ok) await this.complete(item, "DELIVERED");
    else if ([400, 409, 422].includes(response.status)) {
      await this.complete(item, "REVIEW", "BILLING_HTTP_" + response.status);
      this.log(
        new Error("Invoice requires review: " + item.aggregate_id),
        "invoices",
      );
    } else throw new Error("Billing HTTP " + response.status);
  }
  async deliver(kind) {
    for (let i = 0; i < 12; i++) {
      if (this.stopping) return;
      const item = await this.claim(kind);
      if (!item) return;
      try {
        if (item.kind === "COMMAND") await this.deliverCommand(item);
        else await this.deliverFinalized(item);
      } catch (error) {
        await this.complete(
          item,
          "RETRY",
          error.message,
          Math.min(30000, 1000 * 2 ** Math.min(item.attempts, 5)),
        );
      }
    }
  }
  async deadlines() {
    const sessions = await rows(
      this.pool,
      "SELECT session_id FROM charging_session WHERE open_customer IS NOT NULL AND session_id>? ORDER BY session_id LIMIT 200",
      [this.sessionCursor || ""],
    );
    this.sessionCursor =
      sessions.length === 200 ? sessions.at(-1).session_id : "";
    for (const candidate of sessions)
      await transaction(this.pool, async (c) => {
        const { session: s } = await this.ops.lockSession(
          c,
          candidate.session_id,
        );
        if (!isOpen(s.status)) return;
        const now = this.ops.now();
        if (
          s.started_at &&
          now >= new Date(s.end_at).getTime() &&
          !s.stopped_at
        )
          await this.ops.queueCommand(c, s, "STOP", "BOOKING_ENDED");
        if (
          !s.started_at &&
          s.pending_reason !== "AWAITING_START_PROOF" &&
          now - new Date(s.accepted_at).getTime() >
            Number(this.env.COMMAND_WAIT_MS || 10000)
        )
          await rows(
            c,
            "UPDATE charging_session SET version=version+1,status='VERIFY_PENDING',pending_reason='AWAITING_START_PROOF' WHERE session_id=?",
            [s.session_id],
          );
        if (s.started_at && s.status === "STOP_PENDING") {
          const command = await one(
            c,
            "SELECT * FROM device_command WHERE session_id=? AND kind='STOP'",
            [s.session_id],
          );
          if (
            command &&
            now - new Date(command.created_at).getTime() >
              Number(this.env.COMMAND_WAIT_MS || 10000)
          )
            await rows(
              c,
              "UPDATE charging_session SET version=version+1,status='VERIFY_PENDING',pending_reason='AWAITING_STOP_PROOF' WHERE session_id=?",
              [s.session_id],
            );
        }
        if (this.ops.management) {
          const current = await one(
            c,
            "SELECT * FROM charging_session WHERE session_id=?",
            [s.session_id],
          );
          if (
            current.status === "VERIFY_PENDING" &&
            !current.needs_review &&
            current.pending_reason
          )
            await this.ops.management.ensureIssue(
              c,
              current,
              current.pending_reason,
              "MISSING_PROOF",
              current.pending_reason,
              true,
              true,
            );
        }
      });
    const bookings = await rows(
      this.pool,
      "SELECT booking_id FROM booking WHERE status='CONFIRMED' AND end_at<=? AND booking_id>? ORDER BY booking_id LIMIT 200",
      [sqlTime(this.ops.now()), this.bookingCursor || ""],
    );
    this.bookingCursor =
      bookings.length === 200 ? bookings.at(-1).booking_id : "";
    for (const candidate of bookings)
      await transaction(this.pool, async (c) => {
        const { booking: b } = await this.ops.lockBooking(
          c,
          candidate.booking_id,
        );
        if (
          b.status !== "CONFIRMED" ||
          new Date(b.end_at).getTime() > this.ops.now()
        )
          return;
        const uncertain = await one(
          c,
          "SELECT 1 FROM charging_session WHERE booking_id=? AND (open_customer IS NOT NULL OR started_at IS NOT NULL)",
          [b.booking_id],
        );
        if (uncertain) return;
        await rows(
          c,
          "UPDATE booking SET version=version+1,status='EXPIRED' WHERE booking_id=?",
          [b.booking_id],
        );
        await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [
          b.booking_id,
        ]);
        await this.ops.audit(c, "operations", "BOOKING_EXPIRED", b.booking_id);
      });
  }
  log(error, worker) {
    console.error(
      JSON.stringify({ service: "operations", worker, error: error.message }),
    );
  }
  start() {
    if (this.running) return;
    this.stopping = false;
    this.running = true;
    this.active = new Map();
    this.timers = new Map();
    const schedule = (name, run, interval = 500) => {
      const tick = async () => {
        if (!this.running) return;
        const task = Promise.resolve().then(run);
        this.active.set(name, task);
        try {
          await task;
        } catch (error) {
          this.log(error, name);
        } finally {
          this.active.delete(name);
        }
        if (this.running) this.timers.set(name, setTimeout(tick, interval));
      };
      void tick();
    };
    schedule("deadlines", () => this.deadlines());
    if (this.ops.management) {
      schedule("incidents", () => this.ops.management.sweep(), 1000);
      schedule("maintenance", () => this.ops.management.drain(), 1000);
    }
    schedule("commands", () => this.deliver("COMMAND"));
    schedule("invoices", () => this.deliver("SessionFinalized.v1"));
    schedule(
      "registry",
      () => this.heartbeat(),
      Number(this.env.REGISTRY_HEARTBEAT_MS || 10000),
    );
  }
  async stop() {
    this.stopping = true;
    this.running = false;
    for (const timer of this.timers?.values() || []) clearTimeout(timer);
    // Finish in-flight transactions before the server closes the MySQL pool.
    // A pending heartbeat must also finish before DELETE can take effect.
    await Promise.allSettled(this.active?.values() || []);
    try {
      await this.request(
        `${this.registry}/internal/v1/registry/services/operations/instances/${encodeURIComponent(this.instanceId)}`,
        {
          method: "DELETE",
          headers: {
            "X-Internal-Key":
              this.env.REGISTRY_OPERATIONS_KEY || this.env.INTERNAL_KEY,
          },
        },
      );
    } catch {
      /* TTL removes unavailable process. */
    }
  }
}
