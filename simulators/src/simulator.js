import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
} from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { energyWh as sourceA } from "../chargers/source-a.js";
import { energyWh as sourceB } from "../chargers/source-b.js";
import { paymentProof } from "../payment/provider.js";

// The two existing profiles model a 3.6 kW vehicle with support for legacy session settings.
function powerW(session, config = null) {
  const override = Number(session.powerOverrideW || config?.powerOverrideW || 0);
  const rated = Number(session.ratedPowerW ?? 3600);
  if (override > 0) return Math.min(rated * 2, Math.max(100, Math.round(override)));
  return Math.min(3600, rated);
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}
function conflict(code) {
  throw Object.assign(new Error(code), { status: 409 });
}

export class Simulator {
  constructor({
    source,
    file,
    now = Date.now,
    speed = 60,
    dynamicPower = process.env.DYNAMIC_POWER === "true",
    paymentOutcome = "SUCCEEDED",
  }) {
    this.source = source;
    this.file = file;
    this.now = now;
    this.speed = speed;
    this.dynamicPower = dynamicPower;
    this.plans = [];
    this.paymentOutcome = paymentOutcome;
    this.state = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : { commands: {}, sessions: {}, charges: {}, events: [] };
    if (!this.state.batteryConfig) {
      this.state.batteryConfig = {
        initialSocPct: 25,
        targetSocPct: 100,
        batteryCapacityWh: 60000,
        powerOverrideW: 0,
      };
    }
  }

  computeSoc(session, energyWh) {
    const cfg = this.state.batteryConfig || {};
    const initial = Number(session.initialSocPct ?? cfg.initialSocPct ?? 25);
    const cap = Math.max(1000, Number(session.batteryCapacityWh ?? cfg.batteryCapacityWh ?? 60000));
    const addedPct = (Number(energyWh || 0) / cap) * 100;
    const manualOffset = Number(session.socOffsetPct || 0);
    return Math.max(0, Math.min(100, Math.round(initial + addedPct + manualOffset)));
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file + ".tmp", JSON.stringify(this.state));
    renameSync(this.file + ".tmp", this.file);
  }

  event(session, eventType, fields = {}) {
    const body = {
      eventId: randomUUID(),
      deviceId: session.deviceId,
      portId: session.portId,
      sessionId: session.sessionId,
      eventType,
      occurredAt: new Date(this.now()).toISOString(),
      sequence: ++session.sequence,
      ...fields,
    };
    this.state.events.push({ body, delivered: false });
    return body;
  }

  maxTargetWh(session) {
    const cfg = this.state.batteryConfig || {};
    const initial = Number(session.initialSocPct ?? cfg.initialSocPct ?? 25);
    const target = Number(session.targetSocPct ?? cfg.targetSocPct ?? 100);
    const cap = Math.max(
      1000,
      Number(session.batteryCapacityWh ?? cfg.batteryCapacityWh ?? 60000),
    );
    const manualOffset = Number(session.socOffsetPct || 0);
    const neededPct = Math.max(0, target - (initial + manualOffset));
    return Math.ceil((neededPct / 100) * cap);
  }

  acceptPlans(plans) {
    if (!Array.isArray(plans)) return;
    const now = this.now();
    for (const plan of plans) {
      if (!Number.isSafeInteger(plan.start) || plan.end !== plan.start+3000 ||
          plan.end <= now || plan.start > now+3000 || !plan.watts ||
          !Object.values(plan.watts).every(w=>Number.isInteger(w) && w>=0 && w<=3600)) continue;
      if (!this.plans.some(p=>p.start===plan.start))
        this.plans.push({...plan,received:now});
    }
    // Keep expired intervals until the next meter tick consumes them.
    const since = Object.values(this.state.sessions).reduce((t,s)=>
      s.stopped ? t : Math.min(t,s.lastMeasuredAt ?? now),now);
    this.plans = this.plans.filter(p=>p.end>since);
  }

  currentPower(session,now=this.now()) {
    const demand = powerW(session,this.state.batteryConfig);
    if (!this.dynamicPower) return demand;
    const slot = this.plans.find(p=>p.start<=now && now<p.end);
    return Math.min(demand,slot?.watts[session.sessionId] ?? 0);
  }

  measure(session) {
    const nowMs = Math.min(this.now(), Date.parse(session.stopAt));
    const prevWh = Number(session.energyWh || 0);
    // Legacy sessions without incremental state anchor to their current energy so
    // changing SIM_SPEED mid-session never retroactively multiplies old elapsed time.
    if (session.lastMeasuredAt === undefined || session.simElapsedMs === undefined) {
      session.simElapsedMs =
        this.source === "charger-a"
          ? prevWh * 1000
          : Math.floor((prevWh / 9) * 10000);
      session.lastMeasuredAt = nowMs;
    }
    const deltaMs = Math.max(0, nowMs - session.lastMeasuredAt);
    if (this.dynamicPower) {
      // Integrate only received, unexpired grants. Never bill gaps after an outage.
      let wattMs = session.remainderWms ?? 0;
      for (const slot of this.plans) {
        const start = Math.max(session.lastMeasuredAt,slot.start,slot.received);
        const duration = Math.max(0,Math.min(nowMs,slot.end)-start);
        const watts = Math.min(powerW(session,this.state.batteryConfig),slot.watts[session.sessionId] ?? 0);
        wattMs += duration * watts * (session.speed ?? this.speed);
      }
      session.remainderWms = wattMs % 3600000;
      session.lastMeasuredAt = Math.max(session.lastMeasuredAt,nowMs);
      return String(Math.max(prevWh,Math.min(this.maxTargetWh(session),prevWh+Math.floor(wattMs/3600000))));
    }
    const rate =
      ((session.speed ?? this.speed) *
        powerW(session, this.state.batteryConfig)) /
      3600;
    session.simElapsedMs += deltaMs * rate;
    session.lastMeasuredAt = Math.max(session.lastMeasuredAt, nowMs);
    const rawWh =
      this.source === "charger-a"
        ? sourceA(session.simElapsedMs, 1)
        : sourceB(session.simElapsedMs, 1);
    const capWh = this.maxTargetWh(session);
    const clamped = Math.max(prevWh, Math.min(Number(rawWh), capWh));
    return String(Math.floor(clamped));
  }

  finish(session, commandId, signalReason = "VEHICLE_FULL") {
    if (!session.stopped) {
      session.stopped = true;
      session.stoppedAt = new Date(
        Math.min(this.now(), Date.parse(session.stopAt)),
      ).toISOString();
      session.energyWh = this.measure(session);
      const socPct = this.computeSoc(session, session.energyWh);
      this.event(session, "METER", {
        energyWh: session.energyWh,
        powerW: "0",
        socPct,
        final: true,
        occurredAt: session.stoppedAt,
      });
      session.handoverAt = this.now() + 500;
    }
    if (commandId) {
      this.event(session, "STOP_RESULT", {
        commandId,
        outcome: "SUCCEEDED",
        occurredAt: session.stoppedAt,
        energyWh: session.energyWh,
        powerW: "0",
        final: true,
        didEnergize: true,
        connectorOccupied: !session.handedOver,
      });
    } else {
      this.event(session, "SESSION_SIGNAL", {
        reason: signalReason,
        occurredAt: session.stoppedAt,
      });
    }
  }

  command(id, input) {
    const previous = this.state.commands[id];
    if (previous) {
      if (!same(previous.command, input)) conflict("KEY_REUSED");
      return previous.receipt;
    }
    for (const key of [
      "deviceId",
      "portId",
      "sessionId",
      "kind",
      "acceptedAt",
    ]) {
      if (typeof input[key] !== "string" || !input[key])
        throw Object.assign(new Error("VALIDATION_ERROR"), { status: 400 });
    }
    if (!["START", "STOP", "EXTEND"].includes(input.kind))
      throw Object.assign(new Error("VALIDATION_ERROR"), { status: 400 });
    let session = this.state.sessions[input.sessionId];
    const receipt = { commandId: id, status: "ACCEPTED" };
    if (input.kind === "START") {
      if (
        (input.ratedPowerW !== undefined &&
          (!/^[1-9]\d{0,6}$/.test(input.ratedPowerW) ||
            Number(input.ratedPowerW) > 1000000)) ||
        !Number.isFinite(Date.parse(input.stopAt)) ||
        !Number.isFinite(Date.parse(input.startBefore))
      ) {
        throw Object.assign(new Error("VALIDATION_ERROR"), { status: 400 });
      }
      if (session) conflict("SESSION_EXISTS");
      if (
        Object.values(this.state.sessions).some(
          (s) => s.portId === input.portId && !s.handedOver,
        )
      )
        conflict("PORT_OCCUPIED");
      session = {
        ...input,
        startedAt: new Date(this.now()).toISOString(),
        lastMeasuredAt: this.now(),
        simElapsedMs: 0,
        sequence: 0,
        energyWh: "0",
        stopped: false,
      };
      this.state.sessions[input.sessionId] = session;
      const late = this.now() >= Date.parse(input.startBefore);
      this.event(session, "START_RESULT", {
        commandId: id,
        outcome: late ? "FAILED" : "SUCCEEDED",
        didEnergize: !late,
        connectorOccupied: !late,
        energyWh: "0",
        powerW: late ? "0" : String(this.currentPower(session)),
      });
      if (late) {
        session.stopped = true;
        session.handedOver = true;
      }
    } else {
      if (
        !session ||
        session.portId !== input.portId ||
        session.deviceId !== input.deviceId
      )
        conflict("SESSION_NOT_FOUND");
      if (input.kind === "EXTEND") {
        const end = Date.parse(input.stopAt);
        if (!Number.isFinite(end) || end > Date.parse(session.acceptedAt) + 7800000)
          conflict("INVALID_DEADLINE");
        // A delayed or repeated extension must never restart a stopped session.
        if (!session.stopped && this.now() < Date.parse(session.stopAt) && end > Date.parse(session.stopAt))
          session.stopAt = input.stopAt;
        receipt.stopAt = session.stopAt;
      } else this.finish(session, id);
    }
    this.state.commands[id] = { command: input, receipt };
    this.save();
    return receipt;
  }

  tick() {
    if (this.source === "payment") return;
    for (const session of Object.values(this.state.sessions)) {
      if (!session.stopped) {
        if (this.now() >= Date.parse(session.stopAt))
          this.finish(session, undefined);
        else {
          session.energyWh = this.measure(session);
          const socPct = this.computeSoc(session, session.energyWh);
          this.event(session, "METER", {
            energyWh: session.energyWh,
            powerW: String(this.currentPower(session)),
            socPct,
            final: false,
          });
          if (
            socPct >=
            Number(
              session.targetSocPct ??
                this.state.batteryConfig?.targetSocPct ??
                100,
            )
          ) {
            this.finish(session, undefined, "VEHICLE_FULL");
          }
        }
      }
      if (
        session.stopped &&
        !session.handedOver &&
        this.now() >= session.handoverAt
      ) {
        this.event(session, "HANDOVER", { connectorOccupied: false });
        session.handedOver = true;
      }
    }
    this.save();
  }

  charge(id, input) {
    const previous = this.state.charges[id];
    if (previous) {
      if (!same(previous.input, input)) conflict("KEY_REUSED");
      return previous.proof;
    }
    if (
      !input.invoiceId ||
      !/^[1-9]\d*$/.test(input.amountVnd) ||
      input.currency !== "VND"
    ) {
      throw Object.assign(new Error("VALIDATION_ERROR"), { status: 400 });
    }
    if (
      Object.values(this.state.charges).some(
        (x) =>
          x.input.invoiceId === input.invoiceId &&
          x.proof.outcome === "SUCCEEDED",
      )
    )
      conflict("ALREADY_PAID");
    const proof = paymentProof(id, input, this.paymentOutcome, this.now());
    this.state.charges[id] = { input, proof };
    this.state.events.push({ body: proof, delivered: false });
    this.save();
    return proof;
  }
}
