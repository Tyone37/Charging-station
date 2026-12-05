import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPool, migrate, rows } from "../src/db.js";
import { Management } from "../src/management.js";

const admin = { id: "audit-admin", role: "ADMIN", auditRead: true };
const range = { from: "2026-12-05T00:00:00Z", to: "2026-12-06T00:00:00Z" };

test("audit requires ADMIN plus explicit metadata flag before querying", async () => {
  const m = new Management({
    pool: {
      execute() {
        assert.fail("unauthorized audit must not query");
      },
    },
  });
  for (const actor of [
    { ...admin, role: "MANAGER" },
    { ...admin, auditRead: false },
  ])
    await assert.rejects(m.audit(actor, range), { code: "ACCESS_DENIED" });
  for (const query of [
    { ...range, from: "2026-02-30T00:00:00Z" },
    { ...range, from: "2026-12-05" },
    { ...range, limit: 51 },
  ])
    await assert.rejects(m.audit(admin, query), { code: "VALIDATION_ERROR" });
});

test("audit retains numeric database ID order instead of sorting 10 before 2", async () => {
  const make = (id) => ({
    audit_id: id,
    occurred_at: new Date("2026-12-05T00:00:00.123Z"),
    page_at: "2026-12-05 00:00:00.123456",
    actor: "actor",
    action: "TEST",
    resource_id: `resource-${id}`,
    details: { reason: "private", password: "private" },
    derived_resource_type: "OPERATIONS",
    resource_station_id: null,
    correlation_id: "correlation",
  });
  const queries = [];
  const m = new Management({
    pool: {
      async execute(sql, args) {
        queries.push({ sql, args });
        return [args.includes("2") ? [make("10")] : [make("2"), make("10")]];
      },
    },
  });
  const first = await m.audit(admin, { ...range, limit: 1 });
  assert.equal(first.items[0].auditId, "2");
  assert.equal(first.items[0].occurredAt, "2026-12-05T00:00:00.123456Z");
  assert.ok(first.nextCursor);
  const second = await m.audit(admin, {
    ...range,
    limit: 1,
    cursor: first.nextCursor,
  });
  assert.equal(second.items[0].auditId, "10");
  assert.equal(second.nextCursor, null);
  assert.match(
    queries[0].sql,
    /ORDER BY a\.occurred_at ASC,a\.audit_id ASC LIMIT 2$/,
  );
  assert.match(queries[1].sql, /a\.audit_id>CAST\(\? AS UNSIGNED\)/);
  assert.ok(queries[1].args.includes("2026-12-05 00:00:00.123456"));
  assert.equal(JSON.stringify(first).includes("private"), false);
  await assert.rejects(
    m.audit(admin, { ...range, action: "OTHER", cursor: first.nextCursor }),
    { code: "VALIDATION_ERROR" },
  );
});

test(
  "MySQL audit keysets preserve exact microseconds, numeric IDs, scope filters and metadata",
  { skip: process.env.OPS_TEST_DB !== "1" },
  async (t) => {
    const pool = createPool();
    t.after(() => pool.end());
    // Each SQL test must bootstrap its own prerequisites on an empty schema;
    // files run concurrently, so another suite's migration cannot be assumed.
    await migrate(pool);
    const c = await pool.getConnection(),
      prefix = `audit-${randomUUID()}`;
    // A session-local fixture shadows audit_log only on this connection. It never
    // changes persistent audit history, AUTO_INCREMENT, or another test's rows.
    let temporary = false;
    try {
      const [[definition]] = await c.query("SHOW CREATE TABLE audit_log");
      await c.query(
        definition["Create Table"].replace(
          /^CREATE TABLE `audit_log`/,
          "CREATE TEMPORARY TABLE `audit_log`",
        ),
      );
      temporary = true;
      const m = new Management({ pool: c });
      const add = async (
        id,
        micros,
        {
          actor = prefix,
          action = "ORDER",
          resource = `${prefix}-resource`,
          stationId = `${prefix}-station`,
          extra = {},
        } = {},
      ) => {
        await rows(
          c,
          "INSERT INTO audit_log(audit_id,occurred_at,actor,action,resource_id,correlation_id,details) VALUES(?,?,?,?,?,?,?)",
          [
            id,
            `2026-12-05 00:00:00.${micros}`,
            actor,
            action,
            resource,
            `${prefix}-correlation`,
            JSON.stringify({
              ...(stationId === null ? {} : { stationId }),
              reason: "private free text",
              rawProof: "private raw proof",
              ...extra,
            }),
          ],
        );
      };
      await add("10", "123000");
      await add("2", "123000");
      await add("3", "123001");
      await add("4", "123002");
      await add("9007199254740993", "123003");
      await add("9007199254740992", "123003");
      await add("12", "123001", {
        action: "FOREIGN",
        stationId: `${prefix}-foreign`,
      });
      const query = {
        from: "2026-12-05T07:00:00.123000+07:00",
        to: "2026-12-05T07:00:00.123004+07:00",
        actorId: prefix,
        stationId: `${prefix}-station`,
        action: "ORDER",
        resourceId: `${prefix}-resource`,
        limit: 1,
      };
      const ids = [],
        times = [];
      let cursor;
      do {
        const page = await m.audit(admin, {
          ...query,
          ...(cursor ? { cursor } : {}),
        });
        assert.equal(page.items.length, 1);
        const item = page.items[0];
        assert.deepEqual(
          Object.keys(item).sort(),
          [
            "auditId",
            "source",
            "occurredAt",
            "actorId",
            "action",
            "resourceType",
            "resourceId",
            "stationId",
            "resultCode",
            "correlationId",
          ].sort(),
        );
        assert.equal(item.stationId, `${prefix}-station`);
        assert.equal(item.correlationId, `${prefix}-correlation`);
        assert.equal(JSON.stringify(item).includes("private"), false);
        ids.push(item.auditId);
        times.push(item.occurredAt);
        cursor = page.nextCursor;
        assert.ok(ids.length <= 6);
      } while (cursor);
      assert.deepEqual(ids, [
        "2",
        "10",
        "3",
        "4",
        "9007199254740992",
        "9007199254740993",
      ]);
      assert.deepEqual(times.slice(0, 4), [
        "2026-12-05T00:00:00.123000Z",
        "2026-12-05T00:00:00.123000Z",
        "2026-12-05T00:00:00.123001Z",
        "2026-12-05T00:00:00.123002Z",
      ]);
      const halfOpen = await m.audit(admin, {
        ...query,
        from: "2026-12-05T00:00:00.123001Z",
        to: "2026-12-05T00:00:00.123002Z",
        limit: 50,
      });
      assert.deepEqual(
        halfOpen.items.map((item) => item.auditId),
        ["3"],
      );
      const foreign = await m.audit(admin, {
        ...query,
        action: "FOREIGN",
        stationId: `${prefix}-foreign`,
      });
      assert.deepEqual(
        foreign.items.map((item) => item.auditId),
        ["12"],
      );
      // Station-less audit details still use the owner resource's station link.
      const [station] = await rows(
        c,
        "SELECT station_id FROM station ORDER BY station_id LIMIT 1",
      );
      assert.ok(station);
      await add("13", "123001", {
        action: "DERIVED",
        stationId: null,
        resource: station.station_id,
      });
      const derived = await m.audit(admin, {
        ...range,
        actorId: prefix,
        action: "DERIVED",
        stationId: station.station_id,
        limit: 1,
      });
      assert.deepEqual(
        derived.items.map((item) => item.auditId),
        ["13"],
      );
      assert.equal(derived.items[0].resourceType, "STATION");
      const none = await m.audit(admin, {
        ...range,
        actorId: `${prefix}-absent`,
      });
      assert.deepEqual(none, { items: [], nextCursor: null });
    } finally {
      if (temporary) await c.query("DROP TEMPORARY TABLE audit_log");
      c.release();
    }
  },
);
