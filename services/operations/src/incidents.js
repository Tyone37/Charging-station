import { randomUUID } from "node:crypto";
import { rows, one, json, transaction } from "./db.js";
import {
  fail,
  identifier,
  timestamp,
  sqlTime,
  iso,
  stableHash,
  isOpen,
} from "./domain.js";
import { fields, text, cas, page } from "./management.js";
export const IncidentMethods = {
  async ensureIssue(
    c,
    s,
    code,
    kind = "MISSING_PROOF",
    fingerprint = code,
    blocksFinalization = true,
    blocksRelease = true,
  ) {
    const key = stableHash({ sessionId: s.session_id, code, fingerprint }),
      old = await one(c, "SELECT * FROM incident_issue WHERE issue_key=?", [
        key,
      ]);
    if (old) return old.incident_id;
    let incident = await one(
      c,
      "SELECT * FROM incident WHERE active_session_id=? FOR UPDATE",
      [s.session_id],
    );
    if (!incident) {
      const id = randomUUID();
      await rows(
        c,
        "INSERT INTO incident(incident_id,station_id,port_id,session_id,kind,status,reason,version,created_at) VALUES(?,?,?,?,?,'OPEN',?,1,?)",
        [
          id,
          s.station_id,
          s.port_id,
          s.session_id,
          code,
          code,
          sqlTime(this.ops.now()),
        ],
      );
      incident = { incident_id: id };
    }
    await rows(
      c,
      "INSERT INTO incident_issue(issue_id,incident_id,issue_key,code,issue_kind,status,blocks_finalization,blocks_release,created_at,facts) VALUES(?,?,?,?,?,'OPEN',?,?,?,?)",
      [
        randomUUID(),
        incident.incident_id,
        key,
        code,
        kind,
        blocksFinalization,
        blocksRelease,
        sqlTime(this.ops.now()),
        JSON.stringify(fingerprint),
      ],
    );
    await rows(c, "UPDATE incident SET version=version+1 WHERE incident_id=?", [
      incident.incident_id,
    ]);
    return incident.incident_id;
  },
  async lockIncident(c, actor, id, cap = "can_resolve_session") {
    const initial = await one(c, "SELECT * FROM incident WHERE incident_id=?", [
      id,
    ]);
    if (!initial) fail(404, "NOT_FOUND");
    const ctx = await this.ops.lockSession(c, initial.session_id);
    await this.grant(c, actor, initial.station_id, cap);
    const incident = await one(
      c,
      "SELECT * FROM incident WHERE incident_id=? FOR UPDATE",
      [id],
    );
    return { ...ctx, incident };
  },
  incidentView(i) {
    return {
      incidentId: i.incident_id,
      stationId: i.station_id,
      portId: i.port_id,
      sessionId: i.session_id,
      kind: i.kind,
      status: i.status,
      assigneeAccountId: i.assignee_account_id,
      version: i.version,
      createdAt: iso(i.created_at),
      ...(i.job_id ? {maintenanceJobId:i.job_id,targetType:i.target_type,targetId:i.target_id,
        reason:i.reason,restoredAt:iso(i.restored_at)} : {}),
    };
  },
  async deviceIncidents(actor,jobId=null) {
    return rows(this.pool,`SELECT CONCAT('iot-',j.job_id) incident_id,j.job_id,j.station_id,
      d.port_id,d.kind,j.target_type,j.target_id,j.reason,j.version,j.created_at,j.restored_at,
      CASE WHEN j.state='RESTORED' THEN 'RESOLVED' ELSE 'OPEN' END status
      FROM device_incident d JOIN maintenance_job j ON j.job_id=d.job_id
      JOIN station_grant g ON g.station_id=j.station_id
      WHERE g.account_id=? AND g.enabled=TRUE`+(jobId===null?"":" AND j.job_id=?"),
      jobId===null?[actor.id]:[actor.id,jobId]);
  },
  async incidents(actor, query) {
    if (actor.role !== "MANAGER") fail(403, "ACCESS_DENIED");
    if (query.stationId) await this.grant(this.pool, actor, query.stationId);
    let data = await rows(
      this.pool,
      "SELECT i.* FROM incident i JOIN station_grant g ON g.station_id=i.station_id WHERE g.account_id=? AND g.enabled=TRUE",
      [actor.id],
    );
    data.push(...await this.deviceIncidents(actor));
    data = data.filter(
      (i) =>
        (!query.stationId || i.station_id === query.stationId) &&
        (!query.status || i.status === query.status) &&
        (!query.kind || i.kind === query.kind),
    );
    const p = page(data, query, "incident_id","created_at",true);
    return { ...p, openCount:data.filter(i=>i.status!=="RESOLVED").length,
      items: p.items.map((i) => this.incidentView(i)) };
  },
  async incidentDetail(actor, id) {
    if(id.startsWith("iot-")){
      if(actor.role!=="MANAGER")fail(403,"ACCESS_DENIED");
      const [alarm]=await this.deviceIncidents(actor,id.slice(4));
      if(!alarm)fail(404,"NOT_FOUND");
      return this.incidentView(alarm);
    }
    const i = await one(
      this.pool,
      "SELECT * FROM incident WHERE incident_id=?",
      [id],
    );
    if (!i) fail(404, "NOT_FOUND");
    await this.grant(this.pool, actor, i.station_id);
    const issues = await rows(
        this.pool,
        "SELECT * FROM incident_issue WHERE incident_id=? ORDER BY created_at,issue_id",
        [id],
      ),
      ev = await rows(
        this.pool,
        "SELECT * FROM incident_evidence WHERE incident_id=? ORDER BY recorded_at,evidence_id",
        [id],
      ),
      rs = await rows(
        this.pool,
        "SELECT * FROM incident_resolution WHERE incident_id=? ORDER BY recorded_at,resolution_id",
        [id],
      ),
      s = await one(
        this.pool,
        "SELECT * FROM charging_session WHERE session_id=?",
        [i.session_id],
      ),
      commands = await rows(
        this.pool,
        "SELECT command_id,kind,status,outcome,created_at FROM device_command WHERE session_id=? ORDER BY command_id",
        [i.session_id],
      );
    const g = await this.grant(this.pool, actor, i.station_id);
    return {
      ...this.incidentView(i),
      canResolveSession: Boolean(g.can_resolve_session),
      reason: i.reason,
      issues: issues.map((x) => ({
        issueId: x.issue_id,
        code: x.code,
        issueKind: x.issue_kind,
        status: x.status,
        blocksFinalization: Boolean(x.blocks_finalization),
        blocksRelease: Boolean(x.blocks_release),
        resolutionId: x.resolution_id,
      })),
      evidence: ev.map((x) => ({
        evidenceId: x.evidence_id,
        kind: x.kind,
        reference: json(x.reference_body),
        observedAt: iso(x.observed_at),
        recordedAt: iso(x.recorded_at),
        validationStatus: x.validation_status,
        contentHash: x.content_hash,
      })),
      resolutions: rs.map((r) => ({
        resolutionId: r.resolution_id,
        kind: r.kind,
        evidenceIds: json(r.evidence_ids),
        resolvedIssueIds: json(r.resolved_issue_ids),
        occurredAt: iso(r.occurred_at),
        recordedAt: iso(r.recorded_at),
        actorId: r.actor_id,
        reason: r.reason,
      })),
      session: {
        ...this.ops.sessionView(s),
        canRequestStop: Boolean(
          isOpen(s.status) &&
            s.started_at &&
            !s.stopped_at &&
            !s.finalized_at &&
            !commands.some((d) => d.kind === "STOP"),
        ),
        unresolvedCommandIds: commands
          .filter((d) => d.status !== "RESOLVED")
          .map((d) => d.command_id),
      },
      commands: commands.map((d) => ({
        commandId: d.command_id,
        kind: d.kind,
        status: d.status,
        outcome: d.outcome,
        createdAt: iso(d.created_at),
      })),
    };
  },
  async assign(actor, id, key, body, correlation) {
    fields(body, ["expectedVersion", "assigneeAccountId", "reason"]);
    identifier(body.assigneeAccountId);
    text(body.reason);
    const initial = await one(
      this.pool,
      "SELECT * FROM incident WHERE incident_id=?",
      [id],
    );
    if (!initial) fail(404, "NOT_FOUND");
    await this.grant(
      this.pool,
      actor,
      initial.station_id,
      "can_resolve_session",
    );
    const prior = await this.prior(actor, "INCIDENT_ASSIGN", id, key, body);
    if (prior) return prior;
    const account = await this.eligibility(body.assigneeAccountId);
    if (account.role !== "MANAGER" || !account.active)
      fail(409, "ACCOUNT_NOT_MANAGER");
    return transaction(this.pool, async (c) => {
      const { incident: i } = await this.lockIncident(c, actor, id);
      await this.grant(
        c,
        { id: body.assigneeAccountId, role: "MANAGER" },
        i.station_id,
        "can_resolve_session",
      );
      return this.ops.receipt(
        c,
        actor,
        "INCIDENT_ASSIGN",
        id,
        key,
        body,
        async () => {
          cas(body.expectedVersion, i.version);
          if (i.status === "RESOLVED") fail(409, "STATE_CHANGED");
          await rows(
            c,
            "UPDATE incident SET assignee_account_id=?,status='IN_PROGRESS',version=version+1 WHERE incident_id=?",
            [body.assigneeAccountId, id],
          );
          await this.ops.audit(
            c,
            actor.id,
            "INCIDENT_ASSIGNED",
            id,
            { stationId: i.station_id },
            correlation,
          );
          return {
            status: 200,
            body: {
              incidentId: id,
              assigneeAccountId: body.assigneeAccountId,
              status: "IN_PROGRESS",
              version: i.version + 1,
            },
          };
        },
      );
    });
  },
  async validateEvidence(c, actor, s, kind, ref, observedAt) {
    if (kind === "HUMAN_INSPECTION") {
      fields(ref, [
        "inspectionId",
        "inspectorAccountId",
        "location",
        "powerOff",
        "connectorOccupied",
        "note",
      ]);
      identifier(ref.inspectionId);
      if (ref.inspectorAccountId !== actor.id) {
        const signed = await one(
          c,
          "SELECT * FROM incident_evidence WHERE session_id=? AND kind='HUMAN_INSPECTION' AND actor_id=? AND JSON_UNQUOTE(JSON_EXTRACT(reference_body,'$.inspectionId'))=? AND validation_status='VERIFIED' LIMIT 1",
          [s.session_id, ref.inspectorAccountId, ref.inspectionId],
        );
        if (
          !signed ||
          stableHash(json(signed.reference_body)) !== stableHash(ref) ||
          new Date(signed.observed_at).getTime() !== observedAt
        )
          fail(403, "ACCESS_DENIED");
      }
      text(ref.location);
      text(ref.note, 500);
      for (const k of ["powerOff", "connectorOccupied"])
        if (ref[k] !== undefined && typeof ref[k] !== "boolean")
          fail(400, "VALIDATION_ERROR");
      return { ...ref, occurredAt: iso(observedAt) };
    }
    if (kind === "DEVICE_PROOF_REF") {
      fields(ref, ["sourceId", "eventId", "commandId"]);
      identifier(ref.eventId);
      const e = await one(
        c,
        "SELECT * FROM device_event WHERE source_id=? AND event_id=?",
        [ref.sourceId, ref.eventId],
      );
      if (!e || e.response_status !== 200) fail(409, "EVIDENCE_REQUIRED");
      const fact = json(e.payload);
      if (
        fact.sessionId !== s.session_id ||
        fact.portId !== s.port_id ||
        fact.deviceId !== s.device_id ||
        ref.sourceId !== s.source_id ||
        (ref.commandId && fact.commandId !== ref.commandId) ||
        timestamp(fact.occurredAt) !== observedAt
      )
        fail(409, "EVIDENCE_CONFLICT");
      return fact;
    }
    if (kind === "METER_READING_REF") {
      fields(ref, ["sessionId", "sequence"]);
      if (
        ref.sessionId !== s.session_id ||
        !Number.isSafeInteger(ref.sequence) ||
        ref.sequence < 0
      )
        fail(400, "VALIDATION_ERROR");
      const r = await one(
        c,
        "SELECT * FROM meter_reading WHERE session_id=? AND sequence_no=?",
        [s.session_id, ref.sequence],
      );
      if (!r) fail(409, "EVIDENCE_REQUIRED");
      if (new Date(r.occurred_at).getTime() !== observedAt)
        fail(409, "EVIDENCE_CONFLICT");
      return {
        eventType: "METER",
        sessionId: s.session_id,
        sequence: Number(r.sequence_no),
        energyWh: String(r.energy_wh),
        final: Boolean(r.is_final),
        occurredAt: iso(r.occurred_at),
      };
    }
    fail(400, "VALIDATION_ERROR");
  },
  async recordEvidence(c, actor, i, s, kind, ref, observedAt, fact) {
    const id = randomUUID(),
      hash = stableHash({
        kind,
        reference: ref,
        observedAt: iso(observedAt),
        fact,
      });
    await rows(
      c,
      "INSERT INTO incident_evidence(evidence_id,incident_id,session_id,kind,reference_body,observed_at,recorded_at,actor_id,validation_status,content_hash,verified_fact) VALUES(?,?,?,?,?,?,?,?,'VERIFIED',?,?)",
      [
        id,
        i.incident_id,
        s.session_id,
        kind,
        JSON.stringify(ref),
        sqlTime(observedAt),
        sqlTime(this.ops.now()),
        actor.id,
        hash,
        JSON.stringify(fact),
      ],
    );
    return {
      evidenceId: id,
      incidentId: i.incident_id,
      kind,
      validationStatus: "VERIFIED",
      contentHash: hash,
    };
  },
  async evidence(actor, id, key, body, correlation) {
    fields(body, [
      "expectedVersion",
      "kind",
      "reference",
      "observedAt",
      "reason",
    ]);
    text(body.reason);
    const at = timestamp(body.observedAt);
    if (at > this.ops.now() + 300000) fail(400, "VALIDATION_ERROR");
    return transaction(this.pool, async (c) => {
      const { incident: i, session: s } = await this.lockIncident(c, actor, id);
      return this.ops.receipt(
        c,
        actor,
        "INCIDENT_EVIDENCE",
        id,
        key,
        body,
        async () => {
          cas(body.expectedVersion, i.version);
          if (i.status === "RESOLVED") fail(409, "STATE_CHANGED");
          const fact = await this.validateEvidence(
              c,
              actor,
              s,
              body.kind,
              body.reference,
              at,
            ),
            result = await this.recordEvidence(
              c,
              actor,
              i,
              s,
              body.kind,
              body.reference,
              at,
              fact,
            );
          await rows(
            c,
            "UPDATE incident SET version=version+1 WHERE incident_id=?",
            [id],
          );
          await this.ops.audit(
            c,
            actor.id,
            "INCIDENT_EVIDENCE_ADDED",
            id,
            { stationId: i.station_id },
            correlation,
          );
          return {
            status: 201,
            body: { ...result, incidentVersion: i.version + 1 },
          };
        },
      );
    });
  },
  async operatorStop(actor, id, key, body, correlation) {
    fields(body, ["expectedVersion", "reason"]);
    text(body.reason);
    return transaction(this.pool, async (c) => {
      const { session: s } = await this.ops.lockSession(c, id);
      await this.grant(c, actor, s.station_id, "can_resolve_session");
      return this.ops.receipt(
        c,
        actor,
        "OPERATOR_STOP",
        id,
        key,
        body,
        async () => {
          cas(body.expectedVersion, s.version);
          if (!isOpen(s.status) || s.stopped_at || s.finalized_at)
            return { status: 200, body: this.ops.sessionView(s) };
          if (!s.started_at) fail(409, "START_PENDING");
          const commandId = await this.ops.queueCommand(
            c,
            s,
            "STOP",
            "OPERATOR_REQUEST",
          );
          await this.ops.audit(
            c,
            actor.id,
            "OPERATOR_STOP_ACCEPTED",
            id,
            { stationId: s.station_id, reason: text(body.reason) },
            correlation,
          );
          return {
            status: 202,
            body: {
              sessionId: id,
              sessionVersion: (
                await one(
                  c,
                  "SELECT version FROM charging_session WHERE session_id=?",
                  [id],
                )
              ).version,
              commandId,
              status: "STOP_PENDING",
            },
          };
        },
      );
    });
  },
  async sourceRefresh(actor, id, key, body, correlation) {
    fields(body, ["expectedVersion", "commandId", "reason"]);
    text(body.reason);
    identifier(body.commandId);
    if (typeof key !== "string" || !/^[\x21-\x7e]{1,128}$/.test(key))
      fail(400, "VALIDATION_ERROR");
    const pre = await transaction(this.pool, async (c) => {
      const ctx = await this.lockIncident(c, actor, id);
      const prior = await one(
        c,
        "SELECT * FROM request_receipt WHERE actor=? AND operation='SOURCE_REFRESH' AND resource_id=? AND idempotency_key=?",
        [actor.id, id, key],
      );
      if (prior) {
        if (prior.payload_hash !== stableHash(body)) fail(409, "KEY_REUSED");
        return {
          replay: { status: prior.response_status, body: json(prior.response) },
        };
      }
      cas(body.expectedVersion, ctx.incident.version);
      const command = await one(
        c,
        "SELECT * FROM device_command WHERE command_id=? AND session_id=?",
        [body.commandId, ctx.session.session_id],
      );
      if (!command) fail(404, "NOT_FOUND");
      return { ctx, command };
    });
    if (pre.replay) return pre.replay;
    let proof;
    try {
      proof = await this.workers.chargerRequest(
        pre.command.source_id,
        body.commandId,
        "GET",
      );
    } catch {
      fail(503, "DEPENDENCY_UNAVAILABLE");
    }
    if (
      proof &&
      (proof.commandId !== body.commandId ||
        stableHash(proof.command) !== stableHash(json(pre.command.payload)))
    )
      fail(409, "EVIDENCE_CONFLICT");
    return transaction(this.pool, async (c) => {
      const { incident: i, session: s } = await this.lockIncident(c, actor, id);
      return this.ops.receipt(
        c,
        actor,
        "SOURCE_REFRESH",
        id,
        key,
        body,
        async () => {
          cas(body.expectedVersion, i.version);
          if (s.version !== pre.ctx.session.version) fail(409, "STATE_CHANGED");
          const ids = [],
            priority = {
              START_RESULT: 0,
              METER: 1,
              SESSION_SIGNAL: 2,
              STOP_RESULT: 3,
              HANDOVER: 4,
            };
          const events = [...(proof?.events || [])].sort(
            (a, b) =>
              (priority[a.eventType] ?? 5) - (priority[b.eventType] ?? 5) ||
              Date.parse(a.occurredAt) - Date.parse(b.occurredAt),
          );
          for (const e of events) {
            if (
              e.sessionId !== s.session_id ||
              e.portId !== s.port_id ||
              e.deviceId !== s.device_id
            )
              fail(409, "EVIDENCE_CONFLICT");
            const result = await this.events.apply(c, s.source_id, e);
            if (result.status === 200) {
              const ev = await one(
                c,
                "SELECT * FROM device_event WHERE source_id=? AND event_id=? AND response_status=200",
                [s.source_id, e.eventId],
              );
              if (ev) {
                const ref = {
                  sourceId: s.source_id,
                  eventId: e.eventId,
                  ...(e.commandId ? { commandId: e.commandId } : {}),
                };
                const fact = {
                  ...json(ev.payload),
                  sourceRefresh: {
                    commandId: body.commandId,
                    verifiedAt: iso(this.ops.now()),
                  },
                };
                ids.push(
                  (
                    await this.recordEvidence(
                      c,
                      actor,
                      i,
                      s,
                      "DEVICE_PROOF_REF",
                      ref,
                      timestamp(e.occurredAt),
                      fact,
                    )
                  ).evidenceId,
                );
              }
            }
          }
          if (ids.length)
            await rows(
              c,
              "UPDATE incident SET version=version+1 WHERE incident_id=?",
              [id],
            );
          const current = await one(
              c,
              "SELECT version FROM incident WHERE incident_id=?",
              [id],
            ),
            session = await one(
              c,
              "SELECT version FROM charging_session WHERE session_id=?",
              [s.session_id],
            );
          await this.ops.audit(
            c,
            actor.id,
            "INCIDENT_SOURCE_REFRESHED",
            id,
            { stationId: i.station_id, found: !!proof },
            correlation,
          );
          return {
            status: 200,
            body: {
              found: !!proof,
              evidenceIds: ids,
              incidentVersion: current.version,
              sessionVersion: session.version,
            },
          };
        },
      );
    });
  },
  async resolve(actor, id, key, body, correlation) {
    fields(body, [
      "expectedIncidentVersion",
      "expectedSessionVersion",
      "kind",
      "evidenceIds",
      "resolvedIssueIds",
      "occurredAt",
      "reason",
    ]);
    text(body.reason);
    const at = timestamp(body.occurredAt);
    if (
      at > this.ops.now() + 300000 ||
      !Array.isArray(body.evidenceIds) ||
      !body.evidenceIds.length ||
      new Set(body.evidenceIds).size !== body.evidenceIds.length ||
      !Array.isArray(body.resolvedIssueIds) ||
      !body.resolvedIssueIds.length ||
      new Set(body.resolvedIssueIds).size !== body.resolvedIssueIds.length
    )
      fail(400, "VALIDATION_ERROR");
    if (
      ![
        "VERIFY_START_FAILED",
        "VERIFY_STOP",
        "VERIFY_FINAL_METER",
        "VERIFY_HANDOVER",
        "RESOLVE_ISSUE",
      ].includes(body.kind)
    )
      fail(400, "VALIDATION_ERROR");
    return transaction(this.pool, async (c) => {
      const {
        incident: i,
        session: s,
        booking: b,
      } = await this.lockIncident(c, actor, id);
      return this.ops.receipt(
        c,
        actor,
        "INCIDENT_RESOLVE",
        id,
        key,
        body,
        async () => {
          cas(body.expectedIncidentVersion, i.version);
          cas(body.expectedSessionVersion, s.version);
          if (at < new Date(s.accepted_at).getTime())
            fail(409, "EVIDENCE_CONFLICT");
          const evidence = await rows(
            c,
            "SELECT * FROM incident_evidence WHERE incident_id=? AND session_id=?",
            [id, s.session_id],
          );
          const selected = body.evidenceIds.map((eid) =>
            evidence.find((e) => e.evidence_id === eid),
          );
          if (selected.some((e) => !e || e.validation_status !== "VERIFIED"))
            fail(409, "EVIDENCE_REQUIRED");
          const facts = selected.map((e) => json(e.verified_fact));
          const issues = await rows(
              c,
              "SELECT * FROM incident_issue WHERE incident_id=? AND status='OPEN' ORDER BY issue_id FOR UPDATE",
              [id],
            ),
            resolved = body.resolvedIssueIds.map((iid) =>
              issues.find((x) => x.issue_id === iid),
            );
          if (resolved.some((x) => !x)) fail(409, "STATE_CHANGED");
          if (i.status === "RESOLVED") fail(409, "STATE_CHANGED");
          const actual = (event) =>
              facts.find(
                (f) => f.eventType === event && timestamp(f.occurredAt) === at,
              ),
            inspection = facts.find(
              (f) =>
                typeof f.inspectorAccountId === "string" &&
                timestamp(f.occurredAt) === at,
            );
          if (body.kind === "VERIFY_HANDOVER") {
            if (!s.stopped_at && s.status !== "START_FAILED")
              fail(409, "EVIDENCE_REQUIRED");
            if (s.stopped_at && at < new Date(s.stopped_at).getTime())
              fail(409, "EVIDENCE_CONFLICT");
            if (
              !actual("HANDOVER") &&
              !(inspection && inspection.connectorOccupied === false)
            )
              fail(409, "EVIDENCE_REQUIRED");
            if (
              resolved.some(
                (x) =>
                  x.issue_kind === "CONFLICT" ||
                  ![
                    "HANDOVER_MISSING",
                    "MAINTENANCE_BLOCKER",
                    "START_FAILURE_WITHOUT_RELEASE_PROOF",
                  ].includes(x.code),
              )
            )
              fail(409, "EVIDENCE_CONFLICT");
            await rows(
              c,
              "UPDATE charging_session SET handover_at=? WHERE session_id=?",
              [sqlTime(at), s.session_id],
            );
            s.handover_at = new Date(at);
          } else if (body.kind === "VERIFY_STOP") {
            if (
              !s.started_at ||
              at < new Date(s.started_at).getTime() ||
              at > new Date(s.end_at).getTime()
            )
              fail(409, "EVIDENCE_CONFLICT");
            const proof = actual("STOP_RESULT");
            if (
              !(proof?.outcome === "SUCCEEDED") &&
              !(inspection && inspection.powerOff === true)
            )
              fail(409, "EVIDENCE_REQUIRED");
            if (
              resolved.some(
                (x) =>
                  x.issue_kind === "CONFLICT" ||
                  ![
                    "AWAITING_STOP_PROOF",
                    "STOP_FAILED",
                    "DEVICE_FAULT",
                    "MISSING_STOP",
                  ].includes(x.code),
              )
            )
              fail(409, "EVIDENCE_CONFLICT");
            if (s.finalized_at && iso(s.stopped_at) !== iso(at))
              fail(409, "EVIDENCE_CONFLICT");
            if (s.stopped_at && iso(s.stopped_at) !== iso(at))
              fail(409, "EVIDENCE_CONFLICT");
            await rows(
              c,
              "UPDATE charging_session SET stopped_at=COALESCE(stopped_at,?),status=CASE WHEN finalized_at IS NULL THEN 'VERIFY_PENDING' ELSE status END WHERE session_id=?",
              [sqlTime(at), s.session_id],
            );
            s.stopped_at = s.stopped_at || new Date(at);
            await rows(
              c,
              "UPDATE device_command SET status='RESOLVED' WHERE session_id=? AND kind='STOP'",
              [s.session_id],
            );
          } else if (body.kind === "VERIFY_FINAL_METER") {
            const f = facts.find(
              (f) =>
                ["METER", "STOP_RESULT"].includes(f.eventType) &&
                f.final === true &&
                f.energyWh !== undefined &&
                timestamp(f.occurredAt) === at,
            );
            if (!f) fail(409, "EVIDENCE_REQUIRED");
            if (
              resolved.some(
                (x) =>
                  x.issue_kind === "CONFLICT" ||
                  !["AWAITING_FINAL_METER", "MISSING_FINAL_METER"].includes(
                    x.code,
                  ),
              )
            )
              fail(409, "EVIDENCE_CONFLICT");
            if (
              s.finalized_at &&
              (String(s.final_energy_wh) !== f.energyWh ||
                iso(s.final_meter_at) !== iso(at))
            )
              fail(409, "EVIDENCE_CONFLICT");
            const rejected = await this.events.finalReading(c, s, f);
            if (rejected) fail(409, "EVIDENCE_CONFLICT");
          } else if (body.kind === "VERIFY_START_FAILED") {
            const f = facts.find(
              (f) =>
                f.eventType === "START_RESULT" && timestamp(f.occurredAt) <= at,
            );
            if (
              s.started_at ||
              s.finalized_at ||
              !f ||
              f.outcome !== "FAILED" ||
              f.didEnergize !== false ||
              !(
                f.connectorOccupied === false ||
                (inspection && inspection.connectorOccupied === false)
              )
            )
              fail(409, "EVIDENCE_REQUIRED");
            if (
              resolved.some(
                (x) =>
                  x.issue_kind === "CONFLICT" ||
                  ![
                    "AWAITING_START_PROOF",
                    "START_FAILURE_WITHOUT_RELEASE_PROOF",
                  ].includes(x.code),
              )
            )
              fail(409, "EVIDENCE_CONFLICT");
            await rows(
              c,
              "UPDATE charging_session SET status='START_FAILED',pending_reason=NULL,handover_at=? WHERE session_id=?",
              [sqlTime(at), s.session_id],
            );
            s.status = "START_FAILED";
            s.handover_at = new Date(at);
            await rows(
              c,
              "UPDATE device_command SET status='RESOLVED' WHERE session_id=? AND kind='START'",
              [s.session_id],
            );
            await rows(
              c,
              "UPDATE outbox o JOIN device_command d ON d.command_id=o.aggregate_id SET o.status='DELIVERED',o.lease_token=NULL,o.lease_until=NULL WHERE o.kind='COMMAND' AND d.session_id=? AND d.kind='START'",
              [s.session_id],
            );
          } else {
            // Conflicting historical facts cannot be overridden by a human assertion.
            for (const x of resolved) {
              if (x.issue_kind === "CONFLICT") {
                if (!this.conflictProven(x, facts, s))
                  fail(409, "EVIDENCE_CONFLICT");
                continue;
              }
              const ok =
                x.code === "AWAITING_START_PROOF"
                  ? !!s.started_at || s.status === "START_FAILED"
                  : x.code === "AWAITING_STOP_PROOF" || x.code === "STOP_FAILED"
                    ? !!s.stopped_at
                    : x.code === "AWAITING_FINAL_METER"
                      ? s.final_energy_wh != null
                      : x.code === "HANDOVER_MISSING"
                        ? !!s.handover_at
                        : x.code === "MAINTENANCE_BLOCKER"
                          ? (!!s.finalized_at || s.status === "START_FAILED") &&
                            !!s.handover_at
                          : false;
              if (!ok) fail(409, "EVIDENCE_REQUIRED");
            }
          }
          const rid = randomUUID();
          await rows(
            c,
            "INSERT INTO incident_resolution(resolution_id,incident_id,kind,evidence_ids,resolved_issue_ids,occurred_at,recorded_at,actor_id,reason) VALUES(?,?,?,?,?,?,?,?,?)",
            [
              rid,
              id,
              body.kind,
              JSON.stringify(body.evidenceIds),
              JSON.stringify(body.resolvedIssueIds),
              sqlTime(at),
              sqlTime(this.ops.now()),
              actor.id,
              text(body.reason),
            ],
          );
          for (const issue of resolved)
            await rows(
              c,
              "UPDATE incident_issue SET status='RESOLVED',resolution_id=? WHERE issue_id=?",
              [rid, issue.issue_id],
            );
          const remaining = issues.filter(
              (x) => !body.resolvedIssueIds.includes(x.issue_id),
            ),
            conflict = remaining.some((x) => x.issue_kind === "CONFLICT");
          await rows(
            c,
            "UPDATE charging_session SET needs_review=?,pending_reason=?,version=version+1 WHERE session_id=?",
            [conflict, remaining[0]?.code || null, s.session_id],
          );
          s.needs_review = conflict;
          s.version++;
          if (!remaining.some((x) => x.blocks_finalization))
            await this.events.finalize(c, s, b);
          if (!remaining.some((x) => x.blocks_release))
            await this.events.release(c, s, b);
          await rows(
            c,
            "UPDATE incident SET status=?,version=version+1 WHERE incident_id=?",
            [remaining.length ? "IN_PROGRESS" : "RESOLVED", id],
          );
          await this.ops.audit(
            c,
            actor.id,
            "INCIDENT_RESOLVED",
            id,
            { stationId: i.station_id, resolutionId: rid },
            correlation,
          );
          return {
            status: 200,
            body: {
              resolutionId: rid,
              incidentId: id,
              incidentStatus: remaining.length ? "IN_PROGRESS" : "RESOLVED",
              incidentVersion: i.version + 1,
              session: await this.resolutionSession(c, s.session_id),
              remainingIssueIds: remaining.map((x) => x.issue_id),
            },
          };
        },
      );
    });
  },
  conflictProven(issue, facts, s) {
    const details = json(issue.facts) || {};
    if (
      ![
        "EVENT_CONFLICT",
        "COMMAND_PROOF_CONFLICT",
        "METER_SEQUENCE_CONFLICT",
      ].includes(issue.code)
    )
      return false;
    const fact = facts.find(
      (f) =>
        f.sourceRefresh &&
        (issue.code === "EVENT_CONFLICT"
          ? f.eventId === details.eventId
          : issue.code === "COMMAND_PROOF_CONFLICT"
            ? f.commandId ===
              (details.original?.commandId ||
                details.commandId ||
                details.event?.commandId)
            : f.eventType === "METER" && f.sequence === details.sequence),
    );
    if (!fact) return false;
    if (fact.eventType === "START_RESULT")
      return fact.outcome === "FAILED"
        ? s.status === "START_FAILED" && fact.didEnergize === false
        : iso(s.started_at) === iso(fact.occurredAt);
    if (fact.eventType === "STOP_RESULT")
      return (
        fact.outcome === "SUCCEEDED" &&
        iso(s.stopped_at) === iso(fact.occurredAt) &&
        (!fact.final || String(s.final_energy_wh) === fact.energyWh)
      );
    return (
      fact.eventType === "METER" &&
      (!fact.final || String(s.final_energy_wh) === fact.energyWh)
    );
  },
  async resolutionSession(c, id) {
    const s = await one(
      c,
      "SELECT * FROM charging_session WHERE session_id=?",
      [id],
    );
    return {
      sessionId: id,
      version: s.version,
      status: s.status,
      needsReview: Boolean(s.needs_review),
      finalizedAt: iso(s.finalized_at),
      handoverAt: iso(s.handover_at),
    };
  },
  async sweep() {
    const after = this.sweepCursor || "";
    const candidates = await rows(
      this.pool,
      "SELECT session_id FROM charging_session s WHERE session_id>? AND (status='VERIFY_PENDING' OR needs_review=TRUE OR (finalized_at IS NOT NULL AND EXISTS(SELECT 1 FROM port_hold h WHERE h.session_id=s.session_id))) ORDER BY session_id LIMIT 100",
      [after],
    );
    this.sweepCursor =
      candidates.length === 100 ? candidates.at(-1).session_id : "";
    for (const candidate of candidates)
      await transaction(this.pool, async (c) => {
        const { session: s } = await this.ops.lockSession(
          c,
          candidate.session_id,
        );
        if (s.needs_review) {
          const existing = await one(
            c,
            "SELECT 1 FROM incident_issue x JOIN incident i ON i.incident_id=x.incident_id WHERE i.session_id=? AND x.status='OPEN' AND x.issue_kind='CONFLICT' LIMIT 1",
            [s.session_id],
          );
          if (!existing)
            await this.ensureIssue(
              c,
              s,
              s.pending_reason || "LEGACY_CONFLICT",
              "CONFLICT",
              `legacy:${s.pending_reason || "review"}`,
              true,
              true,
            );
        } else if (s.status === "VERIFY_PENDING" && s.pending_reason)
          await this.ensureIssue(
            c,
            s,
            s.pending_reason,
            "MISSING_PROOF",
            s.pending_reason,
            s.pending_reason !== "HANDOVER_MISSING",
            true,
          );
        if (
          s.finalized_at &&
          !s.handover_at &&
          (await one(c, "SELECT 1 FROM port_hold WHERE session_id=?", [
            s.session_id,
          ]))
        )
          await this.ensureIssue(
            c,
            s,
            "HANDOVER_MISSING",
            "MISSING_PROOF",
            "handover",
            false,
            true,
          );
      }).catch((error) => {
        if (error.code !== "NOT_FOUND") throw error;
      });
  },
};
