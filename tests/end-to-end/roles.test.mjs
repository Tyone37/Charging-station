import test from "node:test";
import assert from "node:assert/strict";
import { client } from "./fixture.mjs";

const options = { skip: process.env.RUN_E2E !== "1", timeout: 120000 };
const post = (call, path, body = {}) => call(path, { method: "POST", body });
const slot = hours => {
  const start = Math.ceil(Date.now() / 1800000) * 1800000 + hours * 3600000;
  return { startAt: new Date(start).toISOString(), endAt: new Date(start + 1800000).toISOString() };
};

test("manual booking, queue ownership, promotion, notification and analytics", options, async () => {
  const a = await client("customer1"), b = await client("customer2"), manager = await client("manager");
  const body = { stationId: "station-3", connectorType: "Type2", ...slot(26) };
  const book = who => post(who, "/bookings", { portId: "port-a-33", startAt: body.startAt, endAt: body.endAt });
  const join = who => post(who, "/waitlist", body);
  assert.equal((await join(b)).status, 409);
  const first = await book(a);
  assert.equal(first.status, 201, JSON.stringify(first));
  const queued = await join(b);
  assert.equal(queued.status, 202, JSON.stringify(queued));
  assert.equal((await join(b)).status, 409);
  assert.equal((await join(a)).status, 409);
  const id = queued.body.waitlistId;
  assert.equal((await b("/waitlist")).body.items.find(w => w.waitlistId === id).queuePosition, 1);
  assert.equal((await post(a, "/waitlist/" + id + "/cancel")).status, 404);
  assert.equal((await post(a, "/bookings/" + first.body.bookingId + "/cancel")).status, 200);
  const promoted = (await b("/waitlist")).body.items.find(w => w.waitlistId === id);
  assert.equal(promoted.status, "PROMOTED");
  const notices = (await b("/notifications")).body.items;
  const notice = notices.find(n => n.bookingId === promoted.promotedBookingId && n.kind === "WAITLIST_PROMOTED");
  assert.ok(notice);
  assert.equal((await post(a, "/notifications/" + notice.notificationId + "/read")).status, 404);
  assert.equal((await post(b, "/notifications/" + notice.notificationId + "/read")).status, 200);
  assert.equal((await post(b, "/notifications/read-all")).status, 200);
  assert.equal((await b("/notifications")).body.unreadCount, 0);
  assert.equal((await post(b, "/bookings/" + promoted.promotedBookingId + "/cancel")).status, 200);
  assert.equal((await post(b, "/waitlist/" + id + "/cancel")).status, 409);
  assert.equal((await post(b, "/waitlist", { ...body, connectorType: "unsupported" })).status, 409);
  const again = await book(a);
  assert.equal(again.status, 201);
  const waiting = await join(b);
  assert.equal(waiting.status, 202);
  const leave = "/waitlist/" + waiting.body.waitlistId + "/cancel";
  assert.equal((await post(b, leave)).status, 200);
  assert.equal((await post(b, leave)).status, 200);
  assert.equal((await post(a, "/bookings/" + again.body.bookingId + "/cancel")).status, 200);
  const report = (await manager("/operator/analytics/utilization")).body;
  assert.equal(report.stations.find(s => s.stationId === body.stationId).waitlistCount, 0);
});

test("admin changes access, live sessions lose station rights on downgrade", options, async () => {
  const admin = await client(process.env.E2E_ADMIN_IDENTIFIER || process.env.ADMIN_IDENTIFIER || "admin",
    process.env.E2E_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD || "Demo123!");
  const identifier = "roles-" + crypto.randomUUID().slice(0, 10);
  const password = "DemoRoles123!";
  const reason = "Kiểm thử phân quyền tạo trạm";
  const account = await post(admin, "/admin/accounts", {
    identifier, password, role: "CUSTOMER", flags: {stationCreate:false, auditRead:false}, reason,
  });
  assert.equal(account.status, 201, JSON.stringify(account));
  const user = await client(identifier, password);
  const access = (role, stationCreate, expectedVersion) =>
    post(admin, "/admin/accounts/" + account.body.accountId + "/access", {
      role, flags: { stationCreate, auditRead: false }, expectedVersion, reason,
    });
  const station = {
    code: identifier, name: "Trạm thử quyền", address: "Quy Nhơn",
    latitude: 13.75, longitude: 109.2, reason,
    openingWindows: Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, startMinute: 0, endMinute: 1440 })),
    initialTariff: { priceVndPerKwh: "3500" },
  };
  const create = who => post(who, "/operator/stations", station);
  assert.equal((await create(admin)).status, 403);
  assert.equal((await create(user)).status, 403);
  assert.equal((await access("CUSTOMER", true, account.body.version)).status, 400);
  const limited = await access("MANAGER", false, account.body.version);
  assert.equal(limited.status, 200, JSON.stringify(limited));
  assert.equal((await create(user)).status, 403);
  const granted = await access("MANAGER", true, limited.body.version);
  assert.equal(granted.status, 200);
  const result = await create(user);
  assert.equal(result.status, 201, JSON.stringify(result));
  const config = "/operator/stations/" + result.body.stationId + "/config";
  assert.equal((await user(config)).status, 200);
  assert.equal((await access("CUSTOMER", false, granted.body.version)).status, 200);
  assert.equal((await user(config)).status, 403);
  assert.equal((await create(user)).status, 403);
  assert.equal((await user("/auth/me")).body.flags.stationCreate, false);
});
