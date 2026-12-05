import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const sources = ["identity", "operations", "billing"];
const bad = () => {
  throw Object.assign(new Error("Bộ lọc hoặc con trỏ nhật ký không hợp lệ."), {
    status: 400,
    code: "VALIDATION_ERROR",
  });
};
const signature = (payload, key) =>
  createHmac("sha256", key)
    .update(`audit-page:v2:${payload}`)
    .digest("base64url");
const fields = [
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
];
function instantMicros(value) {
  const millis = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(millis)) bad();
  const fraction = value.match(/\.(\d+)(?:Z|[+-]\d\d:\d\d)$/)?.[1] || "";
  return BigInt(millis) * 1000n + BigInt(fraction.padEnd(6, "0").slice(3, 6));
}
function metadata(item, source) {
  if (
    !item ||
    typeof item.occurredAt !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(item.occurredAt) ||
    item.auditId == null
  )
    bad();
  instantMicros(item.occurredAt);
  return Object.fromEntries(
    fields.map((key) => [key, key === "source" ? source : (item[key] ?? null)]),
  );
}
function compare(a, b) {
  const aTime = instantMicros(a.occurredAt),
    bTime = instantMicros(b.occurredAt);
  return (
    (aTime < bTime ? -1 : aTime > bTime ? 1 : 0) ||
    a.source.localeCompare(b.source) ||
    String(a.auditId).localeCompare(String(b.auditId), "en", { numeric: true })
  );
}

// Persist only each owner's last consumed opaque cursor. One-item lookahead is
// discarded at the page boundary, so cursors stay compact and survive restart.
export async function auditPage({ query, actorId, internalKey, read }) {
  const limit = query.limit == null ? 20 : Number(query.limit);
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 50 ||
    instantMicros(query.from) >= instantMicros(query.to)
  )
    bad();
  const selected =
    query.source == null
      ? sources
      : sources.includes(query.source)
        ? [query.source]
        : bad();
  const filters = {};
  for (const key of [
    "from",
    "to",
    "actorId",
    "action",
    "resourceId",
    "stationId",
  ])
    if (query[key] != null) {
      if (typeof query[key] !== "string" || query[key].length > 200) bad();
      filters[key] = query[key];
    }
  const filterHash = createHash("sha256")
    .update(JSON.stringify({ actorId, selected, filters, limit }))
    .digest("hex");
  let state = Object.fromEntries(
    selected.map((source) => [source, { cursor: null, done: false }]),
  );
  if (query.cursor != null) {
    if (typeof query.cursor !== "string" || query.cursor.length > 262144) bad();
    const [payload, sig, extra] = query.cursor.split(".");
    const expected = signature(payload || "", internalKey);
    if (
      extra ||
      !sig ||
      Buffer.byteLength(sig) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
    )
      bad();
    let parsed;
    try {
      parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    } catch {
      bad();
    }
    if (
      parsed.filterHash !== filterHash ||
      !parsed.state ||
      Object.keys(parsed.state).length !== selected.length
    )
      bad();
    for (const source of selected) {
      const page = parsed.state[source];
      if (
        !page ||
        typeof page.done !== "boolean" ||
        (page.cursor !== null && typeof page.cursor !== "string") ||
        Object.keys(page).some((key) => !["cursor", "done"].includes(key))
      )
        bad();
    }
    state = parsed.state;
  }
  const failed = new Set(),
    heads = new Map();
  const active = selected.filter((source) => !state[source].done);
  async function lookAhead(source) {
    const page = state[source];
    if (page.done || failed.has(source)) return;
    const params = new URLSearchParams({ ...filters, limit: "1" });
    if (page.cursor) params.set("cursor", page.cursor);
    try {
      const result = await read(source, params.toString());
      const body = result.body;
      if (
        result.status !== 200 ||
        !Array.isArray(body?.items) ||
        body.items.length > 1 ||
        (body.nextCursor != null &&
          (typeof body.nextCursor !== "string" ||
            !body.nextCursor ||
            body.nextCursor === page.cursor))
      )
        throw new Error("Source unavailable");
      if (!body.items.length) {
        if (body.nextCursor) throw new Error("Empty nonterminal owner page");
        page.done = true;
        return;
      }
      heads.set(source, {
        item: metadata(body.items[0], source),
        cursor: body.nextCursor || null,
      });
    } catch {
      failed.add(source);
    }
  }
  await Promise.all(active.map(lookAhead));
  const items = [];
  while (items.length < limit && heads.size) {
    const [source, head] = [...heads].sort((a, b) =>
      compare(a[1].item, b[1].item),
    )[0];
    items.push(head.item);
    state[source] = { cursor: head.cursor, done: !head.cursor };
    heads.delete(source);
    // Refill the consumed owner before selecting any later item. Otherwise an
    // unseen next owner item could sort before another owner's existing head.
    if (items.length < limit) await lookAhead(source);
  }
  if (
    !items.length &&
    active.length &&
    active.every((source) => failed.has(source))
  )
    throw Object.assign(
      new Error("Các nguồn nhật ký đang tạm thời chưa sẵn sàng."),
      { status: 503, code: "DEPENDENCY_UNAVAILABLE" },
    );
  const hasMore = selected.some((source) => !state[source].done);
  let nextCursor = null;
  if (hasMore) {
    const payload = Buffer.from(JSON.stringify({ filterHash, state })).toString(
      "base64url",
    );
    nextCursor = `${payload}.${signature(payload, internalKey)}`;
  }
  return {
    items,
    nextCursor,
    partial: failed.size > 0,
    unavailableSources: selected.filter((source) => failed.has(source)),
  };
}
