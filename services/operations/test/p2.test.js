import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPool, migrate, rows, one, transaction } from "../src/db.js";
import { createApp } from "../src/app.js";
import { Workers } from "../src/workers.js";
import { iso, sqlTime } from "../src/domain.js";
import { windows, page } from "../src/management.js";
import {
  fetchBindings,
  signBindings,
} from "../../../simulators/src/bindings.js";

test("opening windows reject overlaps, missing periods and unsafe fields", () => {
  assert.throws(() => windows([]));
  assert.throws(() =>
    windows([
      { dayOfWeek: 1, startMinute: 0, endMinute: 60 },
      { dayOfWeek: 1, startMinute: 59, endMinute: 80 },
    ]),
  );
  assert.throws(() =>
    windows([{ dayOfWeek: 1, startMinute: 0, endMinute: 60, extra: true }]),
  );
  assert.equal(
    windows([
      { dayOfWeek: 1, startMinute: 60, endMinute: 120 },
      { dayOfWeek: 1, startMinute: 0, endMinute: 60 },
    ]).length,
    2,
  );
});
test("keyset pages remain stable when an earlier row is inserted", () => {
  const data = [
      { id: "a", created_at: "2026-01-01" },
      { id: "b", created_at: "2026-01-02" },
      { id: "c", created_at: "2026-01-03" },
    ],
    first = page(data, { limit: 1 });
  const second = page([{ id: "0", created_at: "2025-01-01" }, ...data], {
    limit: 1,
    cursor: first.nextCursor,
  });
  assert.equal(second.items[0].id, "b");
  assert.throws(() => page(data, { limit: 51 }));
  assert.throws(() => page(data, { cursor: "oops" }));
});
test(
  "P2 real MySQL catalog, authorization, atomic maintenance and evidence lifecycle",
  { skip: process.env.OPS_TEST_DB !== "1" },
  async (t) => {
    const pool = createPool();
    await migrate(pool);
    await migrate(pool);
    const prefix = `p2-${randomUUID().slice(0, 8)}`,
      manager = {
        id: `${prefix}-manager`,
        role: "MANAGER",
        stationCreate: true,
      },
      admin = { id: `${prefix}-admin`, role: "ADMIN", auditRead: true },
      customer = { id: `${prefix}-customer`, role: "CUSTOMER" };
    let clock = Math.ceil(Date.now() / 1800000) * 1800000 - 60000;
    const env = {
        INTERNAL_KEY: "i".repeat(32),
        CHARGER_A_KEY: "a".repeat(32),
        CHARGER_B_KEY: "b".repeat(32),
      },
      fetchImpl = async () =>
        new Response(
          JSON.stringify({
            accountId: manager.id,
            role: "MANAGER",
            active: true,
            version: 1,
          }),
        );
    const {
      app,
      ops,
      events,
      management: m,
    } = createApp(pool, { env, now: () => clock, fetchImpl });
    // Keep metadata sweeps inside this fixture while the legacy suite and native
    // end-to-end processes exercise the same isolated MySQL server concurrently.
    m.pool = {
      getConnection: () => pool.getConnection(),
      execute: (sql, args = []) => {
        if (
          sql.startsWith(
            "SELECT session_id FROM charging_session s WHERE session_id>?",
          )
        ) {
          sql = sql.replace(
            "WHERE session_id>?",
            "WHERE session_id>? AND station_id=?",
          );
          args = [args[0], stationId, ...args.slice(1)];
        }
        return pool.execute(sql, args);
      },
    };
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const ws = Array.from({ length: 7 }, (_, dayOfWeek) => ({
        dayOfWeek,
        startMinute: 0,
        endMinute: 1440,
      })),
      reason = "Kiểm tra bảo trì có thông báo khách hàng";
    let stationId, pillarId, portId;
    const event = (s, type, extra = {}) => ({
      eventId: randomUUID(),
      deviceId: `${prefix}-device`,
      portId,
      sessionId: s,
      eventType: type,
      occurredAt: iso(clock),
      ...extra,
    });
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
      if (stationId) {
        const sessions = await rows(
          pool,
          "SELECT session_id FROM charging_session WHERE station_id=?",
          [stationId],
        );
        for (const s of sessions) {
          const commands = await rows(
            pool,
            "SELECT command_id FROM device_command WHERE session_id=?",
            [s.session_id],
          );
          for (const c of commands)
            await rows(pool, "DELETE FROM outbox WHERE aggregate_id=?", [
              c.command_id,
            ]);
          await rows(pool, "DELETE FROM outbox WHERE aggregate_id=?", [
            s.session_id,
          ]);
          for (const table of ["port_hold", "meter_reading", "device_command"])
            await rows(pool, `DELETE FROM ${table} WHERE session_id=?`, [
              s.session_id,
            ]);
        }
        await rows(
          pool,
          "DELETE FROM booking_slot WHERE booking_id IN (SELECT booking_id FROM booking WHERE station_id=?)",
          [stationId],
        );
        await rows(pool, "DELETE FROM charging_session WHERE station_id=?", [
          stationId,
        ]);
        for (const table of [
          "incident_evidence",
          "incident_resolution",
          "incident_issue",
        ])
          await rows(
            pool,
            `DELETE FROM ${table} WHERE incident_id IN (SELECT incident_id FROM incident WHERE station_id=?)`,
            [stationId],
          );
        for (const table of [
          "incident",
          "maintenance_job",
          "change_preview",
          "booking",
          "tariff",
          "opening_window",
          "station_grant",
          "port",
          "pillar",
          "station",
        ])
          await rows(pool, `DELETE FROM ${table} WHERE station_id=?`, [
            stationId,
          ]);
      }
      await rows(pool, "DELETE FROM request_receipt WHERE actor LIKE ?", [
        `${prefix}%`,
      ]);
      await rows(pool, "DELETE FROM request_guard WHERE actor LIKE ?", [
        `${prefix}%`,
      ]);
      await rows(pool, "DELETE FROM customer_guard WHERE customer_id LIKE ?", [
        `${prefix}%`,
      ]);
      await pool.end();
    });
    await t.test(
      "station creation requires the explicit global flag and creates only a base creator grant",
      async () => {
        const body = {
          code: prefix,
          name: "P2 test",
          address: "Test",
          latitude: 10,
          longitude: 106,
          openingWindows: ws,
          initialTariff: { priceVndPerKwh: "3500" },
          reason,
        };
        await assert.rejects(
          m.createStation({ ...manager, stationCreate: false }, "create", body),
          { code: "ACCESS_DENIED" },
        );
        await assert.rejects(m.createStation(admin, "create", body), {
          code: "ACCESS_DENIED",
        });
        const result = await m.createStation(manager, "create", body);
        stationId = result.body.stationId;
        assert.equal(result.status, 201);
        assert.equal(result.body.creatorGrant.canResolveSession, false);
        assert.deepEqual(
          await m.createStation(manager, "create", body),
          result,
        );
        await assert.rejects(
          m.check(manager, { stationId, action: "VERIFY_PAYMENT" }),
          { code: "ACCESS_DENIED" },
        );
      },
    );
    await t.test(
      "disabled grants and role changes deny every owner authorization path; receipt precedes CAS",
      async () => {
        const g = {
          expectedVersion: 1,
          enabled: true,
          canResolveSession: true,
          canVerifyPayment: true,
          reason,
        };
        const granted = await m.setGrant(
          admin,
          stationId,
          manager.id,
          "grant-1",
          g,
        );
        assert.deepEqual(
          await m.setGrant(admin, stationId, manager.id, "grant-1", g),
          granted,
        );
        assert.equal(
          (await m.check(manager, { stationId, action: "VERIFY_PAYMENT" }))
            .allowed,
          true,
        );
        await assert.rejects(
          m.check(admin, { stationId, action: "READ_BILLING" }),
          { code: "ACCESS_DENIED" },
        );
        await m.setGrant(admin, stationId, manager.id, "grant-disable", {
          ...g,
          expectedVersion: 2,
          enabled: false,
        });
        await assert.rejects(
          m.check(manager, { stationId, action: "READ_BILLING" }),
          { code: "NOT_FOUND" },
        );
        assert.deepEqual(
          (await m.authorizedStations(manager, { action: "READ_BILLING" }))
            .stationIds,
          [],
        );
        await m.setGrant(admin, stationId, manager.id, "grant-enable", {
          ...g,
          expectedVersion: 3,
        });
      },
    );
    await t.test(
      "declared new port appears in authenticated source binding and can become bookable after heartbeat",
      async () => {
        pillarId = (
          await m.createChild(manager, "PILLAR", stationId, "pillar", {
            code: `${prefix}-pillar`,
            label: "Trụ thử nghiệm",
            reason,
          })
        ).body.pillarId;
        portId = (
          await m.createChild(manager, "PORT", pillarId, "port", {
            code: `${prefix}-port`,
            label: "Cổng thử nghiệm",
            connectorType: "Type2",
            ratedPowerW: "7200",
            sourceId: "charger-a",
            deviceId: `${prefix}-device`,
            reason,
          })
        ).body.portId;
        const binding = await fetchBindings({
          source: "charger-a",
          key: env.CHARGER_A_KEY,
          url: base,
          now: () => clock,
        });
        assert.ok(
          binding.bindings.some(
            (b) => b.portId === portId && b.pillarId === pillarId,
          ),
        );
        assert.ok(!binding.bindings.some((b) => b.deviceId === "device-b-1"));
        const bad = await fetch(
          `${base}/internal/v1/device-bindings?sourceId=charger-b`,
          {
            headers: signBindings(
              "charger-a",
              env.CHARGER_A_KEY,
              iso(clock),
              "/internal/v1/device-bindings?sourceId=charger-b",
            ),
          },
        );
        assert.equal(bad.status, 403);
        await assert.rejects(
          m.activate(manager, "PORT", portId, "offline", {
            expectedVersion: 1,
            reason,
          }),
          { code: "PORT_OFFLINE" },
        );
        await events.process("charger-a", event(undefined, "HEARTBEAT"));
        await m.activate(manager, "PORT", portId, "port-on", {
          expectedVersion: 1,
          reason,
        });
        await m.activate(manager, "PILLAR", pillarId, "pillar-on", {
          expectedVersion: 1,
          reason,
        });
        await m.activate(manager, "STATION", stationId, "station-on", {
          expectedVersion: 1,
          reason,
        });
        assert.equal((await ops.stationDetail(stationId)).configVersion, 2);
      },
    );
    let bookingId, preview, commit;
    await t.test(
      "preview includes all future bookings; commit requires the complete cancellable set and preserves atomic replay",
      async () => {
        bookingId = (
          await ops.createBooking(customer, "book", {
            portId,
            startAt: iso(clock + 60000),
            endAt: iso(clock + 3660000),
          })
        ).body.bookingId;
        const far = `${prefix}-far`;
        await rows(
          pool,
          "INSERT INTO booking(booking_id,booking_code,customer_id,port_id,station_id,station_label,port_label,start_at,end_at,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,'CONFIRMED',?)",
          [
            far,
            far,
            `${prefix}-far-customer`,
            portId,
            stationId,
            "Test",
            "Test",
            sqlTime(clock + 30 * 86400000),
            sqlTime(clock + 30 * 86400000 + 3600000),
            sqlTime(clock),
          ],
        );
        preview = (
          await m.preview(manager, "preview", {
            target: { type: "PORT", id: portId },
            expectedVersion: 2,
            change: { kind: "MAINTENANCE" },
            reason,
          })
        ).body;
        assert.equal(preview.bookings.length, 2);
        const body = {
          previewId: preview.previewId,
          impactHash: preview.impactHash,
          changeHash: preview.changeHash,
          expectedVersion: 2,
          cancelBookingIds: [bookingId],
          reason,
        };
        await assert.rejects(m.commit(manager, "commit", body), {
          code: "PREVIEW_STALE",
        });
        assert.equal(
          (
            await one(pool, "SELECT status FROM booking WHERE booking_id=?", [
              bookingId,
            ])
          ).status,
          "CONFIRMED",
        );
        body.cancelBookingIds = preview.bookings.map((b) => b.bookingId);
        commit = await m.commit(manager, "commit", body);
        assert.equal(commit.body.cancelledBookingIds.length, 2);
        assert.equal(commit.body.maintenanceJob.state, "ACTIVE");
        assert.deepEqual(await m.commit(manager, "commit", body), commit);
        const newbook = {
          portId,
          startAt: iso(clock + 60000),
          endAt: iso(clock + 3660000),
        };
        await assert.rejects(
          ops.createBooking(
            { ...customer, id: `${prefix}-blocked` },
            "blocked",
            newbook,
          ),
          { code: "PORT_UNAVAILABLE" },
        );
        await assert.rejects(
          m.activate(manager, "PORT", portId, "bypass", {
            expectedVersion: 3,
            reason,
          }),
          { code: "MAINTENANCE_ACTIVE" },
        );
        await m.restore(manager, commit.body.maintenanceJob.jobId, "restore", {
          expectedVersion: 1,
          reason,
        });
      },
    );
    await t.test(
      "new booking after preview makes commit stale without cancelling either booking",
      async () => {
        const p = (
          await m.preview(manager, "race-preview", {
            target: { type: "PORT", id: portId },
            expectedVersion: 4,
            change: { kind: "MAINTENANCE" },
            reason,
          })
        ).body;
        await ops.createBooking(customer, "race-book", {
          portId,
          startAt: iso(clock + 60000),
          endAt: iso(clock + 3660000),
        });
        await assert.rejects(
          m.commit(manager, "race-commit", {
            previewId: p.previewId,
            impactHash: p.impactHash,
            changeHash: p.changeHash,
            expectedVersion: 4,
            cancelBookingIds: [],
            reason,
          }),
          { code: "PREVIEW_STALE" },
        );
        assert.equal(
          (
            await one(pool, "SELECT service_status FROM port WHERE port_id=?", [
              portId,
            ])
          ).service_status,
          "AVAILABLE",
        );
      },
    );
    let sessionId, startCommand, incidentId;
    await t.test(
      "START races are stale and DRAINING preserves uncertain command, session and hold",
      async () => {
        const booking = await one(
          pool,
          "SELECT * FROM booking WHERE customer_id=? AND status='CONFIRMED'",
          [customer.id],
        );
        clock += 60000;
        await events.process("charger-a", event(undefined, "HEARTBEAT"));
        const pre = (
          await m.preview(manager, "start-race-preview", {
            target: { type: "PORT", id: portId },
            expectedVersion: 4,
            change: { kind: "MAINTENANCE" },
            reason,
          })
        ).body;
        const tariff = await ops.startQuote(customer, booking.booking_id),
          start = await ops.start(customer, booking.booking_id, "start", {
            acceptedTariffVersion: tariff.tariffVersion,
          });
        sessionId = start.body.sessionId;
        startCommand = start.body.commandId;
        await assert.rejects(
          m.commit(manager, "start-race-commit", {
            previewId: pre.previewId,
            impactHash: pre.impactHash,
            changeHash: pre.changeHash,
            expectedVersion: 4,
            cancelBookingIds: pre.bookings.map((b) => b.bookingId),
            reason,
          }),
          { code: "PREVIEW_STALE" },
        );
        const p = (
          await m.preview(manager, "pending-preview", {
            target: { type: "PORT", id: portId },
            expectedVersion: 4,
            change: { kind: "DEACTIVATE" },
            reason,
          })
        ).body;
        assert.equal(p.bookings[0].cancellable, false);
        const result = await m.commit(manager, "pending-commit", {
          previewId: p.previewId,
          impactHash: p.impactHash,
          changeHash: p.changeHash,
          expectedVersion: 4,
          cancelBookingIds: [],
          reason,
        });
        assert.equal(result.body.maintenanceJob.state, "DRAINING");
        incidentId = result.body.incidentIds[0];
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            sessionId,
          ]),
        );
        assert.equal(
          (
            await one(
              pool,
              "SELECT status FROM device_command WHERE command_id=?",
              [startCommand],
            )
          ).status,
          "PENDING",
        );
      },
    );
    await t.test(
      "restart sweep is metadata only, stable issues dedupe and MISSING_PROOF does not create review",
      async () => {
        const w = new Workers(ops, events, { env, fetchImpl });
        clock += 11000;
        await w.deadlines();
        await m.sweep();
        const before = await rows(
          pool,
          "SELECT * FROM incident_issue WHERE incident_id=?",
          [incidentId],
        );
        const facts = await one(
          pool,
          "SELECT (SELECT COUNT(*) FROM outbox WHERE aggregate_id=?) AS commands,(SELECT COUNT(*) FROM port_hold WHERE session_id=?) AS holds",
          [startCommand, sessionId],
        );
        await m.sweep();
        assert.equal(
          (
            await rows(
              pool,
              "SELECT * FROM incident_issue WHERE incident_id=?",
              [incidentId],
            )
          ).length,
          before.length,
        );
        assert.deepEqual(
          await one(
            pool,
            "SELECT (SELECT COUNT(*) FROM outbox WHERE aggregate_id=?) AS commands,(SELECT COUNT(*) FROM port_hold WHERE session_id=?) AS holds",
            [startCommand, sessionId],
          ),
          facts,
        );
        assert.equal(
          (
            await one(
              pool,
              "SELECT needs_review FROM charging_session WHERE session_id=?",
              [sessionId],
            )
          ).needs_review,
          0,
        );
      },
    );
    await t.test(
      "verified negative START proof and immutable reference resolve missing issues; no fabricated meter",
      async () => {
        const e = event(sessionId, "START_RESULT", {
          commandId: startCommand,
          outcome: "FAILED",
          didEnergize: false,
          connectorOccupied: false,
          energyWh: "0",
        });
        assert.equal((await events.process("charger-a", e)).status, 200);
        let detail = await m.incidentDetail(manager, incidentId);
        await assert.rejects(
          m.evidence(manager, incidentId, "bad-evidence", {
            expectedVersion: detail.version,
            kind: "DEVICE_PROOF_REF",
            reference: { sourceId: "charger-a", eventId: "missing" },
            observedAt: e.occurredAt,
            reason,
          }),
          { code: "EVIDENCE_REQUIRED" },
        );
        const ev = await m.evidence(manager, incidentId, "proof", {
          expectedVersion: detail.version,
          kind: "DEVICE_PROOF_REF",
          reference: {
            sourceId: "charger-a",
            eventId: e.eventId,
            commandId: startCommand,
          },
          observedAt: e.occurredAt,
          reason,
        });
        detail = await m.incidentDetail(manager, incidentId);
        const body = {
          expectedIncidentVersion: detail.version,
          expectedSessionVersion: detail.session.version,
          kind: "RESOLVE_ISSUE",
          evidenceIds: [ev.body.evidenceId],
          resolvedIssueIds: detail.issues
            .filter((x) => x.status === "OPEN")
            .map((x) => x.issueId),
          occurredAt: e.occurredAt,
          reason,
        };
        const result = await m.resolve(manager, incidentId, "resolve", body);
        assert.equal(result.body.incidentStatus, "RESOLVED");
        assert.equal(result.body.session.status, "START_FAILED");
        assert.deepEqual(
          await m.resolve(manager, incidentId, "resolve", body),
          result,
        );
        assert.equal(
          await one(
            pool,
            "SELECT * FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
            [sessionId],
          ),
          undefined,
        );
        await m.drain();
        const job = await one(
          pool,
          "SELECT * FROM maintenance_job WHERE station_id=? AND state='OUT_OF_SERVICE'",
          [stationId],
        );
        assert.ok(job);
        await events.process("charger-a", event(undefined, "HEARTBEAT"));
        await m.restore(manager, job.job_id, "last-restore", {
          expectedVersion: job.version,
          reason,
        });
      },
    );
    await t.test(
      "station restore preserves unused offline ports and inactive pillars without requiring their heartbeat",
      async () => {
        const unused = (
          await m.createChild(manager, "PORT", pillarId, "unused-offline", {
            code: `${prefix}-unused`,
            label: "Chưa đưa vào phục vụ",
            connectorType: "Type2",
            ratedPowerW: "7200",
            sourceId: "charger-a",
            deviceId: `${prefix}-unused-device`,
            reason,
          })
        ).body.portId;
        const inactivePillar = (
          await m.createChild(manager, "PILLAR", stationId, "inactive-pillar", {
            code: `${prefix}-inactive-pillar`,
            label: "Trụ chưa phục vụ",
            reason,
          })
        ).body.pillarId;
        const child = (
          await m.createChild(
            manager,
            "PORT",
            inactivePillar,
            "inactive-pillar-port",
            {
              code: `${prefix}-inactive-port`,
              label: "Cổng thuộc trụ chưa phục vụ",
              connectorType: "Type2",
              ratedPowerW: "7200",
              sourceId: "charger-a",
              deviceId: `${prefix}-inactive-device`,
              reason,
            },
          )
        ).body.portId;
        await events.process("charger-a", {
          eventId: randomUUID(),
          deviceId: `${prefix}-inactive-device`,
          portId: child,
          eventType: "HEARTBEAT",
          occurredAt: iso(clock),
        });
        await m.activate(manager, "PORT", child, "inactive-child-ready", {
          expectedVersion: 1,
          reason,
        });
        clock += 121000;
        await events.process("charger-a", event(undefined, "HEARTBEAT"));
        const stationVersion = (
          await one(
            pool,
            "SELECT config_version FROM station WHERE station_id=?",
            [stationId],
          )
        ).config_version;
        const preview = (
          await m.preview(manager, "station-maint-preview", {
            target: { type: "STATION", id: stationId },
            expectedVersion: stationVersion,
            change: { kind: "MAINTENANCE" },
            reason,
          })
        ).body;
        const committed = await m.commit(manager, "station-maint-commit", {
          previewId: preview.previewId,
          impactHash: preview.impactHash,
          changeHash: preview.changeHash,
          expectedVersion: stationVersion,
          cancelBookingIds: preview.bookings
            .filter((b) => b.cancellable)
            .map((b) => b.bookingId),
          reason,
        });
        assert.equal(committed.body.maintenanceJob.state, "ACTIVE");
        await m.restore(
          manager,
          committed.body.maintenanceJob.jobId,
          "station-maint-restore",
          { expectedVersion: 1, reason },
        );
        assert.equal(
          (
            await one(
              pool,
              "SELECT service_status FROM station WHERE station_id=?",
              [stationId],
            )
          ).service_status,
          "AVAILABLE",
        );
        assert.equal(
          (
            await one(
              pool,
              "SELECT service_status,last_signal_at FROM port WHERE port_id=?",
              [unused],
            )
          ).service_status,
          "OUT_OF_SERVICE",
        );
        assert.equal(
          (
            await one(pool, "SELECT last_signal_at FROM port WHERE port_id=?", [
              unused,
            ])
          ).last_signal_at,
          null,
        );
        assert.equal(
          (
            await one(
              pool,
              "SELECT service_status FROM pillar WHERE pillar_id=?",
              [inactivePillar],
            )
          ).service_status,
          "OUT_OF_SERVICE",
        );
        assert.equal(
          (
            await one(pool, "SELECT service_status FROM port WHERE port_id=?", [
              child,
            ])
          ).service_status,
          "AVAILABLE",
        );
      },
    );
    let completedSession,
      completedStart,
      stopProof,
      finalProof,
      completedCommand,
      snapshot;
    await t.test(
      "STOP without final actual energy cannot finalize; human handover cannot invent energy or bypass missing issues",
      async () => {
        const start = Math.ceil((clock + 7200000) / 1800000) * 1800000,
          end = start + 3600000,
          who = { id: `${prefix}-second`, role: "CUSTOMER" };
        const booking = await ops.createBooking(who, "second-book", {
          portId,
          startAt: iso(start),
          endAt: iso(end),
        });
        clock = start;
        await events.process("charger-a", event(undefined, "HEARTBEAT"));
        const quote = await ops.startQuote(who, booking.body.bookingId),
          started = await ops.start(
            who,
            booking.body.bookingId,
            "second-start",
            { acceptedTariffVersion: quote.tariffVersion },
          );
        completedSession = started.body.sessionId;
        completedStart = event(completedSession, "START_RESULT", {
          commandId: started.body.commandId,
          outcome: "SUCCEEDED",
          didEnergize: true,
          connectorOccupied: true,
          energyWh: "0",
        });
        await events.process("charger-a", completedStart);
        const portVersion = (
          await one(pool, "SELECT version FROM port WHERE port_id=?", [portId])
        ).version;
        const maintenanceBody = {
          target: { type: "PORT", id: portId },
          expectedVersion: portVersion,
          change: { kind: "MAINTENANCE" },
          reason,
        };
        const beforeSample = (
          await m.preview(manager, "telemetry-before", maintenanceBody)
        ).body;
        clock += 5000;
        await events.process(
          "charger-a",
          event(completedSession, "METER", {
            sequence: 0,
            energyWh: "10",
            powerW: "3600",
            final: false,
          }),
        );
        const afterSample = (
          await m.preview(manager, "telemetry-after", maintenanceBody)
        ).body;
        assert.notEqual(
          beforeSample.sessions[0].version,
          afterSample.sessions[0].version,
        );
        assert.equal(beforeSample.impactHash, afterSample.impactHash);
        clock += 5000;
        const stopped = await m.operatorStop(
          manager,
          completedSession,
          "operator-stop",
          {
            expectedVersion: (
              await one(
                pool,
                "SELECT version FROM charging_session WHERE session_id=?",
                [completedSession],
              )
            ).version,
            reason,
          },
        );
        completedCommand = stopped.body.commandId;
        stopProof = event(completedSession, "STOP_RESULT", {
          commandId: completedCommand,
          outcome: "SUCCEEDED",
          didEnergize: true,
          connectorOccupied: true,
        });
        await events.process("charger-a", stopProof);
        assert.equal(
          (
            await one(
              pool,
              "SELECT finalized_at FROM charging_session WHERE session_id=?",
              [completedSession],
            )
          ).finalized_at,
          null,
        );
        let detail = await m.incidentDetail(
          manager,
          (
            await one(
              pool,
              "SELECT incident_id FROM incident WHERE active_session_id=?",
              [completedSession],
            )
          ).incident_id,
        );
        const inspection = {
          expectedVersion: detail.version,
          kind: "HUMAN_INSPECTION",
          reference: {
            inspectionId: `${prefix}-inspect`,
            inspectorAccountId: manager.id,
            location: "Cổng thử nghiệm",
            powerOff: true,
            connectorOccupied: false,
            note: "Đã kiểm tra thực tế",
          },
          observedAt: iso(clock + 1000),
          reason,
        };
        await assert.rejects(
          m.evidence(manager, detail.incidentId, "fake-meter", {
            ...inspection,
            amountVnd: "0",
          }),
          { code: "VALIDATION_ERROR" },
        );
        const human = await m.evidence(
          manager,
          detail.incidentId,
          "inspection",
          inspection,
        );
        detail = await m.incidentDetail(manager, detail.incidentId);
        await assert.rejects(
          m.resolve(manager, detail.incidentId, "human-meter", {
            expectedIncidentVersion: detail.version,
            expectedSessionVersion: detail.session.version,
            kind: "VERIFY_FINAL_METER",
            evidenceIds: [human.body.evidenceId],
            resolvedIssueIds: detail.issues
              .filter((x) => x.status === "OPEN")
              .map((x) => x.issueId),
            occurredAt: inspection.observedAt,
            reason,
          }),
          { code: "EVIDENCE_REQUIRED" },
        );
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            completedSession,
          ]),
        );
        finalProof = event(completedSession, "METER", {
          sequence: 1,
          energyWh: "25",
          powerW: "0",
          final: true,
        });
        await events.process("charger-a", finalProof);
        assert.ok(
          (
            await one(
              pool,
              "SELECT finalized_at FROM charging_session WHERE session_id=?",
              [completedSession],
            )
          ).finalized_at,
        );
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            completedSession,
          ]),
        );
        clock += 11000;
        await m.sweep();
        detail = await m.incidentDetail(manager, detail.incidentId);
        assert.equal(detail.session.needsReview, false);
        const meterIssue = detail.issues.find(
          (x) => x.code === "AWAITING_FINAL_METER" && x.status === "OPEN",
        );
        const ev = await m.evidence(manager, detail.incidentId, "final-ref", {
          expectedVersion: detail.version,
          kind: "METER_READING_REF",
          reference: { sessionId: completedSession, sequence: 1 },
          observedAt: finalProof.occurredAt,
          reason,
        });
        detail = await m.incidentDetail(manager, detail.incidentId);
        await m.resolve(manager, detail.incidentId, "resolve-meter", {
          expectedIncidentVersion: detail.version,
          expectedSessionVersion: detail.session.version,
          kind: "RESOLVE_ISSUE",
          evidenceIds: [ev.body.evidenceId],
          resolvedIssueIds: [meterIssue.issueId],
          occurredAt: finalProof.occurredAt,
          reason,
        });
        detail = await m.incidentDetail(manager, detail.incidentId);
        const missing = detail.issues.filter((x) => x.status === "OPEN");
        assert.ok(missing.every((x) => x.code === "HANDOVER_MISSING"));
        const handoverBody = {
          expectedIncidentVersion: detail.version,
          expectedSessionVersion: detail.session.version,
          kind: "VERIFY_HANDOVER",
          evidenceIds: [human.body.evidenceId],
          resolvedIssueIds: missing.map((x) => x.issueId),
          occurredAt: inspection.observedAt,
          reason,
        };
        const resolved = await m.resolve(
          manager,
          detail.incidentId,
          "handover",
          handoverBody,
        );
        assert.equal(resolved.body.incidentStatus, "RESOLVED");
        assert.equal(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            completedSession,
          ]),
          undefined,
        );
        assert.deepEqual(
          await m.resolve(manager, detail.incidentId, "handover", handoverBody),
          resolved,
        );
        snapshot = (
          await one(
            pool,
            "SELECT payload FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
            [completedSession],
          )
        ).payload;
      },
    );
    await t.test(
      "different late conflicts create one new case with distinct stable issues; old history and final snapshot remain immutable",
      async () => {
        const old = await rows(
          pool,
          "SELECT * FROM incident WHERE session_id=? AND status='RESOLVED'",
          [completedSession],
        );
        assert.equal(old.length, 1);
        for (const energyWh of ["100", "101"])
          assert.equal(
            (await events.process("charger-a", { ...stopProof, energyWh }))
              .status,
            409,
          );
        await events.process("charger-a", { ...stopProof, energyWh: "100" });
        let detail = await m.incidentDetail(
          manager,
          (
            await one(
              pool,
              "SELECT incident_id FROM incident WHERE active_session_id=?",
              [completedSession],
            )
          ).incident_id,
        );
        assert.equal(detail.issues.length, 2);
        await m.sweep();
        assert.equal(
          (await m.incidentDetail(manager, detail.incidentId)).issues.length,
          2,
        );
        assert.deepEqual(
          await one(pool, "SELECT * FROM incident WHERE incident_id=?", [
            old[0].incident_id,
          ]),
          old[0],
        );
        const ev = await m.evidence(manager, detail.incidentId, "unrefreshed", {
          expectedVersion: detail.version,
          kind: "DEVICE_PROOF_REF",
          reference: {
            sourceId: "charger-a",
            eventId: stopProof.eventId,
            commandId: completedCommand,
          },
          observedAt: stopProof.occurredAt,
          reason,
        });
        detail = await m.incidentDetail(manager, detail.incidentId);
        await assert.rejects(
          m.resolve(manager, detail.incidentId, "unsupported-override", {
            expectedIncidentVersion: detail.version,
            expectedSessionVersion: detail.session.version,
            kind: "RESOLVE_ISSUE",
            evidenceIds: [ev.body.evidenceId],
            resolvedIssueIds: detail.issues.map((x) => x.issueId),
            occurredAt: stopProof.occurredAt,
            reason,
          }),
          { code: "EVIDENCE_CONFLICT" },
        );
        const command = await one(
          pool,
          "SELECT * FROM device_command WHERE command_id=?",
          [completedCommand],
        );
        m.workers = {
          chargerRequest: async () => ({
            commandId: completedCommand,
            command:
              typeof command.payload === "string"
                ? JSON.parse(command.payload)
                : command.payload,
            events: [completedStart, stopProof, finalProof],
          }),
        };
        const refreshed = await m.sourceRefresh(
          manager,
          detail.incidentId,
          "signed-refresh",
          {
            expectedVersion: detail.version,
            commandId: completedCommand,
            reason,
          },
        );
        assert.equal(refreshed.body.found, true);
        detail = await m.incidentDetail(manager, detail.incidentId);
        // Resolving just one proven issue must retain the other conflict and needsReview.
        await m.resolve(manager, detail.incidentId, "resolve-one", {
          expectedIncidentVersion: detail.version,
          expectedSessionVersion: detail.session.version,
          kind: "RESOLVE_ISSUE",
          evidenceIds: refreshed.body.evidenceIds,
          resolvedIssueIds: [detail.issues[0].issueId],
          occurredAt: stopProof.occurredAt,
          reason,
        });
        detail = await m.incidentDetail(manager, detail.incidentId);
        assert.equal(detail.session.needsReview, true);
        await m.resolve(manager, detail.incidentId, "resolve-other", {
          expectedIncidentVersion: detail.version,
          expectedSessionVersion: detail.session.version,
          kind: "RESOLVE_ISSUE",
          evidenceIds: refreshed.body.evidenceIds,
          resolvedIssueIds: detail.issues
            .filter((x) => x.status === "OPEN")
            .map((x) => x.issueId),
          occurredAt: stopProof.occurredAt,
          reason,
        });
        assert.equal(
          (await m.incidentDetail(manager, detail.incidentId)).session
            .needsReview,
          false,
        );
        assert.deepEqual(
          (
            await one(
              pool,
              "SELECT payload FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
              [completedSession],
            )
          ).payload,
          snapshot,
        );
        await events.process("charger-a", { ...stopProof, energyWh: "102" });
        assert.equal(
          (
            await rows(
              pool,
              "SELECT * FROM incident WHERE session_id=? AND status='RESOLVED'",
              [completedSession],
            )
          ).length,
          2,
        );
      },
    );
    await t.test(
      "source refresh missing proof stays unknown; network race fails CAS before evidence or state changes",
      async () => {
        let detail = await m.incidentDetail(
          manager,
          (
            await one(
              pool,
              "SELECT incident_id FROM incident WHERE active_session_id=?",
              [completedSession],
            )
          ).incident_id,
        );
        const id = detail.incidentId;
        m.workers = { chargerRequest: async () => null };
        const missing = await m.sourceRefresh(manager, id, "refresh404", {
          expectedVersion: detail.version,
          commandId: completedCommand,
          reason,
        });
        assert.equal(missing.body.found, false);
        assert.deepEqual(missing.body.evidenceIds, []);
        const before = await one(
          pool,
          "SELECT COUNT(*) AS n FROM incident_evidence WHERE incident_id=?",
          [id],
        );
        let release, entered;
        const waiting = new Promise((r) => (entered = r)),
          blocked = new Promise((r) => (release = r));
        m.workers = {
          chargerRequest: async () => {
            entered();
            await blocked;
            return null;
          },
        };
        const pending = m.sourceRefresh(manager, id, "refresh-race", {
          expectedVersion: detail.version,
          commandId: completedCommand,
          reason,
        });
        await waiting;
        await m.evidence(manager, id, "concurrent-inspection", {
          expectedVersion: detail.version,
          kind: "HUMAN_INSPECTION",
          reference: {
            inspectionId: `${prefix}-race-inspection`,
            inspectorAccountId: manager.id,
            location: "Test",
            note: "Kiểm tra song song",
            powerOff: true,
            connectorOccupied: false,
          },
          observedAt: iso(clock),
          reason,
        });
        release();
        await assert.rejects(pending, { code: "VERSION_CONFLICT" });
        assert.equal(
          Number(
            (
              await one(
                pool,
                "SELECT COUNT(*) AS n FROM incident_evidence WHERE incident_id=?",
                [id],
              )
            ).n,
          ),
          Number(before.n) + 1,
        );
      },
    );
    await t.test(
      "PORT_SPEC requires drained ports, rotates binding revision and invalidates heartbeat; opening window changes cancel all affected bookings",
      async () => {
        let detail = await m.incidentDetail(
          manager,
          (
            await one(
              pool,
              "SELECT incident_id FROM incident WHERE active_session_id=?",
              [completedSession],
            )
          ).incident_id,
        );
        const command = await one(
          pool,
          "SELECT * FROM device_command WHERE command_id=?",
          [completedCommand],
        );
        m.workers = {
          chargerRequest: async () => ({
            commandId: completedCommand,
            command:
              typeof command.payload === "string"
                ? JSON.parse(command.payload)
                : command.payload,
            events: [completedStart, stopProof, finalProof],
          }),
        };
        const refresh = await m.sourceRefresh(
          manager,
          detail.incidentId,
          "last-refresh",
          {
            expectedVersion: detail.version,
            commandId: completedCommand,
            reason,
          },
        );
        detail = await m.incidentDetail(manager, detail.incidentId);
        await m.resolve(manager, detail.incidentId, "last-resolve", {
          expectedIncidentVersion: detail.version,
          expectedSessionVersion: detail.session.version,
          kind: "RESOLVE_ISSUE",
          evidenceIds: refresh.body.evidenceIds,
          resolvedIssueIds: detail.issues
            .filter((x) => x.status === "OPEN")
            .map((x) => x.issueId),
          occurredAt: stopProof.occurredAt,
          reason,
        });
        const resolvedSession = await one(
          pool,
          "SELECT * FROM charging_session WHERE session_id=?",
          [completedSession],
        );
        assert.equal(Boolean(resolvedSession.needs_review), false);
        assert.equal(
          (await events.process("charger-a", { ...stopProof, energyWh: "100" }))
            .status,
          409,
        );
        assert.deepEqual(
          await one(pool, "SELECT * FROM charging_session WHERE session_id=?", [
            completedSession,
          ]),
          resolvedSession,
          "replay of an already resolved conflict must not restore review or change the final session",
        );
        const initial = await one(
          pool,
          "SELECT version FROM port WHERE port_id=?",
          [portId],
        );
        const p = (
          await m.preview(manager, "spec-preview", {
            target: { type: "PORT", id: portId },
            expectedVersion: initial.version,
            change: {
              kind: "PORT_SPEC",
              connectorType: "CCS2",
              ratedPowerW: "50000",
              sourceId: "charger-b",
              deviceId: `${prefix}-new-device`,
            },
            reason,
          })
        ).body;
        const rev = (await m.bindings("charger-a")).revision;
        await m.commit(manager, "spec-commit", {
          previewId: p.previewId,
          impactHash: p.impactHash,
          changeHash: p.changeHash,
          expectedVersion: initial.version,
          cancelBookingIds: p.bookings
            .filter((b) => b.cancellable)
            .map((b) => b.bookingId),
          reason,
        });
        assert.ok(
          BigInt((await m.bindings("charger-b")).revision) > BigInt(rev),
        );
        assert.ok(
          (await m.bindings("charger-b")).bindings.some(
            (b) => b.portId === portId && b.deviceId === `${prefix}-new-device`,
          ),
        );
        assert.equal(
          (
            await one(pool, "SELECT last_signal_at FROM port WHERE port_id=?", [
              portId,
            ])
          ).last_signal_at,
          null,
        );
        await assert.rejects(
          events.process("charger-a", event(undefined, "HEARTBEAT")),
          { code: "SOURCE_BINDING_MISMATCH" },
        );
        await events.process("charger-b", {
          ...event(undefined, "HEARTBEAT"),
          deviceId: `${prefix}-new-device`,
        });
        const who = { id: `${prefix}-windows`, role: "CUSTOMER" },
          start = Math.ceil((clock + 7200000) / 1800000) * 1800000;
        await ops.createBooking(who, "windows-book", {
          portId,
          startAt: iso(start),
          endAt: iso(start + 3600000),
        });
        const st = await one(
          pool,
          "SELECT config_version FROM station WHERE station_id=?",
          [stationId],
        );
        const preview = (
          await m.preview(manager, "windows-preview", {
            target: { type: "STATION", id: stationId },
            expectedVersion: st.config_version,
            change: {
              kind: "OPENING_WINDOWS",
              openingWindows: ws.map((w) => ({ ...w, endMinute: 1 })),
            },
            reason,
          })
        ).body;
        assert.ok(preview.bookings.length > 0);
        const commit = await m.commit(manager, "windows-commit", {
          previewId: preview.previewId,
          impactHash: preview.impactHash,
          changeHash: preview.changeHash,
          expectedVersion: st.config_version,
          cancelBookingIds: preview.bookings
            .filter((b) => b.cancellable)
            .map((b) => b.bookingId),
          reason,
        });
        assert.ok(commit.body.cancelledBookingIds.length > 0);
        const windowsAfter = await rows(
          pool,
          "SELECT * FROM opening_window WHERE station_id=?",
          [stationId],
        );
        await migrate(pool);
        assert.deepEqual(
          await rows(pool, "SELECT * FROM opening_window WHERE station_id=?", [
            stationId,
          ]),
          windowsAfter,
        );
      },
    );
    const currentConfig = (
      await one(pool, "SELECT config_version FROM station WHERE station_id=?", [
        stationId,
      ])
    ).config_version;
    const restoredWindows = (
      await m.preview(manager, "restore-opening-preview", {
        target: { type: "STATION", id: stationId },
        expectedVersion: currentConfig,
        change: { kind: "OPENING_WINDOWS", openingWindows: ws },
        reason,
      })
    ).body;
    await m.commit(manager, "restore-opening-commit", {
      previewId: restoredWindows.previewId,
      impactHash: restoredWindows.impactHash,
      changeHash: restoredWindows.changeHash,
      expectedVersion: currentConfig,
      cancelBookingIds: restoredWindows.bookings
        .filter((b) => b.cancellable)
        .map((b) => b.bookingId),
      reason,
    });
    async function safetySession(label, sourceId = "charger-a") {
      const deviceId = `${prefix}-${label}-device`,
        id = (
          await m.createChild(manager, "PORT", pillarId, `${label}-port`, {
            code: `${prefix}-${label}`,
            label: "Cổng hồi quy an toàn",
            connectorType: "Type2",
            ratedPowerW: "7200",
            sourceId,
            deviceId,
            reason,
          })
        ).body.portId;
      const sourceEvent = (type, extra = {}) => ({
        eventId: randomUUID(),
        deviceId,
        portId: id,
        eventType: type,
        occurredAt: iso(clock),
        ...extra,
      });
      await events.process(sourceId, sourceEvent("HEARTBEAT"));
      await m.activate(manager, "PORT", id, `${label}-activate`, {
        expectedVersion: 1,
        reason,
      });
      const who = { id: `${prefix}-${label}-customer`, role: "CUSTOMER" },
        start = Math.ceil((clock + 3600000) / 1800000) * 1800000;
      const b = await ops.createBooking(who, `${label}-book`, {
        portId: id,
        startAt: iso(start),
        endAt: iso(start + 3600000),
      });
      clock = start;
      await events.process(sourceId, sourceEvent("HEARTBEAT"));
      const quote = await ops.startQuote(who, b.body.bookingId),
        started = await ops.start(who, b.body.bookingId, `${label}-start`, {
          acceptedTariffVersion: quote.tariffVersion,
        });
      const sessionId = started.body.sessionId,
        commandId = started.body.commandId;
      return {
        portId: id,
        sessionId,
        commandId,
        who,
        event: (type, extra = {}) => sourceEvent(type, { sessionId, ...extra }),
      };
    }
    for (const source of ["charger-a", "charger-b"]) {
      await t.test(
        source +
          " fault persists across handover and heartbeat, blocks booking and activation",
        async () => {
          const f = await safetySession("outage-" + source, source);
          const send = (kind, data) =>
            events.process(source, f.event(kind, data));
          await send("START_RESULT", {
            commandId: f.commandId,
            outcome: "SUCCEEDED",
            didEnergize: true,
            connectorOccupied: true,
            energyWh: "0",
          });
          clock += 1000;
          await send("METER", { sequence: 1, powerW: "2700", energyWh: "1" });
          assert.equal(
            (await ops.sessionDetail(f.who, f.sessionId)).powerW,
            "2700",
          );
          const future = Math.ceil((clock + 3600000) / 1800000) * 1800000;
          const booking = {
            portId: f.portId,
            startAt: iso(future),
            endAt: iso(future + 1800000),
          };
          const other = { id: prefix + "-next-" + source, role: "CUSTOMER" };
          const next = await ops.createBooking(other, "before-fault", booking);
          const before = await m.bindings(source);
          await send("SESSION_SIGNAL", { reason: "DEVICE_FAULT" });
          const after = await m.bindings(source);
          assert.ok(BigInt(after.revision) > BigInt(before.revision));
          assert.equal(
            after.bindings.find((x) => x.portId === f.portId).serviceStatus,
            "FAULT",
          );
          await assert.rejects(
            ops.createBooking(other, "fault", {
              ...booking,
              startAt: booking.endAt,
              endAt: iso(future + 3600000),
            }),
            { code: "PORT_UNAVAILABLE" },
          );
          const stop = await one(
            pool,
            "SELECT command_id FROM device_command WHERE session_id=? AND kind='STOP'",
            [f.sessionId],
          );
          clock += 2000;
          await send("STOP_RESULT", {
            commandId: stop.command_id,
            outcome: "SUCCEEDED",
            energyWh: "2",
            final: true,
          });
          clock += 500;
          await send("HANDOVER", { connectorOccupied: false });
          await m.sweep();
          const issues = await rows(
            pool,
            "SELECT x.code FROM incident_issue x JOIN incident i USING(incident_id) WHERE i.session_id=? AND x.status='OPEN'",
            [f.sessionId],
          );
          assert.deepEqual(
            issues.map((x) => x.code),
            ["DEVICE_FAULT"],
          );
          clock = future;
          await send("HEARTBEAT", {});
          const q = await ops.startQuote(other, next.body.bookingId);
          await assert.rejects(
            ops.start(other, next.body.bookingId, "unsafe", {
              acceptedTariffVersion: q.tariffVersion,
            }),
            { code: "PORT_UNAVAILABLE" },
          );
          const p = await one(pool, "SELECT * FROM port WHERE port_id=?", [
            f.portId,
          ]);
          assert.equal(p.service_status, "FAULT");
          await assert.rejects(
            m.activate(manager, "PORT", f.portId, "unverified", {
              expectedVersion: p.version,
              reason,
            }),
            { code: "EVIDENCE_REQUIRED" },
          );

          const snapshot = await one(
            pool,
            "SELECT payload FROM outbox WHERE aggregate_id=?",
            [f.sessionId],
          );
          await rows(
            pool,
            "UPDATE outbox SET status='REVIEW',last_error='BILLING_HTTP_422' WHERE aggregate_id=?",
            [f.sessionId],
          );
          const view = await ops.sessionDetail(f.who, f.sessionId);
          assert.equal(view.invoiceReview, true);
          const pending = await ops.sales(manager, {
            stationId,
            portId: f.portId,
            review: "true",
          });
          assert.deepEqual(
            pending.items.map((item) => item.bookingId),
            [view.bookingId],
          );
          assert.equal(
            (await ops.saleDetail(manager, view.bookingId)).session.reviewCode,
            "BILLING_HTTP_422",
          );
          const retry = { expectedAttempts: view.deliveryAttempts, reason };
          await assert.rejects(
            ops.retryInvoice(f.who, f.sessionId, "denied", retry),
            { code: "ACCESS_DENIED" },
          );
          const grant = await one(
            pool,
            "SELECT can_verify_payment FROM station_grant WHERE account_id=? AND station_id=?",
            [manager.id, stationId],
          );
          await rows(
            pool,
            "UPDATE station_grant SET can_verify_payment=TRUE WHERE account_id=? AND station_id=?",
            [manager.id, stationId],
          );
          try {
            for (let i = 0; i < 2; i++)
              assert.equal(
                (await ops.retryInvoice(manager, f.sessionId, "retry", retry))
                  .status,
                202,
              );
            await assert.rejects(
              ops.retryInvoice(manager, f.sessionId, "retry-other", retry),
              { code: "STATE_CHANGED" },
            );
            assert.deepEqual(
              await one(
                pool,
                "SELECT payload FROM outbox WHERE aggregate_id=?",
                [f.sessionId],
              ),
              snapshot,
            );
          } finally {
            await rows(
              pool,
              "UPDATE station_grant SET can_verify_payment=? WHERE account_id=? AND station_id=?",
              [grant.can_verify_payment, manager.id, stationId],
            );
          }
        },
      );
    }
    await t.test(
      "failed START plus conflicting command proof retains hold through HANDOVER until both conflict and release issue are resolved",
      async () => {
        const f = await safetySession("failed-conflict");
        const failed = f.event("START_RESULT", {
          commandId: f.commandId,
          outcome: "FAILED",
          didEnergize: false,
          connectorOccupied: true,
          energyWh: "0",
        });
        assert.equal((await events.process("charger-a", failed)).status, 200);
        const conflicting = f.event("START_RESULT", {
          commandId: f.commandId,
          outcome: "SUCCEEDED",
          didEnergize: true,
          connectorOccupied: true,
          energyWh: "0",
        });
        assert.equal(
          (await events.process("charger-a", conflicting)).status,
          409,
        );
        clock += 1000;
        const handover = f.event("HANDOVER", { connectorOccupied: false });
        assert.equal((await events.process("charger-a", handover)).status, 200);
        assert.equal(
          (
            await one(
              pool,
              "SELECT status FROM charging_session WHERE session_id=?",
              [f.sessionId],
            )
          ).status,
          "START_FAILED",
        );
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            f.sessionId,
          ]),
        );
        // The ledger must still protect a legacy row whose review flag drifted.
        await rows(
          pool,
          "UPDATE charging_session SET needs_review=FALSE WHERE session_id=?",
          [f.sessionId],
        );
        clock += 1000;
        const later = f.event("HANDOVER", { connectorOccupied: false });
        await events.process("charger-a", later);
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            f.sessionId,
          ]),
        );
        let detail = await m.incidentDetail(
          manager,
          (
            await one(
              pool,
              "SELECT incident_id FROM incident WHERE active_session_id=?",
              [f.sessionId],
            )
          ).incident_id,
        );
        const cmd = await one(
          pool,
          "SELECT payload FROM device_command WHERE command_id=?",
          [f.commandId],
        );
        m.workers = {
          chargerRequest: async () => ({
            commandId: f.commandId,
            command:
              typeof cmd.payload === "string"
                ? JSON.parse(cmd.payload)
                : cmd.payload,
            events: [failed, handover, later],
          }),
        };
        const refreshed = await m.sourceRefresh(
          manager,
          detail.incidentId,
          "failed-conflict-refresh",
          { expectedVersion: detail.version, commandId: f.commandId, reason },
        );
        detail = await m.incidentDetail(manager, detail.incidentId);
        await m.resolve(manager, detail.incidentId, "failed-conflict-resolve", {
          expectedIncidentVersion: detail.version,
          expectedSessionVersion: detail.session.version,
          kind: "RESOLVE_ISSUE",
          evidenceIds: refreshed.body.evidenceIds,
          resolvedIssueIds: detail.issues
            .filter((x) => x.issueKind === "CONFLICT" && x.status === "OPEN")
            .map((x) => x.issueId),
          occurredAt: later.occurredAt,
          reason,
        });
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            f.sessionId,
          ]),
        );
        detail = await m.incidentDetail(manager, detail.incidentId);
        const handoverEvidence = detail.evidence.find(
          (e) => e.reference.eventId === later.eventId,
        );
        await m.resolve(manager, detail.incidentId, "failed-handover-resolve", {
          expectedIncidentVersion: detail.version,
          expectedSessionVersion: detail.session.version,
          kind: "VERIFY_HANDOVER",
          evidenceIds: [handoverEvidence.evidenceId],
          resolvedIssueIds: detail.issues
            .filter((x) => x.status === "OPEN")
            .map((x) => x.issueId),
          occurredAt: later.occurredAt,
          reason,
        });
        assert.equal(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            f.sessionId,
          ]),
          undefined,
        );
        assert.equal(
          await one(
            pool,
            "SELECT 1 FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
            [f.sessionId],
          ),
          undefined,
        );
      },
    );
    await t.test(
      "valid START cannot erase earlier open conflict and finalization/release independently check the ledger",
      async () => {
        const f = await safetySession("start-review");
        const valid = f.event("START_RESULT", {
          commandId: f.commandId,
          outcome: "SUCCEEDED",
          didEnergize: true,
          connectorOccupied: true,
          energyWh: "0",
          powerW: "3600",
        });
        assert.equal(
          (
            await events.process("charger-a", {
              ...valid,
              eventId: randomUUID(),
              powerW: "20000",
            })
          ).status,
          409,
        );
        assert.equal((await events.process("charger-a", valid)).status, 200);
        let current = await one(
          pool,
          "SELECT * FROM charging_session WHERE session_id=?",
          [f.sessionId],
        );
        assert.equal(current.needs_review, 1);
        assert.ok(current.started_at);
        const stopped = await m.operatorStop(
          manager,
          f.sessionId,
          "conflicting-start-stop",
          { expectedVersion: current.version, reason },
        );
        clock += 5000;
        await rows(
          pool,
          "UPDATE charging_session SET needs_review=FALSE WHERE session_id=?",
          [f.sessionId],
        );
        assert.equal(
          (
            await events.process(
              "charger-a",
              f.event("STOP_RESULT", {
                commandId: stopped.body.commandId,
                outcome: "SUCCEEDED",
                final: true,
                energyWh: "10",
                powerW: "0",
              }),
            )
          ).status,
          200,
        );
        await events.process(
          "charger-a",
          f.event("HANDOVER", { connectorOccupied: false }),
        );
        current = await one(
          pool,
          "SELECT * FROM charging_session WHERE session_id=?",
          [f.sessionId],
        );
        assert.equal(current.finalized_at, null);
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            f.sessionId,
          ]),
        );
        assert.equal(
          await one(
            pool,
            "SELECT 1 FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
            [f.sessionId],
          ),
          undefined,
        );
      },
    );
    await t.test(
      "a late free-connector failed START cannot directly delete a hold protected by a conflict",
      async () => {
        const f = await safetySession("late-failure");
        const common = { commandId: f.commandId, energyWh: "0" };
        await events.process(
          "charger-a",
          f.event("START_RESULT", {
            ...common,
            outcome: "SUCCEEDED",
            didEnergize: true,
            connectorOccupied: true,
            powerW: "20000",
          }),
        );
        await events.process(
          "charger-a",
          f.event("START_RESULT", {
            ...common,
            outcome: "FAILED",
            didEnergize: false,
            connectorOccupied: false,
          }),
        );
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE session_id=?", [
            f.sessionId,
          ]),
        );
        assert.equal(
          (
            await one(
              pool,
              "SELECT needs_review FROM charging_session WHERE session_id=?",
              [f.sessionId],
            )
          ).needs_review,
          1,
        );
      },
    );
    await t.test(
      "DDL resume validates an already added column and migration checksum drift fails closed",
      async () => {
        const saved = await one(
          pool,
          "SELECT * FROM schema_migration_step WHERE migration='003-incident-provenance.sql' AND step=0",
        );
        await rows(
          pool,
          "DELETE FROM schema_migration_step WHERE migration='003-incident-provenance.sql' AND step=0",
        );
        await migrate(pool);
        assert.equal(
          (
            await one(
              pool,
              "SELECT checksum FROM schema_migration_step WHERE migration='003-incident-provenance.sql' AND step=0",
            )
          ).checksum,
          saved.checksum,
        );
        await rows(
          pool,
          "UPDATE schema_migration_step SET checksum=? WHERE migration='003-incident-provenance.sql' AND step=0",
          ["0".repeat(64)],
        );
        try {
          await assert.rejects(migrate(pool), /checksum mismatch/);
        } finally {
          await rows(
            pool,
            "UPDATE schema_migration_step SET checksum=? WHERE migration='003-incident-provenance.sql' AND step=0",
            [saved.checksum],
          );
        }
      },
    );
    await t.test(
      "audit requires ADMIN plus flag and excludes free text details",
      async () => {
        await assert.rejects(
          m.audit(
            { ...admin, auditRead: false },
            { from: iso(clock - 86400000), to: iso(clock + 86400000) },
          ),
          { code: "ACCESS_DENIED" },
        );
        const audit = await m.audit(admin, {
          from: iso(clock - 86400000),
          to: iso(clock + 86400000),
          stationId,
        });
        assert.ok(audit.items.length > 0);
        assert.ok(
          audit.items.every((x) => !("details" in x) && !("reason" in x)),
        );
      },
    );
  },
);
