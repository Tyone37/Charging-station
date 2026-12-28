import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { beginWindow, control } from "./fixture.mjs";

const base = process.env.P1_URL || "http://localhost:3000";
const items = (value) =>
  Array.isArray(value)
    ? value
    : value.items || value.stations || value.bookings || [];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function client(identifier) {
  let response;
  for (let retry = 0; retry < 20; retry++) {
    response = await fetch(base + "/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ identifier, password: "Demo123!" }),
    });
    if (response.status !== 503) break;
    await pause(500);
  }
  assert.equal(response.status, 200, await response.clone().text());
  const account = await response.json();
  const cookie = response.headers.get("set-cookie").split(";")[0];
  return async (
    path,
    { method = "GET", body, key = randomUUID(), csrf = true } = {},
  ) => {
    const headers = {
      cookie,
      origin: base,
      "content-type": "application/json",
      "Idempotency-Key": key,
    };
    if (csrf) headers["X-CSRF-Token"] = account.csrfToken;
    const result = await fetch(base + "/api/v1" + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (result.headers.get("content-type")?.includes("application/pdf"))
      return { status: result.status, body: Buffer.from(await result.arrayBuffer()) };
    return {
      status: result.status,
      body: result.status === 204 ? null : await result.json(),
    };
  };
}

async function until(read, accept, description) {
  let last;
  for (let i = 0; i < 80; i++) {
    last = await read();
    if (accept(last)) return last;
    await pause(500);
  }
  assert.fail(description + ": " + JSON.stringify(last));
}

// Test fixture only: a booking whose window has just begun avoids a real half-hour wait.
// Run this suite on the local demo/test database, before adding personal demo data.

test(
  "P1 connects customer, both charger sources, billing and operator with conflict protection",
  { skip: process.env.RUN_E2E !== "1", timeout: 180000 },
  async () => {
    const customer = await client("customer1");
    const other = await client("customer2");
    const manager = await client("manager");
    const start = new Date(Math.ceil((Date.now() + 60000) / 1800000) * 1800000);
    const end = new Date(+start + 1800000);
    const bookingBody = {
      portId: "port-a-1",
      startAt: start.toISOString(),
      endAt: end.toISOString(),
    };
    await until(
      () => customer("/stations/station-1"),
      (x) =>
        x.status === 200 &&
        ["port-a-1", "port-b-1"].every((id) =>
          x.body.ports?.some(
            (port) =>
              port.portId === id && !port.disconnected && port.readyToStart,
          ),
        ),
      "Charger sources have not supplied fresh heartbeat signals",
    );
    const race = await Promise.all([
      customer("/bookings", { method: "POST", body: bookingBody }),
      other("/bookings", { method: "POST", body: bookingBody }),
    ]);
    assert.deepEqual(race.map((x) => x.status).sort(), [201, 409]);
    const winnerIndex = race.findIndex((x) => x.status === 201);
    const winner = winnerIndex === 0 ? customer : other;
    assert.equal(
      (
        await winner(
          "/bookings/" + race[winnerIndex].body.bookingId + "/cancel",
          { method: "POST", body: {} },
        )
      ).status,
      200,
    );

    for (const portId of ["port-a-1", "port-b-1"]) {
      const key = randomUUID();
      const body = { ...bookingBody, portId };
      const created = await customer("/bookings", {
        method: "POST",
        body,
        key,
      });
      assert.equal(created.status, 201, JSON.stringify(created));
      const bookingId = created.body.bookingId;
      assert.equal(
        (await customer("/bookings", { method: "POST", body, key })).body
          .bookingId,
        bookingId,
      );
      assert.equal((await other("/bookings/" + bookingId)).status, 404);
      await beginWindow(bookingId);
      let quote = await customer("/bookings/" + bookingId + "/start-quote");
      assert.equal(quote.status, 200, JSON.stringify(quote));
      if (portId === "port-a-1") {
        const managed = await manager("/operator/stations");
        const station = items(managed.body).find(
          (s) => s.stationId === "station-1",
        );
        const update = await manager("/operator/stations/station-1/tariffs", {
          method: "POST",
          body: {
            priceVndPerKwh: "6100",
            expectedRevision: station.tariffRevision,
          },
        });
        assert.equal(update.status, 201, JSON.stringify(update));
        const stale = await customer("/bookings/" + bookingId + "/start", {
          method: "POST",
          body: { acceptedTariffVersion: quote.body.tariffVersion },
        });
        assert.equal(stale.status, 409);
        assert.equal(stale.body.code, "PRICE_CHANGED");
        quote = await customer("/bookings/" + bookingId + "/start-quote");
      }
      const denied = await customer("/bookings/" + bookingId + "/start", {
        method: "POST",
        body: { acceptedTariffVersion: quote.body.tariffVersion },
        csrf: false,
      });
      assert.equal(denied.status, 403);
      const started = await customer("/bookings/" + bookingId + "/start", {
        method: "POST",
        body: { acceptedTariffVersion: quote.body.tariffVersion },
      });
      assert.equal(started.status, 202, JSON.stringify(started));
      const sessionId = started.body.sessionId;
      const charging = await until(
        () => customer("/sessions/" + sessionId),
        (x) => x.body.status === "CHARGING",
        "START not confirmed",
      );
      assert.equal(charging.body.stopRequested, false);
      if (portId === "port-a-1") {
        control("restart", "operations");
        await until(
          () => customer("/sessions/" + sessionId),
          (x) => x.status === 200 && x.body.status === "CHARGING",
          "Session not recovered after restart",
        );
        control("stop", "billing");
      }
      await pause(2000);
      assert.equal(
        (
          await customer("/sessions/" + sessionId + "/stop", {
            method: "POST",
            body: {},
          })
        ).status,
        202,
      );
      const completed = await until(
        () => customer("/sessions/" + sessionId),
        (x) => ["COMPLETED", "INTERRUPTED"].includes(x.body.status),
        "Session not finalized",
      );
      assert.equal(completed.body.canRequestStop, false);
      assert.equal(completed.body.stopRequested, true);
      if (portId === "port-a-1") control("start", "billing");
      const invoiceResult = await until(
        () => customer("/sessions/" + sessionId + "/invoice"),
        (x) => x.body.invoiceState === "AVAILABLE",
        "Invoice not created",
      );
      const invoice = invoiceResult.body.invoice;
      assert.ok(BigInt(invoice.totalVnd) > 0n);
      const paymentKey = randomUUID();
      const paid = await customer(
        "/invoices/" + invoice.invoiceId + "/payment-attempts",
        { method: "POST", body: {}, key: paymentKey },
      );
      assert.equal(paid.status, 202, JSON.stringify(paid));
      await until(
        () => customer("/sessions/" + sessionId + "/invoice"),
        (x) => x.body.invoice?.status === "PAID",
        "Payment not verified",
      );
      const detail = await customer("/bookings/" + bookingId);
      assert.equal(detail.body.invoiceState, "AVAILABLE");
      const replay = await customer(
        "/invoices/" + invoice.invoiceId + "/payment-attempts",
        { method: "POST", body: {}, key: paymentKey },
      );
      assert.equal(replay.body.attemptId, paid.body.attemptId);
      const sale = await manager("/operator/sales/" + bookingId);
      assert.equal(sale.status, 200, JSON.stringify(sale));
      assert.equal(sale.body.invoice.status, "PAID");
      const pdf = "/sessions/" + sessionId + "/invoice/pdf";
      assert.equal((await other(pdf)).status, 404);
      for (const result of [await customer(pdf), await manager("/operator/sales/" + bookingId + "/invoice/pdf")]) {
        assert.equal(result.status, 200, JSON.stringify(result.status === 200 ? {} : result.body));
        assert.equal(result.body.subarray(0, 5).toString(), "%PDF-");
      }
      const attempts = await customer(
        "/invoices/" + invoice.invoiceId + "/payment-attempts",
      );
      assert.equal(
        items(attempts.body).length || attempts.body.paymentAttempts?.length,
        1,
      );
    }
    assert.equal((await customer("/operator/stations")).status, 403);
    assert.equal(
      (await manager("/operator/sales?stationId=station-2")).status,
      404,
    );
  },
);
