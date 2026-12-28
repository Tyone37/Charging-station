import { randomUUID } from "node:crypto";
import { powerSummary, pillarHistory } from "./power.js";
import { rows, one, transaction } from "./db.js";
import {
  fail,
  iso,
  sqlTime,
  bookingInterval,
  coversOpening,
  identifier,
} from "./domain.js";

export function computePriorityScore(batteryPercent = 50) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(batteryPercent ?? 50))));
  let score = 50;
  if (pct <= 15) score += 40;
  else if (pct <= 25) score += 25;
  else if (pct <= 40) score += 10;
  else if (pct >= 80) score -= 10;
  return score;
}

const standardThresholds = { highPct: 60, lowPct: 15, waitlistHigh: 1 };
const demoThresholds = { highPct: 10, lowPct: 2, waitlistHigh: 1 };

export function classifyStationLoad({
  utilizationPct,
  waitlistCount,
  demo = false,
}) {
  const limits = demo ? demoThresholds : standardThresholds;
  if (utilizationPct == null) return { loadCategory: "UNKNOWN", loadLabel: "Chưa có công suất", recommendation: "Kiểm tra số cổng và lịch mở cửa." };
  if (utilizationPct >= limits.highPct || waitlistCount >= limits.waitlistHigh) {
    return {
      loadCategory: "OVERLOADED",
      loadLabel: "Tải cao",
      recommendation:
        "Nên lắp thêm trụ sạc nhanh hoặc áp dụng giá giờ cao điểm để điều tiết tải sang trạm lân cận.",
    };
  }
  if (utilizationPct < limits.lowPct) {
    return {
      loadCategory: "UNDERUTILIZED",
      loadLabel: "Tải thấp",
      recommendation:
        "Nên chạy khuyến mãi giảm giá kWh, quảng bá trên bản đồ hoặc điều hướng xe từ trạm quá tải.",
    };
  }
  return {
    loadCategory: "BALANCED",
    loadLabel: "Ổn định",
    recommendation:
      "Mức khai thác cân bằng. Tiếp tục duy trì chất lượng kết nối thiết bị.",
  };
}

export class SmartFeatures {
  constructor(ops) {
    this.ops = ops;
    this.pool = ops.pool;
  }

  async notify(
    c,
    {
      accountId,
      kind,
      severity = "INFO",
      title,
      message,
      sessionId = null,
      bookingId = null,
      stationId = null,
    },
  ) {
    if (!accountId) return null;
    const id = randomUUID();
    await rows(
      c,
      "INSERT INTO user_notification(notification_id,account_id,kind,severity,title,message,session_id,booking_id,station_id,is_read,created_at) VALUES (?,?,?,?,?,?,?,?,?,FALSE,?)",
      [
        id,
        accountId,
        kind,
        severity,
        title.slice(0, 200),
        message.slice(0, 600),
        sessionId,
        bookingId,
        stationId,
        sqlTime(this.ops.now()),
      ],
    );
    return id;
  }

  async listNotifications(actor, query = {}) {
    const limit = Math.min(50, Math.max(1, Math.trunc(Number(query.limit || 30)) || 30));
    const items = await rows(
      this.pool,
      `SELECT * FROM user_notification WHERE account_id=? ORDER BY created_at DESC LIMIT ${limit}`,
      [actor.id],
    );
    const unreadRow = await one(
      this.pool,
      "SELECT COUNT(*) AS cnt FROM user_notification WHERE account_id=? AND is_read=FALSE",
      [actor.id],
    );
    return {
      unreadCount: Number(unreadRow?.cnt || 0),
      items: items.map((n) => ({
        notificationId: n.notification_id,
        kind: n.kind,
        severity: n.severity,
        title: n.title,
        message: n.message,
        sessionId: n.session_id,
        bookingId: n.booking_id,
        stationId: n.station_id,
        isRead: Boolean(n.is_read),
        createdAt: iso(n.created_at),
      })),
    };
  }

  async markNotificationRead(actor, id) {
    identifier(id);
    const result = await rows(
      this.pool,
      "UPDATE user_notification SET is_read=TRUE WHERE notification_id=? AND account_id=?",
      [id, actor.id],
    );
    if (!result.affectedRows) fail(404, "NOT_FOUND");
    return { status: 200, body: { notificationId: id, isRead: true } };
  }

  async markAllNotificationsRead(actor) {
    await rows(
      this.pool,
      "UPDATE user_notification SET is_read=TRUE WHERE account_id=? AND is_read=FALSE",
      [actor.id],
    );
    return { status: 200, body: { markedAll: true } };
  }

  async deleteNotification(actor, id) {
    identifier(id);
    const result = await rows(
      this.pool,
      "DELETE FROM user_notification WHERE notification_id=? AND account_id=?",
      [id, actor.id],
    );
    if (!result.affectedRows) fail(404, "NOT_FOUND");
    return { status: 200, body: { notificationId: id, deleted: true } };
  }

  async clearNotifications(actor, body = {}) {
    if (body?.all === true) {
      await rows(
        this.pool,
        "DELETE FROM user_notification WHERE account_id=?",
        [actor.id],
      );
    } else {
      await rows(
        this.pool,
        "DELETE FROM user_notification WHERE account_id=? AND is_read=TRUE",
        [actor.id],
      );
    }
    return { status: 200, body: { cleared: true } };
  }

  async findAlternativeStations(c, excludeStationId, connectorType, startAt, endAt) {
    const stations = await rows(
      c,
      "SELECT * FROM station WHERE station_id<>? AND service_status='AVAILABLE'",
      [excludeStationId],
    );
    const alternatives = [];
    for (const s of stations) {
      const ports = await rows(c, "SELECT * FROM port WHERE station_id=?", [
        s.station_id,
      ]);
      let freeCount = 0;
      for (const p of ports) {
        if (
          connectorType &&
          p.connector_type.toUpperCase() !== connectorType.toUpperCase()
        )
          continue;
        const a = await this.ops.availability(c, p, s, startAt, endAt);
        if (a.bookableIntervals.length) freeCount++;
      }
      if (freeCount > 0) {
        alternatives.push({
          stationId: s.station_id,
          name: s.name,
          address: s.address,
          freePorts: freeCount,
          latitude: Number(s.latitude),
          longitude: Number(s.longitude),
        });
      }
    }
    alternatives.sort((a, b) => b.freePorts - a.freePorts);
    return alternatives.slice(0, 3);
  }

  async joinWaitlist(actor, key, body, correlationId) {
    this.ops.customer(actor);
    identifier(body.stationId);
    const batteryPercent =
      body.batteryPercent === undefined
        ? 50
        : Math.max(0, Math.min(100, Math.round(Number(body.batteryPercent))));
    if (!Number.isFinite(batteryPercent)) fail(400, "VALIDATION_ERROR", "Mức pin không hợp lệ.");
    const connectorType = body.connectorType ? String(body.connectorType) : null;

    return transaction(this.pool, async (c) => {
      await this.ops.guard(c, actor.id);
      const s = await this.ops.station(c, body.stationId);
      const allPorts = await rows(
        c,
        "SELECT * FROM port WHERE station_id=? ORDER BY port_id FOR UPDATE",
        [s.station_id],
      );
      return this.ops.receipt(
        c,
        actor,
        "JOIN_WAITLIST",
        s.station_id,
        key,
        body,
        async () => {
          const interval = bookingInterval(
            body.startAt,
            body.endAt,
            this.ops.now(),
          );
          if (
            await one(
              c,
              "SELECT 1 FROM charging_session WHERE open_customer=?",
              [actor.id],
            )
          )
            fail(409, "ACTIVE_SESSION", "Bạn còn phiên chưa kết thúc.");

          await this.ops.requireSettled(c, actor.id);
          await this.ops.checkCustomerSlots(c, actor.id, interval.slots);
          if (await one(c,
            "SELECT 1 FROM booking_waitlist WHERE customer_id=? AND station_id=? AND status='WAITING' AND start_at=? AND end_at=? LIMIT 1",
            [actor.id, s.station_id, sqlTime(interval.startAt), sqlTime(interval.endAt)]))
            fail(409, "ALREADY_WAITING", "Bạn đang chờ tại trạm này trong khung giờ đã chọn.");

          let eligible = false;
          for (const p of allPorts) {
            if (
              connectorType &&
              p.connector_type.toUpperCase() !== connectorType.toUpperCase()
            )
              continue;
            const a = await this.ops.availability(
              c,
              p,
              s,
              interval.startAt,
              interval.endAt,
            );
            if (a.serviceStatus === "AVAILABLE" && !a.disconnected) eligible = true;
            if (a.bookableIntervals.length)
              fail(409, "PORT_AVAILABLE", "Vẫn còn cổng trống. Vui lòng chọn cổng để đặt.");
          }
          const windows = await rows(c, "SELECT * FROM opening_window WHERE station_id=?", [s.station_id]);
          if (!eligible || !coversOpening(interval.startAt, interval.endAt, windows))
            fail(409, "PORT_UNAVAILABLE", "Không có cổng phù hợp đang hoạt động trong khung giờ này.");
          // All ports full -> enqueue in priority waitlist
          const priorityScore = computePriorityScore(batteryPercent);
          const waitlistId = randomUUID();
          const nowSql = sqlTime(this.ops.now());
          await rows(
            c,
            "INSERT INTO booking_waitlist(waitlist_id,station_id,customer_id,connector_type,start_at,end_at,battery_percent,priority_score,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,'WAITING',?,?)",
            [
              waitlistId,
              s.station_id,
              actor.id,
              connectorType,
              sqlTime(interval.startAt),
              sqlTime(interval.endAt),
              batteryPercent,
              priorityScore,
              nowSql,
              nowSql,
            ],
          );
          const queue = await rows(
            c,
            "SELECT waitlist_id FROM booking_waitlist WHERE station_id=? AND status='WAITING' AND start_at=? AND end_at=? ORDER BY priority_score DESC, created_at ASC, waitlist_id ASC",
            [s.station_id, sqlTime(interval.startAt), sqlTime(interval.endAt)],
          );
          const queuePosition =
            queue.findIndex((q) => q.waitlist_id === waitlistId) + 1;
          const alternatives = await this.findAlternativeStations(
            c,
            s.station_id,
            connectorType,
            interval.startAt,
            interval.endAt,
          );
          await this.notify(c, {
            accountId: actor.id,
            kind: "WAITLIST_JOINED",
            severity: "WARNING",
            title: `Đã vào hàng chờ ưu tiên tại ${s.name}`,
            message: `Trạm hiện kín cổng. Vị trí hàng chờ của bạn: #${queuePosition}/${queue.length} (điểm ưu tiên ${priorityScore} · pin ${batteryPercent}%).`,
            stationId: s.station_id,
          });
          return {
            status: 202,
            body: {
              status: "WAITLISTED",
              waitlistId,
              stationId: s.station_id,
              stationName: s.name,
              queuePosition,
              totalInQueue: queue.length,
              priorityScore,
              batteryPercent,
              startAt: interval.startAt,
              endAt: interval.endAt,
              suggestedAlternatives: alternatives,
            },
          };
        },
      );
    });
  }

  async listWaitlist(actor) {
    this.ops.customer(actor);
    const items = await rows(
      this.pool,
      "SELECT w.*, s.name AS station_name FROM booking_waitlist w JOIN station s ON s.station_id=w.station_id WHERE w.customer_id=? ORDER BY w.created_at DESC LIMIT 30",
      [actor.id],
    );
    const out = [];
    for (const w of items) {
      let queuePosition = null;
      if (w.status === "WAITING" && new Date(w.start_at).getTime() <= this.ops.now())
        w.status = "EXPIRED";
      if (w.status === "WAITING") {
        const ahead = await one(
          this.pool,
          "SELECT COUNT(*) AS cnt FROM booking_waitlist WHERE station_id=? AND status='WAITING' AND start_at=? AND end_at=? AND (priority_score>? OR (priority_score=? AND (created_at<? OR (created_at=? AND waitlist_id<?))))",
          [
            w.station_id,
            w.start_at,
            w.end_at,
            w.priority_score,
            w.priority_score,
            w.created_at,
            w.created_at,
            w.waitlist_id,
          ],
        );
        queuePosition = Number(ahead?.cnt || 0) + 1;
      }
      out.push({
        waitlistId: w.waitlist_id,
        stationId: w.station_id,
        stationName: w.station_name,
        connectorType: w.connector_type,
        startAt: iso(w.start_at),
        endAt: iso(w.end_at),
        batteryPercent: w.battery_percent,
        priorityScore: w.priority_score,
        status: w.status,
        queuePosition,
        promotedBookingId: w.promoted_booking_id,
        createdAt: iso(w.created_at),
      });
    }
    return { items: out };
  }

  async cancelWaitlist(actor, id) {
    this.ops.customer(actor);
    identifier(id);
    const result = await rows(this.pool,
      "UPDATE booking_waitlist SET status='CANCELLED', updated_at=? WHERE waitlist_id=? AND customer_id=? AND status='WAITING'",
      [sqlTime(this.ops.now()), id, actor.id]);
    if (!result.affectedRows) {
      const w = await one(
        this.pool,
        "SELECT status FROM booking_waitlist WHERE waitlist_id=? AND customer_id=?",
        [id, actor.id],
      );
      if (!w) fail(404, "NOT_FOUND");
      if (w.status !== "CANCELLED") fail(409, "WAITLIST_NOT_CANCELLABLE", "Lượt chờ đã được chuyển thành đặt chỗ.");
    }
    return { status: 200, body: { waitlistId: id, status: "CANCELLED" } };
  }

  async promoteNextWaitlist(c, stationId, startAt, endAt) {
    const waiting = await rows(
      c,
      "SELECT * FROM booking_waitlist WHERE station_id=? AND status='WAITING' AND start_at>=? AND end_at<=? ORDER BY priority_score DESC, created_at ASC, waitlist_id ASC FOR UPDATE",
      [stationId, sqlTime(startAt), sqlTime(endAt)],
    );
    if (!waiting.length) return null;
    const s = await one(c, "SELECT * FROM station WHERE station_id=?", [
      stationId,
    ]);
    if (!s) return null;
    const ports = await rows(
      c,
      "SELECT * FROM port WHERE station_id=? ORDER BY port_id",
      [stationId],
    );
    for (const w of waiting) {
      if (new Date(w.start_at).getTime() <= this.ops.now()) continue;
      if (await one(c, "SELECT 1 FROM charging_session WHERE open_customer=?", [w.customer_id])) continue;
      if (await one(c, "SELECT 1 FROM booking_slot WHERE customer_id=? AND slot_start>=? AND slot_start<? LIMIT 1",
        [w.customer_id, w.start_at, w.end_at])) continue;
      try { await this.ops.requireSettled(c,w.customer_id); }
      catch (e) {
        if (["PAYMENT_REQUIRED","INVOICE_PENDING","BILLING_UNAVAILABLE"].includes(e.code)) continue;
        throw e;
      }
      for (const p of ports) {
        if (
          w.connector_type &&
          p.connector_type.toUpperCase() !== w.connector_type.toUpperCase()
        )
          continue;
        const a = await this.ops.availability(c, p, s, w.start_at, w.end_at);
        if (!a.bookableIntervals.length) continue;
        const interval = bookingInterval(
          iso(w.start_at),
          iso(w.end_at),
          this.ops.now(),
        );
        const bookingId = randomUUID();
        const code = `BK${bookingId.replaceAll("-", "").slice(0, 12).toUpperCase()}`;
        await c.query("SAVEPOINT promote_booking");
        try {
          await rows(
            c,
            "INSERT INTO booking(booking_id,booking_code,customer_id,port_id,station_id,station_label,port_label,start_at,end_at,status,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            [
              bookingId,
              code,
              w.customer_id,
              p.port_id,
              s.station_id,
              s.name,
              p.label,
              sqlTime(interval.startAt),
              sqlTime(interval.endAt),
              "CONFIRMED",
              sqlTime(this.ops.now()),
            ],
          );
          for (const slot of interval.slots) {
            await rows(
              c,
              "INSERT INTO booking_slot(port_id,customer_id,slot_start,booking_id) VALUES (?,?,?,?)",
              [p.port_id, w.customer_id, sqlTime(slot), bookingId],
            );
          }
        } catch (e) {
          if (e.code === "ER_DUP_ENTRY") {
            await c.query("ROLLBACK TO SAVEPOINT promote_booking");
            continue;
          }
          throw e;
        }
        await rows(
          c,
          "UPDATE booking_waitlist SET status='PROMOTED', promoted_booking_id=?, updated_at=? WHERE waitlist_id=?",
          [bookingId, sqlTime(this.ops.now()), w.waitlist_id],
        );
        await this.notify(c, {
          accountId: w.customer_id,
          kind: "WAITLIST_PROMOTED",
          severity: "SUCCESS",
          title: `Bạn đã được tự động nhận chỗ (${code})`,
          message: `Một cổng tại ${s.name} vừa trống! Hệ thống đã tự động chuyển lượt chờ của bạn thành đặt chỗ xác nhận tại ${p.label}.`,
          bookingId,
          stationId: s.station_id,
        });
        return bookingId;
      }
    }
    return null;
  }

  async livePower(actor,{stationId}) {
    if (!["MANAGER","ADMIN"].includes(actor.role)) fail(403,"ACCESS_DENIED");
    identifier(stationId);
    const station=await one(this.pool,`SELECT station_id FROM station s WHERE s.station_id=? AND
      (?='ADMIN' OR EXISTS (SELECT 1 FROM station_grant g WHERE g.station_id=s.station_id AND g.account_id=? AND g.enabled=TRUE))`,
      [stationId,actor.role,actor.id]);
    if (!station) fail(403,"ACCESS_DENIED");
    return pillarHistory(this.pool,station.station_id,this.ops.now());
  }

  async utilizationAnalytics(actor, query = {}) {
    if (!["MANAGER", "ADMIN"].includes(actor.role))
      fail(403, "ACCESS_DENIED", "Chỉ quản lý hoặc quản trị viên được xem thống kê.");
    const nowMs = this.ops.now();
    const demo = query.loadMode === "demo";
    const rawWindow = String(query?.window || "2h");
    const windowKey = ["2h", "24h", "7d"].includes(rawWindow) ? rawWindow : "2h";
    const windowSpec =
      windowKey === "7d"
        ? { from: nowMs - 7 * 86400000, to: nowMs, label: "7 ngày gần nhất" }
        : windowKey === "24h"
          ? { from: nowMs - 24 * 3600000, to: nowMs, label: "24 giờ gần nhất" }
          : { from: nowMs - 60 * 60000, to: nowMs + 60 * 60000, label: "2 giờ (trực tiếp)" };
    const { from, to } = windowSpec;
    const fromSql = sqlTime(from);
    const toSql = sqlTime(to);
    const nowSql = sqlTime(nowMs);

    // Aggregate each source separately so joins cannot multiply counts or energy.
    const data = await rows(this.pool, `
      WITH scope AS (
        SELECT s.* FROM station s WHERE ? = 'ADMIN' OR EXISTS (
          SELECT 1 FROM station_grant g WHERE g.station_id=s.station_id AND g.account_id=? AND g.enabled=TRUE
        )
      ), ports AS (
        SELECT station_id, COUNT(*) port_count, SUM(last_signal_at>=?) online_count
        FROM port GROUP BY station_id
      ), hours_open AS (
        SELECT station_id, SUM(end_minute-start_minute) weekly_minutes
        FROM opening_window GROUP BY station_id
      ), bookings AS (
        SELECT station_id, SUM(status IN ('CONFIRMED','IN_USE','COMPLETED')) valid_count,
          SUM(status IN ('CONFIRMED','IN_USE')) active_count, SUM(status='CANCELLED') cancelled_count,
          SUM(CASE WHEN status IN ('CONFIRMED','IN_USE','COMPLETED') AND start_at < ? AND end_at > ?
            THEN GREATEST(0,TIMESTAMPDIFF(MICROSECOND,GREATEST(start_at,CAST(? AS DATETIME(6))),
              LEAST(end_at,CAST(? AS DATETIME(6)))))
            ELSE 0 END) book_used_us
        FROM booking GROUP BY station_id
      ), sessions AS (
        SELECT station_id, SUM(status='COMPLETED') completed_count,
          SUM(status='INTERRUPTED') interrupted_count,
          SUM(CASE WHEN status IN ('COMPLETED','INTERRUPTED') THEN final_energy_wh ELSE 0 END) wh,
          SUM(CASE WHEN started_at < ? AND (stopped_at IS NULL OR stopped_at > ?)
            THEN GREATEST(0,TIMESTAMPDIFF(MICROSECOND,GREATEST(started_at,CAST(? AS DATETIME(6))),
              LEAST(COALESCE(stopped_at,end_at),CAST(? AS DATETIME(6)))))
            ELSE 0 END) used_us
        FROM charging_session GROUP BY station_id
      ), waiting AS (
        SELECT station_id, COUNT(*) waiting_count FROM booking_waitlist
        WHERE status='WAITING' AND start_at>? GROUP BY station_id
      ), peaks AS (
        SELECT station_id, HOUR(start_at + INTERVAL 7 HOUR) hr,
          ROW_NUMBER() OVER (PARTITION BY station_id ORDER BY COUNT(*) DESC, HOUR(start_at + INTERVAL 7 HOUR)) ranking
        FROM booking WHERE status IN ('CONFIRMED','IN_USE','COMPLETED') GROUP BY station_id, hr
      )
      SELECT s.*, port_count, online_count, weekly_minutes, valid_count, active_count,
        cancelled_count, book_used_us, completed_count, interrupted_count, wh,
        used_us, waiting_count, hr
      FROM scope s LEFT JOIN ports USING(station_id) LEFT JOIN hours_open USING(station_id)
      LEFT JOIN bookings USING(station_id) LEFT JOIN sessions USING(station_id)
      LEFT JOIN waiting USING(station_id) LEFT JOIN peaks pk ON pk.station_id=s.station_id AND pk.ranking=1
      ORDER BY s.station_id`,
      [actor.role, actor.id, sqlTime(nowMs - 120000),
        toSql, fromSql, fromSql, toSql,
        toSql, fromSql, fromSql, toSql,
        sqlTime(nowMs - 3600000)]);

    const scopedIds = data.map((s) => s.station_id);
    const bucketCount = windowKey === "2h" ? 4 : windowKey === "24h" ? 8 : 7;
    const receipts = await this.ops.revenue(actor, scopedIds, from, to, bucketCount);
    const paidBuckets = Array(bucketCount).fill(0);
    const priceByStation = new Map();
    const chargingByStation = new Map();
    const scheduledByStation = new Map();
    const timelineSessions = [];
    const timelineBookings = [];

    if (scopedIds.length) {
      const ph = scopedIds.map(() => "?").join(",");
      const tariffRows = await rows(
        this.pool,
        `SELECT station_id, price_vnd_per_kwh, effective_at, tariff_version
         FROM tariff WHERE station_id IN (${ph}) AND effective_at<=?
         ORDER BY station_id, effective_at DESC, tariff_version DESC`,
        [...scopedIds, nowSql],
      );
      for (const t of tariffRows) {
        if (!priceByStation.has(t.station_id)) {
          priceByStation.set(t.station_id, Number(t.price_vnd_per_kwh || 0));
        }
      }

      const openSessions = await rows(
        this.pool,
        `SELECT cs.session_id, cs.port_id, cs.station_id, cs.status, cs.accepted_at, cs.started_at, cs.end_at,
                cs.last_energy_wh, cs.price_vnd_per_kwh, p.rated_power_w
         FROM charging_session cs
         JOIN port p ON p.port_id = cs.port_id
         WHERE cs.station_id IN (${ph})
           AND cs.status IN ('START_PENDING','CHARGING','STOP_PENDING','VERIFY_PENDING')`,
        scopedIds,
      );
      for (const cs of openSessions) {
        const startRef = cs.started_at || cs.accepted_at;
        const durationSec = Math.max(0, (new Date(cs.end_at).getTime() - new Date(startRef).getTime()) / 1000);
        const ratedW = Number(cs.rated_power_w || 0);
        const lastWh = Number(cs.last_energy_wh || 0);
        const price = Number(cs.price_vnd_per_kwh || priceByStation.get(cs.station_id) || 0);
        const projectedWh = Math.max(lastWh, Math.round((ratedW * durationSec) / 3600));
        const projectedVnd = Math.round((projectedWh * price) / 1000);
        const accruedVnd = Math.round((lastWh * price) / 1000);
        const entry = chargingByStation.get(cs.station_id) || { count: 0, projectedVnd: 0, accruedVnd: 0 };
        entry.count += 1;
        entry.projectedVnd += projectedVnd;
        entry.accruedVnd += accruedVnd;
        (entry.items ??= []).push({id:cs.session_id,port:cs.port_id,start:startRef,end:cs.end_at,amount:projectedVnd});
        chargingByStation.set(cs.station_id, entry);
        timelineSessions.push({
          stationId: cs.station_id,
          atMs: new Date(startRef).getTime(),
          endMs: new Date(cs.end_at).getTime(),
          projectedVnd,
        });
      }

      const upcomingBookings = await rows(
        this.pool,
        `SELECT b.booking_id, b.port_id, b.station_id, b.start_at, b.end_at, p.rated_power_w
         FROM booking b
         JOIN port p ON p.port_id = b.port_id
         WHERE b.station_id IN (${ph})
           AND b.status='CONFIRMED'
           AND b.session_id IS NULL
           AND b.end_at > ?`,
        [...scopedIds, nowSql],
      );
      for (const b of upcomingBookings) {
        const startMs = new Date(b.start_at).getTime();
        const endMs = new Date(b.end_at).getTime();
        const durationSec = Math.max(0, (endMs - startMs) / 1000);
        const ratedW = Number(b.rated_power_w || 0);
        const price = priceByStation.get(b.station_id) || 0;
        const projectedVnd = Math.round(((ratedW * durationSec) / 3600) * price / 1000);
        const entry = scheduledByStation.get(b.station_id) || { count: 0, projectedVnd: 0 };
        entry.count += 1;
        entry.projectedVnd += projectedVnd;
        (entry.items ??= []).push({id:b.booking_id,port:b.port_id,start:b.start_at,end:b.end_at,amount:projectedVnd});
        scheduledByStation.set(b.station_id, entry);
        timelineBookings.push({
          stationId: b.station_id,
          startMs,
          endMs,
          projectedVnd,
        });
      }


    }

    const power = await powerSummary(this.pool,nowMs);
    const stations = data.map(s => {
      const portCount = Number(s.port_count || 0);
      const waitlistCount = Number(s.waiting_count || 0);
      const weeklyMinutes = Number(s.weekly_minutes || 0);
      const capacityMinutes =
        windowKey === "2h"
          ? portCount * 120
          : windowKey === "24h"
            ? portCount * (weeklyMinutes ? weeklyMinutes / 7 : 0)
            : portCount * weeklyMinutes;
      const usedMinutes = Math.max(Number(s.used_us || 0), Number(s.book_used_us || 0)) / 60000000;
      const utilizationPct = capacityMinutes ? Math.min(100, usedMinutes * 100 / capacityMinutes) : null;
      const hour = n => String(n % 24).padStart(2, "0") + ":00";
      const ch = chargingByStation.get(s.station_id) || { count: 0, projectedVnd: 0, accruedVnd: 0 };
      const sc = scheduledByStation.get(s.station_id) || { count: 0, projectedVnd: 0 };
      const ledger = receipts.get(s.station_id);
      const actualRevenueVnd = Number(ledger?.paid ?? 0);
      const windowActualRevenueVnd = (ledger?.buckets ?? []).reduce((sum,value,index) => {
        paidBuckets[index] += Number(value);
        return sum + Number(value);
      },0);
      return {
        stationId: s.station_id, name: s.name, address: s.address, serviceStatus: s.service_status,
        portCount, onlinePorts: Number(s.online_count || 0),
        power: power(s.station_id),
        totalBookings: Number(s.valid_count || 0), activeBookings: Number(s.active_count || 0),
        cancelledBookings: Number(s.cancelled_count || 0),
        completedSessions: Number(s.completed_count || 0),
        interruptedSessions: Number(s.interrupted_count || 0),
        waitlistCount, totalEnergyKwh: Number(s.wh || 0) / 1000,
        capacityMinutes, usedMinutes, utilizationPct,
        peakHour: s.hr == null ? "Chưa có dữ liệu" : hour(Number(s.hr)) + " – " + hour(Number(s.hr)+1),
        currentPriceVndPerKwh: priceByStation.get(s.station_id) || 0,
        activeSessionsCount: ch.count,
        chargingItems: ch.items ?? [],
        bookingItems: sc.items ?? [],
        upcomingBookingsCount: sc.count,
        actualRevenueVnd,
        windowActualRevenueVnd,
        debtVnd: Number(ledger?.debt ?? 0),
        billedVnd: Number(ledger?.billed ?? 0),
        unpaidCount: ledger?.unpaidCount ?? 0,
        invoiceCount: ledger?.invoiceCount ?? 0,
        receiptCount: ledger?.receiptCount ?? 0,
        undatedCount: ledger?.undatedCount ?? 0,
        chargingProjectedRevenueVnd: ch.projectedVnd,
        chargingAccruedVnd: ch.accruedVnd,
        scheduledProjectedRevenueVnd: sc.projectedVnd,
        expectedRevenueVnd: ch.projectedVnd + sc.projectedVnd,
        ...classifyStationLoad({ utilizationPct, waitlistCount, demo }),
      };
    });

    stations.sort(
      (a, b) =>
        (b.utilizationPct ?? -1) - (a.utilizationPct ?? -1) ||
        b.expectedRevenueVnd - a.expectedRevenueVnd ||
        b.waitlistCount - a.waitlistCount ||
        b.totalBookings - a.totalBookings,
    );


    const stepMs = (to - from) / bucketCount;
    const fmtBucket = (ms) => {
      const d = new Date(ms);
      if (windowKey === "7d") {
        return new Intl.DateTimeFormat("vi-VN", {
          timeZone: "Asia/Ho_Chi_Minh",
          day: "2-digit",
          month: "2-digit",
        }).format(d);
      }
      return new Intl.DateTimeFormat("vi-VN", {
        timeZone: "Asia/Ho_Chi_Minh",
        hour: "2-digit",
        minute: "2-digit",
      }).format(d);
    };
    const revenueTimeline = [];
    for (let i = 0; i < bucketCount; i++) {
      const bStart = from + i * stepMs;
      const bEnd = i === bucketCount - 1 ? to : from + (i + 1) * stepMs;

      let projectedVnd = 0;
      let sessionsCnt = 0;
      let bookingsCnt = 0;
      for (const ts of timelineSessions) {
        const overlapStart = Math.max(bStart, ts.atMs);
        const overlapEnd = Math.min(bEnd, ts.endMs);
        const totalDur = Math.max(1, ts.endMs - ts.atMs);
        if (overlapEnd > overlapStart) {
          projectedVnd += Math.round(ts.projectedVnd * ((overlapEnd - overlapStart) / totalDur));
          sessionsCnt += 1;
        }
      }
      for (const tb of timelineBookings) {
        const overlapStart = Math.max(bStart, tb.startMs);
        const overlapEnd = Math.min(bEnd, tb.endMs);
        const totalDur = Math.max(1, tb.endMs - tb.startMs);
        if (overlapEnd > overlapStart) {
          projectedVnd += Math.round(tb.projectedVnd * ((overlapEnd - overlapStart) / totalDur));
          bookingsCnt += 1;
        }
      }
      revenueTimeline.push({
        label: fmtBucket(bStart),
        actualVnd: paidBuckets[i],
        projectedVnd,
        sessions: sessionsCnt,
        bookings: bookingsCnt,
      });
    }

    const overloadedStations = stations.filter(
      (s) => s.loadCategory === "OVERLOADED",
    );
    const underutilizedStations = stations.filter(
      (s) => s.loadCategory === "UNDERUTILIZED",
    );
    const balancedStations = stations.filter(
      (s) => s.loadCategory === "BALANCED",
    );
    const measured = stations.filter(s => s.capacityMinutes > 0);
    const capacity = measured.reduce((sum, s) => sum + s.capacityMinutes, 0);
    const avgUtilizationPct = capacity
      ? measured.reduce((sum, s) => sum + s.utilizationPct * s.capacityMinutes, 0) / capacity
      : null;
    const totalWaitlist = stations.reduce((sum, s) => sum + s.waitlistCount, 0);
    const totalActualRevenueVnd = stations.reduce((sum, s) => sum + s.actualRevenueVnd, 0);
    const totalWindowActualRevenueVnd = stations.reduce((sum, s) => sum + s.windowActualRevenueVnd, 0);
    const totalChargingProjectedVnd = stations.reduce((sum, s) => sum + s.chargingProjectedRevenueVnd, 0);
    const totalChargingAccruedVnd = stations.reduce((sum, s) => sum + s.chargingAccruedVnd, 0);
    const totalScheduledProjectedVnd = stations.reduce((sum, s) => sum + s.scheduledProjectedRevenueVnd, 0);
    const totalExpectedRevenueVnd = totalChargingProjectedVnd + totalScheduledProjectedVnd;
    const totalActiveSessions = stations.reduce((sum, s) => sum + s.activeSessionsCount, 0);
    const totalUpcomingBookings = stations.reduce((sum, s) => sum + s.upcomingBookingsCount, 0);

    return {
      generatedAt: iso(nowMs),
      window: windowKey,
      windowLabel: windowSpec.label,
      periodStart: iso(from),
      periodEnd: iso(to),
      thresholds: demo ? demoThresholds : standardThresholds,
      loadMode: demo ? "demo" : "standard",
      revenueTimeline,
      summary: {
        totalStations: stations.length,
        overloadedCount: overloadedStations.length,
        balancedCount: balancedStations.length,
        underutilizedCount: underutilizedStations.length,
        avgUtilizationPct,
        totalWaitlist,
        unclassifiedCount: stations.length - measured.length,
        totalExpectedRevenueVnd,
        totalChargingProjectedVnd,
        totalChargingAccruedVnd,
        totalScheduledProjectedVnd,
        totalActualRevenueVnd,
        totalWindowActualRevenueVnd,
        totalDebtVnd: stations.reduce((sum,s)=>sum+s.debtVnd,0),
        totalBilledVnd: stations.reduce((sum,s)=>sum+s.billedVnd,0),
        unpaidCount: stations.reduce((sum,s)=>sum+s.unpaidCount,0),
        invoiceCount: stations.reduce((sum,s)=>sum+s.invoiceCount,0),
        receiptCount: stations.reduce((sum,s)=>sum+s.receiptCount,0),
        undatedCount: stations.reduce((sum,s)=>sum+s.undatedCount,0),
        totalActiveSessions,
        totalUpcomingBookings,
        busiestStation: measured[0] || null,
        quietestStation: measured.at(-1) || null,
      },
      stations,
    };
  }

  toLcdAscii(text, maxLen = 16) {
    return String(text || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/Đ/g, "D")
      .replace(/[^\x20-\x7e]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLen);
  }

  async pushLcdNotice(c, { pillarId = null, portId = null, line1, line2 = "", tone = "INFO", durationMs = 15000 }) {
    const l1 = this.toLcdAscii(line1, 16) || "Thong bao tram";
    const l2 = this.toLcdAscii(line2, 16) || "Xem tren ung dung";
    const devices = pillarId
      ? await rows(c, "SELECT device_id FROM port WHERE pillar_id=? AND source_id='esp-demo' AND device_id IS NOT NULL", [pillarId])
      : portId
        ? await rows(c, "SELECT device_id FROM port WHERE port_id=? AND source_id='esp-demo' AND device_id IS NOT NULL", [portId])
        : [];
    const now = this.ops.now();
    const noticeId = randomUUID();
    for (const d of devices) {
      await rows(
        c,
        "INSERT INTO iot_notice(device_id,notice_id,line1,line2,tone,expires_at,created_at) VALUES(?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE notice_id=VALUES(notice_id),line1=VALUES(line1),line2=VALUES(line2),tone=VALUES(tone),expires_at=VALUES(expires_at),created_at=VALUES(created_at)",
        [d.device_id, noticeId, l1, l2, tone === "ALERT" ? "ALERT" : "INFO", sqlTime(now + durationMs), sqlTime(now)],
      );
    }
    return devices.length;
  }

  async reportSessionIncident(actor, sessionId, body = {}) {
    this.ops.customer(actor);
    identifier(sessionId);
    const categories = {
      CONNECTOR_FAULT: "Đầu sạc lỏng / hỏng",
      POWER_ISSUE: "Mất điện / sạc chập chờn",
      OVERHEAT_SPARK: "Nóng bất thường / mùi khét",
      DISPLAY_RFID: "Lỗi màn hình / thẻ RFID",
      OTHER: "Sự cố khác",
    };
    const category = String(body.category || "OTHER").toUpperCase();
    if (!categories[category]) fail(400, "VALIDATION_ERROR", "Loại sự cố không hợp lệ.");
    const description = String(body.description || "").trim();
    if (description.length < 3 || description.length > 500)
      fail(400, "VALIDATION_ERROR", "Vui lòng mô tả sự cố từ 3 đến 500 ký tự.");

    return transaction(this.pool, async (c) => {
      const s = await one(
        c,
        "SELECT * FROM charging_session WHERE session_id=? AND customer_id=? FOR UPDATE",
        [sessionId, actor.id],
      );
      if (!s) fail(404, "NOT_FOUND");
      const now = this.ops.now();
      const stoppedMs = s.stopped_at ? new Date(s.stopped_at).getTime() : null;
      const openOrRecent =
        ["START_PENDING", "CHARGING", "STOP_PENDING", "VERIFY_PENDING"].includes(s.status) ||
        (stoppedMs && now - stoppedMs <= 30 * 60000);
      if (!openOrRecent)
        fail(409, "SESSION_CLOSED", "Chỉ hỗ trợ báo sự cố cho phiên đang diễn ra hoặc vừa kết thúc.");

      const port = await one(c, "SELECT * FROM port WHERE port_id=?", [s.port_id]);
      const pillar = port?.pillar_id
        ? await one(c, "SELECT * FROM pillar WHERE pillar_id=?", [port.pillar_id])
        : null;
      const station = await one(c, "SELECT * FROM station WHERE station_id=?", [s.station_id]);
      const reportId = randomUUID();
      await rows(
        c,
        "INSERT INTO customer_incident_report(report_id,session_id,booking_id,station_id,pillar_id,port_id,customer_id,category,description,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,'OPEN',?,?)",
        [
          reportId,
          s.session_id,
          s.booking_id,
          s.station_id,
          port?.pillar_id || null,
          s.port_id,
          actor.id,
          category,
          description,
          sqlTime(now),
          sqlTime(now),
        ],
      );

      const managers = await rows(
        c,
        "SELECT account_id FROM station_grant WHERE enabled=TRUE AND station_id=?",
        [s.station_id],
      );
      const sev = category === "OVERHEAT_SPARK" ? "ERROR" : "WARNING";
      const locationText = `${station?.name || s.station_id} · ${pillar?.label || "Trụ sạc"} · ${port?.label || s.port_id}`;
      for (const m of managers) {
        await this.notify(c, {
          accountId: m.account_id,
          kind: "CUSTOMER_REPORT",
          severity: sev,
          title: `Khách báo sự cố: ${categories[category]}`,
          message: `${locationText} — "${description}". Vui lòng xác nhận tiếp nhận, phản hồi hoặc vô hiệu hóa trụ nếu cần.`,
          stationId: s.station_id,
          sessionId: s.session_id,
          bookingId: s.booking_id,
        });
      }
      await this.notify(c, {
        accountId: actor.id,
        kind: "CUSTOMER_REPORT_SENT",
        severity: "INFO",
        title: "Đã gửi báo cáo sự cố",
        message: `Báo cáo "${categories[category]}" tại ${pillar?.label || "Trụ sạc"} / ${port?.label || s.port_id} đã chuyển tới quản lý trạm. Bạn sẽ nhận thông báo khi quản lý xác nhận.`,
        stationId: s.station_id,
        sessionId: s.session_id,
        bookingId: s.booking_id,
      });
      await this.pushLcdNotice(c, {
        pillarId: port?.pillar_id || null,
        portId: s.port_id,
        line1: "Da bao su co!",
        line2: "Cho QL xac nhan",
        tone: "ALERT",
        durationMs: 12000,
      });
      await this.ops.audit(c, actor.id, "CUSTOMER_INCIDENT_REPORTED", reportId, { sessionId, category }, randomUUID());
      return {
        status: 201,
        body: {
          reportId,
          sessionId: s.session_id,
          stationId: s.station_id,
          pillarId: port?.pillar_id || null,
          portId: s.port_id,
          category,
          description,
          status: "OPEN",
          createdAt: iso(now),
        },
      };
    });
  }

  async listCustomerReports(actor, query = {}) {
    if (!["MANAGER", "ADMIN"].includes(actor.role)) fail(403, "ACCESS_DENIED");
    const params = [];
    let sql = `SELECT r.*, s.name AS station_name, pl.label AS pillar_label, pl.service_status AS pillar_service_status,
      p.label AS port_label, p.source_id, cs.status AS session_status
      FROM customer_incident_report r
      JOIN station s ON s.station_id=r.station_id
      LEFT JOIN pillar pl ON pl.pillar_id=r.pillar_id
      LEFT JOIN port p ON p.port_id=r.port_id
      LEFT JOIN charging_session cs ON cs.session_id=r.session_id`;
    const where = [];
    if (actor.role === "MANAGER") {
      sql += " JOIN station_grant g ON g.station_id=r.station_id AND g.account_id=? AND g.enabled=TRUE";
      params.push(actor.id);
    }
    if (query.stationId) {
      where.push("r.station_id=?");
      params.push(query.stationId);
    }
    if (query.status) {
      where.push("r.status=?");
      params.push(query.status);
    }
    if (where.length) sql += " WHERE " + where.join(" AND ");
    sql += " ORDER BY FIELD(r.status,'OPEN','ACKNOWLEDGED','RESOLVED'), r.created_at DESC LIMIT 60";
    const list = await rows(this.pool, sql, params);
    return {
      openCount: list.filter((r) => r.status === "OPEN").length,
      items: list.map((r) => ({
        reportId: r.report_id,
        sessionId: r.session_id,
        bookingId: r.booking_id,
        stationId: r.station_id,
        stationName: r.station_name,
        pillarId: r.pillar_id,
        pillarLabel: r.pillar_label || "Trụ sạc",
        pillarServiceStatus: r.pillar_service_status || "AVAILABLE",
        portId: r.port_id,
        portLabel: r.port_label || r.port_id,
        hasHardwareLcd: r.source_id === "esp-demo",
        customerId: r.customer_id,
        category: r.category,
        description: r.description,
        status: r.status,
        sessionStatus: r.session_status || null,
        managerAccountId: r.manager_account_id || null,
        managerReply: r.manager_reply || null,
        actionTaken: r.action_taken || null,
        acknowledgedAt: iso(r.acknowledged_at),
        resolvedAt: iso(r.resolved_at),
        createdAt: iso(r.created_at),
        updatedAt: iso(r.updated_at),
      })),
    };
  }

  async acknowledgeCustomerReport(actor, reportId) {
    if (actor.role !== "MANAGER") fail(403, "ACCESS_DENIED");
    identifier(reportId);
    return transaction(this.pool, async (c) => {
      const r = await one(c, "SELECT * FROM customer_incident_report WHERE report_id=? FOR UPDATE", [reportId]);
      if (!r) fail(404, "NOT_FOUND");
      await this.ops.granted(c, actor, r.station_id);
      const now = this.ops.now();
      const nextStatus = r.status === "OPEN" ? "ACKNOWLEDGED" : r.status;
      await rows(
        c,
        "UPDATE customer_incident_report SET status=?,manager_account_id=?,acknowledged_at=COALESCE(acknowledged_at,?),updated_at=? WHERE report_id=?",
        [nextStatus, actor.id, sqlTime(now), sqlTime(now), reportId],
      );
      const pillar = r.pillar_id ? await one(c, "SELECT label FROM pillar WHERE pillar_id=?", [r.pillar_id]) : null;
      const port = await one(c, "SELECT label FROM port WHERE port_id=?", [r.port_id]);
      await this.notify(c, {
        accountId: r.customer_id,
        kind: "CUSTOMER_REPORT_ACK",
        severity: "SUCCESS",
        title: "Quản lý trạm đã nhận được báo cáo sự cố",
        message: `Quản lý trạm đã xác nhận tiếp nhận báo cáo của bạn tại ${pillar?.label || "Trụ sạc"} / ${port?.label || r.port_id} và đang kiểm tra xử lý.`,
        stationId: r.station_id,
        sessionId: r.session_id,
        bookingId: r.booking_id,
      });
      await this.pushLcdNotice(c, {
        pillarId: r.pillar_id,
        portId: r.port_id,
        line1: "QL da nhan bao",
        line2: "Dang kiem tra...",
        tone: "INFO",
        durationMs: 14000,
      });
      await this.ops.audit(c, actor.id, "CUSTOMER_REPORT_ACKNOWLEDGED", reportId, { stationId: r.station_id }, randomUUID());
      return {
        status: 200,
        body: {
          reportId,
          status: nextStatus,
          acknowledgedAt: iso(r.acknowledged_at || now),
        },
      };
    });
  }

  async respondCustomerReport(actor, reportId, body = {}, correlationId = randomUUID()) {
    if (actor.role !== "MANAGER") fail(403, "ACCESS_DENIED");
    identifier(reportId);
    const replyText = String(body.reply || "").trim();
    if (replyText.length < 2 || replyText.length > 500)
      fail(400, "VALIDATION_ERROR", "Vui lòng nhập nội dung phản hồi từ 2 đến 500 ký tự.");
    const action = String(body.action || "NONE").toUpperCase();
    if (!["NONE", "STOP_SESSION", "DISABLE_PILLAR", "MAINTENANCE_PILLAR"].includes(action))
      fail(400, "VALIDATION_ERROR", "Thao tác xử lý không hợp lệ.");
    const resolve = body.resolve !== false;
    const customLcd = String(body.lcdText || "").trim();

    return transaction(this.pool, async (c) => {
      const r = await one(c, "SELECT * FROM customer_incident_report WHERE report_id=? FOR UPDATE", [reportId]);
      if (!r) fail(404, "NOT_FOUND");
      await this.ops.granted(c, actor, r.station_id);
      const now = this.ops.now();
      const pillar = r.pillar_id ? await one(c, "SELECT * FROM pillar WHERE pillar_id=? FOR UPDATE", [r.pillar_id]) : null;
      const port = await one(c, "SELECT * FROM port WHERE port_id=? FOR UPDATE", [r.port_id]);
      let actionSummary = "";
      let maintenanceJobId = null;

      const stopSessionIfOpen = async (sess) => {
        if (!sess) return;
        if (sess.pending_reason === "AWAITING_RFID" && !sess.started_at) {
          await this.ops.failCardWait(c, sess, "RFID_BLOCKED");
        } else if (["CHARGING", "START_PENDING", "STOP_PENDING", "VERIFY_PENDING"].includes(sess.status) && sess.started_at && !sess.stopped_at) {
          await this.ops.queueCommand(c, sess, "STOP", "OPERATOR_STOP");
        }
      };

      if (action === "STOP_SESSION") {
        const s = await one(c, "SELECT * FROM charging_session WHERE session_id=? FOR UPDATE", [r.session_id]);
        await stopSessionIfOpen(s);
        actionSummary = "Đã gửi lệnh dừng phiên sạc.";
      } else if (action === "DISABLE_PILLAR" || action === "MAINTENANCE_PILLAR") {
        const nextStatus = action === "DISABLE_PILLAR" ? "OUT_OF_SERVICE" : "MAINTENANCE";
        const jobMode = action === "DISABLE_PILLAR" ? "DEACTIVATE" : "MAINTENANCE";
        const targetType = pillar ? "PILLAR" : "PORT";
        const targetId = pillar ? pillar.pillar_id : r.port_id;
        const affectedPorts = pillar
          ? await rows(c, "SELECT * FROM port WHERE pillar_id=? FOR UPDATE", [pillar.pillar_id])
          : [port];
        const portIds = affectedPorts.map((p) => p.port_id);
        if (portIds.length) {
          const ph = portIds.map(() => "?").join(",");
          const openSessions = await rows(
            c,
            `SELECT s.* FROM charging_session s JOIN port_hold h ON h.session_id=s.session_id WHERE h.port_id IN (${ph}) FOR UPDATE`,
            portIds,
          );
          for (const os of openSessions) await stopSessionIfOpen(os);
          const futureBookings = await rows(
            c,
            `SELECT * FROM booking WHERE port_id IN (${ph}) AND status='CONFIRMED' AND end_at>? AND session_id IS NULL FOR UPDATE`,
            [...portIds, sqlTime(now)],
          );
          for (const fb of futureBookings) {
            await rows(c, "UPDATE booking SET version=version+1,status='CANCELLED',cancellation_reason='MAINTENANCE_CANCELLED' WHERE booking_id=?", [fb.booking_id]);
            await rows(c, "DELETE FROM booking_slot WHERE booking_id=?", [fb.booking_id]);
            if (fb.customer_id !== r.customer_id) {
              await this.notify(c, {
                accountId: fb.customer_id,
                kind: "MAINTENANCE_CANCELLED",
                severity: "WARNING",
                title: "Lượt đặt bị hủy do sự cố trụ sạc",
                message: `${pillar?.label || "Trụ sạc"} tạm ngừng để xử lý sự cố. Lượt đặt ${fb.booking_code} đã được hủy, vui lòng chọn trụ hoặc trạm khác.`,
                stationId: r.station_id,
                bookingId: fb.booking_id,
              });
            }
          }
        }
        if (pillar) {
          await rows(c, "UPDATE pillar SET service_status=?,version=version+1 WHERE pillar_id=?", [nextStatus, pillar.pillar_id]);
        } else {
          await rows(c, "UPDATE port SET service_status=?,version=version+1 WHERE port_id=?", [nextStatus, r.port_id]);
        }
        const existingJob = await one(
          c,
          "SELECT job_id FROM maintenance_job WHERE target_type=? AND target_id=? AND state IN ('DRAINING','ACTIVE','OUT_OF_SERVICE') LIMIT 1",
          [targetType, targetId],
        );
        if (!existingJob) {
          maintenanceJobId = randomUUID();
          await rows(
            c,
            "INSERT INTO maintenance_job(job_id,station_id,target_type,target_id,mode,state,reason,version,created_at) VALUES(?,?,?,?,?,?,?,1,?)",
            [
              maintenanceJobId,
              r.station_id,
              targetType,
              targetId,
              jobMode,
              action === "DISABLE_PILLAR" ? "OUT_OF_SERVICE" : "ACTIVE",
              `Từ báo cáo sự cố của khách: ${replyText}`.slice(0, 200),
              sqlTime(now),
            ],
          );
        } else {
          maintenanceJobId = existingJob.job_id;
        }
        actionSummary =
          action === "DISABLE_PILLAR"
            ? `Đã vô hiệu hóa toàn bộ ${pillar?.label || "trụ sạc"} để kiểm tra an toàn.`
            : `Đã đưa toàn bộ ${pillar?.label || "trụ sạc"} vào chế độ bảo trì.`;
      }

      const nextReportStatus = resolve ? "RESOLVED" : "ACKNOWLEDGED";
      await rows(
        c,
        "UPDATE customer_incident_report SET status=?,manager_account_id=?,manager_reply=?,action_taken=?,acknowledged_at=COALESCE(acknowledged_at,?),resolved_at=?,updated_at=? WHERE report_id=?",
        [
          nextReportStatus,
          actor.id,
          replyText,
          action,
          sqlTime(now),
          resolve ? sqlTime(now) : r.resolved_at,
          sqlTime(now),
          reportId,
        ],
      );

      await this.notify(c, {
        accountId: r.customer_id,
        kind: "CUSTOMER_REPORT_REPLY",
        severity: action === "NONE" ? "INFO" : "WARNING",
        title: "Phản hồi từ quản lý trạm",
        message: `${replyText}${actionSummary ? " · " + actionSummary : ""}`,
        stationId: r.station_id,
        sessionId: r.session_id,
        bookingId: r.booking_id,
      });

      const lcdLine1 =
        action === "DISABLE_PILLAR"
          ? "Tru da vo hieu"
          : action === "MAINTENANCE_PILLAR"
            ? "Tru dang bao tri"
            : action === "STOP_SESSION"
              ? "QL da dung sac"
              : "QL da phan hoi";
      const lcdLine2 = customLcd
        ? this.toLcdAscii(customLcd, 16)
        : action === "DISABLE_PILLAR" || action === "MAINTENANCE_PILLAR"
          ? "Vui long doi tru"
          : this.toLcdAscii(replyText, 16) || "Xem tren app";
      const lcdSent = await this.pushLcdNotice(c, {
        pillarId: r.pillar_id,
        portId: r.port_id,
        line1: lcdLine1,
        line2: lcdLine2,
        tone: action === "NONE" ? "INFO" : "ALERT",
        durationMs: action === "NONE" ? 15000 : 20000,
      });

      await this.ops.audit(
        c,
        actor.id,
        "CUSTOMER_REPORT_RESPONDED",
        reportId,
        { stationId: r.station_id, action, maintenanceJobId, lcdSent },
        correlationId,
      );

      return {
        status: 200,
        body: {
          reportId,
          status: nextReportStatus,
          managerReply: replyText,
          actionTaken: action,
          actionSummary,
          maintenanceJobId,
          lcdNotifiedDevices: lcdSent,
        },
      };
    });
  }

  async deleteCustomerReport(actor, reportId, correlationId = randomUUID()) {
    if (!["MANAGER", "ADMIN"].includes(actor.role)) fail(403, "ACCESS_DENIED");
    identifier(reportId);
    return transaction(this.pool, async (c) => {
      const r = await one(c, "SELECT * FROM customer_incident_report WHERE report_id=? FOR UPDATE", [reportId]);
      if (!r) fail(404, "NOT_FOUND");
      if (actor.role === "MANAGER") await this.ops.granted(c, actor, r.station_id);
      const hasReply = Boolean(r.manager_reply && String(r.manager_reply).trim());
      if (r.status !== "RESOLVED" && !hasReply) {
        fail(409, "REPORT_NOT_RESPONDED", "Chỉ có thể xóa báo cáo sau khi đã phản hồi xong.");
      }
      await rows(c, "DELETE FROM customer_incident_report WHERE report_id=?", [reportId]);
      await this.ops.audit(
        c,
        actor.id,
        "CUSTOMER_REPORT_DELETED",
        reportId,
        { stationId: r.station_id, previousStatus: r.status },
        correlationId,
      );
      return { status: 200, body: { reportId, deleted: true } };
    });
  }
}
