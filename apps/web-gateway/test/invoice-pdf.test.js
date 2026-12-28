import test from "node:test";
import assert from "node:assert/strict";
import { generateInvoicePdfBuffer } from "../src/invoice-pdf.js";

test("generateInvoicePdfBuffer produces a valid PDF document for Vietnamese e-invoice", async () => {
  const buf = await generateInvoicePdfBuffer({
    invoice: {
      invoiceId: "INV-2026-0001",
      sessionId: "sess-123",
      customerId: "customer-1",
      stationId: "station-3",
      stationLabel: "Trạm sạc Vincom Đồng Khởi Q1",
      portId: "port-a-31",
      portLabel: "Cổng DC-01",
      startedAt: "2026-12-25T01:00:00Z",
      endedAt: "2026-12-25T01:45:00Z",
      finalizedAt: "2026-12-25T01:45:05Z",
      energyWh: "25500",
      priceVndPerKwh: "3900",
      totalVnd: "99450",
      status: "PAID",
    },
    paymentAttempts: [
      {
        attemptId: "att-1",
        status: "SUCCEEDED",
        verifiedAt: "2026-12-25T01:46:00Z",
      },
    ],
  });

  assert.ok(Buffer.isBuffer(buf));
  assert.ok(buf.length > 2000, `Expected PDF > 2KB, got ${buf.length}`);
  assert.equal(buf.subarray(0, 5).toString("ascii"), "%PDF-");
});
