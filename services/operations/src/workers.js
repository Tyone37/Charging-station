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
    this.discovery = null;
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
    const url = `${this.registry}/internal/v1/registry/services/operations/instances/${encodeURIComponent(this.instanceId)}`;
    const response = await this.request(url, {
      method: "PUT",
      body: JSON.stringify({
        baseUrl: this.env.BASE_URL || "http://operations:3002",
      }),
    });
    if (!response.ok)
      throw new Error(`Registry heartbeat HTTP ${response.status}`);
  }
  async billingUrl() {
    if (this.discovery && this.discovery.until > this.ops.now())
      return this.discovery.url;
    const response = await this.request(
      `${this.registry}/internal/v1/registry/services/billing/instances`,
    );
    if (!response.ok)
      throw new Error(`Registry lookup HTTP ${response.status}`);
    const data = await response.json(),
      url = data.instances?.[0]?.baseUrl;
    if (!url) throw new Error("No healthy billing instance");
    this.discovery = {
      url: url.replace(/\/$/, ""),
      until: this.ops.now() + 10000,
    };
    return this.discovery.url;
  }
  async claim() {
    return transaction(this.pool, async (c) => {
      const at = sqlTime(this.ops.now());
      const item = await one(
        c,
        "SELECT * FROM outbox WHERE ((status IN ('PENDING','RETRY') AND next_attempt_at<=?) OR (status='LEASED' AND lease_until<=?)) ORDER BY next_attempt_at,outbox_id LIMIT 1 FOR UPDATE SKIP LOCKED",
        [at, at],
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
    try {
      const base = await this.billingUrl();
      const response = await this.request(
        `${base}/internal/v1/invoices/by-session/${encodeURIComponent(item.aggregate_id)}`,
        {
          method: "PUT",
          headers: {
            "Idempotency-Key": item.payload.eventId,
            "X-Correlation-Id": item.payload.correlationId,
            "X-Event-Type": "SessionFinalized.v1",
          },
          body: JSON.stringify(item.payload),
        },
      );
      if (response.ok) await this.complete(item, "DELIVERED");
      else if (
        response.status === 409 ||
        response.status === 400 ||
        response.status === 422
      )
        await this.complete(
          item,
          "REVIEW",
          `Billing snapshot HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`,
        );
      else throw new Error(`Billing HTTP ${response.status}`);
    } catch (error) {
      this.discovery = null;
      throw error;
    }
  }
  async deliver() {
    for (let i = 0; i < 12; i++) {
      const item = await this.claim();
      if (!item) return;
      try {
        if (item.kind === "COMMAND") await this.deliverCommand(item);
        else if (item.kind === "EXTEND") {
          const {sourceId, command} = item.payload;
          if (Date.parse(command.stopAt) <= this.ops.now()) {
            await this.complete(item,"DELIVERED","Extension expired");
            continue;
          }
          const ack = await this.chargerRequest(sourceId,item.aggregate_id,"PUT",command);
          if (!ack || ack.commandId !== item.aggregate_id || !(Date.parse(ack.stopAt) >= Date.parse(command.stopAt)))
            throw new Error("Deadline not acknowledged");
          await this.complete(item,"DELIVERED");
        } else await this.deliverFinalized(item);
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
      "SELECT session_id FROM charging_session WHERE open_customer IS NOT NULL ORDER BY accepted_at LIMIT 200",
    );
    for (const candidate of sessions)
      await transaction(this.pool, async (c) => {
        const { session: s, port } = await this.ops.lockSession(
          c,
          candidate.session_id,
        );
        if (!isOpen(s.status)) return;
        const now = this.ops.now();
        // Recover pre-existing alarms and late START confirmations. A planned
        // DRAINING maintenance job alone must never interrupt charging.
        if (s.started_at && !s.stopped_at && s.status==="CHARGING" && port) {
          const alarm=await one(c,`SELECT j.job_id FROM iot_telemetry t
            JOIN maintenance_job j ON j.job_id=t.maintenance_id
            WHERE t.fire_open=TRUE AND j.state IN ('ACTIVE','OUT_OF_SERVICE')
              AND j.station_id=? AND ((j.target_type='PILLAR' AND j.target_id=?)
                OR (j.target_type='PORT' AND j.target_id=?)) LIMIT 1`,
            [s.station_id,port.pillar_id,s.port_id]);
          if(alarm) {
            await this.ops.queueCommand(c,s,"STOP","DEVICE_FAULT");
            return;
          }
        }
        if(s.pending_reason==="AWAITING_RFID"){
          if(now>=this.ops.rfidDeadline(s))await this.ops.failCardWait(c,s);
          return;
        }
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
            (s.source_id==="esp-demo" ? 40000 : Number(this.env.COMMAND_WAIT_MS || 10000))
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
              (s.source_id==="esp-demo" ? 40000 : Number(this.env.COMMAND_WAIT_MS || 10000))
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
    const now = this.ops.now();
    const noShowRemindMs = Number(
      this.env.NO_SHOW_REMIND_MS || 15 * 60 * 1000,
    );
    const noShowRevokeMs = Number(
      this.env.NO_SHOW_REVOKE_MS || 25 * 60 * 1000,
    );
    const bookings = await rows(
      this.pool,
      "SELECT booking_id FROM booking WHERE status='CONFIRMED' AND (end_at<=? OR (booking_mode!='NOW' AND start_at<=?)) ORDER BY start_at LIMIT 200",
      [sqlTime(now), sqlTime(now - noShowRemindMs)],
    );
    for (const candidate of bookings)
      await transaction(this.pool, async (c) => {
        const { booking: b } = await this.ops.lockBooking(
          c,
          candidate.booking_id,
        );
        if (b.status !== "CONFIRMED") return;
        const uncertain = await one(
          c,
          "SELECT 1 FROM charging_session WHERE booking_id=? AND (open_customer IS NOT NULL OR started_at IS NOT NULL)",
          [b.booking_id],
        );
        if (uncertain) return;
        const at = this.ops.now();
        const startMs = new Date(b.start_at).getTime();
        const endMs = new Date(b.end_at).getTime();
        if (at >= endMs) {
          await rows(
            c,
            "UPDATE booking SET version=version+1,status='EXPIRED' WHERE booking_id=?",
            [b.booking_id],
          );
          await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [
            b.booking_id,
          ]);
          await this.ops.audit(c, "operations", "BOOKING_EXPIRED", b.booking_id);
          return;
        }
        if (b.booking_mode === "NOW") return;
        if (at >= startMs + noShowRevokeMs) {
          await rows(
            c,
            "UPDATE booking SET version=version+1,status='EXPIRED' WHERE booking_id=?",
            [b.booking_id],
          );
          await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [
            b.booking_id,
          ]);
          if (this.ops.smart) {
            const totalMin = Math.round(noShowRevokeMs / 60000);
            await this.ops.smart.notify(c, {
              accountId: b.customer_id,
              kind: "BOOKING_NO_SHOW_REVOKED",
              severity: "WARNING",
              title: "Đã thu hồi cổng do không đến nhận lịch",
              message: `Lượt đặt ${b.booking_code} tại ${b.station_label} (${b.port_label}) đã bị hủy và thu hồi cổng vì quá ${totalMin} phút kể từ giờ đặt mà chưa bắt đầu sạc.`,
              bookingId: b.booking_id,
              stationId: b.station_id,
            });
            await this.ops.smart.promoteNextWaitlist(
              c,
              b.station_id,
              b.start_at,
              b.end_at,
            );
          }
          await this.ops.audit(
            c,
            "operations",
            "BOOKING_EXPIRED",
            b.booking_id,
            { reason: "NO_SHOW_REVOKED", elapsedMinutes: Math.round(noShowRevokeMs / 60000) },
          );
          return;
        }
        if (at >= startMs + noShowRemindMs && this.ops.smart) {
          const reminded = await one(
            c,
            "SELECT 1 FROM user_notification WHERE booking_id=? AND kind='BOOKING_NO_SHOW_REMINDER' LIMIT 1",
            [b.booking_id],
          );
          if (!reminded) {
            const remindMin = Math.round(noShowRemindMs / 60000);
            const remainMin = Math.max(
              1,
              Math.round((noShowRevokeMs - noShowRemindMs) / 60000),
            );
            await this.ops.smart.notify(c, {
              accountId: b.customer_id,
              kind: "BOOKING_NO_SHOW_REMINDER",
              severity: "WARNING",
              title: "Nhắc nhở nhận cổng sạc (lần 1)",
              message: `Đã quá ${remindMin} phút kể từ giờ đặt (${b.booking_code}) tại ${b.station_label} (${b.port_label}). Vui lòng đến nhận cổng trong ${remainMin} phút tới, nếu không hệ thống sẽ tự thu hồi cổng và hủy lịch.`,
              bookingId: b.booking_id,
              stationId: b.station_id,
            });
            await this.ops.audit(
              c,
              "operations",
              "BOOKING_NO_SHOW_REMINDER",
              b.booking_id,
              { elapsedMinutes: remindMin },
            );
          }
        }
      });
  }
  log(error, worker) {
    console.error(
      JSON.stringify({ service: "operations", worker, error: error.message }),
    );
  }
  start() {
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      try {
        await this.deadlines();
        if (this.ops.management) {
          await this.ops.management.sweep();
          await this.ops.management.drain();
        }
        await this.deliver();
      } catch (error) {
        this.log(error, "delivery");
      }
      if (this.running) this.timer = setTimeout(loop, 500);
    };
    const register = async () => {
      if (!this.running) return;
      try {
        await this.heartbeat();
      } catch (error) {
        this.log(error, "registry");
      }
      if (this.running)
        this.registryTimer = setTimeout(
          register,
          Number(this.env.REGISTRY_HEARTBEAT_MS || 10000),
        );
    };
    this.loopPromise = loop();
    this.registerPromise = register();
  }
  async stop() {
    this.running = false;
    clearTimeout(this.timer);
    clearTimeout(this.registryTimer);
    try {
      await this.request(
        `${this.registry}/internal/v1/registry/services/operations/instances/${encodeURIComponent(this.instanceId)}`,
        { method: "DELETE" },
      );
    } catch {
      /* TTL removes unavailable process. */
    }
  }
}
