import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { exchangeDemo } from "../src/demo.js";
import { createRfidHandlers } from "../src/rfid.js";
import { Operations } from "../src/operations.js";

const TOKEN = "test-device-token";
const hmac = (v) => createHmac("sha256", TOKEN).update(v).digest("hex");
const NOW = Date.parse("2026-12-26T16:30:00Z");

function makePairConn({ pairRow, cardsByHash = new Map(), cardsByCustomer = new Map(), audits = [], notices = [] }) {
  return {
    query: async () => [[]],
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
    execute: async (sql, args = []) => {
      if (sql.startsWith("SELECT * FROM iot_card WHERE customer_id=?"))
        return [[cardsByCustomer.get(args[0])].filter(Boolean)];
      if (sql.startsWith("UPDATE port SET last_signal_at")) return [{}];
      if (sql.includes("FROM charging_session s JOIN port_hold")) return [[]];
      if (sql.startsWith("SELECT service_status FROM station")) return [[{ service_status: "AVAILABLE" }]];
      if (sql.startsWith("SELECT service_status FROM pillar")) return [[{ service_status: "MAINTENANCE" }]];
      if (sql.startsWith("SELECT job_id,mode,state FROM maintenance_job")) return [[{ job_id: "j1", mode: "MAINTENANCE", state: "ACTIVE" }]];
      if (sql.includes("FROM iot_notice")) return [[]];
      if (sql.startsWith("SELECT * FROM iot_pair WHERE port_id=?")) return [pairRow ? [pairRow] : []];
      if (sql.startsWith("INSERT IGNORE INTO iot_scan")) return [{ affectedRows: 1 }];
      if (sql.startsWith("SELECT * FROM iot_card WHERE card_hash=?")) {
        const hit = cardsByHash.get(args[0]);
        return [hit ? [hit] : []];
      }
      if (sql.startsWith("DELETE FROM iot_card WHERE customer_id=?")) {
        const existing = cardsByCustomer.get(args[0]);
        if (existing) {
          cardsByHash.delete(existing.card_hash);
          cardsByCustomer.delete(args[0]);
        }
        return [{ affectedRows: existing ? 1 : 0 }];
      }
      if (sql.startsWith("INSERT INTO iot_card")) {
        assert.match(sql,/'PENDING_ACTIVATION'/);
        const row = { card_hash: args[0], customer_id: args[1], tariff_version: args[2], status: "PENDING_ACTIVATION", disabled_reason: null };
        cardsByHash.set(row.card_hash, row);
        cardsByCustomer.set(row.customer_id, row);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE iot_pair SET state='CONFLICT'")) {
        if (pairRow) {
          pairRow.state = "CONFLICT";
          pairRow.message = args[0];
        }
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE iot_pair SET state='PAIRED'")) {
        if (pairRow) {
          pairRow.state = "PAIRED";
          pairRow.message = args[0];
        }
        return [{ affectedRows: 1 }];
      }
      return [[]];
    },
  };
}

test("exchangeDemo tap-to-pair ASSIGN, REPLACE, and PAIR_CONFLICT while pillar is in maintenance", async () => {
  const audits = [];
  const notices = [];
  const ops = {
    now: () => NOW,
    currentTariff: async () => ({ tariffVersion: "tv-1" }),
    audit: async (_c, actor, action, id, details) => audits.push({ actor, action, id, details }),
    smart: { notify: async (_c, n) => notices.push(n) },
  };
  const port = { device_id: "esp32s3-001", port_id: "esp-demo-01", station_id: "station-1", pillar_id: "station-1-legacy", service_status: "AVAILABLE" };

  // 1. ASSIGN new card to cust-2 while pillar is in maintenance
  const cardsByHash = new Map();
  const cardsByCustomer = new Map();
  const pairAssign = { port_id: "esp-demo-01", customer_id: "cust-2", mode: "ASSIGN", state: "WAITING", expires_at: new Date(NOW + 60000) };
  const c1 = makePairConn({ pairRow: pairAssign, cardsByHash, cardsByCustomer });

  const pollReply = await exchangeDemo(c1, ops, {}, port, { type: "POLL" }, { fire_open: false }, false, TOKEN);
  assert.equal(pollReply.pillarDisabled, true);
  assert.equal(pollReply.pillarMaintenance, false);
  assert.equal(pollReply.lcdLine1, "Cap the RFID");
  assert.equal(pollReply.cardWaitMs, 60000);

  const assignReply = await exchangeDemo(
    c1,
    ops,
    {},
    port,
    { type: "RFID_SCAN", value: "AABBCCDD", bootId: "b1", sequence: 1 },
    { fire_open: false },
    false,
    TOKEN,
  );
  assert.equal(assignReply.scanResult, "PAIRED");
  assert.equal(pairAssign.state, "PAIRED");
  assert.equal(cardsByCustomer.get("cust-2").card_hash, hmac("AABBCCDD"));
  assert.equal(audits.at(-1).action, "RFID_CARD_PAIRED");
  assert.equal(notices.at(-1).accountId, "cust-2");

  // 2. PAIR_CONFLICT does not steal cust-2's card for cust-3
  const pairConflict = { port_id: "esp-demo-01", customer_id: "cust-3", mode: "ASSIGN", state: "WAITING", expires_at: new Date(NOW + 60000) };
  const c2 = makePairConn({ pairRow: pairConflict, cardsByHash, cardsByCustomer });
  const conflictReply = await exchangeDemo(
    c2,
    ops,
    {},
    port,
    { type: "RFID_SCAN", value: "AABBCCDD", bootId: "b1", sequence: 2 },
    { fire_open: false },
    false,
    TOKEN,
  );
  assert.equal(conflictReply.scanResult, "PAIR_CONFLICT");
  assert.equal(pairConflict.state, "CONFLICT");
  assert.equal(cardsByCustomer.get("cust-2").card_hash, hmac("AABBCCDD"));
  assert.equal(cardsByCustomer.get("cust-3"), undefined);

  // 3. REPLACE cust-2's card with new UID
  const pairReplace = { port_id: "esp-demo-01", customer_id: "cust-2", mode: "REPLACE", state: "WAITING", expires_at: new Date(NOW + 60000) };
  const c3 = makePairConn({ pairRow: pairReplace, cardsByHash, cardsByCustomer });
  const replaceReply = await exchangeDemo(
    c3,
    ops,
    {},
    port,
    { type: "RFID_SCAN", value: "11223344", bootId: "b1", sequence: 3 },
    { fire_open: false },
    false,
    TOKEN,
  );
  assert.equal(replaceReply.scanResult, "PAIRED");
  assert.equal(cardsByCustomer.get("cust-2").card_hash, hmac("11223344"));
  assert.equal(cardsByHash.has(hmac("AABBCCDD")), false);
  assert.equal(notices.at(-1).title, "Thẻ RFID đã được thay đổi");

  const conn = makePairConn({ cardsByHash, cardsByCustomer });
  const { unlinkCard } = createRfidHandlers({ ...ops, pool: { getConnection: async () => conn } });
  const admin = { role: "ADMIN", id: "admin-1" };
  const snapshot = { cardMask: "••••" + hmac("11223344").slice(-6), updatedAt: null };
  await assert.rejects(unlinkCard({ role: "CUSTOMER" }, "cust-2", snapshot), { code: "ACCESS_DENIED" });
  await assert.rejects(unlinkCard(admin, "cust-2", { ...snapshot, updatedAt: "stale" }), { code: "CARD_CHANGED" });
  assert.equal(cardsByCustomer.has("cust-2"), true);
  await unlinkCard(admin, "cust-2", snapshot);
  assert.equal(cardsByCustomer.has("cust-2"), false);
  assert.equal(audits.at(-1).action, "RFID_CARD_UNLINKED");
  const pairRow = { ...pairAssign, customer_id: "cust-3", state: "WAITING" };
  const reply = await exchangeDemo(makePairConn({ pairRow, cardsByHash, cardsByCustomer }), ops, {}, port,
    { type: "RFID_SCAN", value: "11223344", bootId: "b1", sequence: 4 }, { fire_open: false }, false, TOKEN);
  assert.equal(reply.scanResult, "PAIRED");
  assert.equal(cardsByHash.get(hmac("11223344")).customer_id, "cust-3");

  // Normal scans after pairing, with the reader back in service.
  let session;
  const reader = makePairConn({ cardsByHash, cardsByCustomer });
  const execute = reader.execute;
  reader.execute = async (sql, args) => {
    if (sql.includes("FROM charging_session s JOIN port_hold")) return [session ? [session] : []];
    if (sql.includes("FROM maintenance_job")) return [[]];
    if (sql.includes("FROM pillar")) return [[{ service_status: "AVAILABLE" }]];
    return execute(sql, args);
  };
  const starts = [];
  const scanOps = {
    ...ops, rfidDeadline: () => NOW + 30000,
    lockBooking: async () => ({ station: {}, booking: { status: "CONFIRMED" } }),
    availability: async () => ({ serviceStatus: "AVAILABLE", openNow: true }),
    queueCommand: async (_c, s, kind) => { starts.push([s.customer_id, kind]); return "cmd1"; },
  };
  const scan = sequence => exchangeDemo(reader, scanOps, {}, port,
    { type: "RFID_SCAN", value: "11223344", bootId: "b1", sequence }, { fire_open: false }, false, TOKEN);
  assert.equal((await scan(5)).scanResult, "DENIED");
  assert.deepEqual(starts, []);
  cardsByCustomer.get("cust-3").status="ACTIVE";
  assert.equal((await scan(8)).scanResult, "NO_BOOKING");
  assert.equal(notices.at(-1).accountId, "cust-3");
  session = { session_id: "old", customer_id: "cust-2", pending_reason: "AWAITING_RFID" };
  assert.equal((await scan(6)).scanResult, "DENIED");
  session = { session_id: "new", customer_id: "cust-3", pending_reason: "AWAITING_RFID", status: "START_PENDING", end_at: new Date(NOW+60000) };
  assert.equal((await scan(7)).scanResult, "START");
  assert.deepEqual(starts, [["cust-3", "START"]]);
});

test("exchangeDemo denies DISABLED card on RFID_SCAN", async () => {
  const disabledCard = { card_hash: hmac("DEADBEEF"), customer_id: "cust-1", status: "DISABLED" };
  const c = {
    execute: async (sql) => {
      if (sql.startsWith("UPDATE port SET last_signal_at")) return [{}];
      if (sql.includes("FROM charging_session s JOIN port_hold")) return [[]];
      if (sql.startsWith("SELECT service_status FROM station")) return [[{ service_status: "AVAILABLE" }]];
      if (sql.startsWith("SELECT service_status FROM pillar")) return [[{ service_status: "AVAILABLE" }]];
      if (sql.startsWith("SELECT job_id,mode,state FROM maintenance_job")) return [[]];
      if (sql.includes("FROM iot_notice")) return [[]];
      if (sql.startsWith("SELECT * FROM iot_pair")) return [[]];
      if (sql.startsWith("INSERT IGNORE INTO iot_scan")) return [{ affectedRows: 1 }];
      if (sql.startsWith("SELECT * FROM iot_card WHERE card_hash=?")) return [[disabledCard]];
      return [[]];
    },
  };
  const reply = await exchangeDemo(
    c,
    { now: () => NOW },
    {},
    { device_id: "esp32s3-001", port_id: "esp-demo-01", station_id: "st1", pillar_id: "pil1", service_status: "AVAILABLE" },
    { type: "RFID_SCAN", value: "DEADBEEF", bootId: "b1", sequence: 9 },
    { fire_open: false },
    false,
    TOKEN,
  );
  assert.equal(reply.scanResult, "DENIED");
  assert.equal(reply.lcdLine1, "The bi vo hieu");
});

test("startInTransaction rejects DISABLED RFID card with 409 RFID_DISABLED", async () => {
  const c = {
    query: async () => [[]],
    execute: async (sql) => {
      if (sql.startsWith("SELECT * FROM booking WHERE booking_id=?")) {
        return [[{ booking_id: "bk1", customer_id: "c1", station_id: "st1", port_id: "esp-demo-01", status: "CONFIRMED", start_at: new Date(NOW - 60000), end_at: new Date(NOW + 1800000), kind: "RESERVATION" }]];
      }
      if (sql.startsWith("SELECT * FROM port WHERE port_id=?")) {
        return [[{ port_id: "esp-demo-01", station_id: "st1", source_id: "esp-demo", device_id: "esp32s3-001", service_status: "AVAILABLE", rated_power_w: 7000, last_signal_at: new Date(NOW) }]];
      }
      if (sql.startsWith("SELECT * FROM station WHERE station_id=?")) {
        return [[{ station_id: "st1", service_status: "AVAILABLE", opening_hours: null }]];
      }
      if (sql.startsWith("SELECT status FROM iot_card WHERE customer_id=?")) {
        return [[{ status: "DISABLED" }]];
      }
      return [[]];
    },
  };
  const ops = new Operations({ getConnection: async () => c }, { now: () => NOW });
  ops.currentTariff = async () => ({ tariffVersion: "tv-1", priceVndPerKwh: 7100 });
  ops.availability = async () => ({ serviceStatus: "AVAILABLE", disconnected: false, openNow: true, readyToStart: true });
  ops.lockBooking = async () => ({
    station: { station_id: "st1", service_status: "AVAILABLE" },
    port: { port_id: "esp-demo-01", station_id: "st1", source_id: "esp-demo", device_id: "esp32s3-001", service_status: "AVAILABLE", rated_power_w: 7000 },
    booking: { booking_id: "bk1", customer_id: "c1", station_id: "st1", port_id: "esp-demo-01", status: "CONFIRMED", start_at: new Date(NOW - 60000), end_at: new Date(NOW + 1800000), kind: "RESERVATION" },
  });
  await assert.rejects(
    () => ops.startInTransaction(c, { id: "c1", role: "CUSTOMER" }, "bk1", "idem-1", { acceptedTariffVersion: "tv-1" }, "corr-1", false),
    (err) => err.status === 409 && err.code === "RFID_DISABLED",
  );
});

test("Admin RFID handlers enforce role guard, list masked hashes, pair, cancel, disable, enable", async () => {
  const card = { card_hash: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789", customer_id: "customer-1", status: "ACTIVE", updated_at: null, disabled_reason: null };
  let pairRow = null;
  let busy = false;
  let alarm = false;
  const lcdCalls = [];
  const audits = [];
  const notices = [];
  const c = {
    query: async () => [[]],
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release() {},
    execute: async (sql, args = []) => {
      if (sql.includes("FROM iot_card ORDER BY")) return [[card]];
      if (sql.includes("FROM port p") && sql.includes("esp-demo")) {
        return [[{ port_id: "esp-demo-01", device_id: "esp32s3-001", label: "Cổng Type2", station_name: "VF988", last_signal_at: new Date(NOW - 2000), service_status: "MAINTENANCE", busy: busy ? 1 : 0 }]];
      }
      if (sql.startsWith("SELECT * FROM port WHERE")) {
        return [[{ port_id: "esp-demo-01", device_id: "esp32s3-001", source_id: "esp-demo" }]];
      }
      if (sql.startsWith("SELECT session_id FROM port_hold")) return [busy ? [{ session_id: "s1" }] : []];
      if (sql.includes("FROM iot_telemetry")) return [[{ fire_open: false, payload: JSON.stringify({ flameDetected: alarm, shortInput: false }) }]];
      if (sql.includes("FROM iot_pair WHERE port_id=?")) return [pairRow ? [pairRow] : []];
      if (sql.startsWith("INSERT INTO iot_pair")) {
        pairRow = { port_id: args[0], customer_id: args[1], mode: args[2], state: "WAITING", message: null, expires_at: new Date(NOW + 60000), updated_at: new Date(NOW) };
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE iot_pair SET state='CANCELLED'")) {
        if (pairRow) pairRow.state = "CANCELLED";
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("SELECT * FROM iot_card WHERE customer_id=?")) {
        return [args[0] === card.customer_id ? [card] : []];
      }
      if (sql.startsWith("UPDATE iot_card SET status='DISABLED'")) {
        card.status = "DISABLED";
        card.disabled_reason = args[0];
        card.updated_at = new Date(NOW);
        return [{ affectedRows: 1 }];
      }
      if (sql.startsWith("UPDATE iot_card SET status='ACTIVE'")) {
        card.status = "ACTIVE";
        card.disabled_reason = null;
        card.updated_at = new Date(NOW);
        return [{ affectedRows: 1 }];
      }
      return [[]];
    },
  };
  const ops = {
    pool: { getConnection: async () => c },
    now: () => NOW,
    audit: async (_c, actor, action, id, details) => audits.push({ actor, action, id, details }),
    smart: {
      notify: async (_c, n) => notices.push(n),
      pushLcdNotice: async (_c, p) => lcdCalls.push(p),
    },
  };
  const h = createRfidHandlers(ops);
  const admin = { id: "admin-1", role: "ADMIN" };

  await assert.rejects(() => h.listCards({ id: "m1", role: "MANAGER" }), (e) => e.status === 403 && e.code === "ACCESS_DENIED");
  const listed = await h.listCards(admin);
  assert.equal(listed.cards.length, 1);
  assert.equal(listed.cards[0].cardMask, "••••456789");
  assert.equal("card_hash" in listed.cards[0], false);
  assert.equal(listed.reader.online, true);

  busy = true;
  await assert.rejects(() => h.startPair(admin, { customerId: "customer-2", mode: "ASSIGN" }), (e) => e.status === 409 && e.code === "PORT_BUSY");
  busy = false; alarm = true;
  await assert.rejects(() => h.startPair(admin, { customerId: "customer-2", mode: "ASSIGN" }), (e) => e.status === 409 && e.code === "READER_ALARM");
  alarm = false;

  const paired = await h.startPair(admin, { customerId: "customer-2", mode: "ASSIGN" });
  assert.equal(paired.status, 200);
  assert.equal(paired.body.pairing.state, "WAITING");
  assert.equal(lcdCalls.length, 1);

  await h.cancelPair(admin);
  assert.equal(pairRow.state, "CANCELLED");

  const dis = await h.disableCard(admin, "customer-1", { reason: "Mất thẻ" });
  assert.equal(dis.body.status, "DISABLED");
  assert.equal(dis.body.disabledReason, "Mất thẻ");
  assert.equal(audits.at(-1).action, "RFID_CARD_DISABLED");

  const en = await h.enableCard(admin, "customer-1");
  assert.equal(en.body.status, "ACTIVE");
  assert.equal(en.body.disabledReason, null);
  assert.equal(audits.at(-1).action, "RFID_CARD_ENABLED");
  assert.equal(notices.length, 2);
});
