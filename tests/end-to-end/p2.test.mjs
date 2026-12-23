import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  base,
  client,
  until,
  beginWindow,
  pause,
  control,
  supplyPaymentProof,
} from "./fixture.mjs";

// Mutating fixture: only run on a disposable demo/test environment. Unique
// accounts, station and bindings keep P2 independent from P1's seeded station.
test(
  "P2 account administration, dynamic station, charging, maintenance, incident and collections through Gateway",
  { skip: process.env.RUN_E2E !== "1", timeout: 300000 },
  async () => {
    const prefix = `e2e-${randomUUID().slice(0, 8)}`,
      password = "StudentDemo123!";
    const admin = await client(
      process.env.E2E_ADMIN_IDENTIFIER ||
        process.env.ADMIN_IDENTIFIER ||
        "admin",
      process.env.E2E_ADMIN_PASSWORD ||
        process.env.ADMIN_PASSWORD ||
        "Demo123!",
    );
    const createAccount = async (identifier, role, stationCreate = false) => {
      const response = await admin("/admin/accounts", {
        method: "POST",
        body: {
          identifier,
          password,
          role,
          flags: { stationCreate, auditRead: false },
          reason: "Dữ liệu kiểm thử P2 biệt lập",
        },
      });
      assert.equal(response.status, 201, JSON.stringify(response));
      return response.body;
    };
    const registered = await fetch(base + "/api/v1/auth/register", {
      method: "POST",
      headers: { Origin: base, "Content-Type": "application/json" },
      body: JSON.stringify({ identifier: `${prefix}-customer`, password }),
    });
    assert.equal(registered.status, 201, await registered.clone().text());
    const customerAccount = await registered.json();
    const customer = await client(`${prefix}-customer`, password);
    assert.equal(customer.account.role, "CUSTOMER");
    // Discovery registration is eventually restored after Compose restarts.
    // Retry only unavailability on this read; a wrong authorization result fails.
    const denied = await until(
      () => customer("/operator/stations"),
      (r) => r.status !== 503,
      "Operations discovery available for authorization check",
    );
    assert.equal(denied.status, 403, JSON.stringify(denied));
    const injected = await fetch(base + "/api/v1/auth/register", {
      method: "POST",
      headers: { Origin: base, "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: `${prefix}-injected`,
        password,
        role: "ADMIN",
      }),
    });
    assert.equal(injected.status, 400);
    const managerAccount = await createAccount(
      `${prefix}-manager`,
      "MANAGER",
      true,
    );
    const manager = await client(`${prefix}-manager`, password);
    assert.equal((await admin("/operator/stations")).status, 403);
    let account = (
      await admin(`/admin/accounts?identifier=${prefix}-customer`)
    ).body.items.find((a) => a.accountId === customerAccount.accountId);
    let changed = await admin(`/admin/accounts/${account.accountId}/lock`, {
      method: "POST",
      body: {
        expectedVersion: account.version,
        reason: "Kiểm tra thu hồi phiên",
      },
    });
    assert.equal(changed.status, 200, JSON.stringify(changed));
    assert.equal((await customer("/auth/me")).status, 401);
    changed = await admin(`/admin/accounts/${account.accountId}/unlock`, {
      method: "POST",
      body: {
        expectedVersion: changed.body.version,
        reason: "Mở lại sau kiểm tra",
      },
    });
    assert.equal(changed.status, 200);
    assert.equal((await customer("/auth/me")).status, 401);
    const buyer = await client(`${prefix}-customer`, password);
    console.info(
      "P2 account creation, privilege checks and lock/unlock passed",
    );

    const stationRequest = {
      code: prefix,
      name: `Trạm thử ${prefix}`.padEnd(200, "X"),
      address: "Khu kiểm thử sinh viên",
      latitude: 10.77,
      longitude: 106.7,
      openingWindows: Array.from({ length: 7 }, (_, dayOfWeek) => ({
        dayOfWeek,
        startMinute: 0,
        endMinute: 1440,
      })),
      initialTariff: { priceVndPerKwh: "3500" },
      reason: "Kiểm thử khai báo trạm",
    };
    const stationKey = randomUUID();
    const created = await manager("/operator/stations", {
      method: "POST",
      key: stationKey,
      body: stationRequest,
    });
    assert.equal(created.status, 201, JSON.stringify(created));
    const stationId = created.body.stationId;
    assert.equal(
      (
        await manager("/operator/stations", {
          method: "POST",
          key: stationKey,
          body: stationRequest,
        })
      ).body.stationId,
      stationId,
    );
    assert.equal(created.body.creatorGrant.canVerifyPayment, false);
    const granted = await admin(
      `/admin/stations/${stationId}/grants/${managerAccount.accountId}`,
      {
        method: "POST",
        body: {
          expectedVersion: 1,
          enabled: true,
          canResolveSession: true,
          canVerifyPayment: true,
          reason: "Quyền kiểm thử sự cố và đối soát",
        },
      },
    );
    assert.equal(granted.status, 200, JSON.stringify(granted));
    const pillar = await manager(`/operator/stations/${stationId}/pillars`, {
      method: "POST",
      body: {
        code: `${prefix}-pillar`,
        label: "Trụ kiểm thử",
        reason: "Kiểm thử",
      },
    });
    assert.equal(pillar.status, 201, JSON.stringify(pillar));
    const port = await manager(
      `/operator/pillars/${pillar.body.pillarId}/ports`,
      {
        method: "POST",
        body: {
          code: `${prefix}-port`,
          label: "Cổng mô phỏng mới",
          connectorType: "Type2",
          ratedPowerW: "1500",
          sourceId: "charger-a",
          deviceId: `${prefix}-device`,
          reason: "Kiểm thử binding động",
        },
      },
    );
    assert.equal(port.status, 201, JSON.stringify(port));
    const portId = port.body.portId;
    let config = (
      await until(
        () => manager(`/operator/stations/${stationId}/config`),
        (r) => r.body.pillars?.[0]?.ports?.[0]?.lastSignalAt,
        "Cổng mới chưa nhận heartbeat từ binding động",
      )
    ).body;
    const portConfig = config.pillars[0].ports[0];
    for (const [path, version] of [
      [`ports/${portId}`, portConfig.version],
      [`pillars/${pillar.body.pillarId}`, config.pillars[0].version],
      [`stations/${stationId}`, config.configVersion],
    ]) {
      const activated = await manager(`/operator/${path}/activate`, {
        method: "POST",
        body: {
          expectedVersion: version,
          reason: "Đã nhận tín hiệu và kiểm tra",
        },
      });
      assert.equal(activated.status, 200, JSON.stringify(activated));
    }
    const startAt = new Date(
        Math.ceil((Date.now() + 60000) / 1800000) * 1800000,
      ),
      endAt = new Date(+startAt + 1800000);
    const booked = await buyer("/bookings", {
      method: "POST",
      body: {
        portId,
        startAt: startAt.toISOString(),
        endAt: endAt.toISOString(),
      },
    });
    assert.equal(booked.status, 201, JSON.stringify(booked));
    await beginWindow(booked.body.bookingId);
    const quote = await buyer(`/bookings/${booked.body.bookingId}/start-quote`);
    assert.equal(quote.status, 200, JSON.stringify(quote));
    const started = await buyer(`/bookings/${booked.body.bookingId}/start`, {
      method: "POST",
      body: { acceptedTariffVersion: quote.body.tariffVersion },
    });
    assert.equal(started.status, 202, JSON.stringify(started));
    const sessionId = started.body.sessionId;
    console.info("P2 dynamic binding, activation, booking and START passed");
    await until(
      () => buyer(`/sessions/${sessionId}`),
      (r) => r.body.status === "CHARGING",
      "Cổng mới chưa bắt đầu sạc",
    );
    // Maintenance on a charging session must block new starts and retain it.
    config = (await manager(`/operator/stations/${stationId}/config`)).body;
    const preview = await manager("/operator/changes/preview", {
      method: "POST",
      body: {
        target: { type: "PORT", id: portId },
        expectedVersion: config.pillars[0].ports[0].version,
        change: { kind: "MAINTENANCE" },
        reason: "Kiểm tra xử lý phiên khi bảo trì",
      },
    });
    assert.equal(preview.status, 200, JSON.stringify(preview));
    assert.equal(preview.body.requiresIncident, true);
    const committed = await manager("/operator/changes/commit", {
      method: "POST",
      body: {
        previewId: preview.body.previewId,
        impactHash: preview.body.impactHash,
        changeHash: preview.body.changeHash,
        expectedVersion: preview.body.target.version,
        cancelBookingIds: preview.body.bookings
          .filter((b) => b.cancellable)
          .map((b) => b.bookingId),
        reason: "Xác nhận bảo trì sau khi phiên bàn giao",
      },
    });
    assert.equal(committed.status, 200, JSON.stringify(committed));
    assert.equal(committed.body.maintenanceJob.state, "DRAINING");
    const incidentList = await manager(
      `/operator/incidents?stationId=${stationId}`,
    );
    assert.equal(incidentList.status, 200);
    assert.ok(incidentList.body.items.length);
    const incident = await manager(
      `/operator/incidents/${incidentList.body.items[0].incidentId}`,
    );
    assert.equal(incident.body.canResolveSession, true);
    assert.equal(incident.body.session.canRequestStop, true);
    await pause(3200); // 1,500 W needs 2.4 seconds to deliver the first Wh.
    const stopped = await until(
      async () => {
        const current = await manager(
          `/operator/incidents/${incident.body.incidentId}`,
        );
        return manager(`/operator/sessions/${sessionId}/stop`, {
          method: "POST",
          body: {
            expectedVersion: current.body.session.version,
            reason: "Dừng an toàn để bảo trì",
          },
        });
      },
      (r) => [200, 202].includes(r.status),
      "Chưa tiếp nhận lệnh STOP quản lý",
    );
    assert.ok([200, 202].includes(stopped.status), JSON.stringify(stopped));
    console.info("P2 maintenance DRAINING, incident and operator STOP passed");
    await until(
      () => buyer(`/sessions/${sessionId}`),
      (r) =>
        ["COMPLETED", "INTERRUPTED"].includes(r.body.status) &&
        r.body.handoverAt,
      "Thiếu bằng chứng dừng/số đo/bàn giao",
    );
    const invoice = (
      await until(
        () => buyer(`/sessions/${sessionId}/invoice`),
        (r) => r.body.invoiceState === "AVAILABLE",
        "Chưa lập phiếu trên cổng mới",
      )
    ).body.invoice;
    assert.ok(BigInt(invoice.totalVnd) > 0n);
    const attempt = await buyer(
      `/invoices/${invoice.invoiceId}/payment-attempts`,
      { method: "POST", body: {} },
    );
    assert.equal(attempt.status, 202, JSON.stringify(attempt));
    if (process.env.E2E_MANUAL_PAYMENT === "1") {
      assert.notEqual(
        (await buyer(`/sessions/${sessionId}/invoice`)).body.invoice.status,
        "PAID",
      );
      await supplyPaymentProof(attempt.body.attemptId, invoice);
    } else
      await until(
        () => buyer(`/sessions/${sessionId}/invoice`),
        (r) => r.body.invoice?.status === "PAID",
        "Thanh toán chưa được xác minh",
      );
    const filteredBookings = await manager(
      `/operator/sales?stationId=${stationId}&portId=${portId}`,
    );
    assert.ok(
      filteredBookings.body.items.some(
        (b) => b.bookingId === booked.body.bookingId,
      ),
    );
    assert.deepEqual(
      (await manager(`/operator/sales?stationId=${stationId}&portId=missing`))
        .body.items,
      [],
    );
    const sale = await manager(`/operator/sales/${booked.body.bookingId}`);
    console.info("P2 finalized invoice and simulated payment passed");
    assert.equal(sale.body.canVerifyPayment, true);
    const payment = sale.body.paymentAttempts.find(
      (a) => a.attemptId === attempt.body.attemptId,
    );
    const refresh = await manager(
      `/operator/payment-attempts/${payment.attemptId}/evidence/refresh`,
      {
        method: "POST",
        body: {
          expectedInvoiceVersion: sale.body.invoice.version,
          expectedAttemptVersion: payment.version,
          reason: "Tra cứu kết quả cùng lần thử",
        },
      },
    );
    assert.equal(refresh.status, 200, JSON.stringify(refresh));
    console.info("P2 signed payment evidence refresh passed");
    assert.equal(refresh.body.outcome, "SUCCEEDED");
    const verified = await manager(
      `/operator/payment-attempts/${payment.attemptId}/reconcile`,
      {
        method: "POST",
        body: {
          expectedInvoiceVersion: refresh.body.invoiceVersion,
          expectedAttemptVersion: refresh.body.attemptVersion,
          evidenceId: refresh.body.evidenceIds[0],
          decision: "SUCCEEDED",
          reason: "Đối chiếu kết quả đã ký",
        },
      },
    );
    assert.equal(verified.status, 200, JSON.stringify(verified));
    assert.equal(
      (await buyer(`/sessions/${sessionId}/invoice`)).body.invoice.status,
      "PAID",
    );
    console.info("P2 manual reconciliation passed");
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(verified.body.collection.recordedSuccessAt));
    const paidInvoices = await manager(
      `/operator/invoices?stationId=${stationId}&invoiceStatus=PAID&attemptStatus=SUCCEEDED`,
    );
    assert.equal(paidInvoices.status, 200, JSON.stringify(paidInvoices));
    assert.deepEqual(
      paidInvoices.body.items.map((i) => i.invoiceId),
      [invoice.invoiceId],
    );
    assert.deepEqual(
      (
        await manager(
          `/operator/invoices?stationId=${stationId}&invoiceStatus=UNPAID`,
        )
      ).body.items,
      [],
    );
    const totals = await manager(
      `/operator/collections/summary?stationId=${stationId}&from=${today}&to=${today}`,
    );
    assert.equal(totals.status, 200, JSON.stringify(totals));
    assert.equal(totals.body.totalVnd, invoice.totalVnd);
    assert.equal(totals.body.collectionCount, 1);
    assert.equal(totals.body.complete, true);
    console.info("P2 collection totals and completeness passed");
    let incidentDetail = (
      await manager(`/operator/incidents/${incident.body.incidentId}`)
    ).body;
    const stopCommand = incidentDetail.commands.find((c) => c.kind === "STOP");
    const sourceEvidence = await manager(
      `/operator/incidents/${incident.body.incidentId}/source-refresh`,
      {
        method: "POST",
        body: {
          expectedVersion: incidentDetail.version,
          commandId: stopCommand.commandId,
          reason: "Đối chiếu chứng cứ bàn giao sau dừng",
        },
      },
    );
    assert.equal(sourceEvidence.status, 200, JSON.stringify(sourceEvidence));
    assert.ok(sourceEvidence.body.evidenceIds.length);
    incidentDetail = (
      await manager(`/operator/incidents/${incident.body.incidentId}`)
    ).body;
    const resolution = await manager(
      `/operator/incidents/${incident.body.incidentId}/resolve`,
      {
        method: "POST",
        body: {
          expectedIncidentVersion: incidentDetail.version,
          expectedSessionVersion: incidentDetail.session.version,
          kind: "RESOLVE_ISSUE",
          evidenceIds: sourceEvidence.body.evidenceIds,
          resolvedIssueIds: incidentDetail.issues
            .filter((i) => i.status === "OPEN")
            .map((i) => i.issueId),
          occurredAt: incidentDetail.session.handoverAt,
          reason: "Đã đủ chứng cứ dừng, số đo và bàn giao",
        },
      },
    );
    assert.equal(resolution.status, 200, JSON.stringify(resolution));
    assert.equal(resolution.body.incidentStatus, "RESOLVED");
    const jobId = committed.body.maintenanceJob.jobId;
    const drained = (
      await until(
        () => manager(`/operator/maintenance?stationId=${stationId}`),
        (r) =>
          r.body.items?.some((j) => j.jobId === jobId && j.state === "ACTIVE"),
        "Bảo trì chưa hoàn tất drain",
      )
    ).body.items.find((j) => j.jobId === jobId);
    const restored = await manager(`/operator/maintenance/${jobId}/restore`, {
      method: "POST",
      body: {
        expectedVersion: drained.version,
        reason: "Đã kiểm tra thiết bị và phục vụ lại",
      },
    });
    assert.equal(restored.status, 200, JSON.stringify(restored));
    console.info(
      "P2 signed device evidence, incident resolution and maintenance restore passed",
    );
    const futureIds = [];
    for (const days of [1, 2]) {
      const start = new Date(+startAt + days * 86400000),
        end = new Date(+start + 1800000);
      const future = await buyer("/bookings", {
        method: "POST",
        body: {
          portId,
          startAt: start.toISOString(),
          endAt: end.toISOString(),
        },
      });
      assert.equal(future.status, 201, JSON.stringify(future));
      futureIds.push(future.body.bookingId);
    }
    config = (await manager(`/operator/stations/${stationId}/config`)).body;
    const futurePreview = (
      await manager("/operator/changes/preview", {
        method: "POST",
        body: {
          target: { type: "STATION", id: stationId },
          expectedVersion: config.configVersion,
          change: { kind: "MAINTENANCE" },
          reason: "Bảo trì toàn trạm",
        },
      })
    ).body;
    assert.deepEqual(
      futurePreview.bookings
        .filter((b) => b.cancellable)
        .map((b) => b.bookingId)
        .sort(),
      futureIds.sort(),
    );
    const cancelled = await manager("/operator/changes/commit", {
      method: "POST",
      body: {
        previewId: futurePreview.previewId,
        impactHash: futurePreview.impactHash,
        changeHash: futurePreview.changeHash,
        expectedVersion: futurePreview.target.version,
        cancelBookingIds: futureIds,
        reason: "Bảo trì toàn trạm — hủy lịch không thể phục vụ",
      },
    });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled));
    for (const id of futureIds) {
      const booking = await buyer(`/bookings/${id}`);
      assert.equal(booking.body.status, "CANCELLED");
      assert.match(booking.body.cancellationReason, /Bảo trì toàn trạm/);
      const repeated = await buyer(`/bookings/${id}/cancel`, {
        method: "POST",
        body: {},
      });
      assert.equal(repeated.status, 200);
      assert.equal(
        repeated.body.cancellationReason,
        booking.body.cancellationReason,
      );
      assert.deepEqual((await buyer(`/bookings/${id}`)).body, booking.body);
    }
    console.info(
      "P2 all-future cancellation and customer-visible reasons passed",
    );
    const auditQuery = new URLSearchParams({
      from: new Date(Date.now() - 3600000).toISOString(),
      to: new Date(Date.now() + 3600000).toISOString(),
      limit: "2",
    });
    const audit = await admin(`/admin/audit?${auditQuery}`);
    assert.equal(audit.status, 200, JSON.stringify(audit));
    assert.equal(audit.body.partial, false);
    assert.ok(
      audit.body.items.every((a) => !("details" in a) && !("password" in a)),
    );
    assert.ok(audit.body.nextCursor);
    const next = await admin(
      `/admin/audit?${auditQuery}&cursor=${encodeURIComponent(audit.body.nextCursor)}`,
    );
    assert.equal(next.status, 200, JSON.stringify(next));
    const firstIds = new Set(
      audit.body.items.map((a) => `${a.source}:${a.auditId}`),
    );
    assert.ok(
      next.body.items.every((a) => !firstIds.has(`${a.source}:${a.auditId}`)),
    );
    console.info("P2 cross-service audit continuation passed");
    control("restart", "operations");
    await until(
      () => manager(`/operator/stations/${stationId}/config`),
      (r) => r.status === 200 && r.body.stationId === stationId,
      "Cấu hình mới không tồn tại sau restart",
    );
  },
);
