import { randomUUID } from "node:crypto";
import { rows, one, json, transaction } from "./db.js";
import {
  fail,
  validateEvent,
  stableHash,
  sqlTime,
  iso,
  terminalProof,
  acceptReading,
  isOpen,
} from "./domain.js";

export class DeviceEvents {
  constructor(operations) {
    this.ops = operations;
    this.pool = operations.pool;
  }
  async process(source, e) {
    validateEvent(e);
    // A duplicate key can race only across different ports. Roll back all effects,
    // then read the winning committed receipt rather than acknowledge before commit.
    for (let attempt = 0; ; attempt++) {
      try {
        return await transaction(this.pool, (c) => this.apply(c, source, e));
      } catch (error) {
        if (error.code === "ER_DUP_ENTRY" && attempt < 2) continue;
        throw error;
      }
    }
  }
  async openConflict(c, s, column = null, includeMissing = false) {
    if (!this.ops.management) return null;
    return one(
      c,
      `SELECT x.issue_id FROM incident_issue x JOIN incident i ON i.incident_id=x.incident_id WHERE i.session_id=? AND x.status='OPEN' ${includeMissing ? "" : "AND x.issue_kind='CONFLICT'"} ${column ? `AND x.${column}=TRUE` : ""} LIMIT 1`,
      [s.session_id],
    );
  }
  async safetyBlocked(c, s, release = false) {
    const current = await one(
      c,
      "SELECT needs_review FROM charging_session WHERE session_id=?",
      [s.session_id],
    );
    if (s.needs_review || current?.needs_review) return true;
    // Missing ordinary STOP/meter/handover proof can be fulfilled by this event.
    // Failed START holds, however, must also respect unresolved release issues.
    return Boolean(
      await this.openConflict(
        c,
        s,
        release ? "blocks_release" : "blocks_finalization",
        release && s.status === "START_FAILED",
      ),
    );
  }
  async reject(c, s, code, details) {
    if (s) {
      let conflict = { code };
      if (this.ops.management) {
        await this.ops.management.ensureIssue(
          c,
          s,
          code,
          "CONFLICT",
          details,
          true,
          true,
        );
        // A resolved immutable issue stays resolved when its rejected payload
        // is delivered again. Only the open ledger may put a session in review.
        conflict = await one(
          c,
          "SELECT x.code FROM incident_issue x JOIN incident i ON i.incident_id=x.incident_id WHERE i.session_id=? AND x.status='OPEN' AND x.issue_kind='CONFLICT' ORDER BY x.created_at,x.issue_id LIMIT 1",
          [s.session_id],
        );
      }
      if (conflict)
        await rows(
          c,
          "UPDATE charging_session SET version=version+1,needs_review=TRUE,pending_reason=?,status=CASE WHEN open_customer IS NOT NULL THEN ? ELSE status END WHERE session_id=?",
          [conflict.code, "VERIFY_PENDING", s.session_id],
        );
      await this.ops.audit(c, s.source_id, code, s.session_id, details);
    }
    return {
      status: 409,
      body: {
        code,
        message: "Bằng chứng không nhất quán, đang chờ đối chiếu.",
      },
    };
  }
  async apply(c, source, e) {
    const initial = await one(c, "SELECT * FROM port WHERE port_id=?", [
      e.portId,
    ]);
    if (
      !initial ||
      (e.eventType === "HEARTBEAT" &&
        (initial.source_id !== source || initial.device_id !== e.deviceId))
    )
      fail(403, "SOURCE_BINDING_MISMATCH");
    let context;
    if (e.eventType === "HEARTBEAT") {
      await this.ops.station(c, initial.station_id);
      context = { port: await this.ops.port(c, e.portId) };
    } else {
      context = await this.ops.lockSession(c, e.sessionId);
      if (
        context.session.port_id !== e.portId ||
        context.session.source_id !== source ||
        context.session.device_id !== e.deviceId
      )
        fail(403, "SOURCE_BINDING_MISMATCH");
    }
    const s = context.session,
      hash = stableHash(e);
    const prior = await one(
      c,
      "SELECT * FROM device_event WHERE source_id=? AND event_id=?",
      [source, e.eventId],
    );
    if (prior) {
      if (prior.payload_hash === hash)
        return { status: prior.response_status, body: json(prior.response) };
      await this.ops.audit(c, source, "EVENT_ID_CONFLICT", e.eventId, {
        original: json(prior.payload),
        conflicting: e,
      });
      return this.reject(c, s, "EVENT_CONFLICT", {
        eventId: e.eventId,
        conflictingPayloadHash: hash,
      });
    }
    let result;
    if (new Date(e.occurredAt).getTime() > this.ops.now() + 300000)
      result = {
        status: 400,
        body: {
          code: "EVENT_TIME_INVALID",
          message: "Thời điểm thiết bị không hợp lệ.",
        },
      };
    else {
      if (initial.source_id === source && initial.device_id === e.deviceId)
        await rows(c, "UPDATE port SET last_signal_at=? WHERE port_id=?", [
          sqlTime(this.ops.now()),
          e.portId,
        ]);
      result = await this.transition(c, context, e);
    }
    if (s && result.status === 200 && this.ops.management) {
      const current = await one(
        c,
        "SELECT * FROM charging_session WHERE session_id=?",
        [s.session_id],
      );
      if (e.reason === "DEVICE_FAULT")
        await this.ops.management.ensureIssue(
          c,
          current,
          "DEVICE_FAULT",
          "MISSING_PROOF",
          e.eventId,
          true,
          true,
        );
      if (
        current.status === "VERIFY_PENDING" &&
        current.pending_reason &&
        !current.needs_review
      )
        await this.ops.management.ensureIssue(
          c,
          current,
          current.pending_reason,
          "MISSING_PROOF",
          current.pending_reason,
          current.pending_reason !== "HANDOVER_MISSING",
          true,
        );
      if (current.finalized_at && !current.handover_at)
        await this.ops.management.ensureIssue(
          c,
          current,
          "HANDOVER_MISSING",
          "MISSING_PROOF",
          "handover",
          false,
          true,
        );
      if (current.needs_review && e.eventType === "START_RESULT")
        await this.ops.management.ensureIssue(
          c,
          current,
          "OUT_OF_WINDOW",
          "CONFLICT",
          e,
          true,
          true,
        );
    }
    if (result.status < 500)
      await rows(
        c,
        "INSERT INTO device_event(source_id,event_id,payload_hash,payload,received_at,response_status,response) VALUES (?,?,?,?,?,?,?)",
        [
          source,
          e.eventId,
          hash,
          JSON.stringify(e),
          sqlTime(this.ops.now()),
          result.status,
          JSON.stringify(result.body),
        ],
      );
    return result;
  }
  async transition(c, { session: s, booking: b, port }, e) {
    const success = {
      status: 200,
      body: { eventId: e.eventId, accepted: true },
    };
    if (e.eventType === "HEARTBEAT") return success;
    if (
      e.powerW !== undefined &&
      BigInt(e.powerW) >
        BigInt(s?.rated_power_w_snapshot ?? port.rated_power_w) * 2n
    )
      return this.reject(c, s, "METER_OUT_OF_RANGE", e);
    if (e.eventType === "HANDOVER") {
      if (new Date(e.occurredAt) < new Date(s.accepted_at))
        return this.reject(c, s, "HANDOVER_TIME_INVALID", e);
      const handoverAt = new Date(
        Math.max(
          new Date(s.handover_at || 0).getTime(),
          new Date(e.occurredAt).getTime(),
        ),
      );
      await rows(
        c,
        "UPDATE charging_session SET version=version+1,handover_at=? WHERE session_id=?",
        [sqlTime(handoverAt), s.session_id],
      );
      s.handover_at = handoverAt;
      if (!s.started_at && isOpen(s.status)) {
        const start = await one(
          c,
          "SELECT * FROM device_command WHERE session_id=? AND kind='START' FOR UPDATE",
          [s.session_id],
        );
        if (
          start?.outcome === "FAILED" &&
          json(start.proof)?.didEnergize === false &&
          new Date(s.handover_at) >= new Date(json(start.proof).occurredAt)
        ) {
          await rows(
            c,
            "UPDATE charging_session SET version=version+1,status='START_FAILED',pending_reason=NULL WHERE session_id=?",
            [s.session_id],
          );
          s.status = "START_FAILED";
          await rows(
            c,
            "UPDATE device_command SET status='RESOLVED' WHERE command_id=?",
            [start.command_id],
          );
          await rows(
            c,
            "UPDATE outbox SET status='DELIVERED',lease_token=NULL,lease_until=NULL WHERE kind='COMMAND' AND aggregate_id=?",
            [start.command_id],
          );
          if (this.ops.now() >= new Date(b.end_at).getTime()) {
            await rows(
              c,
              "UPDATE booking SET version=version+1,status='EXPIRED' WHERE booking_id=?",
              [b.booking_id],
            );
            await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [
              b.booking_id,
            ]);
          }
        }
      }
      await this.release(c, s, b);
      return success;
    }
    if (e.eventType === "SESSION_SIGNAL") {
      if (s.started_at && isOpen(s.status)) {
        await this.ops.queueCommand(c, s, "STOP", e.reason);
        if (this.ops.smart) {
          if (e.reason === "VEHICLE_FULL") {
            await this.ops.smart.notify(c, {
              accountId: s.customer_id,
              kind: "BATTERY_FULL",
              severity: "SUCCESS",
              title: "Xe đã sạc đầy pin!",
              message: `Phiên sạc tại cổng ${s.port_id} đã đạt mức pin mục tiêu và đang tự động ngắt an toàn.`,
              sessionId: s.session_id,
              bookingId: b.booking_id,
              stationId: s.station_id,
            });
          } else if (e.reason === "DEVICE_FAULT") {
            await this.ops.smart.notify(c, {
              accountId: s.customer_id,
              kind: "DEVICE_FAULT",
              severity: "ERROR",
              title: "Cảnh báo sự cố trụ sạc",
              message: `Thiết bị tại cổng ${s.port_id} vừa báo lỗi kỹ thuật. Phiên sạc đã được dừng khẩn cấp để bảo vệ xe.`,
              sessionId: s.session_id,
              bookingId: b.booking_id,
              stationId: s.station_id,
            });
          }
        }
      }
      return success;
    }
    if (e.eventType === "METER") {
      if (!s.started_at)
        return {
          status: 503,
          body: {
            code: "START_NOT_VERIFIED",
            message: "Chưa xác minh thiết bị bắt đầu, hãy gửi lại số đo.",
          },
        };
      const rejected = await this.meter(c, s, e);
      if (rejected) return rejected;
      await this.finalize(c, s, b);
      return success;
    }
    const command = await one(
      c,
      "SELECT * FROM device_command WHERE command_id=? FOR UPDATE",
      [e.commandId],
    );
    const kind = e.eventType === "START_RESULT" ? "START" : "STOP";
    if (
      !command ||
      command.session_id !== s.session_id ||
      command.source_id !== s.source_id ||
      command.kind !== kind
    )
      return {
        status: 409,
        body: {
          code: "COMMAND_BINDING_MISMATCH",
          message: "Kết quả không khớp lệnh.",
        },
      };
    const oldProof = command.proof && json(command.proof);
    if (
      command.outcome &&
      (command.outcome !== e.outcome ||
        oldProof.occurredAt !== e.occurredAt ||
        oldProof.didEnergize !== e.didEnergize ||
        oldProof.connectorOccupied !== e.connectorOccupied ||
        oldProof.energyWh !== e.energyWh)
    )
      return this.reject(c, s, "COMMAND_PROOF_CONFLICT", {
        original: oldProof,
        event: e,
      });
    await rows(
      c,
      "UPDATE device_command SET status='RESOLVED',outcome=?,proof=? WHERE command_id=?",
      [e.outcome, JSON.stringify(e), e.commandId],
    );
    if (kind === "START") {
      if (e.outcome === "FAILED") {
        if (s.started_at) return this.reject(c, s, "COMMAND_PROOF_CONFLICT", e);
        if (e.didEnergize === false && e.connectorOccupied === false) {
          await rows(
            c,
            "UPDATE charging_session SET version=version+1,status='START_FAILED',pending_reason=NULL,handover_at=? WHERE session_id=?",
            [sqlTime(e.occurredAt), s.session_id],
          );
          s.status = "START_FAILED";
          s.handover_at = new Date(e.occurredAt);
          await this.release(c, s, b);
          if (this.ops.now() >= new Date(b.end_at).getTime()) {
            await rows(
              c,
              "UPDATE booking SET version=version+1,status='EXPIRED' WHERE booking_id=?",
              [b.booking_id],
            );
            await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [
              b.booking_id,
            ]);
          }
          await rows(
            c,
            "UPDATE outbox SET status='DELIVERED',lease_token=NULL,lease_until=NULL WHERE kind='COMMAND' AND aggregate_id=?",
            [e.commandId],
          );
        } else {
          await rows(
            c,
            "UPDATE charging_session SET version=version+1,status='VERIFY_PENDING',pending_reason='START_FAILURE_WITHOUT_RELEASE_PROOF' WHERE session_id=?",
            [s.session_id],
          );
          await rows(
            c,
            "UPDATE device_command SET status='VERIFY_PENDING' WHERE command_id=?",
            [e.commandId],
          );
        }
        return success;
      }
      if (s.status === "START_FAILED")
        return this.reject(c, s, "COMMAND_PROOF_CONFLICT", e);
      await rows(
        c,
        "UPDATE outbox SET status='DELIVERED',lease_token=NULL,lease_until=NULL WHERE kind='COMMAND' AND aggregate_id=?",
        [e.commandId],
      );
      if (!s.started_at) {
        const outOfWindow =
          (new Date(e.occurredAt) < new Date(b.start_at) &&
            !(s.source_id==="esp-demo" && +new Date(s.accepted_at)>=+new Date(b.start_at)-600000)) ||
          new Date(e.occurredAt) >= new Date(b.end_at) ||
          new Date(e.occurredAt) < new Date(s.accepted_at);
        const needsReview = Boolean(
          outOfWindow || s.needs_review || (await this.openConflict(c, s)),
        );
        await rows(
          c,
          "UPDATE charging_session SET version=version+1,started_at=?,status='CHARGING',pending_reason=CASE WHEN ? THEN pending_reason ELSE NULL END,needs_review=? WHERE session_id=?",
          [sqlTime(e.occurredAt), needsReview, needsReview, s.session_id],
        );
        await rows(
          c,
          "UPDATE booking SET version=version+1,status='IN_USE',session_id=? WHERE booking_id=?",
          [s.session_id, b.booking_id],
        );
        s.started_at = new Date(e.occurredAt);
        s.status = "CHARGING";
        s.needs_review = needsReview;
        if (this.ops.smart) {
          await this.ops.smart.notify(c, {
            accountId: s.customer_id,
            kind: "CHARGING_STARTED",
            severity: "INFO",
            title: "Bắt đầu sạc thành công",
            message: `Phiên sạc tại ${b.station_label} (${b.port_label}) đã bắt đầu cấp điện.`,
            sessionId: s.session_id,
            bookingId: b.booking_id,
            stationId: s.station_id,
          });
        }
        // Energy starts at zero; START confirmation may contain that reading.
        if (e.energyWh !== undefined && e.energyWh !== "0")
          return this.reject(c, s, "START_ENERGY_NOT_ZERO", e);
        if (outOfWindow || this.ops.now() >= new Date(b.end_at).getTime())
          await this.ops.queueCommand(
            c,
            s,
            "STOP",
            outOfWindow ? "OUT_OF_WINDOW" : "BOOKING_ENDED",
          );
      }
      return success;
    }
    if (e.outcome === "FAILED") {
      await rows(
        c,
        "UPDATE charging_session SET version=version+1,status='VERIFY_PENDING',pending_reason='STOP_FAILED' WHERE session_id=? AND open_customer IS NOT NULL",
        [s.session_id],
      );
      return success;
    }
    if (!s.started_at || new Date(e.occurredAt) < new Date(s.started_at))
      return this.reject(c, s, "STOP_TIME_INVALID", e);
    if (new Date(e.occurredAt) > new Date(b.end_at))
      return this.reject(c, s, "OUT_OF_WINDOW_METER", e);
    if (!s.finalized_at) {
      await rows(
        c,
        "UPDATE charging_session SET version=version+1,stopped_at=COALESCE(stopped_at,?),status='VERIFY_PENDING',pending_reason='AWAITING_FINAL_METER' WHERE session_id=?",
        [sqlTime(e.occurredAt), s.session_id],
      );
      s.stopped_at = s.stopped_at || new Date(e.occurredAt);
      s.status = "VERIFY_PENDING";
      if (e.final === true && e.energyWh !== undefined) {
        // A result may carry the final reading without a sequence number. It is
        // checked against every accepted reading and never added to the total.
        const rejected = await this.finalReading(c, s, e);
        if (rejected) return rejected;
      }
      if(s.source_id==="esp-demo" && Number(s.rated_power_w_snapshot)!==7000){
        const status=s.stop_reason==="DEVICE_FAULT"?"INTERRUPTED":"COMPLETED";
        await rows(c,"UPDATE charging_session SET status=?,finalized_at=?,pending_reason=NULL WHERE session_id=?",[status,sqlTime(this.ops.now()),s.session_id]);
        s.finalized_at=new Date(this.ops.now());s.status=status;
        await this.release(c,s,b);
        await this.ops.smart.notify(c,{accountId:s.customer_id,kind:"DEMO_STOP",title:s.stop_reason==="VEHICLE_FULL"?"Xe đã sạc đầy":"Đã ngắt đầu ra sạc",message:"Phiên sạc đã kết thúc.",sessionId:s.session_id,stationId:s.station_id});
      }else await this.finalize(c, s, b);
    }
    return success;
  }
  async meter(c, s, e) {
    const at = new Date(e.occurredAt).getTime();
    if (at > new Date(s.end_at).getTime())
      return this.reject(c, s, "OUT_OF_WINDOW_METER", e);
    if (
      at < new Date(s.started_at).getTime() ||
      (s.stopped_at && at > new Date(s.stopped_at).getTime() + 5000)
    )
      return this.reject(c, s, "METER_TIME_INVALID", e);
    const readings = await rows(
      c,
      "SELECT * FROM meter_reading WHERE session_id=? ORDER BY sequence_no",
      [s.session_id],
    );
    if (!acceptReading(readings, e))
      return this.reject(c, s, "METER_SEQUENCE_CONFLICT", e);
    if (
      s.final_energy_wh != null &&
      BigInt(e.energyWh) > BigInt(s.final_energy_wh)
    )
      return this.reject(c, s, "FINAL_METER_CONFLICT", e);
    const existing = readings.find((r) => Number(r.sequence_no) === e.sequence);
    if (existing && Boolean(existing.is_final) !== Boolean(e.final))
      return this.reject(c, s, "METER_SEQUENCE_CONFLICT", e);
    if (!existing)
      await rows(
        c,
        "INSERT INTO meter_reading(session_id,sequence_no,energy_wh,power_w,soc_pct,occurred_at,is_final) VALUES (?,?,?,?,?,?,?)",
        [
          s.session_id,
          e.sequence,
          e.energyWh,
          e.powerW ?? null,
          e.socPct ?? null,
          sqlTime(e.occurredAt),
          Boolean(e.final),
        ],
      );
    if (!s.last_meter_at || at >= new Date(s.last_meter_at).getTime()) {
      const prevSoc = s.current_soc_pct;
      const nextSoc =
        e.socPct !== undefined && e.socPct !== null
          ? Number(e.socPct)
          : s.current_soc_pct;
      const nextPower = e.powerW ?? s.last_power_w ?? null;
      await rows(
        c,
        "UPDATE charging_session SET version=version+1,last_energy_wh=?,last_meter_at=?,current_soc_pct=?,last_power_w=? WHERE session_id=?",
        [e.energyWh, sqlTime(e.occurredAt), nextSoc, nextPower, s.session_id],
      );
      s.last_energy_wh = e.energyWh;
      s.last_meter_at = new Date(e.occurredAt);
      s.current_soc_pct = nextSoc;
      s.last_power_w = nextPower;
      if (
        this.ops.smart &&
        nextSoc != null &&
        nextSoc >= 80 &&
        (prevSoc == null || prevSoc < 80) &&
        nextSoc < 100
      ) {
        await this.ops.smart.notify(c, {
          accountId: s.customer_id,
          kind: "BATTERY_80_PERCENT",
          severity: "INFO",
          title: `Pin xe đã đạt ${nextSoc}%`,
          message: `Phiên sạc tại cổng ${s.port_id} đã đạt mức pin ${nextSoc}% — tối ưu để bảo vệ tuổi thọ pin.`,
          sessionId: s.session_id,
          bookingId: s.booking_id,
          stationId: s.station_id,
        });
      }
    }
    if (e.final) return this.finalReading(c, s, e);
    return null;
  }
  async finalReading(c, s, e) {
    if (
      s.final_energy_wh != null &&
      (String(s.final_energy_wh) !== e.energyWh ||
        iso(s.final_meter_at) !== iso(e.occurredAt))
    )
      return this.reject(c, s, "FINAL_METER_CONFLICT", e);
    if (
      BigInt(e.energyWh) < BigInt(s.last_energy_wh) ||
      new Date(e.occurredAt) < new Date(s.started_at) ||
      (s.last_meter_at && new Date(e.occurredAt) < new Date(s.last_meter_at))
    )
      return this.reject(c, s, "FINAL_METER_CONFLICT", e);
    if (
      s.stopped_at &&
      Math.abs(new Date(e.occurredAt) - new Date(s.stopped_at)) > 5000
    )
      return this.reject(c, s, "FINAL_METER_TIME_INVALID", e);
    await rows(
      c,
      "UPDATE charging_session SET version=version+1,final_energy_wh=?,final_meter_at=?,last_energy_wh=?,last_meter_at=? WHERE session_id=?",
      [
        e.energyWh,
        sqlTime(e.occurredAt),
        e.energyWh,
        sqlTime(e.occurredAt),
        s.session_id,
      ],
    );
    s.final_energy_wh = e.energyWh;
    s.final_meter_at = new Date(e.occurredAt);
    s.last_energy_wh = e.energyWh;
    s.last_meter_at = new Date(e.occurredAt);
    return null;
  }
  async finalize(c, s, b) {
    if (s.finalized_at || !terminalProof(s) || (await this.safetyBlocked(c, s)))
      return;
    const finalized = iso(this.ops.now()),
      status = s.stop_reason === "DEVICE_FAULT" ? "INTERRUPTED" : "COMPLETED";
    await rows(
      c,
      "UPDATE charging_session SET version=version+1,status=?,pending_reason=NULL,finalized_at=? WHERE session_id=?",
      [status, sqlTime(finalized), s.session_id],
    );
    s.finalized_at = new Date(finalized);
    s.status = status;
    const payload = {
      eventId: randomUUID(),
      correlationId: randomUUID(),
      sessionId: s.session_id,
      bookingId: b.booking_id,
      stationId: b.station_id,
      customerId: s.customer_id,
      portId: s.port_id,
      stationLabel: b.station_label,
      portLabel: b.port_label,
      startedAt: iso(s.started_at),
      endedAt: iso(s.stopped_at),
      energyWh: String(s.final_energy_wh),
      tariffVersion: s.tariff_version,
      priceVndPerKwh: String(s.price_vnd_per_kwh),
      currency: "VND",
      finalizedAt: finalized,
    };
    await rows(
      c,
      "INSERT INTO outbox(outbox_id,kind,aggregate_id,payload,next_attempt_at) VALUES (?,?,?,?,?)",
      [
        randomUUID(),
        "SessionFinalized.v1",
        s.session_id,
        JSON.stringify(payload),
        sqlTime(this.ops.now()),
      ],
    );
    await this.ops.audit(
      c,
      "operations",
      "SESSION_FINALIZED",
      s.session_id,
      payload,
      payload.correlationId,
    );
    if (this.ops.smart) {
      await this.ops.smart.notify(c, {
        accountId: s.customer_id,
        kind: "INVOICE_READY",
        severity: status === "INTERRUPTED" ? "WARNING" : "SUCCESS",
        title:
          status === "INTERRUPTED"
            ? "Phiên sạc kết thúc gián đoạn · Đã chốt số đo"
            : "Phiên sạc hoàn tất · Sẵn sàng xuất hóa đơn",
        message: `Đã ghi nhận ${(Number(s.final_energy_wh) / 1000).toFixed(3)} kWh tại ${b.station_label}. Bạn có thể thanh toán và tải hóa đơn điện tử PDF.`,
        sessionId: s.session_id,
        bookingId: b.booking_id,
        stationId: b.station_id,
      });
    }
    await this.release(c, s, b);
  }
  async release(c, s, b) {
    if (!s.handover_at || (!s.finalized_at && s.status !== "START_FAILED"))
      return;
    if (await this.safetyBlocked(c, s, true)) return;
    // Arrival order is independent from execution order. An earlier occupancy
    // signal cannot prove this connector was free after the verified stop.
    if (
      s.finalized_at &&
      (!s.stopped_at ||
        new Date(s.handover_at) < new Date(s.stopped_at) ||
        s.needs_review)
    )
      return;
    await rows(c, "DELETE FROM port_hold WHERE port_id=? AND session_id=?", [
      s.port_id,
      s.session_id,
    ]);
    if (s.finalized_at) {
      await rows(
        c,
        "UPDATE booking SET version=version+1,status='COMPLETED',handover_at=? WHERE booking_id=? AND session_id=?",
        [sqlTime(s.handover_at), b.booking_id, s.session_id],
      );
      await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [
        b.booking_id,
      ]);
      await rows(
        c,
        "UPDATE outbox o JOIN device_command d ON d.command_id=o.aggregate_id SET o.status='DELIVERED',o.lease_token=NULL,o.lease_until=NULL WHERE o.kind='COMMAND' AND d.session_id=? AND d.kind='STOP'",
        [s.session_id],
      );
    }
  }
}
