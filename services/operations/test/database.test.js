import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPool, migrate, rows, one } from "../src/db.js";
import { Operations } from "../src/operations.js";
import { DeviceEvents } from "../src/events.js";
import { Workers } from "../src/workers.js";
import { iso, sqlTime } from "../src/domain.js";

test(
  "MySQL transaction, race and delayed evidence regressions",
  { skip: process.env.OPS_TEST_DB !== "1" },
  async (t) => {
    const pool = createPool();
    await migrate(pool);
    const prefix = `test-${randomUUID().slice(0, 8)}`,
      stationId = `${prefix}-station`,
      ports = [`${prefix}-a`, `${prefix}-b`];
    let clock = Math.ceil(Date.now() / 1800000) * 1800000 - 60000;
    const start = clock + 60000,
      end = start + 3600000;
    const ops = new Operations(pool, { now: () => clock }),
      events = new DeviceEvents(ops);
    // The fixture clock advances past expiry. Restrict deadline scans so a
    // concurrently running manual demo retains its own bookings.
    const scopedPool = {
      getConnection: () => pool.getConnection(),
      execute: (sql, args = []) => {
        if (
          sql.startsWith(
            "SELECT session_id FROM charging_session WHERE open_customer",
          )
        ) {
          sql = sql.replace(
            "WHERE open_customer",
            "WHERE station_id=? AND open_customer",
          );
          args = [stationId, ...args];
        }
        if (
          sql.startsWith(
            "SELECT booking_id FROM booking WHERE status='CONFIRMED'",
          )
        ) {
          sql = sql.replace(
            "WHERE status='CONFIRMED'",
            "WHERE station_id=? AND status='CONFIRMED'",
          );
          args = [stationId, ...args];
        }
        return pool.execute(sql, args);
      },
    };
    const scopedOps = Object.assign(Object.create(ops), { pool: scopedPool });
    const customer = (n) => ({
        id: `${prefix}-customer-${n}`,
        role: "CUSTOMER",
      }),
      manager = { id: `${prefix}-manager`, role: "MANAGER" };
    const body = (port = ports[0], a = start, b = end) => ({
      portId: port,
      startAt: iso(a),
      endAt: iso(b),
    });
    await rows(
      pool,
      "INSERT INTO station(station_id,name,address,latitude,longitude,service_status,tariff_revision) VALUES (?,?,?,?,?,?,?)",
      [stationId, "Test", "Test", 10, 106, "AVAILABLE", 1],
    );
    for (let day = 0; day < 7; day++)
      await rows(pool, "INSERT INTO opening_window VALUES (?,?,0,1440)", [
        stationId,
        day,
      ]);
    await rows(
      pool,
      "INSERT INTO station_grant(account_id,station_id) VALUES (?,?)",
      [manager.id, stationId],
    );
    await rows(
      pool,
      "INSERT INTO pillar(pillar_id,station_id,code,label,service_status,created_at) VALUES(?,?,?,'Test','AVAILABLE',?)",
      [`${stationId}-pillar`, stationId, `${stationId}-pillar`, sqlTime(clock)],
    );
    for (let i = 0; i < 2; i++)
      await rows(
        pool,
        "INSERT INTO port(port_id,station_id,pillar_id,code,label,connector_type,rated_power_w,source_id,device_id) VALUES (?,?,?,?,?,?,?,?,?)",
        [
          ports[i],
          stationId,
          `${stationId}-pillar`,
          ports[i],
          `Port ${i}`,
          "Type2",
          "7200",
          i ? "charger-b" : "charger-a",
          `${prefix}-device-${i}`,
        ],
      );
    await rows(pool, "INSERT INTO tariff VALUES (?,?,?,?,?)", [
      `${prefix}-tariff`,
      stationId,
      "3500",
      sqlTime(start - 86400000),
      "seed",
    ]);
    t.after(async () => {
      const bookings = await rows(
        pool,
        "SELECT booking_id FROM booking WHERE station_id=?",
        [stationId],
      );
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
        for (const table of ["port_hold", "meter_reading", "device_command"])
          await rows(pool, `DELETE FROM ${table} WHERE session_id=?`, [
            s.session_id,
          ]);
        await rows(pool, "DELETE FROM outbox WHERE aggregate_id=?", [
          s.session_id,
        ]);
      }
      await rows(pool, "DELETE FROM charging_session WHERE station_id=?", [
        stationId,
      ]);
      for (const b of bookings)
        await rows(pool, "DELETE FROM booking_slot WHERE booking_id=?", [
          b.booking_id,
        ]);
      await rows(pool, "DELETE FROM booking WHERE station_id=?", [stationId]);
      for (const table of ["station_grant", "opening_window", "tariff", "port"])
        await rows(pool, `DELETE FROM ${table} WHERE station_id=?`, [
          stationId,
        ]);
      await rows(pool, "DELETE FROM station WHERE station_id=?", [stationId]);
      await rows(pool, "DELETE FROM device_event WHERE event_id LIKE ?", [
        `${prefix}%`,
      ]);
      await rows(pool, "DELETE FROM request_receipt WHERE actor LIKE ?", [
        `${prefix}%`,
      ]);
      await rows(pool, "DELETE FROM customer_guard WHERE customer_id LIKE ?", [
        `${prefix}%`,
      ]);
      await pool.end();
    });
    let serial = 0;
    const event = (s, patch) => ({
      eventId: `${prefix}-event-${++serial}`,
      deviceId: `${prefix}-device-0`,
      portId: ports[0],
      sessionId: s,
      occurredAt: iso(clock),
      ...patch,
    });
    const commandOf = async (s, kind) =>
      (
        await one(
          pool,
          "SELECT command_id FROM device_command WHERE session_id=? AND kind=?",
          [s, kind],
        )
      ).command_id;
    const heartbeat = async (index = 0) =>
      events.process(
        index ? "charger-b" : "charger-a",
        event(undefined, {
          eventType: "HEARTBEAT",
          portId: ports[index],
          deviceId: `${prefix}-device-${index}`,
        }),
      );

    await t.test(
      "offline booking and START reject without durable side effects; committed retries survive disconnection",
      async () => {
        const a = customer(13);
        const sideEffects = async () => ({
          bookings: (
            await rows(
              pool,
              "SELECT booking_id FROM booking WHERE customer_id=?",
              [a.id],
            )
          ).length,
          slots: (
            await rows(
              pool,
              "SELECT slot_start FROM booking_slot WHERE customer_id=?",
              [a.id],
            )
          ).length,
          sessions: (
            await rows(
              pool,
              "SELECT session_id FROM charging_session WHERE customer_id=?",
              [a.id],
            )
          ).length,
          holds: (
            await rows(
              pool,
              "SELECT h.port_id FROM port_hold h JOIN charging_session s ON s.session_id=h.session_id WHERE s.customer_id=?",
              [a.id],
            )
          ).length,
          commands: (
            await rows(
              pool,
              "SELECT d.command_id FROM device_command d JOIN charging_session s ON s.session_id=d.session_id WHERE s.customer_id=?",
              [a.id],
            )
          ).length,
          outbox: (
            await rows(
              pool,
              "SELECT o.outbox_id FROM outbox o JOIN device_command d ON d.command_id=o.aggregate_id JOIN charging_session s ON s.session_id=d.session_id WHERE s.customer_id=?",
              [a.id],
            )
          ).length,
          receipts: (
            await rows(
              pool,
              "SELECT operation FROM request_receipt WHERE actor=?",
              [a.id],
            )
          ).length,
        });
        const setSignal = (value) =>
          rows(pool, "UPDATE port SET last_signal_at=? WHERE port_id=?", [
            value,
            ports[1],
          ]);
        const detail = () =>
          ops.stationDetail(stationId, {
            startAt: iso(start),
            endAt: iso(end),
          });
        const empty = await sideEffects();
        for (const signal of [null, sqlTime(clock - 120001)]) {
          await setSignal(signal);
          const p = (await detail()).ports.find((p) => p.portId === ports[1]);
          assert.equal(p.serviceStatus, "AVAILABLE");
          assert.equal(p.disconnected, true);
          assert.equal(p.readyToStart, false);
          assert.deepEqual(p.bookableIntervals, []);
          await assert.rejects(
            () => ops.createBooking(a, "offline-book", body(ports[1])),
            { code: "PORT_OFFLINE" },
          );
          assert.deepEqual(await sideEffects(), empty);
        }
        await setSignal(sqlTime(clock - 120000));
        const boundaryPort = (await detail()).ports.find(
          (p) => p.portId === ports[1],
        );
        assert.equal(boundaryPort.disconnected, false);
        assert.equal(boundaryPort.readyToStart, true);
        assert.equal(boundaryPort.bookableIntervals.length, 1);
        const booked = await ops.createBooking(
          a,
          "online-book",
          body(ports[1]),
        );
        await setSignal(null);
        assert.deepEqual(
          await new Operations(pool, { now: () => clock }).createBooking(
            a,
            "online-book",
            body(ports[1]),
          ),
          booked,
        );
        clock = start + 1000;
        const quote = await ops.startQuote(a, booked.body.bookingId);
        const startBody = { acceptedTariffVersion: quote.tariffVersion };
        const beforeStart = await sideEffects();
        for (const signal of [null, sqlTime(clock - 120001)]) {
          await setSignal(signal);
          await assert.rejects(
            () =>
              ops.start(a, booked.body.bookingId, "offline-start", startBody),
            { code: "PORT_OFFLINE" },
          );
          assert.deepEqual(await sideEffects(), beforeStart);
        }
        await heartbeat(1);
        const started = await ops.start(
          a,
          booked.body.bookingId,
          "online-start",
          startBody,
        );
        await setSignal(null);
        assert.deepEqual(
          await new Operations(pool, { now: () => clock }).start(
            a,
            booked.body.bookingId,
            "online-start",
            startBody,
          ),
          started,
        );
        await events.process(
          "charger-b",
          event(started.body.sessionId, {
            portId: ports[1],
            deviceId: `${prefix}-device-1`,
            eventType: "START_RESULT",
            commandId: started.body.commandId,
            outcome: "FAILED",
            didEnergize: false,
            connectorOccupied: false,
          }),
        );
        await ops.cancel(a, booked.body.bookingId, "cancel", {});
        clock = start - 60000;
      },
    );
    // Booking and START require current device connectivity, not only configuration.
    await heartbeat(0);
    await heartbeat(1);

    await t.test(
      "concurrent retries with the same key return one committed receipt",
      async () => {
        const outcomes = await Promise.allSettled([
          ops.createBooking(customer(12), "concurrent-key", body(ports[1])),
          ops.createBooking(customer(12), "concurrent-key", body(ports[1])),
        ]);
        assert.equal(
          outcomes.filter((result) => result.status === "fulfilled").length,
          2,
        );
        assert.deepEqual(outcomes[0].value, outcomes[1].value);
        await ops.cancel(
          customer(12),
          outcomes[0].value.body.bookingId,
          "cancel",
          {},
        );
      },
    );

    await t.test(
      "parallel requests cannot double-book port or customer; all slots roll back",
      async () => {
        const settled = await Promise.allSettled([
          ops.createBooking(customer(1), "race-a", body()),
          ops.createBooking(customer(2), "race-b", body()),
        ]);
        assert.equal(settled.filter((x) => x.status === "fulfilled").length, 1);
        assert.equal(
          settled.find((x) => x.status === "rejected").reason.code,
          "SLOT_CONFLICT",
        );
        const winner = settled.find((x) => x.status === "fulfilled").value.body;
        const saved = await one(
          pool,
          "SELECT * FROM booking WHERE booking_id=?",
          [winner.bookingId],
        );
        assert.equal(
          (
            await rows(pool, "SELECT * FROM booking_slot WHERE port_id=?", [
              ports[0],
            ])
          ).length,
          2,
        );
        await assert.rejects(
          () =>
            ops.createBooking(
              { id: saved.customer_id, role: "CUSTOMER" },
              "customer-conflict",
              body(ports[1]),
            ),
          { status: 409, code: "CUSTOMER_SLOT_CONFLICT" },
        );
        await assert.rejects(
          () => ops.createBooking(
            { id: saved.customer_id, role: "CUSTOMER" },
            "same-port-conflict",
            body(ports[0]),
          ),
          { status: 409, code: "CUSTOMER_SLOT_CONFLICT" },
        );
        assert.equal(
          (
            await rows(pool, "SELECT * FROM booking_slot WHERE port_id=?", [
              ports[1],
            ])
          ).length,
          0,
        );
        await ops.cancel(
          { id: saved.customer_id, role: "CUSTOMER" },
          winner.bookingId,
          "cancel",
          {},
        );
      },
    );
    await t.test(
      "committed idempotency receipt survives new service instance and checks ownership",
      async () => {
        const a = await ops.createBooking(customer(3), "stable", body());
        const restarted = new Operations(pool, { now: () => clock });
        assert.deepEqual(
          await restarted.createBooking(customer(3), "stable", body()),
          a,
        );
        await assert.rejects(
          () => ops.createBooking(customer(3), "stable", body(ports[1])),
          { code: "KEY_REUSED" },
        );
        await assert.rejects(
          () => ops.cancel(customer(4), a.body.bookingId, "cancel", {}),
          { code: "NOT_FOUND" },
        );
        await ops.cancel(customer(3), a.body.bookingId, "cancel", {});
      },
    );
    let booking, session;
    await t.test(
      "START serializes tariff update and captures exactly the accepted version",
      async () => {
        booking = (await ops.createBooking(customer(5), "book", body())).body;
        clock = start + 1000;
        const quote = await ops.startQuote(customer(5), booking.bookingId);
        const race = await Promise.allSettled([
          ops.start(customer(5), booking.bookingId, "start", {
            acceptedTariffVersion: quote.tariffVersion,
          }),
          ops.tariff(manager, stationId, "price", {
            priceVndPerKwh: "5000",
            expectedRevision: 1,
          }),
        ]);
        assert.equal(race[1].status, "fulfilled");
        if (race[0].status === "fulfilled") {
          session = race[0].value.body;
          assert.equal(
            (await ops.sessionDetail(customer(5), session.sessionId))
              .priceVndPerKwh,
            "3500",
          );
        } else {
          assert.equal(race[0].reason.code, "PRICE_CHANGED");
          const updated = await ops.startQuote(customer(5), booking.bookingId);
          session = (
            await ops.start(
              customer(5),
              booking.bookingId,
              "start-after-change",
              { acceptedTariffVersion: updated.tariffVersion },
            )
          ).body;
          assert.equal(
            (await ops.sessionDetail(customer(5), session.sessionId))
              .priceVndPerKwh,
            "5000",
          );
        }
        await assert.rejects(
          () =>
            ops.createBooking(
              customer(5),
              "active",
              body(ports[1], end, end + 1800000),
            ),
          { code: "ACTIVE_SESSION" },
        );
        await assert.rejects(
          () => ops.sessionDetail(customer(6), session.sessionId),
          { code: "NOT_FOUND" },
        );
      },
    );
    let startedEvent;
    await t.test(
      "source binding, event idempotency and meter reordering are checked",
      async () => {
        startedEvent = event(session.sessionId, {
          eventType: "START_RESULT",
          commandId: session.commandId,
          outcome: "SUCCEEDED",
          didEnergize: true,
          connectorOccupied: true,
          energyWh: "0",
        });
        await assert.rejects(() => events.process("charger-b", startedEvent), {
          code: "SOURCE_BINDING_MISMATCH",
        });
        assert.equal(
          (await events.process("charger-a", startedEvent)).status,
          200,
        );
        assert.equal(
          (await events.process("charger-a", startedEvent)).status,
          200,
        );
        clock += 10000;
        assert.equal(
          (
            await events.process(
              "charger-a",
              event(session.sessionId, {
                eventType: "METER",
                sequence: 2,
                energyWh: "10",
                powerW: "3600",
              }),
            )
          ).status,
          200,
        );
        const latest = clock;
        assert.equal(
          (
            await events.process(
              "charger-a",
              event(session.sessionId, {
                eventType: "METER",
                sequence: 1,
                energyWh: "5",
                powerW: "3600",
                occurredAt: iso(clock - 5000),
              }),
            )
          ).status,
          200,
        );
        assert.equal(
          (await ops.sessionDetail(customer(5), session.sessionId)).energyWh,
          "10",
        );
        clock = latest;
      },
    );
    await t.test(
      "stop and early handover retain port until delayed final reading; creates one durable snapshot",
      async () => {
        const stopped = (
          await ops.stop(customer(5), session.sessionId, "stop", {})
        ).body;
        clock += 10000;
        const result = event(session.sessionId, {
          eventType: "STOP_RESULT",
          commandId: stopped.commandId,
          outcome: "SUCCEEDED",
          didEnergize: true,
          connectorOccupied: true,
        });
        assert.equal((await events.process("charger-a", result)).status, 200);
        assert.equal(
          (await ops.sessionDetail(customer(5), session.sessionId)).status,
          "VERIFY_PENDING",
        );
        const handover = event(session.sessionId, {
          eventType: "HANDOVER",
          connectorOccupied: false,
        });
        assert.equal((await events.process("charger-a", handover)).status, 200);
        assert.ok(
          await one(pool, "SELECT * FROM port_hold WHERE port_id=?", [
            ports[0],
          ]),
        );
        assert.equal(
          (
            await rows(
              pool,
              "SELECT * FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
              [session.sessionId],
            )
          ).length,
          0,
        );
        const final = event(session.sessionId, {
          eventType: "METER",
          sequence: 3,
          energyWh: "20",
          powerW: "0",
          final: true,
        });
        assert.equal((await events.process("charger-a", final)).status, 200);
        assert.equal(
          (await ops.sessionDetail(customer(5), session.sessionId)).status,
          "COMPLETED",
        );
        assert.equal(
          await one(pool, "SELECT * FROM port_hold WHERE port_id=?", [
            ports[0],
          ]),
          undefined,
        );
        assert.equal(
          (await ops.bookingDetail(customer(5), booking.bookingId)).status,
          "COMPLETED",
        );
        const snapshot = await one(
          pool,
          "SELECT * FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
          [session.sessionId],
        );
        assert.ok(snapshot);
        await events.process("charger-a", result);
        await events.process("charger-a", final);
        assert.equal(
          (
            await rows(
              pool,
              "SELECT * FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
              [session.sessionId],
            )
          ).length,
          1,
        );
      },
    );
    await t.test(
      "expired worker lease is recoverable with stable immutable payload",
      async () => {
        const work = await one(
          pool,
          "SELECT * FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
          [session.sessionId],
        );
        await rows(
          pool,
          "UPDATE outbox SET status='LEASED',lease_token='crashed',lease_until=?,next_attempt_at='1970-01-01 00:00:00' WHERE outbox_id=?",
          [sqlTime(clock - 1000), work.outbox_id],
        );
        const workers = new Workers(scopedOps, events, {
          env: { INTERNAL_KEY: "k".repeat(32) },
        });
        const claimed = await workers.claim();
        assert.ok(claimed);
        assert.equal(claimed.outbox_id, work.outbox_id);
        assert.notEqual(claimed.lease_token, "crashed");
        assert.equal(claimed.payload.sessionId, session.sessionId);
        assert.equal(claimed.payload.energyWh, "20");
        await workers.complete(
          { ...claimed, lease_token: "crashed" },
          "DELIVERED",
        );
        assert.equal(
          (
            await one(pool, "SELECT status FROM outbox WHERE outbox_id=?", [
              work.outbox_id,
            ])
          ).status,
          "LEASED",
        );
        await workers.complete(claimed, "DELIVERED");
      },
    );
    await t.test(
      "adjacent slots are valid; authorized manager scope is enforced",
      async () => {
        clock = start - 60000;
        await heartbeat(0);
        const first = (
          await ops.createBooking(
            customer(7),
            "adjacent-1",
            body(ports[0], start, start + 1800000),
          )
        ).body;
        const second = (
          await ops.createBooking(
            customer(7),
            "adjacent-2",
            body(ports[0], start + 1800000, end),
          )
        ).body;
        assert.equal(
          (await ops.saleDetail(manager, first.bookingId)).booking.bookingId,
          first.bookingId,
        );
        await assert.rejects(
          () =>
            ops.saleDetail(
              { id: `${prefix}-other-manager`, role: "MANAGER" },
              first.bookingId,
            ),
          { code: "NOT_FOUND" },
        );
        await ops.cancel(customer(7), first.bookingId, "cancel-1", {});
        await ops.cancel(customer(7), second.bookingId, "cancel-2", {});
      },
    );
    await t.test(
      "failed START releases only on negative energy and occupancy proof, then allows a new quoted attempt",
      async () => {
        clock = start - 60000;
        await heartbeat(0);
        const b = (await ops.createBooking(customer(8), "book", body())).body;
        clock = start + 1000;
        const quote = await ops.startQuote(customer(8), b.bookingId);
        const first = (
          await ops.start(customer(8), b.bookingId, "first", {
            acceptedTariffVersion: quote.tariffVersion,
          })
        ).body;
        const failed = event(first.sessionId, {
          eventType: "START_RESULT",
          commandId: first.commandId,
          outcome: "FAILED",
          didEnergize: false,
          connectorOccupied: true,
        });
        await events.process("charger-a", failed);
        assert.equal(
          (await ops.sessionDetail(customer(8), first.sessionId)).status,
          "VERIFY_PENDING",
        );
        const unstarted = await ops.sessionDetail(customer(8), first.sessionId);
        assert.equal(unstarted.canRequestStop, false);
        assert.equal(unstarted.stopRequested, false);
        await assert.rejects(
          () => ops.stop(customer(8), first.sessionId, "unstarted-stop", {}),
          { code: "START_PENDING" },
        );
        assert.equal(
          (
            await rows(
              pool,
              "SELECT command_id FROM device_command WHERE session_id=? AND kind='STOP'",
              [first.sessionId],
            )
          ).length,
          0,
        );
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE port_id=?", [
            ports[0],
          ]),
        );
        await assert.rejects(
          () =>
            ops.start(customer(8), b.bookingId, "blocked", {
              acceptedTariffVersion: quote.tariffVersion,
            }),
          { code: "ACTIVE_SESSION" },
        );
        await events.process(
          "charger-a",
          event(first.sessionId, {
            eventType: "HANDOVER",
            connectorOccupied: false,
          }),
        );
        assert.equal(
          (await ops.sessionDetail(customer(8), first.sessionId)).status,
          "START_FAILED",
        );
        assert.equal(
          await one(pool, "SELECT 1 FROM port_hold WHERE port_id=?", [
            ports[0],
          ]),
          undefined,
        );
        const second = (
          await ops.start(customer(8), b.bookingId, "second", {
            acceptedTariffVersion: quote.tariffVersion,
          })
        ).body;
        assert.notEqual(second.sessionId, first.sessionId);
        await events.process(
          "charger-a",
          event(second.sessionId, {
            eventType: "START_RESULT",
            commandId: second.commandId,
            outcome: "FAILED",
            didEnergize: false,
            connectorOccupied: false,
          }),
        );
        await ops.cancel(customer(8), b.bookingId, "cancel", {});
      },
    );
    await t.test(
      "uncertain START stays occupied after deadline and booking expiry",
      async () => {
        clock = start - 60000;
        await heartbeat(0);
        const b = (await ops.createBooking(customer(9), "book", body())).body;
        clock = start + 1000;
        const quote = await ops.startQuote(customer(9), b.bookingId);
        const s = (
          await ops.start(customer(9), b.bookingId, "start", {
            acceptedTariffVersion: quote.tariffVersion,
          })
        ).body;
        clock = end + 1000;
        const workers = new Workers(scopedOps, events, {
          env: { INTERNAL_KEY: "k".repeat(32) },
        });
        await workers.deadlines();
        assert.equal(
          (await ops.sessionDetail(customer(9), s.sessionId)).status,
          "VERIFY_PENDING",
        );
        assert.equal(
          (await ops.bookingDetail(customer(9), b.bookingId)).status,
          "CONFIRMED",
        );
        assert.ok(
          await one(pool, "SELECT 1 FROM port_hold WHERE port_id=?", [
            ports[0],
          ]),
        );
        assert.equal(
          (
            await rows(pool, "SELECT * FROM booking_slot WHERE booking_id=?", [
              b.bookingId,
            ])
          ).length,
          2,
        );
        const lateFailure = event(s.sessionId, {
          eventType: "START_RESULT",
          commandId: s.commandId,
          outcome: "FAILED",
          didEnergize: false,
          connectorOccupied: false,
          occurredAt: iso(start + 1000),
        });
        await events.process("charger-a", lateFailure);
        assert.equal(
          (await ops.bookingDetail(customer(9), b.bookingId)).status,
          "EXPIRED",
        );
        assert.equal(
          await one(pool, "SELECT 1 FROM port_hold WHERE port_id=?", [
            ports[0],
          ]),
          undefined,
        );
      },
    );
    await t.test(
      "changed logical event cannot overwrite verified final energy",
      async () => {
        const altered = { ...startedEvent, energyWh: "99" };
        assert.equal((await events.process("charger-a", altered)).status, 409);
        const current = await ops.sessionDetail(customer(5), session.sessionId);
        assert.equal(current.energyWh, "20");
        assert.equal(current.status, "COMPLETED");
        assert.equal(current.needsReview, true);
        const snapshot = await one(
          pool,
          "SELECT payload FROM outbox WHERE kind='SessionFinalized.v1' AND aggregate_id=?",
          [session.sessionId],
        );
        assert.equal(
          (typeof snapshot.payload === "string"
            ? JSON.parse(snapshot.payload)
            : snapshot.payload
          ).energyWh,
          "20",
        );
      },
    );
    await t.test(
      "handover before verified stop cannot release port; later valid handover can",
      async () => {
        clock = start - 60000;
        await heartbeat(0);
        const b = (await ops.createBooking(customer(10), "book", body())).body;
        clock = start + 1000;
        const quote = await ops.startQuote(customer(10), b.bookingId);
        const s = (
          await ops.start(customer(10), b.bookingId, "start", {
            acceptedTariffVersion: quote.tariffVersion,
          })
        ).body;
        await events.process(
          "charger-a",
          event(s.sessionId, {
            eventType: "START_RESULT",
            commandId: s.commandId,
            outcome: "SUCCEEDED",
            didEnergize: true,
            connectorOccupied: true,
            energyWh: "0",
          }),
        );
        clock += 10000;
        await events.process(
          "charger-a",
          event(s.sessionId, {
            eventType: "HANDOVER",
            connectorOccupied: false,
          }),
        );
        const stop = (await ops.stop(customer(10), s.sessionId, "stop", {}))
          .body;
        clock += 10000;
        await events.process(
          "charger-a",
          event(s.sessionId, {
            eventType: "STOP_RESULT",
            commandId: stop.commandId,
            outcome: "SUCCEEDED",
            energyWh: "20",
            final: true,
          }),
        );
        assert.equal(
          (await ops.sessionDetail(customer(10), s.sessionId)).status,
          "COMPLETED",
        );
        assert.ok(
          await one(pool, "SELECT * FROM port_hold WHERE port_id=?", [
            ports[0],
          ]),
        );
        assert.equal(
          (await ops.bookingDetail(customer(10), b.bookingId)).status,
          "IN_USE",
        );
        clock += 1000;
        await events.process(
          "charger-a",
          event(s.sessionId, {
            eventType: "HANDOVER",
            connectorOccupied: false,
          }),
        );
        assert.equal(
          await one(pool, "SELECT * FROM port_hold WHERE port_id=?", [
            ports[0],
          ]),
          undefined,
        );
        assert.equal(
          (await ops.bookingDetail(customer(10), b.bookingId)).status,
          "COMPLETED",
        );
      },
    );
    await t.test(
      "START waiting for tariff writer cannot accept a stale repeatable-read snapshot",
      async () => {
        clock = start - 60000;
        await heartbeat(0);
        const b = (await ops.createBooking(customer(11), "book", body())).body;
        clock = start + 2000;
        const quote = await ops.startQuote(customer(11), b.bookingId);
        const writer = await pool.getConnection();
        await writer.beginTransaction();
        await one(
          writer,
          "SELECT * FROM station WHERE station_id=? FOR UPDATE",
          [stationId],
        );
        let reached;
        const waiting = new Promise((resolve) => {
          reached = resolve;
        });
        const original = ops.station.bind(ops);
        ops.station = async (c, id) => {
          reached();
          return original(c, id);
        };
        const outcome = ops
          .start(customer(11), b.bookingId, "stale-price", {
            acceptedTariffVersion: quote.tariffVersion,
          })
          .then(
            (value) => ({ value }),
            (error) => ({ error }),
          );
        await waiting;
        try {
          await rows(writer, "INSERT INTO tariff VALUES (?,?,?,?,?)", [
            `${prefix}-newer`,
            stationId,
            "6000",
            sqlTime(clock),
            manager.id,
          ]);
          await rows(
            writer,
            "UPDATE station SET tariff_revision=tariff_revision+1 WHERE station_id=?",
            [stationId],
          );
          await writer.commit();
        } finally {
          writer.release();
          ops.station = original;
        }
        const result = await outcome;
        assert.equal(result.error?.code, "PRICE_CHANGED");
        assert.equal(result.error?.details.priceVndPerKwh, "6000");
      },
    );
    await t.test(
      "contradictory meter evidence still permits one STOP, and stop proof prevents new commands",
      async () => {
        clock = start - 60000;
        await heartbeat(1);
        const a = customer(14);
        const b = (await ops.createBooking(a, "book", body(ports[1]))).body;
        clock = start + 1000;
        const quote = await ops.startQuote(a, b.bookingId);
        const accepted = (
          await ops.start(a, b.bookingId, "start", {
            acceptedTariffVersion: quote.tariffVersion,
          })
        ).body;
        const pending = await ops.sessionDetail(a, accepted.sessionId);
        assert.equal(pending.canRequestStop, false);
        assert.equal(pending.stopRequested, false);
        await assert.rejects(
          () => ops.stop(a, accepted.sessionId, "too-early", {}),
          { code: "START_PENDING" },
        );
        const send = (patch) =>
          events.process(
            "charger-b",
            event(accepted.sessionId, {
              portId: ports[1],
              deviceId: `${prefix}-device-1`,
              ...patch,
            }),
          );
        await send({
          eventType: "START_RESULT",
          commandId: accepted.commandId,
          outcome: "SUCCEEDED",
          didEnergize: true,
          connectorOccupied: true,
          energyWh: "0",
        });
        clock += 1000;
        await send({
          eventType: "METER",
          sequence: 1,
          energyWh: "10",
          powerW: "3600",
        });
        clock += 1000;
        const contradiction = await send({
          eventType: "METER",
          sequence: 2,
          energyWh: "5",
          powerW: "3600",
        });
        assert.equal(contradiction.body.code, "METER_SEQUENCE_CONFLICT");
        const uncertain = await ops.sessionDetail(a, accepted.sessionId);
        assert.equal(uncertain.status, "VERIFY_PENDING");
        assert.equal(uncertain.canRequestStop, true);
        assert.equal(uncertain.stopRequested, false);
        const stopped = await ops.stop(a, accepted.sessionId, "stop", {});
        assert.equal(stopped.status, 202);
        const requested = await ops.sessionDetail(a, accepted.sessionId);
        assert.equal(requested.canRequestStop, false);
        assert.equal(requested.stopRequested, true);
        assert.deepEqual(
          await ops.stop(a, accepted.sessionId, "stop", {}),
          stopped,
        );
        assert.equal(
          (await ops.stop(a, accepted.sessionId, "another-stop", {})).body
            .commandId,
          stopped.body.commandId,
        );
        const stopCount = async () =>
          (
            await rows(
              pool,
              "SELECT command_id FROM device_command WHERE session_id=? AND kind='STOP'",
              [accepted.sessionId],
            )
          ).length;
        assert.equal(await stopCount(), 1);
        assert.equal(
          (
            await rows(
              pool,
              "SELECT outbox_id FROM outbox WHERE kind='COMMAND' AND aggregate_id=?",
              [stopped.body.commandId],
            )
          ).length,
          1,
        );
        clock += 1000;
        await send({
          eventType: "STOP_RESULT",
          commandId: stopped.body.commandId,
          outcome: "SUCCEEDED",
        });
        const verifiedStop = await ops.sessionDetail(a, accepted.sessionId);
        assert.ok(verifiedStop.endedAt);
        assert.equal(verifiedStop.canRequestStop, false);
        assert.equal(verifiedStop.stopRequested, true);
        assert.deepEqual(
          await ops.stop(a, accepted.sessionId, "stop", {}),
          stopped,
        );
        assert.equal(
          (await ops.stop(a, accepted.sessionId, "after-proof", {})).body
            .commandId,
          stopped.body.commandId,
        );
        assert.equal(await stopCount(), 1);

        // Defensive state: stop proof may exist even if its old command is absent.
        await rows(
          pool,
          "DELETE FROM outbox WHERE kind='COMMAND' AND aggregate_id=?",
          [stopped.body.commandId],
        );
        await rows(pool, "DELETE FROM device_command WHERE command_id=?", [
          stopped.body.commandId,
        ]);
        const withoutCommand = await ops.sessionDetail(a, accepted.sessionId);
        assert.equal(withoutCommand.canRequestStop, false);
        assert.equal(withoutCommand.stopRequested, false);
        assert.equal(
          (await ops.stop(a, accepted.sessionId, "no-new-command", {})).status,
          200,
        );
        assert.equal(await stopCount(), 0);
        assert.equal(
          (
            await rows(
              pool,
              "SELECT o.outbox_id FROM outbox o JOIN device_command d ON d.command_id=o.aggregate_id WHERE d.session_id=? AND d.kind='STOP'",
              [accepted.sessionId],
            )
          ).length,
          0,
        );
      },
    );
  },
);
