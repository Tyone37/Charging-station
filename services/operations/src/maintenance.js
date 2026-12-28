import { randomUUID } from "node:crypto";
import { rows, one, json, transaction } from "./db.js";
import { fail, sqlTime, iso, stableHash, coversOpening } from "./domain.js";
import { fields, text, cas, version, windows, page } from "./management.js";
// Telemetry changes the displayed session version, but only changes to blockers
// invalidate a manager's accepted impact preview.
export function impactFingerprint(impact) {
  return stableHash({
    ...impact,
    sessions: impact.sessions.map(({ version, ...state }) => state),
  });
}
export const MaintenanceMethods = {
  validateChange(target, change) {
    if (!change || typeof change !== "object") fail(400, "VALIDATION_ERROR");
    if (["MAINTENANCE", "DEACTIVATE"].includes(change.kind))
      fields(change, ["kind"]);
    else if (change.kind === "OPENING_WINDOWS") {
      fields(change, ["kind", "openingWindows"]);
      if (target.type !== "STATION") fail(400, "VALIDATION_ERROR");
      windows(change.openingWindows);
    } else if (change.kind === "PORT_SPEC") {
      fields(change, [
        "kind",
        "connectorType",
        "ratedPowerW",
        "sourceId",
        "deviceId",
      ]);
      if (target.type !== "PORT") fail(400, "VALIDATION_ERROR");
      this.portSpec(change);
    } else fail(400, "VALIDATION_ERROR");
  },
  async impact(c, t, change, lock = false) {
    const ports = await this.ports(c, t),
      ids = ports.map((p) => p.port_id);
    if (!ids.length)
      return { bookings: [], sessions: [], customerIds: [], sessionStates: [] };
    const placeholders = ids.map(() => "?").join(",");
    if (lock) for (const id of [...ids].sort()) await this.ops.port(c, id);
    let bs = await rows(
      c,
      `SELECT * FROM booking WHERE port_id IN (${placeholders}) AND status IN ('CONFIRMED','IN_USE') AND end_at>? ORDER BY booking_id${lock ? " FOR UPDATE" : ""}`,
      [...ids, sqlTime(this.ops.now())],
    );
    let ss = await rows(
      c,
      `SELECT s.*,b.start_at AS booking_start_at,b.end_at AS booking_end_at,EXISTS(SELECT 1 FROM port_hold h WHERE h.session_id=s.session_id) AS has_hold FROM charging_session s JOIN booking b ON b.booking_id=s.booking_id WHERE s.port_id IN (${placeholders}) AND (s.open_customer IS NOT NULL OR EXISTS(SELECT 1 FROM port_hold h WHERE h.session_id=s.session_id) OR EXISTS(SELECT 1 FROM device_command d WHERE d.session_id=s.session_id AND d.status<>'RESOLVED')) ORDER BY s.session_id${lock ? " FOR UPDATE" : ""}`,
      ids,
    );
    if (change.kind === "OPENING_WINDOWS") {
      const ws = change.openingWindows.map((w) => ({
        day_of_week: w.dayOfWeek,
        start_minute: w.startMinute,
        end_minute: w.endMinute,
      }));
      bs = bs.filter((b) => !coversOpening(b.start_at, b.end_at, ws));
      ss = ss.filter(
        (s) => !coversOpening(s.booking_start_at, s.booking_end_at, ws),
      );
    }
    const bookings = [];
    for (const b of bs) {
      const session = ss.find((s) => s.booking_id === b.booking_id);
      const cancellable = b.status === "CONFIRMED" && !session;
      bookings.push({
        bookingId: b.booking_id,
        version: b.version,
        startAt: iso(b.start_at),
        endAt: iso(b.end_at),
        status: b.status,
        cancellable,
        blockReason: cancellable
          ? null
          : session && !session.started_at
            ? "START_UNRESOLVED"
            : "SESSION_ACTIVE",
        ...(session ? { sessionId: session.session_id } : {}),
      });
    }
    const sessions = [];
    for (const s of ss) {
      const commands = await rows(
        c,
        "SELECT command_id FROM device_command WHERE session_id=? AND status<>'RESOLVED' ORDER BY command_id" +
          (lock ? " FOR UPDATE" : ""),
        [s.session_id],
      );
      sessions.push({
        sessionId: s.session_id,
        version: s.version,
        status: s.status,
        portId: s.port_id,
        hasHold: Boolean(s.has_hold),
        unresolvedCommandIds: commands.map((d) => d.command_id),
      });
    }
    return {
      bookings,
      sessions,
      sessionStates: ss.map((s) => ({
        sessionId: s.session_id,
        stateHash: stableHash({
          startedAt: iso(s.started_at),
          stoppedAt: iso(s.stopped_at),
          finalizedAt: iso(s.finalized_at),
          handoverAt: iso(s.handover_at),
          needsReview: Boolean(s.needs_review),
          finalEnergyWh:
            s.final_energy_wh == null ? null : String(s.final_energy_wh),
          finalMeterAt: iso(s.final_meter_at),
        }),
      })),
      customerIds: [
        ...new Set([
          ...bs.map((b) => b.customer_id),
          ...ss.map((s) => s.customer_id),
        ]),
      ].sort(),
    };
  },
  async preview(actor, key, body, correlation, opts = {}) {
    fields(body, ["target", "expectedVersion", "change", "reason"]);
    fields(body.target, ["type", "id"]);
    text(body.reason);
    this.validateChange(body.target, body.change);
    return transaction(this.pool, async (c) => {
      const t = await this.lockTarget(
        c,
        actor,
        body.target.type,
        body.target.id,
        null,
        opts,
      );
      return this.ops.receipt(
        c,
        actor,
        "CHANGE_PREVIEW",
        `${t.type}:${t.id}`,
        key,
        body,
        async () => {
          cas(body.expectedVersion, t.version);
          if (["MAINTENANCE", "DEACTIVATE"].includes(body.change.kind)) {
            const existingOpen = await one(
              c,
              "SELECT job_id,target_type,target_id,mode,state FROM maintenance_job WHERE station_id=? AND state<>'RESTORED' AND ((target_type=? AND target_id=?) OR (target_type='STATION' AND target_id=?) OR (?='PORT' AND target_type='PILLAR' AND target_id=?)) LIMIT 1",
              [
                t.stationId,
                t.type,
                t.id,
                t.stationId,
                t.type,
                t.type === "PORT" ? t.row.pillar_id : "",
              ],
            );
            if (existingOpen) {
              fail(
                409,
                "MAINTENANCE_ACTIVE",
                "Thiết bị hoặc cấp trên đang ở trạng thái bảo trì/ngừng phục vụ. Hãy phục vụ lại trước khi tạo trạng thái mới để tránh khóa chồng.",
              );
            }
          }
          const impact = await this.impact(c, t, body.change),
            previewId = randomUUID(),
            expiresAt = iso(this.ops.now() + 300000),
            changeHash = stableHash(body.change),
            impactHash = impactFingerprint(impact);
          await rows(
            c,
            "INSERT INTO change_preview(preview_id,actor_id,station_id,target_type,target_id,target_version,change_body,change_hash,impact_hash,impact,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            [
              previewId,
              actor.id,
              t.stationId,
              t.type,
              t.id,
              t.version,
              JSON.stringify(body.change),
              changeHash,
              impactHash,
              JSON.stringify(impact),
              sqlTime(expiresAt),
              sqlTime(this.ops.now()),
            ],
          );
          await this.ops.audit(
            c,
            actor.id,
            "CHANGE_PREVIEW",
            previewId,
            { stationId: t.stationId },
            correlation,
          );
          return {
            status: 200,
            body: {
              previewId,
              expiresAt,
              target: { type: t.type, id: t.id, version: t.version },
              changeHash,
              impactHash,
              bookings: impact.bookings,
              sessions: impact.sessions,
              requiresIncident: impact.sessions.length > 0,
              canCommit:
                ["MAINTENANCE", "DEACTIVATE"].includes(body.change.kind) ||
                !impact.sessions.length,
            },
          };
        },
      );
    });
  },
  async cancelBooking(c, b, reason) {
    const id = b.bookingId || b.booking_id;
    await rows(
      c,
      "UPDATE booking SET status='CANCELLED',cancellation_reason=?,version=version+1 WHERE booking_id=?",
      [reason, id],
    );
    await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [id]);
    if (this.ops.smart) {
      const row = b.customer_id
        ? b
        : await one(c, "SELECT * FROM booking WHERE booking_id=?", [id]);
      if (row) {
        await this.ops.smart.notify(c, {
          accountId: row.customer_id,
          kind: "BOOKING_CANCELLED_BY_OPERATOR",
          severity: "WARNING",
          title: `Lượt đặt ${row.booking_code} đã bị hủy bởi trạm`,
          message: `Lý do: ${reason}. Vui lòng chọn cổng hoặc trạm sạc khác gần nhất.`,
          bookingId: row.booking_id,
          stationId: row.station_id,
        });
      }
    }
  },
  async commit(actor, key, body, correlation, opts = {}) {
    fields(body, [
      "previewId",
      "impactHash",
      "changeHash",
      "expectedVersion",
      "cancelBookingIds",
      "reason",
    ]);
    text(body.reason);
    if (
      !Array.isArray(body.cancelBookingIds) ||
      new Set(body.cancelBookingIds).size !== body.cancelBookingIds.length
    )
      fail(400, "VALIDATION_ERROR");
    return transaction(this.pool, async (c) => {
      const pv = await one(
        c,
        "SELECT * FROM change_preview WHERE preview_id=? AND actor_id=?",
        [body.previewId, actor.id],
      );
      if (!pv) fail(404, "NOT_FOUND");
      const preliminary = await this.target(c, pv.target_type, pv.target_id),
        change = json(pv.change_body),
        first = await this.impact(c, preliminary, change);
      const guards = [
        ...new Set([...json(pv.impact).customerIds, ...first.customerIds]),
      ].sort();
      for (const id of guards) await this.ops.guard(c, id);
      const t = await this.lockTarget(c, actor, pv.target_type, pv.target_id, null, opts);
      return this.ops.receipt(
        c,
        actor,
        "CHANGE_COMMIT",
        `${t.type}:${t.id}`,
        key,
        body,
        async () => {
          if (
            new Date(pv.expires_at).getTime() <= this.ops.now() ||
            pv.change_hash !== body.changeHash ||
            pv.impact_hash !== body.impactHash ||
            body.expectedVersion !== pv.target_version ||
            t.version !== pv.target_version
          )
            fail(409, "PREVIEW_STALE");
          const impact = await this.impact(c, t, change, true);
          if (
            impact.customerIds.some((id) => !guards.includes(id)) ||
            impactFingerprint(impact) !== pv.impact_hash
          )
            fail(409, "PREVIEW_STALE");
          const cancellable = impact.bookings
            .filter((b) => b.cancellable)
            .map((b) => b.bookingId)
            .sort();
          if (
            stableHash([...body.cancelBookingIds].sort()) !==
            stableHash(cancellable)
          )
            fail(409, "PREVIEW_STALE");
          const maintenance = ["MAINTENANCE", "DEACTIVATE"].includes(
            change.kind,
          );
          if (!maintenance && impact.sessions.length)
            fail(409, "PORT_NOT_DRAINED");
          if (
            change.kind === "PORT_SPEC" &&
            (await one(
              c,
              "SELECT 1 FROM incident i JOIN incident_issue x ON x.incident_id=i.incident_id WHERE i.port_id=? AND x.status='OPEN' AND (x.blocks_finalization=TRUE OR x.blocks_release=TRUE) LIMIT 1",
              [t.id],
            ))
          )
            fail(409, "EVIDENCE_REQUIRED");
          for (const b of impact.bookings.filter((b) => b.cancellable))
            await this.cancelBooking(c, b, text(body.reason));
          let maintenanceJob;
          const incidentIds = [];
          if (maintenance) {
            const existingOpen = await one(
              c,
              "SELECT job_id FROM maintenance_job WHERE station_id=? AND state<>'RESTORED' AND ((target_type=? AND target_id=?) OR (target_type='STATION' AND target_id=?) OR (?='PORT' AND target_type='PILLAR' AND target_id=?)) LIMIT 1",
              [
                t.stationId,
                t.type,
                t.id,
                t.stationId,
                t.type,
                t.type === "PORT" ? t.row.pillar_id : "",
              ],
            );
            if (existingOpen) {
              fail(
                409,
                "MAINTENANCE_ACTIVE",
                "Thiết bị hoặc cấp trên đang ở trạng thái bảo trì/ngừng phục vụ. Hãy phục vụ lại trước khi tạo trạng thái mới.",
              );
            }
            const id = randomUUID(),
              state = impact.sessions.length
                ? "DRAINING"
                : change.kind === "MAINTENANCE"
                  ? "ACTIVE"
                  : "OUT_OF_SERVICE";
            await rows(
              c,
              "INSERT INTO maintenance_job(job_id,station_id,target_type,target_id,mode,state,reason,version,created_at) VALUES(?,?,?,?,?,?,?,1,?)",
              [
                id,
                t.stationId,
                t.type,
                t.id,
                change.kind,
                state,
                text(body.reason),
                sqlTime(this.ops.now()),
              ],
            );
            maintenanceJob = { jobId: id, state, version: 1 };
            for (const ref of impact.sessions) {
              const s = await one(
                c,
                "SELECT * FROM charging_session WHERE session_id=?",
                [ref.sessionId],
              );
              incidentIds.push(
                await this.ensureIssue(
                  c,
                  s,
                  "MAINTENANCE_BLOCKER",
                  "MISSING_PROOF",
                  `maintenance:${id}`,
                  false,
                  true,
                ),
              );
            }
          } else if (change.kind === "OPENING_WINDOWS") {
            await rows(c, "DELETE FROM opening_window WHERE station_id=?", [
              t.id,
            ]);
            for (const w of windows(change.openingWindows))
              await rows(
                c,
                "INSERT INTO opening_window(station_id,day_of_week,start_minute,end_minute) VALUES(?,?,?,?)",
                [t.id, w.dayOfWeek, w.startMinute, w.endMinute],
              );
          } else {
            try {
              await rows(
                c,
                "UPDATE port SET connector_type=?,rated_power_w=?,source_id=?,device_id=?,last_signal_at=NULL WHERE port_id=?",
                [
                  change.connectorType,
                  change.ratedPowerW,
                  change.sourceId,
                  change.deviceId,
                  t.id,
                ],
              );
            } catch (e) {
              if (e.code === "ER_DUP_ENTRY") fail(409, "CODE_EXISTS");
              throw e;
            }
            await rows(
              c,
              "UPDATE binding_revision SET revision=revision+1 WHERE singleton=1",
            );
          }
          const v = await this.bump(
              c,
              t,
              maintenance
                ? change.kind === "MAINTENANCE"
                  ? "MAINTENANCE"
                  : "OUT_OF_SERVICE"
                : null,
            ),
            changeId = randomUUID();
          if (maintenance && this.ops.smart?.pushLcdNotice) {
            try {
              const isMaint = change.kind === "MAINTENANCE";
              const notice = {
                line1: isMaint ? "Tru dang bao tri" : "Tru da vo hieu",
                line2: isMaint ? "Vui long doi tru" : "Lien he quan ly",
                tone: "ALERT",
                durationMs: 20000,
              };
              if (t.type === "STATION") {
                const demoPorts = await rows(
                  c,
                  "SELECT port_id FROM port WHERE station_id=? AND source_id='esp-demo'",
                  [t.id],
                );
                for (const dp of demoPorts) {
                  await this.ops.smart.pushLcdNotice(c, {
                    portId: dp.port_id,
                    ...notice,
                  });
                }
              } else {
                await this.ops.smart.pushLcdNotice(c, {
                  pillarId: t.type === "PILLAR" ? t.id : null,
                  portId: t.type === "PORT" ? t.id : null,
                  ...notice,
                });
              }
            } catch {}
          }
          await this.ops.audit(
            c,
            actor.id,
            "CHANGE_COMMITTED",
            changeId,
            {
              stationId: t.stationId,
              target: { type: t.type, id: t.id },
              reason: text(body.reason),
            },
            correlation,
          );
          return {
            status: 200,
            body: {
              changeId,
              ...(maintenanceJob ? { maintenanceJob } : {}),
              target: { type: t.type, id: t.id, version: v },
              cancelledBookingIds: cancellable,
              blockedBookingIds: impact.bookings
                .filter((b) => !b.cancellable)
                .map((b) => b.bookingId),
              incidentIds: [...new Set(incidentIds)],
            },
          };
        },
      );
    });
  },
  async maintenance(actor, query) {
    if (query.stationId) await this.grant(this.pool, actor, query.stationId);
    if (actor.role !== "MANAGER") fail(403, "ACCESS_DENIED");
    let data = await rows(
      this.pool,
      "SELECT j.* FROM maintenance_job j JOIN station_grant g ON g.station_id=j.station_id WHERE g.account_id=? AND g.enabled=TRUE",
      [actor.id],
    );
    data = data.filter(
      (j) =>
        (!query.stationId || j.station_id === query.stationId) &&
        (!query.state || j.state === query.state),
    );
    const p = page(data, query, "job_id", "created_at", true);
    const items = [];
    for (const j of p.items) {
      const t = await this.target(this.pool, j.target_type, j.target_id);
      const impact = await this.impact(this.pool, t, { kind: "MAINTENANCE" });
      items.push({
        jobId: j.job_id,
        stationId: j.station_id,
        target: {
          type: j.target_type,
          id: j.target_id,
          label: t.row.label || t.row.name || t.row.code || j.target_id,
        },
        mode: j.mode,
        state: j.state,
        reason: j.reason,
        version: j.version,
        blockingSessionIds: impact.sessions.map((s) => s.sessionId),
        createdAt: iso(j.created_at),
        restoredAt: iso(j.restored_at),
      });
    }
    return { ...p, items };
  },
  async restore(actor, id, key, body, correlation, opts = {}) {
    fields(body, ["expectedVersion", "reason"]);
    text(body.reason);
    return transaction(this.pool, async (c) => {
      const j = await one(c, "SELECT * FROM maintenance_job WHERE job_id=?", [
        id,
      ]);
      if (!j) fail(404, "NOT_FOUND");
      const t = await this.lockTarget(c, actor, j.target_type, j.target_id, null, opts);
      const job = await one(
        c,
        "SELECT * FROM maintenance_job WHERE job_id=? FOR UPDATE",
        [id],
      );
      return this.ops.receipt(
        c,
        actor,
        "MAINTENANCE_RESTORE",
        id,
        key,
        body,
        async () => {
          cas(body.expectedVersion, job.version);
          if (!["ACTIVE", "OUT_OF_SERVICE"].includes(job.state))
            fail(409, "JOB_NOT_RESTORABLE");
          const impact = await this.impact(c, t, { kind: "MAINTENANCE" });
          if (impact.sessions.length) fail(409, "EVIDENCE_REQUIRED");
          await this.assertReady(c, t, id);
          const now = sqlTime(this.ops.now());
          await rows(
            c,
            "UPDATE maintenance_job SET state='RESTORED',version=version+1,restored_at=? WHERE job_id=? OR (target_type=? AND target_id=? AND state IN ('ACTIVE','OUT_OF_SERVICE'))",
            [now, id, job.target_type, job.target_id],
          );
          await this.bump(c, t, "AVAILABLE");
          try {
            if (this.ops.smart?.pushLcdNotice && ["PILLAR", "PORT"].includes(t.type)) {
              await this.ops.smart.pushLcdNotice(c, {
                pillarId: t.type === "PILLAR" ? t.id : null,
                portId: t.type === "PORT" ? t.id : null,
                line1: "Tru da san sang",
                line2: "Moi ban quet the",
                tone: "INFO",
                durationMs: 8000,
              });
            }
          } catch {}
          await this.ops.audit(
            c,
            actor.id,
            "MAINTENANCE_RESTORED",
            id,
            { stationId: t.stationId },
            correlation,
          );
          return {
            status: 200,
            body: {
              jobId: id,
              state: "RESTORED",
              version: job.version + 1,
              restoredAt: iso(now),
            },
          };
        },
      );
    });
  },
  async operatorCancel(actor, id, key, body, correlation) {
    fields(body, ["expectedVersion", "reason"]);
    text(body.reason);
    return transaction(this.pool, async (c) => {
      const { booking: b } = await this.ops.lockBooking(c, id, actor, true);
      await this.grant(c, actor, b.station_id);
      return this.ops.receipt(
        c,
        actor,
        "OPERATOR_CANCEL",
        id,
        key,
        body,
        async () => {
          cas(body.expectedVersion, b.version);
          if (
            b.status !== "CONFIRMED" ||
            new Date(b.end_at).getTime() <= this.ops.now() ||
            (await one(
              c,
              "SELECT 1 FROM charging_session WHERE booking_id=? AND (started_at IS NOT NULL OR open_customer IS NOT NULL)",
              [id],
            ))
          )
            fail(409, "BOOKING_NOT_CANCELLABLE");
          await this.cancelBooking(c, b, text(body.reason));
          await this.ops.audit(
            c,
            actor.id,
            "OPERATOR_BOOKING_CANCELLED",
            id,
            { stationId: b.station_id, reason: text(body.reason) },
            correlation,
          );
          return {
            status: 200,
            body: {
              bookingId: id,
              status: "CANCELLED",
              cancellationReason: text(body.reason),
              version: b.version + 1,
            },
          };
        },
      );
    });
  },
  async drain() {
    const jobs = await rows(
      this.pool,
      "SELECT * FROM maintenance_job WHERE state='DRAINING' ORDER BY created_at,job_id LIMIT 50",
    );
    for (const j of jobs)
      await transaction(this.pool, async (c) => {
        await this.ops.station(c, j.station_id);
        const job = await one(
          c,
          "SELECT * FROM maintenance_job WHERE job_id=? FOR UPDATE",
          [j.job_id],
        );
        if (!job || job.state !== "DRAINING") return;
        const t = await this.target(c, j.target_type, j.target_id);
        if ((await this.impact(c, t, { kind: "MAINTENANCE" })).sessions.length)
          return;
        await rows(
          c,
          "UPDATE maintenance_job SET state=?,version=version+1 WHERE job_id=?",
          [j.mode === "MAINTENANCE" ? "ACTIVE" : "OUT_OF_SERVICE", j.job_id],
        );
      });
  },
};
