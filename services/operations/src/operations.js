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
  async availability(c, port, station, startAt, endAt) {
    const windows = await rows(
      c,
      "SELECT * FROM opening_window WHERE station_id=?",
      [station.station_id],
    );
    const pillar = port.pillar_id
      ? await one(c, "SELECT * FROM pillar WHERE pillar_id=?", [port.pillar_id])
      : null;
    const blocked = this.management
      ? (await this.management.jobsForPort(c, port)).length > 0
      : false;
    const serviceStatus = blocked
      ? "MAINTENANCE"
      : [
          station.service_status,
          pillar?.service_status || "AVAILABLE",
          port.service_status,
        ].find((s) => s !== "AVAILABLE") || "AVAILABLE";
    const hold = await one(
      c,
      "SELECT h.session_id, s.end_at, s.status FROM port_hold h LEFT JOIN charging_session s ON s.session_id=h.session_id WHERE h.port_id=?",
      [port.port_id],
    );
    const held = Boolean(hold);
    const disconnected = port.source_id==="esp-demo" ? (!port.last_signal_at || this.now()-new Date(port.last_signal_at).getTime()>15000 || !!(await one(c,"SELECT 1 FROM iot_telemetry WHERE device_id=? AND fire_open=TRUE",[port.device_id]))) : signalDisconnected(port.last_signal_at, this.now());
    let bookableIntervals = [];
    if (
      startAt &&
      endAt &&
      serviceStatus === "AVAILABLE" &&
      !disconnected &&
      coversOpening(startAt, endAt, windows)
    ) {
      const conflict = await one(
        c,
        "SELECT 1 FROM booking_slot WHERE port_id=? AND slot_start>=? AND slot_start<? LIMIT 1",
        [port.port_id, sqlTime(startAt), sqlTime(endAt)],
      );
      if (!conflict)
        bookableIntervals = [{ startAt: iso(startAt), endAt: iso(endAt) }];
    }
    return {
      bookableIntervals,
      serviceStatus,
      disconnected,
      held,
      openNow:coversOpening(iso(this.now()),iso(this.now()+1),windows),
      busyUntil: hold?.end_at ? iso(hold.end_at) : null,
      activeSessionStatus: hold?.status || null,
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
  async inspectStation(s, interval = {}, options = {}) {
    const connectorType = options.connectorType
      ? options.connectorType.toUpperCase()
      : null;
    const mode = options.mode || null;
    const pillarRows = await rows(
      this.pool,
      "SELECT pillar_id, code, label, service_status FROM pillar WHERE station_id=?",
      [s.station_id],
    );
    const ports = await rows(
      this.pool,
      "SELECT * FROM port WHERE station_id=?",
      [s.station_id],
    );
    const portToPillar = new Map(ports.map((p) => [p.port_id, p.pillar_id]));
    const fireRows = await rows(
      this.pool,
      "SELECT t.device_id, t.fire_open, t.payload, t.maintenance_id, p.port_id, p.pillar_id FROM iot_telemetry t JOIN port p ON p.device_id=t.device_id WHERE p.station_id=? AND t.fire_open=TRUE",
      [s.station_id],
    );
    const activeJobs = await rows(
      this.pool,
      "SELECT job_id, target_type, target_id, mode, state, reason FROM maintenance_job WHERE station_id=? AND state IN ('DRAINING','ACTIVE')",
      [s.station_id],
    );
    const openReports = await rows(
      this.pool,
      "SELECT report_id, pillar_id, port_id, category, description, status FROM customer_incident_report WHERE station_id=? AND status IN ('OPEN','ACKNOWLEDGED')",
      [s.station_id],
    );
    const openIncidents = await rows(
      this.pool,
      "SELECT incident_id, port_id, session_id, kind, status, reason FROM incident WHERE station_id=? AND status IN ('OPEN','IN_PROGRESS')",
      [s.station_id],
    );
    const jobById = new Map(activeJobs.map((j) => [j.job_id, j]));
    const reportsByPillar = new Map();
    const incidentsByPillar = new Map();
    for (const r of openReports) {
      const pid = r.pillar_id || portToPillar.get(r.port_id) || null;
      if (!pid) continue;
      if (!reportsByPillar.has(pid)) reportsByPillar.set(pid, []);
      reportsByPillar.get(pid).push(r);
    }
    for (const inc of openIncidents) {
      const pid = portToPillar.get(inc.port_id) || null;
      if (!pid) continue;
      if (!incidentsByPillar.has(pid)) incidentsByPillar.set(pid, []);
      incidentsByPillar.get(pid).push(inc);
    }
    const faultRank = { SHORT_CIRCUIT: 1, FIRE: 2 };
    const setFault = (current, next) => {
      if (!next) return current;
      if (!current || (faultRank[next.kind] || 0) > (faultRank[current.kind] || 0))
        return next;
      return current;
    };
    const parsePayload = (val) => {
      if (!val) return {};
      if (typeof val === "object") return val;
      try {
        return JSON.parse(val);
      } catch {
        return {};
      }
    };
    const faultByPillar = new Map();
    let stationFault = null;
    const recordFault = (pillarId, fault) => {
      stationFault = setFault(stationFault, fault);
      if (pillarId) {
        faultByPillar.set(
          pillarId,
          setFault(faultByPillar.get(pillarId), fault),
        );
      }
    };
    for (const f of fireRows) {
      const payload = parsePayload(f.payload);
      const linkedJob = f.maintenance_id ? jobById.get(f.maintenance_id) : null;
      const isShort =
        payload.type === "SHORT_CIRCUIT_SIMULATED" ||
        payload.shortPending === true ||
        /ngắn mạch/i.test(linkedJob?.reason || "");
      recordFault(f.pillar_id || portToPillar.get(f.port_id), {
        kind: isShort ? "SHORT_CIRCUIT" : "FIRE",
        label: isShort ? "Sự cố ngắn mạch" : "Sự cố cháy",
        reason:
          linkedJob?.reason ||
          (isShort
            ? "Thiết bị IoT báo sự cố ngắn mạch."
            : "Thiết bị IoT phát hiện lửa / cháy."),
      });
    }
    for (const job of activeJobs) {
      const reason = String(job.reason || "");
      let fault = null;
      if (/ngắn mạch/i.test(reason)) {
        fault = {
          kind: "SHORT_CIRCUIT",
          label: "Sự cố ngắn mạch",
          reason,
        };
      } else if (/phát hiện lửa|cháy|quá nhiệt/i.test(reason)) {
        fault = {
          kind: "FIRE",
          label: "Sự cố cháy",
          reason,
        };
      }
      if (!fault) continue;
      const pillarId =
        job.target_type === "PILLAR"
          ? job.target_id
          : job.target_type === "PORT"
            ? portToPillar.get(job.target_id)
            : null;
      recordFault(pillarId, fault);
    }
    for (const r of openReports) {
      if (r.category !== "OVERHEAT_SPARK") continue;
      const pillarId = r.pillar_id || portToPillar.get(r.port_id) || null;
      recordFault(pillarId, {
        kind: "FIRE",
        label: "Cảnh báo quá nhiệt / tia lửa",
        reason: r.description || "Khách hàng báo quá nhiệt / tia lửa.",
      });
    }

    let matching = false;
    const totalPorts = ports.length;
    let matchedPorts = 0;
    let availablePorts = 0;
    let busyPorts = 0;
    let onlinePorts = 0;
    let maintenancePorts = 0;
    let outOfServicePorts = 0;
    let offlinePorts = 0;
    const portStatuses = new Map();
    for (const p of ports) {
      if (connectorType && p.connector_type.toUpperCase() !== connectorType)
        continue;
      matchedPorts++;
      const available = await this.availability(
        this.pool,
        p,
        s,
        interval.startAt,
        interval.endAt,
      );
      portStatuses.set(p.port_id, available);
      const isOccupiedNow = Boolean(
        available.held || available.busyUntil || available.activeSessionStatus,
      );
      if (!available.disconnected) onlinePorts++;
      if (available.serviceStatus === "MAINTENANCE") maintenancePorts++;
      else if (available.serviceStatus === "OUT_OF_SERVICE") outOfServicePorts++;
      else if (available.disconnected) offlinePorts++;
      else if (isOccupiedNow) busyPorts++;
      if (mode === "NOW") {
        try {
          await this.walkInWindow(this.pool, p, s);
          matching = true;
          availablePorts++;
        } catch (error) {
          if (!(error instanceof ApiError)) throw error;
        }
        continue;
      }
      if (
        available.serviceStatus === "AVAILABLE" &&
        !available.disconnected &&
        (interval.startAt ? available.bookableIntervals.length : !isOccupiedNow)
      )
        availablePorts++;
      if (!interval.startAt || available.bookableIntervals.length)
        matching = true;
    }

    const pillarsSummary = {
      total: pillarRows.length,
      available: 0,
      busy: 0,
      maintenance: 0,
      outOfService: 0,
      fault: 0,
      incident: 0,
    };
    const pillars = pillarRows.map((pl) => {
      const pPorts = ports.filter((p) => p.pillar_id === pl.pillar_id);
      const pAvailList = pPorts
        .map((p) => portStatuses.get(p.port_id))
        .filter(Boolean);
      const pFault = faultByPillar.get(pl.pillar_id) || null;
      const pReports = reportsByPillar.get(pl.pillar_id) || [];
      const pIncidents = incidentsByPillar.get(pl.pillar_id) || [];
      const busyCount = pAvailList.filter(
        (av) =>
          av.serviceStatus === "AVAILABLE" &&
          !av.disconnected &&
          (av.held || av.busyUntil || av.activeSessionStatus),
      ).length;
      const availCount = pAvailList.filter(
        (av) =>
          av.serviceStatus === "AVAILABLE" &&
          !av.disconnected &&
          !av.held &&
          !av.busyUntil &&
          !av.activeSessionStatus &&
          (!interval.startAt || av.bookableIntervals.length),
      ).length;
      const hasOnlineAvail = pAvailList.some(
        (av) => av.serviceStatus === "AVAILABLE" && !av.disconnected,
      );
      let plStatus;
      if (pFault) plStatus = pFault.kind;
      else if (s.service_status !== "AVAILABLE") plStatus = s.service_status;
      else if (pl.service_status !== "AVAILABLE") plStatus = pl.service_status;
      else if (
        pAvailList.length &&
        pAvailList.every((av) => av.serviceStatus === "MAINTENANCE")
      )
        plStatus = "MAINTENANCE";
      else if (
        pAvailList.length &&
        pAvailList.every((av) => av.serviceStatus === "OUT_OF_SERVICE")
      )
        plStatus = "OUT_OF_SERVICE";
      else if (pAvailList.length && hasOnlineAvail && availCount === 0)
        plStatus = "BUSY";
      else plStatus = "AVAILABLE";

      if (plStatus === "FIRE" || plStatus === "SHORT_CIRCUIT")
        pillarsSummary.fault++;
      else if (plStatus === "MAINTENANCE") pillarsSummary.maintenance++;
      else if (plStatus === "OUT_OF_SERVICE") pillarsSummary.outOfService++;
      else if (plStatus === "BUSY") pillarsSummary.busy++;
      else pillarsSummary.available++;

      const hasIncident = Boolean(
        pFault ||
          pIncidents.length > 0 ||
          pReports.length > 0 ||
          plStatus === "MAINTENANCE" ||
          plStatus === "OUT_OF_SERVICE",
      );
      if (hasIncident) pillarsSummary.incident++;

      const incidentKind = pFault
        ? pFault.kind
        : pIncidents.length > 0
          ? "INCIDENT"
          : pReports.length > 0
            ? "CUSTOMER_REPORT"
            : plStatus === "MAINTENANCE"
              ? "MAINTENANCE"
              : plStatus === "OUT_OF_SERVICE"
                ? "OUT_OF_SERVICE"
                : null;
      const incidentLabel = pFault
        ? pFault.label
        : pIncidents.length > 0
          ? `${pIncidents.length} sự cố vận hành`
          : pReports.length > 0
            ? `${pReports.length} báo cáo từ khách`
            : plStatus === "MAINTENANCE"
              ? "Đang bảo trì"
              : plStatus === "OUT_OF_SERVICE"
                ? "Tạm ngừng"
                : null;
      const incidentReason =
        pFault?.reason || pIncidents[0]?.reason || pReports[0]?.description || null;

      const pillarPorts = pPorts.map((p) => {
        const av = portStatuses.get(p.port_id);
        let portStatus = "AVAILABLE";
        if (pFault) portStatus = pFault.kind;
        else if (s.service_status !== "AVAILABLE") portStatus = s.service_status;
        else if (pl.service_status !== "AVAILABLE") portStatus = pl.service_status;
        else if (av?.serviceStatus && av.serviceStatus !== "AVAILABLE") portStatus = av.serviceStatus;
        else if (av?.disconnected) portStatus = "OFFLINE";
        else if (av?.held || av?.busyUntil || av?.activeSessionStatus) portStatus = "BUSY";
        return {
          portId: p.port_id,
          code: p.code || p.port_id,
          label: p.label || p.code || p.port_id,
          connectorType: p.connector_type || "",
          ratedPowerW: p.rated_power_w != null ? String(p.rated_power_w) : null,
          status: portStatus,
          disconnected: Boolean(av?.disconnected),
          busyUntil: av?.busyUntil || null,
          activeSessionStatus: av?.activeSessionStatus || null,
        };
      });

      return {
        pillarId: pl.pillar_id,
        code: pl.code || pl.pillar_id,
        label: pl.label || pl.code || pl.pillar_id,
        status: plStatus,
        faultKind: pFault?.kind || null,
        faultLabel: pFault?.label || null,
        faultReason: pFault?.reason || null,
        openReportCount: pReports.length,
        openIncidentCount: pIncidents.length,
        hasIncident,
        incidentKind,
        incidentLabel,
        incidentReason,
        busyCount,
        portCount: pPorts.length,
        availablePorts:
          plStatus === "FIRE" ||
          plStatus === "SHORT_CIRCUIT" ||
          plStatus === "MAINTENANCE" ||
          plStatus === "OUT_OF_SERVICE"
            ? 0
            : availCount,
        ports: pillarPorts,
      };
    });

    const incidentPillarCount = pillars.filter((p) => p.hasIncident).length;

    let effectiveStatus = "AVAILABLE";
    if (stationFault) effectiveStatus = stationFault.kind;
    else if (s.service_status !== "AVAILABLE") effectiveStatus = s.service_status;
    else if (
      matchedPorts > 0 &&
      maintenancePorts + outOfServicePorts === matchedPorts
    )
      effectiveStatus =
        maintenancePorts > 0 ? "MAINTENANCE" : "OUT_OF_SERVICE";
    else if (
      pillarRows.length > 0 &&
      pillarsSummary.available === 0 &&
      pillarsSummary.busy === 0
    )
      effectiveStatus =
        pillarsSummary.maintenance > 0 ? "MAINTENANCE" : "OUT_OF_SERVICE";
    else if (
      matchedPorts > 0 &&
      maintenancePorts + outOfServicePorts + offlinePorts === matchedPorts
    )
      effectiveStatus = "OUT_OF_SERVICE";

    return {
      ports,
      matching,
      totalPorts: matchedPorts || totalPorts,
      matchedPorts,
      availablePorts,
      busyPorts,
      onlinePorts,
      maintenancePorts,
      outOfServicePorts,
      offlinePorts,
      pillars,
      pillarsSummary,
      faultKind: stationFault?.kind || null,
      faultLabel: stationFault?.label || null,
      faultReason: stationFault?.reason || null,
      openReportCount: openReports.length,
      openIncidentCount: openIncidents.length,
      incidentPillarCount,
      hasPillarIncident:
        incidentPillarCount > 0 || openReports.length > 0 || openIncidents.length > 0,
      effectiveStatus,
    };
  }
  async stations(query) {
    const interval = this.filterInterval(query),
      includeUnavailable =
        query.includeUnavailable === "1" || query.includeUnavailable === "true",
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
    const stations = await rows(this.pool, "SELECT * FROM station");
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
      const info = await this.inspectStation(s, interval, {
        connectorType: query.connectorType,
        mode: query.mode,
      });
      if (query.connectorType && info.matchedPorts === 0) continue;
      if (!includeUnavailable && !info.matching) continue;
      result.push({
        stationId: s.station_id,
        code: s.code,
        configVersion: s.config_version,
        serviceStatus: info.effectiveStatus,
        stationServiceStatus: s.service_status,
        effectiveStatus: info.effectiveStatus,
        faultKind: info.faultKind,
        faultLabel: info.faultLabel,
        faultReason: info.faultReason,
        openReportCount: info.openReportCount,
        openIncidentCount: info.openIncidentCount,
        incidentPillarCount: info.incidentPillarCount,
        hasPillarIncident: info.hasPillarIncident,
        name: s.name,
        address: s.address,
        imageUrl: s.image_url || null,
        latitude: Number(s.latitude),
        longitude: Number(s.longitude),
        distanceKm: Number(distanceKm.toFixed(3)),
        currentPriceVndPerKwh: (
          await this.currentTariff(this.pool, s.station_id)
        ).priceVndPerKwh,
        connectorTypes: [...new Set(info.ports.map((p) => p.connector_type))],
        hasHardwareDemo: info.ports.some((p) => p.source_id === "esp-demo"),
        totalPorts: info.totalPorts,
        availablePorts: info.availablePorts,
        busyPorts: info.busyPorts,
        onlinePorts: info.onlinePorts,
        maintenancePorts: info.maintenancePorts,
        outOfServicePorts: info.outOfServicePorts,
        offlinePorts: info.offlinePorts,
        pillars: info.pillars,
        pillarsSummary: info.pillarsSummary,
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
    const pillarRows = await rows(
      this.pool,
      "SELECT * FROM pillar WHERE station_id=? ORDER BY pillar_id",
      [id],
    );
    const pillarMap = new Map(pillarRows.map((pl) => [pl.pillar_id, pl]));
    const ports = await rows(
      this.pool,
      "SELECT * FROM port WHERE station_id=? ORDER BY (source_id='esp-demo') DESC, port_id",
      [id],
    );
    const openingWindows = (
      await rows(
        this.pool,
        "SELECT * FROM opening_window WHERE station_id=? ORDER BY day_of_week,start_minute",
        [id],
      )
    ).map((w) => ({
      dayOfWeek: w.day_of_week,
      startMinute: w.start_minute,
      endMinute: w.end_minute,
    }));
    const result = [];
    for (const p of ports) {
      const pl = p.pillar_id ? pillarMap.get(p.pillar_id) : null;
      result.push({
        portId: p.port_id,
        pillarId: p.pillar_id,
        pillarLabel: pl?.label || "Trụ sạc",
        pillarServiceStatus: pl?.service_status || "AVAILABLE",
        code: p.code,
        version: p.version,
        label: p.label,
        connectorType: p.connector_type,
        ratedPowerW: String(p.rated_power_w),
        sourceId: p.source_id,
        ...(await this.availability(
          this.pool,
          p,
          s,
          interval.startAt,
          interval.endAt,
        )),
      });
    }
    const pillars = pillarRows
      .map((pl) => {
        const pPorts = result.filter((p) => p.pillarId === pl.pillar_id);
        const effectiveStatus =
          s.service_status !== "AVAILABLE"
            ? s.service_status
            : pl.service_status !== "AVAILABLE"
              ? pl.service_status
              : pPorts.length && pPorts.every((p) => p.serviceStatus === "MAINTENANCE")
                ? "MAINTENANCE"
                : "AVAILABLE";
        return {
          pillarId: pl.pillar_id,
          code: pl.code,
          label: pl.label || pl.code,
          version: pl.version,
          serviceStatus: pl.service_status,
          effectiveStatus,
          hasHardwareDemo: pPorts.some((p) => p.sourceId === "esp-demo"),
          portCount: pPorts.length,
          availableCount: pPorts.filter(
            (p) => p.serviceStatus === "AVAILABLE" && !p.disconnected,
          ).length,
        };
      })
      .sort(
        (a, b) =>
          Number(b.hasHardwareDemo) - Number(a.hasHardwareDemo) ||
          a.pillarId.localeCompare(b.pillarId),
      );
    return {
      stationId: id,
      code: s.code,
      configVersion: s.config_version,
      name: s.name,
      address: s.address,
      imageUrl: s.image_url || null,
      latitude: Number(s.latitude),
      longitude: Number(s.longitude),
      serviceStatus: s.service_status,
      hasHardwareDemo: ports.some((p) => p.source_id === "esp-demo"),
      tariffRevision: s.tariff_revision,
      ...(await this.currentTariff(this.pool, id)),
      openingWindows,
      openingHours: openingWindows
        .map(
          (w) =>
            `${w.dayOfWeek}: ${String(Math.floor(w.startMinute / 60)).padStart(2, "0")}:${String(w.startMinute % 60).padStart(2, "0")}–${String(Math.floor(w.endMinute / 60)).padStart(2, "0")}:${String(w.endMinute % 60).padStart(2, "0")}`,
        )
        .join(", "),
      pillars,
      ports: result,
    };
  }
  bookingView(b) {
    return {
      bookingId: b.booking_id,
      mode: b.booking_mode || "ADVANCE",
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
      demo: s.source_id==="esp-demo" && Number(s.rated_power_w_snapshot)!==7000,
      estimated: s.source_id==="esp-demo" && Number(s.rated_power_w_snapshot)===7000,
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
      initialSocPct: s.initial_soc_pct ?? null,
      currentSocPct: s.current_soc_pct ?? null,
      targetSocPct: s.target_soc_pct ?? 100,
      batteryCapacityWh:
        s.battery_capacity_wh != null ? String(s.battery_capacity_wh) : null,
      lastPowerW: s.last_power_w != null ? String(s.last_power_w) : null,
      ratedPowerW:
        s.rated_power_w_snapshot != null
          ? String(s.rated_power_w_snapshot)
          : null,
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
      staleData: !last || this.now() - last > 30000,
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
  async walkInWindow(c, p, station, acceptedEndAt, durationMinutes) {
    const now = this.now(), slotMs = 1800000;
    const firstSlot = Math.floor(now / slotMs) * slotMs;
    const occupied = await one(c,
      "SELECT slot_start FROM booking_slot WHERE port_id=? AND slot_start>=? ORDER BY slot_start LIMIT 1",
      [p.port_id, sqlTime(firstSlot)]);
    const next = occupied ? new Date(occupied.slot_start).getTime() : Infinity;
    let maxEnd = Math.min(now + 7200000, next - 300000);
    const windows = await rows(c, "SELECT * FROM opening_window WHERE station_id=?", [p.station_id]);
    while (maxEnd - now >= 600000 && !coversOpening(now, maxEnd, windows)) maxEnd -= 60000;
    if (maxEnd - now < 600000) fail(409, "WALK_IN_UNAVAILABLE",
      "Cổng không còn đủ 10 phút trống trước lịch kế tiếp hoặc ngoài giờ mở cửa.");
    let end = maxEnd;
    if (durationMinutes !== undefined && durationMinutes !== null) {
      if (!Number.isInteger(durationMinutes) || durationMinutes < 10 || durationMinutes > 120)
        fail(400, "VALIDATION_ERROR", "Thời gian sạc dự kiến phải từ 10 đến 120 phút.");
      if (acceptedEndAt && maxEnd < timestamp(acceptedEndAt))
        fail(409, "WALK_IN_CHANGED", "Lịch trống đã thay đổi. Vui lòng xem lại thời hạn sạc trước khi xác nhận.");
      const requestedEnd = now + durationMinutes * 60000;
      if (requestedEnd > maxEnd) {
        if (acceptedEndAt && requestedEnd - maxEnd <= 60000) end = maxEnd;
        else fail(409, "WALK_IN_CHANGED", "Thời gian sạc dự kiến vượt quá khoảng trống hiện tại. Vui lòng chọn thời lượng ngắn hơn.");
      } else {
        end = requestedEnd;
      }
    } else if (acceptedEndAt) {
      const acceptedMs = timestamp(acceptedEndAt);
      if (maxEnd < acceptedMs)
        fail(409, "WALK_IN_CHANGED", "Lịch trống đã thay đổi. Vui lòng xem lại thời hạn sạc trước khi xác nhận.");
      end = Math.min(maxEnd, acceptedMs);
      if (end - now < 600000) fail(409, "WALK_IN_UNAVAILABLE",
        "Cổng không còn đủ 10 phút trống trước lịch kế tiếp hoặc ngoài giờ mở cửa.");
    }
    const a = await this.availability(c, p, station, iso(now), iso(end));
    if (!a.readyToStart || !a.bookableIntervals.length)
      fail(409, "WALK_IN_UNAVAILABLE", "Cổng chưa sẵn sàng hoặc đang được giữ cho lịch đặt trước.");
    return {
      startAt: iso(now),
      endAt: iso(end),
      maxEndAt: iso(maxEnd),
      maxMinutes: Math.floor((maxEnd - now) / 60000),
      slots: Array.from(
        { length: Math.ceil((end + 300000) / slotMs) - Math.floor(now / slotMs) },
        (_, i) => iso(firstSlot + i * slotMs),
      ),
    };
  }
  async walkInQuote(actor, portId) {
    this.customer(actor);
    identifier(portId);
    return transaction(this.pool, async c => {
      const initial = await one(c, "SELECT * FROM port WHERE port_id=?", [portId]);
      if (!initial) fail(404, "NOT_FOUND");
      await this.guard(c, actor.id);
      const station = await this.station(c, initial.station_id), p = await this.port(c, portId);
      const interval = await this.walkInWindow(c, p, station);
      return { portId, ...interval, slots: undefined, ...(await this.currentTariff(c,p.station_id)),
        handoverMinutes: 5, minimumMinutes: 10 };
    });
  }
  async unsettled(c, customerId) {
    const row = await one(c,
      "SELECT 1 FROM charging_session s JOIN outbox o ON o.aggregate_id=s.session_id WHERE s.customer_id=? AND o.kind='SessionFinalized.v1' AND o.status<>'DELIVERED' LIMIT 1",
      [customerId]);
    return !!row;
  }
  async requireSettled(c, customerId) {
    if (!this.debtCheck) return;
    if (await this.unsettled(c, customerId))
      fail(409,"INVOICE_PENDING","Phiên trước đang được lập hóa đơn. Vui lòng thử lại sau.");
    if (await this.debtCheck(customerId))
      fail(409,"PAYMENT_REQUIRED","Bạn còn hóa đơn chưa thanh toán. Mở Ví của tôi để thanh toán trước lượt tiếp theo.");
  }
  async checkCustomerSlots(c, customerId, slots, excludeBooking = "") {
    // Use the actual reserved slots, including the walk-in handover window.
    if (await one(c,
      "SELECT 1 FROM booking_slot WHERE customer_id=? AND slot_start BETWEEN ? AND ? AND booking_id<>? LIMIT 1",
      [customerId, sqlTime(slots[0]), sqlTime(slots.at(-1)), excludeBooking]))
      fail(409, "CUSTOMER_SLOT_CONFLICT",
        "Bạn đã có lượt đặt trong khung giờ này. Vui lòng chọn khung giờ khác.");
  }
  async createBooking(actor, key, body, correlationId) {
    this.customer(actor);
    identifier(body.portId);
    if (body.mode !== undefined && !["NOW", "ADVANCE"].includes(body.mode)) fail(400, "VALIDATION_ERROR");
    if (body.mode === "NOW") {
      identifier(body.acceptedTariffVersion);
      timestamp(body.acceptedEndAt);
      if (body.durationMinutes !== undefined && (!Number.isInteger(body.durationMinutes) || body.durationMinutes < 10 || body.durationMinutes > 120))
        fail(400, "VALIDATION_ERROR", "Thời gian sạc dự kiến phải từ 10 đến 120 phút.");
    }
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
          const interval = body.mode === "NOW"
            ? await this.walkInWindow(c, p, s, body.acceptedEndAt, body.durationMinutes)
            : bookingInterval(body.startAt, body.endAt, this.now());
          if (
            await one(
              c,
              "SELECT 1 FROM charging_session WHERE open_customer=?",
              [actor.id],
            )
          )
            fail(409, "ACTIVE_SESSION", "Bạn còn phiên chưa kết thúc.");
          await this.requireSettled(c, actor.id);
          await this.checkCustomerSlots(c, actor.id, interval.slots);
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
            if (e.code === "ER_DUP_ENTRY") {
              await this.checkCustomerSlots(c, actor.id, interval.slots, id);
              fail(409, "SLOT_CONFLICT", "Cổng đã có lịch trùng.");
            }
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
          if (body.mode === "NOW") {
            await rows(c, "UPDATE booking SET booking_mode='NOW' WHERE booking_id=?", [id]);
            const result = await this.startInTransaction(c, actor, id, "walk-in-start", body, correlationId);
            return { ...result, body: { ...result.body, bookingId: id, endAt: interval.endAt } };
          }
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
  async checkEarlyStart(c, b, port, station, at = this.now()) {
    const startMs = new Date(b.start_at).getTime();
    const endMs = new Date(b.end_at).getTime();
    const earlyMs = startMs - at;
    if (earlyMs <= 0) return { eligible: false, reason: "ALREADY_STARTED" };
    const maxEarlyMs = Number(process.env.EARLY_START_MAX_MS || 60 * 60 * 1000);
    if (earlyMs > maxEarlyMs) return { eligible: false, reason: "TOO_EARLY" };
    if (
      await one(c, "SELECT 1 FROM charging_session WHERE open_customer=?", [
        b.customer_id,
      ])
    )
      return { eligible: false, reason: "ACTIVE_SESSION" };
    const a = await this.availability(c, port, station, iso(at), iso(endMs));
    if (a.serviceStatus !== "AVAILABLE" || a.disconnected || !a.readyToStart)
      return { eligible: false, reason: "PORT_BUSY" };
    if (
      await one(
        c,
        "SELECT 1 FROM booking WHERE booking_id!=? AND (port_id=? OR customer_id=?) AND status='CONFIRMED' AND start_at<? AND end_at>? LIMIT 1 FOR UPDATE",
        [b.booking_id, b.port_id, b.customer_id, b.start_at, sqlTime(at)],
      )
    )
      return { eligible: false, reason: "EARLY_CONFLICT" };
    const newEndMs = at + (endMs - startMs);
    const windows = await rows(
      c,
      "SELECT * FROM opening_window WHERE station_id=?",
      [b.station_id],
    );
    if (!coversOpening(iso(at), iso(newEndMs), windows))
      return { eligible: false, reason: "OUTSIDE_OPENING" };
    return {
      eligible: true,
      newStartAt: iso(at),
      newEndAt: iso(newEndMs),
      durationMin: Math.max(1, Math.round((endMs - startMs) / 60000)),
    };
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
    let earlyStartAvailable = false,
      earlyStartEndAt = null;
    if (b.status === "CONFIRMED" && this.now() < new Date(b.start_at).getTime() && s?.status !== "START_PENDING") {
      const port = await one(this.pool, "SELECT * FROM port WHERE port_id=?", [b.port_id]);
      const station = await one(this.pool, "SELECT * FROM station WHERE station_id=?", [b.station_id]);
      if (port && station) {
        const check = await this.checkEarlyStart(this.pool, b, port, station, this.now());
        earlyStartAvailable = check.eligible;
        earlyStartEndAt = check.eligible ? check.newEndAt : null;
      }
    }
    return {
      ...this.bookingView(b),
      invoiceState: s?.finalized_at ? "PENDING_CREATION" : "NOT_ELIGIBLE",
      sessionId: s?.session_id ?? null,
      sessionStatus: s?.status ?? null,
      finalizedAt: iso(s?.finalized_at),
      pendingReason: s?.pending_reason ?? null,
      earlyStartAvailable,
      earlyStartEndAt,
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
          if (this.smart) {
            await this.smart.promoteNextWaitlist(
              c,
              b.station_id,
              b.start_at,
              b.end_at,
            );
          }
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
  rfidDeadline(s) {
    return Math.min(+new Date(s.accepted_at)+30000,+new Date(s.end_at));
  }
  // Caller holds the port and session locks. No START exists while awaiting RFID.
  async failCardWait(c,s,reason="RFID_TIMEOUT"){
    if(s.pending_reason!=="AWAITING_RFID" || s.started_at)return;
    await rows(c,"UPDATE charging_session SET version=version+1,status='START_FAILED',pending_reason=? WHERE session_id=?",[reason,s.session_id]);
    await rows(c,"DELETE FROM port_hold WHERE session_id=?",[s.session_id]);
    const cancelled=await rows(c,"UPDATE booking SET version=version+1,status='CANCELLED',cancellation_reason=? WHERE booking_id=? AND booking_mode='NOW' AND status='CONFIRMED'",[reason,s.booking_id]);
    if(cancelled.affectedRows)await rows(c,"DELETE FROM booking_slot WHERE booking_id=?",[s.booking_id]);
  }
  async startQuote(actor, id) {
    this.customer(actor);
    return transaction(this.pool, async (c) => {
      const { booking: b, port, station } = await this.lockBooking(c, id, actor);
      if (b.status !== "CONFIRMED") fail(409, "BOOKING_NOT_STARTABLE");
      const at = this.now();
      let early = null;
      if (at < new Date(b.start_at).getTime()) {
        const check = await this.checkEarlyStart(c, b, port, station, at);
        if (!check.eligible)
          fail(409, "BOOKING_NOT_STARTED", "Chưa đến giờ đặt hoặc cổng chưa trống để sạc sớm.");
        early = check;
      }
      return {
        ...(await this.currentTariff(c, b.station_id)),
        capturedAt: iso(at),
        requiresCard: port.source_id === "esp-demo",
        earlyStart: Boolean(early),
        shiftedStartAt: early?.newStartAt ?? null,
        shiftedEndAt: early?.newEndAt ?? null,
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
    if(s.source_id!=="esp-demo")await rows(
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
  async extensionWindow(c, b, port, station) {
    const s = await one(c,"SELECT * FROM charging_session WHERE session_id=? FOR UPDATE",[b.session_id]);
    const end = +new Date(b.end_at);
    if (b.status !== "IN_USE" || s?.status !== "CHARGING" || s.stopped_at || s.needs_review ||
        s.booking_id !== b.booking_id || s.customer_id !== b.customer_id || s.port_id !== b.port_id ||
        +new Date(s.end_at) !== end || this.now() >= end)
      fail(409,"EXTENSION_CLOSED","Chỉ có thể gia hạn khi phiên đang sạc và chưa hết giờ.");
    const availability = await this.availability(c,port,station);
    if (availability.disconnected || availability.serviceStatus !== "AVAILABLE")
      fail(409,"EXTENSION_UNAVAILABLE","Trụ đang mất kết nối hoặc tạm ngừng phục vụ.");
    if (s.source_id === "esp-demo") {
      const record = await one(c,"SELECT payload,received_at FROM iot_telemetry WHERE device_id=?",[s.device_id]);
      const sample = json(record?.payload);
      if (sample?.canExtend !== true)
        fail(409,"EXTENSION_UNSUPPORTED","Trụ ESP32 cần cập nhật firmware để nhận giờ kết thúc mới.");
      if (sample.sessionId !== s.session_id || !sample.outputEnabled || this.now()-new Date(record.received_at)>15000)
        fail(409,"EXTENSION_UNAVAILABLE","Đang chờ trụ xác nhận phiên sạc. Vui lòng thử lại.");
    }
    const minute = 60000, slot = 30*minute;
    const buffer = b.booking_mode === "NOW" ? 5*minute : 0;
    const next = await one(c,
      "SELECT slot_start FROM booking_slot WHERE booking_id<>? AND (port_id=? OR customer_id=?) AND slot_start>=? ORDER BY slot_start LIMIT 1 FOR UPDATE",
      [b.booking_id,b.port_id,b.customer_id,sqlTime(Math.floor(end/slot)*slot)]);
    const windows = await rows(c,"SELECT * FROM opening_window WHERE station_id=?",[b.station_id]);
    const cap = +new Date(b.start_at)+120*minute;
    const cutoff = next ? +new Date(next.slot_start)-buffer : Infinity;
    let maxMinutes = Math.max(0,Math.floor((Math.min(cap,cutoff)-end)/minute));
    let reason = cutoff < cap ? "Lịch đặt kế tiếp" : "Giới hạn 120 phút mỗi lượt";
    while (maxMinutes && !coversOpening(end,end+maxMinutes*minute,windows)) {
      maxMinutes--;
      reason = "Giờ đóng cửa của trạm";
    }
    return {s,buffer,quote:{endAt:iso(end),maxMinutes,reason,maxEndAt:iso(end+maxMinutes*minute)}};
  }

  async extendBooking(actor,id,key,body,correlationId) {
    this.customer(actor);
    return transaction(this.pool,async c=>{
      const {booking:b,port,station}=await this.lockBooking(c,id,actor);
      if (!body) return (await this.extensionWindow(c,b,port,station)).quote;
      return this.receipt(c,actor,"EXTEND",id,key,body,async()=>{
        const {minutes,expectedEndAt}=body;
        if (!Number.isInteger(minutes) || minutes<1 || minutes>120) fail(400,"VALIDATION_ERROR");
        const {s,buffer,quote}=await this.extensionWindow(c,b,port,station);
        if (quote.endAt!==expectedEndAt || minutes>quote.maxMinutes)
          fail(409,"EXTENSION_CHANGED","Lịch trống đã thay đổi. Vui lòng xác nhận lại.",quote);
        const end=Date.parse(quote.endAt), updated=end+minutes*60000;
        const slot=1800000;
        // Reserve every additional half hour touched, including walk-in handover time.
        for (let at=Math.floor(end/slot)*slot; at<updated+buffer; at+=slot) {
          const time=sqlTime(at);
          if (await one(c,"SELECT 1 FROM booking_slot WHERE booking_id=? AND slot_start=?",[id,time])) continue;
          try {
            await rows(c,"INSERT INTO booking_slot(port_id,customer_id,slot_start,booking_id) VALUES (?,?,?,?)",
              [b.port_id,actor.id,time,id]);
          } catch (error) {
            if (error.code==="ER_DUP_ENTRY") fail(409,"EXTENSION_CHANGED","Khung giờ vừa có người đặt.");
            throw error;
          }
        }
        if (this.now()>=end) fail(409,"EXTENSION_CLOSED","Phiên đã hết thời gian gia hạn.");
        await rows(c,"UPDATE booking SET end_at=?,version=version+1 WHERE booking_id=?",[sqlTime(updated),id]);
        await rows(c,"UPDATE charging_session SET end_at=?,version=version+1 WHERE session_id=?",[sqlTime(updated),s.session_id]);
        if (s.source_id!=="esp-demo") {
          const command={kind:"EXTEND",portId:s.port_id,deviceId:s.device_id,sessionId:s.session_id,
            acceptedAt:iso(this.now()),stopAt:iso(updated)};
          await rows(c,"INSERT INTO outbox(outbox_id,kind,aggregate_id,payload,next_attempt_at) VALUES (?,'EXTEND',?,?,?)",
            [randomUUID(),randomUUID(),JSON.stringify({sourceId:s.source_id,command}),sqlTime(this.now())]);
        }
        const result={bookingId:id,minutes,endAt:iso(updated),previousEndAt:quote.endAt};
        await this.audit(c,actor.id,"BOOKING_EXTENDED",id,result,correlationId);
        return {status:200,body:result};
      });
    });
  }

  async start(actor, id, key, body, correlationId) {
    this.customer(actor);
    identifier(body.acceptedTariffVersion);
    return transaction(this.pool, c => this.startInTransaction(c, actor, id, key, body, correlationId));
  }
  async startInTransaction(c, actor, id, key, body, correlationId, viaCard=false) {
      const {
        booking: b,
        station,
        port,
      } = await this.lockBooking(c, id, actor);
      return this.receipt(c, actor, "START", id, key, body, async () => {
        const at = this.now();
        if (b.status !== "CONFIRMED") fail(409, "BOOKING_NOT_STARTABLE");
        await this.requireSettled(c, b.customer_id);
        const early = new Date(b.start_at).getTime() - at;
        let shifted = null;
        if (early > 0) {
          const check = await this.checkEarlyStart(c, b, port, station, at);
          if (!check.eligible)
            fail(
              409,
              check.reason === "TOO_EARLY" ? "BOOKING_NOT_STARTED" : "EARLY_CONFLICT",
              check.reason === "TOO_EARLY"
                ? "Chưa đến giờ đặt."
                : "Cổng hiện chưa trống để sạc sớm.",
            );
          shifted = check;
        }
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
          shifted ? shifted.newStartAt : iso(b.start_at),
          shifted ? shifted.newEndAt : iso(b.end_at),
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
        if (shifted) {
          await rows(
            c,
            "UPDATE booking SET start_at=?,end_at=?,version=version+1 WHERE booking_id=?",
            [sqlTime(shifted.newStartAt), sqlTime(shifted.newEndAt), b.booking_id],
          );
          await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [
            b.booking_id,
          ]);
          const firstSlot = Math.floor(at / 1800000) * 1800000;
          const endMs = Date.parse(shifted.newEndAt);
          for (let slot = firstSlot; slot < endMs; slot += 1800000) {
            await rows(
              c,
              "INSERT IGNORE INTO booking_slot(port_id,customer_id,slot_start,booking_id) VALUES (?,?,?,?)",
              [b.port_id, actor.id, sqlTime(slot), b.booking_id],
            );
          }
          b.start_at = new Date(shifted.newStartAt);
          b.end_at = new Date(shifted.newEndAt);
        }
        const sessionId = randomUUID();
        const waitForCard=port.source_id==="esp-demo" && !viaCard;
        if(waitForCard){
          const assignedCard=await one(c,"SELECT status FROM iot_card WHERE customer_id=?",[actor.id]);
          if(!assignedCard)
            fail(409,"RFID_NOT_ASSIGNED","Tài khoản chưa được cấp thẻ RFID cố định cho trụ ESP32.");
          if(assignedCard.status!=="ACTIVE")
            fail(409,"RFID_DISABLED","Thẻ RFID của tài khoản đang bị vô hiệu hóa. Vui lòng liên hệ quản trị viên.");
        }
        const initialSoc =
          body.initialSocPct !== undefined
            ? Math.max(0, Math.min(99, Math.round(Number(body.initialSocPct))))
            : 25;
        const targetSoc =
          body.targetSocPct !== undefined
            ? Math.max(10, Math.min(100, Math.round(Number(body.targetSocPct))))
            : 100;
        const batteryCap =
          body.batteryCapacityWh !== undefined
            ? Math.max(5000, Math.min(300000, Math.round(Number(body.batteryCapacityWh))))
            : 60000;
        await rows(
          c,
          "INSERT INTO charging_session(session_id,booking_id,customer_id,station_id,port_id,source_id,device_id,status,accepted_at,end_at,tariff_version,price_vnd_per_kwh,pending_reason,rated_power_w_snapshot,initial_soc_pct,current_soc_pct,target_soc_pct,battery_capacity_wh) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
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
            waitForCard?"AWAITING_RFID":"AWAITING_START",
            port.source_id==="esp-demo"?"7000":String(port.rated_power_w),
            initialSoc,
            initialSoc,
            targetSoc,
            batteryCap,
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
        const commandId = waitForCard?null:await this.queueCommand(c, s, "START");
        await this.audit(
          c,
          actor.id,
          waitForCard?"RFID_REQUESTED":"START_ACCEPTED",
          sessionId,
          { commandId, ...t },
          correlationId,
        );
        return {
          status: 202,
          body: { sessionId, commandId, status: "START_PENDING", ...(waitForCard?{cardDeadline:iso(this.rfidDeadline(s))}:{}) },
        };
      });
  }
  async espMonitor(actor) {
    if(!["ADMIN","MANAGER"].includes(actor.role))fail(403,"ACCESS_DENIED");
    const devices=await rows(this.pool,`SELECT p.device_id,p.port_id,p.station_id,p.code,st.name,t.payload,t.received_at,t.fire_open,
      cs.session_id,cs.status,cs.started_at,cs.end_at,cs.price_vnd_per_kwh,cs.last_energy_wh,cs.rated_power_w_snapshot
      FROM port p JOIN station st ON st.station_id=p.station_id
      LEFT JOIN iot_telemetry t ON t.device_id=p.device_id
      LEFT JOIN port_hold h ON h.port_id=p.port_id
      LEFT JOIN charging_session cs ON cs.session_id=h.session_id
      WHERE p.source_id='esp-demo' AND (?='ADMIN' OR EXISTS
      (SELECT 1 FROM station_grant g WHERE g.station_id=p.station_id AND g.account_id=? AND g.enabled=TRUE))
      ORDER BY st.name,p.code`,[actor.role,actor.id]);
    return {items:devices.map(r=>{
      const d=json(r.payload)||{};
      const online=d.type==="TELEMETRY" && this.now()-new Date(r.received_at).getTime()<15000;
      const flag=k=>typeof d[k]==="boolean"?d[k]:null;
      return {device:r.device_id,portId:r.port_id,stationId:r.station_id,station:r.name,port:r.code,online,updatedAt:iso(r.received_at),
        locked:!!r.fire_open,enabled:flag("outputEnabled"),logicMv:[3300,0].includes(d.logicMv)?d.logicMv:null,
        flame:flag("flameDetected"),short:flag("shortInput"),full:flag("full"),touch:flag("touch"),
        touchRecent:flag("touchRecent"),reader:flag("rfidOnline"),scan:flag("rfidRecent"),
        session:r.session_id?{id:r.session_id,status:r.status,start:iso(r.started_at),end:iso(r.end_at),
          energyWh:String(r.last_energy_wh??0),fee:fee(String(r.last_energy_wh??0),r.price_vnd_per_kwh),
          tariff:String(r.price_vnd_per_kwh),estimated:Number(r.rated_power_w_snapshot)===7000}:null};
    })};
  }
  async demoOutput(portId,sessionId=null) {
    const row=await one(this.pool,"SELECT t.payload,t.received_at,t.fire_open FROM port p LEFT JOIN iot_telemetry t ON t.device_id=p.device_id WHERE p.port_id=? AND p.source_id='esp-demo'",[portId]);
    if(!row)fail(404,"NOT_FOUND");
    const data=typeof row.payload==="string"?JSON.parse(row.payload):row.payload;
    if(!data || data.type!=="TELEMETRY" || (sessionId && data.sessionId!==sessionId))return {online:false};
    return {online:this.now()-new Date(row.received_at).getTime()<15000,
      updatedAt:iso(row.received_at),enabled:data.outputEnabled===true,
      logicMv:[0,3300].includes(data.logicMv)?data.logicMv:null,
      fault:!!row.fire_open || data.state==="FAULT",full:data.full===true};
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
      "SELECT p.last_signal_at, p.label AS port_label, p.pillar_id, pl.label AS pillar_label FROM port p LEFT JOIN pillar pl ON pl.pillar_id=p.pillar_id WHERE p.port_id=?",
      [s.port_id],
    );
    const stopRequested = Boolean(
      await one(
        this.pool,
        "SELECT command_id FROM device_command WHERE session_id=? AND kind='STOP'",
        [id],
      ),
    );
    let reports = [];
    try {
      const reportRows = await rows(
        this.pool,
        "SELECT * FROM customer_incident_report WHERE session_id=? ORDER BY created_at DESC LIMIT 10",
        [id],
      );
      reports = reportRows.map((r) => ({
        reportId: r.report_id,
        category: r.category,
        description: r.description,
        status: r.status,
        managerReply: r.manager_reply || null,
        actionTaken: r.action_taken || null,
        acknowledgedAt: iso(r.acknowledged_at),
        resolvedAt: iso(r.resolved_at),
        createdAt: iso(r.created_at),
      }));
    } catch {}
    return {
      ...this.sessionView(s),
      portLabel: p?.port_label || s.port_id,
      pillarId: p?.pillar_id || null,
      pillarLabel: p?.pillar_label || null,
      reports,
      ...(s.pending_reason==="AWAITING_RFID"?{cardDeadline:iso(this.rfidDeadline(s)),serverTime:iso(this.now())}:{}),
      ...(s.source_id==="esp-demo"?{output:await this.demoOutput(s.port_id,id)}:{}),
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
        if (s.pending_reason === "AWAITING_RFID" && !s.started_at) {
          await this.failCardWait(c, s, "RFID_CANCELLED");
          await this.audit(
            c,
            actor.id,
            "RFID_CANCELLED",
            id,
            {},
            correlationId,
          );
          const updated = await one(
            c,
            "SELECT * FROM charging_session WHERE session_id=?",
            [id],
          );
          return { status: 200, body: this.sessionView(updated || { ...s, status: "START_FAILED", pending_reason: "RFID_CANCELLED" }) };
        }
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
    for (const s of data) {
      const info = await this.inspectStation(s);
      items.push({
        stationId: s.station_id,
        code: s.code,
        configVersion: s.config_version,
        serviceStatus: s.service_status,
        effectiveStatus: info.effectiveStatus,
        faultKind: info.faultKind,
        faultLabel: info.faultLabel,
        faultReason: info.faultReason,
        openReportCount: info.openReportCount,
        openIncidentCount: info.openIncidentCount,
        incidentPillarCount: info.incidentPillarCount,
        hasPillarIncident: info.hasPillarIncident,
        name: s.name,
        address: s.address,
        latitude: Number(s.latitude),
        longitude: Number(s.longitude),
        imageUrl: s.image_url || null,
        totalPorts: info.totalPorts,
        availablePorts: info.availablePorts,
        busyPorts: info.busyPorts,
        onlinePorts: info.onlinePorts,
        maintenancePorts: info.maintenancePorts,
        outOfServicePorts: info.outOfServicePorts,
        offlinePorts: info.offlinePorts,
        pillarsSummary: info.pillarsSummary,
        pillars: info.pillars,
        connectorTypes: [...new Set(info.ports.map((p) => p.connector_type))],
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
    }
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
    const data = await rows(
      this.pool,
      "SELECT b.* FROM booking b JOIN station_grant g ON g.station_id=b.station_id WHERE g.account_id=? AND g.enabled=TRUE ORDER BY b.created_at DESC,b.booking_id",
      [actor.id],
    );
    let from = -Infinity,
      to = Infinity;
    const dateBound = (value, end) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400, "VALIDATION_ERROR");
      return timestamp(`${value}T00:00:00+07:00`) + (end ? 86400000 : 0);
    };
    if (query.from) from = dateBound(query.from, false);
    if (query.to) to = dateBound(query.to, true);
    if (from >= to) fail(400, "VALIDATION_ERROR");
    return this.page(
      data
        .filter(
          (b) =>
            (!query.stationId || query.stationId === b.station_id) &&
            (!query.status || query.status === b.status) &&
            new Date(b.created_at).getTime() >= from &&
            new Date(b.created_at).getTime() < to,
        )
        .map((b) => this.bookingView(b)),
      query.cursor,
    );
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
        session: s ? this.sessionView(s) : null,
        invoiceState: s?.finalized_at ? "PENDING_CREATION" : "NOT_ELIGIBLE",
      };
    });
  }
}
