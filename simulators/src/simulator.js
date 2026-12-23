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

// The two existing profiles model a 3.6 kW vehicle. Older commands
// and persisted sessions may predate the port rating snapshot.
function powerW(session) {
  return Math.min(3600, Number(session.ratedPowerW ?? 3600));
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
    paymentOutcome = "SUCCEEDED",
  }) {
    this.source = source;
    this.file = file;
    this.now = now;
    this.speed = speed;
    this.paymentOutcome = paymentOutcome;
    this.state = existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : { commands: {}, sessions: {}, charges: {}, events: [] };
  }

  save() {
    // Keep the last acknowledged heartbeat per port, plus all pending, rejected and session evidence.
    const latest = new Map();
    const acknowledged = (e) =>
      e.delivered && !e.rejectedStatus && e.body.eventType === "HEARTBEAT";
    for (const e of this.state.events)
      if (acknowledged(e)) latest.set(e.body.portId, e);
    this.state.events = this.state.events.filter(
      (e) => !acknowledged(e) || latest.get(e.body.portId) === e,
    );
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file + ".tmp", JSON.stringify(this.state));
    renameSync(this.file + ".tmp", this.file);
    this.dirty = false;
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
    this.dirty = true;
    return body;
  }

  measure(session) {
    const elapsed = Math.max(
      0,
      Math.min(this.now(), Date.parse(session.stopAt)) -
        Date.parse(session.startedAt),
    );
    const speed = (this.speed * powerW(session)) / 3600;
    return this.source === "charger-a"
      ? sourceA(elapsed, speed)
      : sourceB(elapsed, speed);
  }

  finish(session, commandId) {
    if (!session.stopped) {
      session.stopped = true;
      session.stoppedAt = new Date(
        Math.min(this.now(), Date.parse(session.stopAt)),
      ).toISOString();
      session.energyWh = this.measure(session);
      this.event(session, "METER", {
        energyWh: session.energyWh,
        powerW: "0",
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
        reason: "VEHICLE_FULL",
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
    if (!["START", "STOP"].includes(input.kind))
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
        powerW: late ? "0" : String(powerW(session)),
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
      this.finish(session, id);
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
          this.event(session, "METER", {
            energyWh: session.energyWh,
            powerW: String(powerW(session)),
            final: false,
          });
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
    if (this.dirty) this.save();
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
