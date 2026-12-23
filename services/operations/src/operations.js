import { randomUUID } from "node:crypto";
import {
  ApiError,
  fail,
  iso,
  sqlTime,
  timestamp,
  bookingInterval,
  coversOpening,
  identifier,
  integer,
  stableHash,
  fee,
  isOpen,
  signalDisconnected,
} from "./domain.js";
import { rows, one, json, transaction } from "./db.js";

export class Operations {
  constructor(pool, { now = () => Date.now() } = {}) {
    this.pool = pool;
    this.now = now;
  }
  async audit(c, actor, action, id, details = {}, correlationId = null) {
    await rows(
      c,
      "INSERT INTO audit_log(occurred_at,actor,action,resource_id,correlation_id,details) VALUES (?,?,?,?,?,?)",
      [
        sqlTime(this.now()),
        actor,
        action,
        id,
        correlationId,
        JSON.stringify(details),
      ],
    );
  }
  async guard(c, customerId) {
    await rows(c, "INSERT IGNORE INTO customer_guard(customer_id) VALUES (?)", [
      customerId,
    ]);
    await one(
      c,
      "SELECT * FROM customer_guard WHERE customer_id=? FOR UPDATE",
      [customerId],
    );
  }
  async station(c, id) {
    const s = await one(
      c,
      "SELECT * FROM station WHERE station_id=? FOR UPDATE",
      [id],
    );
    if (!s) fail(404, "NOT_FOUND");
    return s;
  }
  async port(c, id) {
    const p = await one(c, "SELECT * FROM port WHERE port_id=? FOR UPDATE", [
      id,
    ]);
    if (!p) fail(404, "NOT_FOUND");
    return p;
  }
  async granted(c, actor, stationId) {
    if (actor.role !== "MANAGER")
      fail(403, "ACCESS_DENIED", "Chỉ người quản lý được thực hiện.");
    if (
      !(await one(
        c,
        "SELECT 1 FROM station_grant WHERE account_id=? AND station_id=? AND enabled=TRUE",
        [actor.id, stationId],
      ))
    )
      fail(404, "NOT_FOUND");
  }
  async lockBooking(c, id, actor = null, operator = false) {
    const initial = await one(c, "SELECT * FROM booking WHERE booking_id=?", [
      id,
    ]);
    if (!initial) fail(404, "NOT_FOUND");
    if (actor) {
      if (operator) await this.granted(c, actor, initial.station_id);
      else if (initial.customer_id !== actor.id) fail(404, "NOT_FOUND");
    }
    await this.guard(c, initial.customer_id);
    const station = await this.station(c, initial.station_id),
      port = await this.port(c, initial.port_id);
    if (actor && operator) await this.granted(c, actor, initial.station_id);
    const booking = await one(
      c,
      "SELECT * FROM booking WHERE booking_id=? FOR UPDATE",
      [id],
    );
    return { booking, station, port };
  }
  async lockSession(c, id, actor = null) {
    const initial = await one(
      c,
      "SELECT * FROM charging_session WHERE session_id=?",
      [id],
    );
    if (!initial || (actor && initial.customer_id !== actor.id))
      fail(404, "NOT_FOUND");
    const context = await this.lockBooking(c, initial.booking_id, actor);
    const session = await one(
      c,
      "SELECT * FROM charging_session WHERE session_id=? FOR UPDATE",
      [id],
    );
    if (!session) fail(404, "NOT_FOUND");
    return { ...context, session };
  }

  async receipt(c, actor, operation, resource, key, body, run) {
    if (
      typeof key !== "string" ||
      key.length < 1 ||
      key.length > 128 ||
      !/^[\x21-\x7e]+$/.test(key)
    )
      fail(400, "VALIDATION_ERROR", "Cần Idempotency-Key hợp lệ.");
    const args = [actor.id, operation, resource, key],
      fingerprint = stableHash(body);
    const prior = await one(
      c,
      "SELECT * FROM request_receipt WHERE actor=? AND operation=? AND resource_id=? AND idempotency_key=?",
      args,
    );
    if (prior) {
      if (prior.payload_hash !== fingerprint)
        fail(409, "KEY_REUSED", "Khóa yêu cầu đã được dùng với nội dung khác.");
      return { status: prior.response_status, body: json(prior.response) };
    }
    const result = await run();
    await rows(
      c,
      "INSERT INTO request_receipt(actor,operation,resource_id,idempotency_key,payload_hash,response_status,response) VALUES (?,?,?,?,?,?,?)",
      [...args, fingerprint, result.status, JSON.stringify(result.body)],
    );
    return result;
  }
  customer(actor) {
    if (actor.role !== "CUSTOMER")
      fail(403, "ACCESS_DENIED", "Chỉ khách hàng được thực hiện.");
  }
  async currentTariff(c, stationId, at = this.now()) {
    const t = await one(
      c,
      "SELECT * FROM tariff WHERE station_id=? AND effective_at<=? ORDER BY effective_at DESC LIMIT 1",
      [stationId, sqlTime(at)],
    );
    if (!t) fail(409, "TARIFF_UNAVAILABLE");
    return {
      tariffVersion: t.tariff_version,
      priceVndPerKwh: String(t.price_vnd_per_kwh),
      effectiveAt: iso(t.effective_at),
    };
  }
  async portFacts(c, { startAt, endAt }, where, args, portId = null) {
    const ports = await rows(
      c,
      `SELECT p.*, pl.service_status AS pillar_status,
      EXISTS(SELECT 1 FROM maintenance_job j WHERE j.station_id=p.station_id AND j.state<>'RESTORED'
        AND (j.target_type='STATION' OR (j.target_type='PILLAR' AND j.target_id=p.pillar_id)
          OR (j.target_type='PORT' AND j.target_id=p.port_id))) AS blocked,
      EXISTS(SELECT 1 FROM port_hold h WHERE h.port_id=p.port_id) AS held,
      EXISTS(SELECT 1 FROM booking_slot b WHERE b.port_id=p.port_id AND b.slot_start>=? AND b.slot_start<?) AS conflict
      FROM station s JOIN port p ON p.station_id=s.station_id LEFT JOIN pillar pl ON pl.pillar_id=p.pillar_id
      WHERE ${where} ${portId ? "AND p.port_id=?" : ""} ORDER BY p.port_id`,
      [
        startAt ? sqlTime(startAt) : null,
        endAt ? sqlTime(endAt) : null,
        ...args,
        ...(portId ? [portId] : []),
      ],
    );
    const windows = await rows(
      c,
      `SELECT w.* FROM opening_window w JOIN station s ON s.station_id=w.station_id
      WHERE ${where} ORDER BY w.day_of_week,w.start_minute`,
      args,
    );
    return [ports, windows];
  }
  // Re-read using the caller's transaction after acquiring booking/START locks.
  async availability(c, port, station, startAt, endAt) {
    const interval = { startAt, endAt };
    const [[current], windows] = await this.portFacts(
      c,
      interval,
      "s.station_id=?",
      [station.station_id],
      port.port_id,
    );
    if (!current) fail(409, "PORT_UNAVAILABLE");
    return this.describeAvailability(current, station, interval, windows);
  }
  describeAvailability(port, station, { startAt, endAt }, windows) {
    const serviceStatus = Number(port.blocked)
      ? "MAINTENANCE"
      : [
          station.service_status,
          port.pillar_status || "AVAILABLE",
          port.service_status,
        ].find((s) => s !== "AVAILABLE") || "AVAILABLE";
    const held = Boolean(Number(port.held));
    const disconnected = signalDisconnected(port.last_signal_at, this.now());
    let bookableIntervals = [];
    if (
      startAt &&
      endAt &&
      serviceStatus === "AVAILABLE" &&
      !disconnected &&
      coversOpening(startAt, endAt, windows)
    ) {
      if (!Number(port.conflict))
        bookableIntervals = [{ startAt: iso(startAt), endAt: iso(endAt) }];
    }
    return {
      bookableIntervals,
      serviceStatus,
      disconnected,
      readyToStart:
        serviceStatus === "AVAILABLE" &&
        !disconnected &&
        !held &&
        coversOpening(iso(this.now()), iso(this.now() + 1), windows),
      openingWindows: windows.map((w) => ({
        dayOfWeek: w.day_of_week,
        startMinute: w.start_minute,
        endMinute: w.end_minute,
      })),
    };
  }
  filterInterval(query) {
    if (Boolean(query.startAt) !== Boolean(query.endAt))
      fail(400, "VALIDATION_ERROR", "Cần cả startAt và endAt.");
    if (query.startAt)
      return bookingInterval(query.startAt, query.endAt, this.now());
    return {};
  }
  async stations(query) {
    const interval = this.filterInterval(query),
      lat = query.lat === undefined ? 10.7731 : Number(query.lat),
      lng = query.lng === undefined ? 106.703 : Number(query.lng),
      radius = query.radiusKm === undefined ? 50 : Number(query.radiusKm);
    if (
      !Number.isFinite(lat) ||
      Math.abs(lat) > 90 ||
      !Number.isFinite(lng) ||
      Math.abs(lng) > 180 ||
      !Number.isFinite(radius) ||
      radius <= 0 ||
      radius > 20000
    )
      fail(400, "VALIDATION_ERROR");
    // A latitude band is safe at the antimeridian and poles. Check exact distances below.
    const halfWidth = (radius * 180) / (Math.PI * 6371);
    const bounds = [lat - halfWidth, lat + halfWidth];
    const where = "s.latitude BETWEEN ? AND ?";
    const stations = await rows(
      this.pool,
      `SELECT s.*,
      (SELECT price_vnd_per_kwh FROM tariff WHERE station_id=s.station_id AND effective_at<=? ORDER BY effective_at DESC LIMIT 1) AS price
      FROM station s WHERE ${where}`,
      [sqlTime(this.now()), ...bounds],
    );
    const [allPorts, windows] = await this.portFacts(
      this.pool,
      interval,
      where,
      bounds,
    );
    const portsByStation = Map.groupBy(allPorts, (p) => p.station_id);
    const windowsByStation = Map.groupBy(windows, (w) => w.station_id);
    const result = [];
    for (const s of stations) {
      const rad = (x) => (x * Math.PI) / 180,
        a =
          Math.sin(rad(Number(s.latitude) - lat) / 2) ** 2 +
          Math.cos(rad(lat)) *
            Math.cos(rad(Number(s.latitude))) *
            Math.sin(rad(Number(s.longitude) - lng) / 2) ** 2;
      const distanceKm =
        6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
      if (distanceKm > radius) continue;
      const ports = portsByStation.get(s.station_id) || [];
      let matching = false;
      for (const p of ports) {
        if (
          query.connectorType &&
          p.connector_type.toUpperCase() !==
            String(query.connectorType).trim().toUpperCase()
        )
          continue;
        const available = this.describeAvailability(
          p,
          s,
          interval,
          windowsByStation.get(s.station_id) || [],
        );
        if (!interval.startAt || available.bookableIntervals.length) {
          matching = true;
          break;
        }
      }
      if (!matching) continue;
      if (s.price == null) fail(409, "TARIFF_UNAVAILABLE");
      result.push({
        stationId: s.station_id,
        code: s.code,
        configVersion: s.config_version,
        serviceStatus: s.service_status,
        name: s.name,
        address: s.address,
        latitude: Number(s.latitude),
        longitude: Number(s.longitude),
        distanceKm: Number(distanceKm.toFixed(3)),
        currentPriceVndPerKwh: String(s.price),
        connectorTypes: [...new Set(ports.map((p) => p.connector_type))],
      });
    }
    result.sort(
      (a, b) =>
        a.distanceKm - b.distanceKm || a.stationId.localeCompare(b.stationId),
    );
    return this.page(result, query.cursor);
  }
  page(data, cursor) {
    const offset = cursor === undefined ? 0 : Number(cursor);
    if (!Number.isSafeInteger(offset) || offset < 0)
      fail(400, "VALIDATION_ERROR");
    return {
      items: data.slice(offset, offset + 50),
      nextCursor: data.length > offset + 50 ? String(offset + 50) : null,
    };
  }
  async stationDetail(id, query = {}) {
    const interval = this.filterInterval(query),
      s = await one(this.pool, "SELECT * FROM station WHERE station_id=?", [
        id,
      ]);
    if (!s) fail(404, "NOT_FOUND");
    const [ports, windows] = await this.portFacts(
      this.pool,
      interval,
      "s.station_id=?",
      [id],
    );
    const openingWindows = windows.map((w) => ({
      dayOfWeek: w.day_of_week,
      startMinute: w.start_minute,
      endMinute: w.end_minute,
    }));
    const result = [];
    for (const p of ports)
      result.push({
        portId: p.port_id,
        pillarId: p.pillar_id,
        code: p.code,
        version: p.version,
        label: p.label,
        connectorType: p.connector_type,
        ratedPowerW: String(p.rated_power_w),
        sourceId: p.source_id,
        ...this.describeAvailability(p, s, interval, windows),
      });
    return {
      stationId: id,
      code: s.code,
      configVersion: s.config_version,
      name: s.name,
      address: s.address,
      latitude: Number(s.latitude),
      longitude: Number(s.longitude),
      serviceStatus: s.service_status,
      tariffRevision: s.tariff_revision,
      ...(await this.currentTariff(this.pool, id)),
      openingWindows,
      openingHours: openingWindows
        .map(
          (w) =>
            `${w.dayOfWeek}: ${String(Math.floor(w.startMinute / 60)).padStart(2, "0")}:${String(w.startMinute % 60).padStart(2, "0")}–${String(Math.floor(w.endMinute / 60)).padStart(2, "0")}:${String(w.endMinute % 60).padStart(2, "0")}`,
        )
        .join(", "),
      ports: result,
    };
  }
  bookingView(b) {
    return {
      bookingId: b.booking_id,
      version: b.version,
      bookingCode: b.booking_code,
      customerId: b.customer_id,
      portId: b.port_id,
      stationId: b.station_id,
      stationLabel: b.station_label,
      portLabel: b.port_label,
      startAt: iso(b.start_at),
      endAt: iso(b.end_at),
      status: b.status,
      createdAt: iso(b.created_at),
      cancellationReason: b.cancellation_reason,
      sessionId: b.session_id,
      handoverAt: iso(b.handover_at),
    };
  }
  sessionView(s) {
    const energy = String(s.final_energy_wh ?? s.last_energy_wh),
      last = s.last_meter_at && new Date(s.last_meter_at).getTime();
    return {
      sessionId: s.session_id,
      version: s.version,
      bookingId: s.booking_id,
      stationId: s.station_id,
      customerId: s.customer_id,
      portId: s.port_id,
      status: s.status,
      pendingReason: s.pending_reason,
      stopReason: s.stop_reason,
      acceptedAt: iso(s.accepted_at),
      startedAt: iso(s.started_at),
      endedAt: iso(s.stopped_at),
      endAt: iso(s.end_at),
      finalizedAt: iso(s.finalized_at),
      energyWh: energy,
      lastMeterAt: iso(s.last_meter_at),
      durationSeconds: s.started_at
        ? Math.max(
            0,
            Math.floor(
              ((s.stopped_at ? new Date(s.stopped_at).getTime() : this.now()) -
                new Date(s.started_at).getTime()) /
                1000,
            ),
          )
        : 0,
      staleData: isOpen(s.status) && (!last || this.now() - last > 30000),
      disconnected: signalDisconnected(s.last_meter_at, this.now()),
      tariffVersion: s.tariff_version,
      priceVndPerKwh: String(s.price_vnd_per_kwh),
      estimatedFeeVnd: fee(energy, s.price_vnd_per_kwh),
      currency: "VND",
      needsReview: Boolean(s.needs_review),
      handoverAt: iso(s.handover_at),
      invoiceState: s.finalized_at ? "PENDING_CREATION" : "NOT_ELIGIBLE",
    };
  }
  async createBooking(actor, key, body, correlationId) {
    this.customer(actor);
    identifier(body.portId);
    return transaction(this.pool, async (c) => {
      const initial = await one(c, "SELECT * FROM port WHERE port_id=?", [
        body.portId,
      ]);
      if (!initial) fail(404, "NOT_FOUND");
      await this.guard(c, actor.id);
      const s = await this.station(c, initial.station_id),
        p = await this.port(c, body.portId);
      return this.receipt(
        c,
        actor,
        "CREATE_BOOKING",
        "",
        key,
        body,
        async () => {
          const interval = bookingInterval(
            body.startAt,
            body.endAt,
            this.now(),
          );
          if (
            await one(
              c,
              "SELECT 1 FROM charging_session WHERE open_customer=?",
              [actor.id],
            )
          )
            fail(409, "ACTIVE_SESSION", "Bạn còn phiên chưa kết thúc.");
          const a = await this.availability(
            c,
            p,
            s,
            interval.startAt,
            interval.endAt,
          );
          if (a.serviceStatus !== "AVAILABLE") fail(409, "PORT_UNAVAILABLE");
          if (a.disconnected)
            fail(
              409,
              "PORT_OFFLINE",
              "Cổng sạc mất kết nối. Vui lòng thử lại sau.",
            );
          if (!a.bookableIntervals.length)
            fail(
              409,
              "SLOT_CONFLICT",
              "Khoảng đặt không còn trống hoặc ngoài giờ mở cửa.",
            );
          const id = randomUUID(),
            code = `BK${id.replaceAll("-", "").slice(0, 12).toUpperCase()}`;
          await rows(
            c,
            "INSERT INTO booking(booking_id,booking_code,customer_id,port_id,station_id,station_label,port_label,start_at,end_at,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            [
              id,
              code,
              actor.id,
              p.port_id,
              s.station_id,
              s.name,
              p.label,
              sqlTime(interval.startAt),
              sqlTime(interval.endAt),
              "CONFIRMED",
              sqlTime(this.now()),
            ],
          );
          try {
            for (const slot of interval.slots)
              await rows(
                c,
                "INSERT INTO booking_slot(port_id,customer_id,slot_start,booking_id) VALUES (?,?,?,?)",
                [p.port_id, actor.id, sqlTime(slot), id],
              );
          } catch (e) {
            if (e.code === "ER_DUP_ENTRY")
              fail(409, "SLOT_CONFLICT", "Khách hoặc cổng đã có lịch trùng.");
            throw e;
          }
          await this.audit(
            c,
            actor.id,
            "BOOKING_CREATED",
            id,
            interval,
            correlationId,
          );
          return {
            status: 201,
            body: {
              bookingId: id,
              bookingCode: code,
              status: "CONFIRMED",
              startAt: interval.startAt,
              endAt: interval.endAt,
            },
          };
        },
      );
    });
  }
  async listBookings(actor, query) {
    this.customer(actor);
    const data = await rows(
      this.pool,
      "SELECT * FROM booking WHERE customer_id=? ORDER BY created_at DESC,booking_id",
      [actor.id],
    );
    return this.page(
      data
        .filter((b) => !query.status || b.status === query.status)
        .map((b) => this.bookingView(b)),
      query.cursor,
    );
  }
  async delivery(c, session) {
    if (!session?.finalized_at) return {};
    const job = await one(
      c,
      "SELECT status,last_error,attempts FROM outbox WHERE aggregate_id=? AND kind='SessionFinalized.v1'",
      [session.session_id],
    );
    if (job?.status !== "REVIEW") return {};
    return {
      invoiceReview: true,
      reviewCode: /^BILLING_HTTP_(400|409|422)$/.test(job.last_error)
        ? job.last_error
        : "BILLING_REVIEW",
      deliveryAttempts: job.attempts,
    };
  }
  async retryInvoice(actor, id, key, body, correlation) {
    if (
      !body ||
      Object.keys(body).some(
        (k) => !["reason", "expectedAttempts"].includes(k),
      ) ||
      !Number.isSafeInteger(body.expectedAttempts) ||
      typeof body.reason !== "string" ||
      !body.reason.trim() ||
      body.reason.length > 200
    )
      fail(400, "VALIDATION_ERROR");
    return transaction(this.pool, async (c) => {
      const { session: s } = await this.lockSession(c, id);
      await this.management.grant(c, actor, s.station_id, "can_verify_payment");
      return this.receipt(
        c,
        actor,
        "RETRY_INVOICE",
        id,
        key,
        body,
        async () => {
          const result = await rows(
            c,
            "UPDATE outbox SET status='RETRY',next_attempt_at=? WHERE kind='SessionFinalized.v1' AND aggregate_id=? AND status='REVIEW' AND attempts=?",
            [sqlTime(this.now()), id, body.expectedAttempts],
          );
          if (!result.affectedRows) fail(409, "STATE_CHANGED");
          await this.audit(
            c,
            actor.id,
            "INVOICE_REQUEUED",
            id,
            { stationId: s.station_id, reason: body.reason },
            correlation,
          );
          return {
            status: 202,
            body: { sessionId: id, invoiceState: "PENDING_CREATION" },
          };
        },
      );
    });
  }
  async bookingDetail(actor, id) {
    this.customer(actor);
    const b = await one(
      this.pool,
      "SELECT * FROM booking WHERE booking_id=? AND customer_id=?",
      [id, actor.id],
    );
    if (!b) fail(404, "NOT_FOUND");
    const s = await one(
      this.pool,
      "SELECT * FROM charging_session WHERE booking_id=? ORDER BY accepted_at DESC LIMIT 1",
      [id],
    );
    return {
      ...this.bookingView(b),
      ...(await this.delivery(this.pool, s)),
      invoiceState: s?.finalized_at ? "PENDING_CREATION" : "NOT_ELIGIBLE",
      sessionId: s?.session_id ?? null,
      sessionStatus: s?.status ?? null,
      finalizedAt: iso(s?.finalized_at),
      pendingReason: s?.pending_reason ?? null,
    };
  }
  async cancel(actor, id, key, body, correlationId) {
    this.customer(actor);
    return transaction(this.pool, async (c) => {
      const { booking: b } = await this.lockBooking(c, id, actor);
      return this.receipt(
        c,
        actor,
        "CANCEL_BOOKING",
        id,
        key,
        body,
        async () => {
          if (b.status === "CANCELLED")
            return { status: 200, body: this.bookingView(b) };
          if (
            b.status !== "CONFIRMED" ||
            this.now() >= new Date(b.end_at).getTime()
          )
            fail(409, "BOOKING_NOT_CANCELLABLE");
          if (
            await one(
              c,
              "SELECT 1 FROM charging_session WHERE booking_id=? AND (started_at IS NOT NULL OR open_customer IS NOT NULL)",
              [id],
            )
          )
            fail(409, "BOOKING_NOT_CANCELLABLE");
          await rows(
            c,
            "UPDATE booking SET version=version+1,status='CANCELLED',cancellation_reason='CUSTOMER_REQUEST' WHERE booking_id=?",
            [id],
          );
          await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [id]);
          await this.audit(
            c,
            actor.id,
            "BOOKING_CANCELLED",
            id,
            {},
            correlationId,
          );
          return {
            status: 200,
            body: {
              ...this.bookingView(b),
              status: "CANCELLED",
              version: b.version + 1,
              cancellationReason: "CUSTOMER_REQUEST",
            },
          };
        },
      );
    });
  }
  async startQuote(actor, id) {
    this.customer(actor);
    return transaction(this.pool, async (c) => {
      const { booking: b } = await this.lockBooking(c, id, actor);
      if (b.status !== "CONFIRMED") fail(409, "BOOKING_NOT_STARTABLE");
      return {
        ...(await this.currentTariff(c, b.station_id)),
        capturedAt: iso(this.now()),
      };
    });
  }
  async queueCommand(c, s, kind, reason) {
    const existing = await one(
      c,
      "SELECT * FROM device_command WHERE session_id=? AND kind=? FOR UPDATE",
      [s.session_id, kind],
    );
    if (existing) return existing.command_id;
    const id = randomUUID(),
      at = iso(this.now());
    const payload = {
      deviceId: s.device_id,
      portId: s.port_id,
      sessionId: s.session_id,
      kind,
      acceptedAt: at,
      ...(kind === "START"
        ? {
            startBefore: iso(s.end_at),
            stopAt: iso(s.end_at),
            ratedPowerW: String(s.rated_power_w_snapshot),
          }
        : {}),
    };
    await rows(
      c,
      "INSERT INTO device_command(command_id,session_id,kind,source_id,payload,created_at) VALUES (?,?,?,?,?,?)",
      [
        id,
        s.session_id,
        kind,
        s.source_id,
        JSON.stringify(payload),
        sqlTime(at),
      ],
    );
    await rows(
      c,
      "INSERT INTO outbox(outbox_id,kind,aggregate_id,payload,next_attempt_at) VALUES (?,?,?,?,?)",
      [
        randomUUID(),
        "COMMAND",
        id,
        JSON.stringify({
          commandId: id,
          sourceId: s.source_id,
          command: payload,
        }),
        sqlTime(at),
      ],
    );
    if (kind === "STOP")
      await rows(
        c,
        "UPDATE charging_session SET version=version+1,status='STOP_PENDING',pending_reason='AWAITING_STOP',stop_reason=COALESCE(stop_reason,?) WHERE session_id=?",
        [reason || "CUSTOMER_REQUEST", s.session_id],
      );
    return id;
  }
  async start(actor, id, key, body, correlationId) {
    this.customer(actor);
    identifier(body.acceptedTariffVersion);
    return transaction(this.pool, async (c) => {
      const {
        booking: b,
        station,
        port,
      } = await this.lockBooking(c, id, actor);
      return this.receipt(c, actor, "START", id, key, body, async () => {
        const at = this.now();
        if (b.status !== "CONFIRMED") fail(409, "BOOKING_NOT_STARTABLE");
        if (at < new Date(b.start_at).getTime())
          fail(409, "BOOKING_NOT_STARTED", "Chưa đến giờ đặt.");
        if (at >= new Date(b.end_at).getTime()) fail(409, "BOOKING_EXPIRED");
        if (
          await one(c, "SELECT 1 FROM charging_session WHERE open_customer=?", [
            actor.id,
          ])
        )
          fail(409, "ACTIVE_SESSION");
        const a = await this.availability(
          c,
          port,
          station,
          iso(b.start_at),
          iso(b.end_at),
        );
        if (a.serviceStatus !== "AVAILABLE") fail(409, "PORT_UNAVAILABLE");
        if (a.disconnected)
          fail(
            409,
            "PORT_OFFLINE",
            "Cổng sạc mất kết nối. Vui lòng thử lại sau.",
          );
        if (!a.readyToStart)
          fail(409, "PORT_NOT_HANDED_OVER", "Cổng chưa được bàn giao.");
        const t = await this.currentTariff(c, b.station_id, at);
        if (body.acceptedTariffVersion !== t.tariffVersion)
          fail(
            409,
            "PRICE_CHANGED",
            "Giá đã thay đổi. Vui lòng xác nhận lại.",
            t,
          );
        const sessionId = randomUUID();
        await rows(
          c,
          "INSERT INTO charging_session(session_id,booking_id,customer_id,station_id,port_id,source_id,device_id,status,accepted_at,end_at,tariff_version,price_vnd_per_kwh,pending_reason,rated_power_w_snapshot) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
          [
            sessionId,
            id,
            actor.id,
            b.station_id,
            b.port_id,
            port.source_id,
            port.device_id,
            "START_PENDING",
            sqlTime(at),
            sqlTime(b.end_at),
            t.tariffVersion,
            t.priceVndPerKwh,
            "AWAITING_START",
            String(port.rated_power_w),
          ],
        );
        await rows(
          c,
          "INSERT INTO port_hold(port_id,session_id) VALUES (?,?)",
          [b.port_id, sessionId],
        );
        const s = await one(
          c,
          "SELECT * FROM charging_session WHERE session_id=? FOR UPDATE",
          [sessionId],
        );
        const commandId = await this.queueCommand(c, s, "START");
        await this.audit(
          c,
          actor.id,
          "START_ACCEPTED",
          sessionId,
          { commandId, ...t },
          correlationId,
        );
        return {
          status: 202,
          body: { sessionId, commandId, status: "START_PENDING" },
        };
      });
    });
  }
  async sessionDetail(actor, id) {
    this.customer(actor);
    const s = await one(
      this.pool,
      "SELECT * FROM charging_session WHERE session_id=? AND customer_id=?",
      [id, actor.id],
    );
    if (!s) fail(404, "NOT_FOUND");
    const p = await one(
      this.pool,
      "SELECT last_signal_at FROM port WHERE port_id=?",
      [s.port_id],
    );
    const reading =
      s.last_meter_at &&
      (await one(
        this.pool,
        "SELECT power_w FROM meter_reading WHERE session_id=? AND occurred_at=? ORDER BY sequence_no DESC LIMIT 1",
        [id, s.last_meter_at],
      ));
    const stopRequested = Boolean(
      await one(
        this.pool,
        "SELECT command_id FROM device_command WHERE session_id=? AND kind='STOP'",
        [id],
      ),
    );
    return {
      ...this.sessionView(s),
      ...(await this.delivery(this.pool, s)),
      powerW: s.stopped_at
        ? "0"
        : reading?.power_w == null
          ? null
          : String(reading.power_w),
      disconnected: signalDisconnected(p?.last_signal_at, this.now()),
      stopRequested,
      canRequestStop: Boolean(
        isOpen(s.status) &&
          s.started_at &&
          !s.stopped_at &&
          !s.finalized_at &&
          !stopRequested,
      ),
    };
  }
  async stop(actor, id, key, body, correlationId) {
    this.customer(actor);
    return transaction(this.pool, async (c) => {
      const { session: s } = await this.lockSession(c, id, actor);
      return this.receipt(c, actor, "STOP", id, key, body, async () => {
        if (!isOpen(s.status))
          return { status: 200, body: this.sessionView(s) };
        if (!s.started_at)
          fail(409, "START_PENDING", "Đang xác minh kết quả bắt đầu.");
        if (s.stopped_at || s.finalized_at) {
          const existing = await one(
            c,
            "SELECT command_id FROM device_command WHERE session_id=? AND kind='STOP'",
            [id],
          );
          if (!existing) return { status: 200, body: this.sessionView(s) };
          return {
            status: 202,
            body: {
              sessionId: id,
              commandId: existing.command_id,
              status: s.status,
            },
          };
        }
        const commandId = await this.queueCommand(
          c,
          s,
          "STOP",
          "CUSTOMER_REQUEST",
        );
        await this.audit(
          c,
          actor.id,
          "STOP_ACCEPTED",
          id,
          { commandId },
          correlationId,
        );
        return {
          status: 202,
          body: {
            sessionId: id,
            commandId,
            status: s.stopped_at ? "VERIFY_PENDING" : "STOP_PENDING",
          },
        };
      });
    });
  }
  async operatorStations(actor) {
    if (actor.role !== "MANAGER") fail(403, "ACCESS_DENIED");
    const data = await rows(
      this.pool,
      "SELECT s.*,g.can_resolve_session,g.can_verify_payment,g.version AS grant_version FROM station s JOIN station_grant g ON g.station_id=s.station_id WHERE g.account_id=? AND g.enabled=TRUE",
      [actor.id],
    );
    const items = [];
    for (const s of data)
      items.push({
        stationId: s.station_id,
        code: s.code,
        configVersion: s.config_version,
        serviceStatus: s.service_status,
        name: s.name,
        canResolveSession: Boolean(s.can_resolve_session),
        canVerifyPayment: Boolean(s.can_verify_payment),
        grantVersion: s.grant_version,
        openingWindows: (
          await rows(
            this.pool,
            "SELECT * FROM opening_window WHERE station_id=? ORDER BY day_of_week,start_minute",
            [s.station_id],
          )
        ).map((w) => ({
          dayOfWeek: w.day_of_week,
          startMinute: w.start_minute,
          endMinute: w.end_minute,
        })),
        tariffRevision: s.tariff_revision,
        ...(await this.currentTariff(this.pool, s.station_id)),
      });
    return { items };
  }
  async tariffHistory(actor, id) {
    await this.granted(this.pool, actor, id);
    const now = this.now();
    const list = await rows(
      this.pool,
      "SELECT tariff_version, price_vnd_per_kwh, effective_at, changed_by FROM tariff WHERE station_id=? ORDER BY effective_at DESC, tariff_version DESC LIMIT 50",
      [id],
    );
    let activeMarked = false;
    const items = list.map((r) => {
      const effMs = new Date(r.effective_at).getTime();
      let status = "PAST";
      if (effMs > now) status = "SCHEDULED";
      else if (!activeMarked) {
        status = "ACTIVE";
        activeMarked = true;
      }
      return {
        tariffVersion: r.tariff_version,
        priceVndPerKwh: String(r.price_vnd_per_kwh),
        effectiveAt: iso(r.effective_at),
        changedBy: r.changed_by,
        status,
      };
    });
    return { stationId: id, serverTime: iso(now), items };
  }
  async tariff(actor, id, key, body, correlationId) {
    integer(body.priceVndPerKwh, { positive: true, max: 1000000000n });
    if (
      !Number.isSafeInteger(body.expectedRevision) ||
      body.expectedRevision < 1
    )
      fail(400, "VALIDATION_ERROR");
    return transaction(this.pool, async (c) => {
      await this.granted(c, actor, id);
      const s = await this.station(c, id);
      await this.granted(c, actor, id);
      return this.receipt(c, actor, "TARIFF", id, key, body, async () => {
        const at = this.now(),
          effective =
            body.effectiveAt === undefined ? at : timestamp(body.effectiveAt);
        if (
          (body.effectiveAt !== undefined && effective < at) ||
          body.expectedRevision !== s.tariff_revision
        )
          fail(409, "TARIFF_CONFLICT");
        const version = randomUUID();
        try {
          await rows(
            c,
            "INSERT INTO tariff(tariff_version,station_id,price_vnd_per_kwh,effective_at,changed_by) VALUES (?,?,?,?,?)",
            [version, id, body.priceVndPerKwh, sqlTime(effective), actor.id],
          );
        } catch (e) {
          if (e.code === "ER_DUP_ENTRY") fail(409, "TARIFF_CONFLICT");
          throw e;
        }
        await rows(
          c,
          "UPDATE station SET tariff_revision=tariff_revision+1 WHERE station_id=?",
          [id],
        );
        const response = {
          tariffVersion: version,
          priceVndPerKwh: body.priceVndPerKwh,
          effectiveAt: iso(effective),
          tariffRevision: s.tariff_revision + 1,
        };
        await this.audit(
          c,
          actor.id,
          "TARIFF_CHANGED",
          id,
          response,
          correlationId,
        );
        return { status: 201, body: response };
      });
    });
  }
  async sales(actor, query) {
    if (actor.role !== "MANAGER") fail(403, "ACCESS_DENIED");
    if (query.stationId) await this.granted(this.pool, actor, query.stationId);
    let from = -Infinity,
      to = Infinity;
    const dateBound = (value, end) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400, "VALIDATION_ERROR");
      return timestamp(`${value}T00:00:00+07:00`) + (end ? 86400000 : 0);
    };
    if (query.from) from = dateBound(query.from, false);
    if (query.to) to = dateBound(query.to, true);
    if (from >= to) fail(400, "VALIDATION_ERROR");
    const offset = Number(query.cursor ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0)
      fail(400, "VALIDATION_ERROR");
    const args = [actor.id];
    let sql =
      "SELECT b.* FROM booking b JOIN station_grant g ON g.station_id=b.station_id WHERE g.account_id=? AND g.enabled=TRUE";
    for (const [column, value] of [
      ["station_id", query.stationId],
      ["port_id", query.portId],
      ["status", query.status],
    ]) {
      if (!value) continue;
      sql += " AND b." + column + "=?";
      args.push(identifier(value));
    }
    if (query.review === "true")
      sql +=
        " AND EXISTS (SELECT 1 FROM outbox o WHERE o.aggregate_id=b.session_id AND o.kind='SessionFinalized.v1' AND o.status='REVIEW')";
    if (query.from) {
      sql += " AND b.created_at>=?";
      args.push(sqlTime(from));
    }
    if (query.to) {
      sql += " AND b.created_at<?";
      args.push(sqlTime(to));
    }
    const data = await rows(
      this.pool,
      sql +
        " ORDER BY b.created_at DESC,b.booking_id LIMIT 51 OFFSET " +
        offset,
      args,
    );
    return {
      items: data.slice(0, 50).map((b) => this.bookingView(b)),
      nextCursor: data.length > 50 ? String(offset + 50) : null,
    };
  }
  async saleDetail(actor, id) {
    return transaction(this.pool, async (c) => {
      const { booking: b } = await this.lockBooking(c, id, actor, true);
      const s = await one(
        c,
        "SELECT * FROM charging_session WHERE booking_id=? ORDER BY accepted_at DESC LIMIT 1",
        [id],
      );
      return {
        canVerifyPayment: Boolean(
          (
            await one(
              c,
              "SELECT can_verify_payment FROM station_grant WHERE account_id=? AND station_id=? AND enabled=TRUE",
              [actor.id, b.station_id],
            )
          )?.can_verify_payment,
        ),
        canCancelBooking:
          b.status === "CONFIRMED" &&
          new Date(b.end_at).getTime() > this.now() &&
          !(s && (s.started_at || s.open_customer)),
        booking: this.bookingView(b),
        session: s
          ? { ...this.sessionView(s), ...(await this.delivery(c, s)) }
          : null,
        invoiceState: s?.finalized_at ? "PENDING_CREATION" : "NOT_ELIGIBLE",
      };
    });
  }
}
