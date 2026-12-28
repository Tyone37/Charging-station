import { randomUUID } from "node:crypto";
import { one, rows, transaction, json } from "./db.js";
import { fail, identifier, sqlTime } from "./domain.js";

function requireAdmin(actor) {
  if (actor?.role !== "ADMIN") fail(403, "ACCESS_DENIED", "Chỉ quản trị viên mới có quyền quản lý thẻ RFID.");
}

function cardView(row) {
  const hash = String(row.card_hash || "");
  return {
    customerId: row.customer_id,
    status: row.status || "ACTIVE",
    cardMask: hash ? `••••${hash.slice(-6)}` : "••••",
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
    disabledReason: row.disabled_reason || null,
  };
}

export function createRfidHandlers(ops) {
  const listCards = async (actor) => {
    requireAdmin(actor);
    const now = ops.now();
    const c = await ops.pool.getConnection();
    try {
      const cardRows = await rows(
        c,
        "SELECT card_hash, customer_id, status, updated_at, disabled_reason FROM iot_card ORDER BY customer_id",
      );
      const port = await one(
        c,
        `SELECT p.port_id, p.device_id, p.label, p.code, p.last_signal_at, p.service_status,
                s.name AS station_name,
                EXISTS(SELECT 1 FROM port_hold h WHERE h.port_id = p.port_id) AS busy
           FROM port p
           JOIN station s ON s.station_id = p.station_id
          WHERE p.source_id = 'esp-demo'
          ORDER BY p.port_id
          LIMIT 1`,
      );
      let reader = null;
      let pairing = null;
      if (port) {
        const lastSignalMs = port.last_signal_at ? +new Date(port.last_signal_at) : 0;
        const tel = port.device_id
          ? await one(c, "SELECT fire_open, payload FROM iot_telemetry WHERE device_id=?", [port.device_id])
          : null;
        const payload = tel?.payload ? json(tel.payload) : null;
        const alarm = Boolean(payload?.flameDetected === true || payload?.shortInput === true);
        reader = {
          portId: port.port_id,
          deviceId: port.device_id || null,
          label: port.label || port.code || port.port_id,
          stationName: port.station_name || "",
          serviceStatus: port.service_status || "AVAILABLE",
          online: Boolean(lastSignalMs && now - lastSignalMs < 30000),
          busy: Boolean(Number(port.busy)),
          alarm,
          lastSignalAt: lastSignalMs ? new Date(lastSignalMs).toISOString() : null,
        };
        const pairRow = await one(
          c,
          "SELECT port_id, customer_id, mode, state, message, expires_at, updated_at FROM iot_pair WHERE port_id=?",
          [port.port_id],
        );
        if (pairRow) {
          const expiresMs = +new Date(pairRow.expires_at);
          const expired = pairRow.state === "WAITING" && expiresMs <= now;
          pairing = {
            portId: pairRow.port_id,
            customerId: pairRow.customer_id,
            mode: pairRow.mode || "ASSIGN",
            state: expired ? "EXPIRED" : pairRow.state || "WAITING",
            message: expired ? "Đã hết thời gian chờ quét thẻ. Vui lòng thử lại." : pairRow.message || null,
            expiresAt: new Date(expiresMs).toISOString(),
            remainingMs: expired ? 0 : Math.max(0, expiresMs - now),
            updatedAt: pairRow.updated_at ? new Date(pairRow.updated_at).toISOString() : null,
          };
        }
      }
      return {
        cards: cardRows.map(cardView),
        reader,
        pairing,
        serverTime: new Date(now).toISOString(),
      };
    } finally {
      c.release();
    }
  };

  const startPair = async (actor, body = {}, correlationId = null) => {
    requireAdmin(actor);
    const customerId = String(body.customerId || "").trim();
    if (!customerId) fail(400, "VALIDATION_ERROR", "Cần chọn tài khoản khách hàng.");
    identifier(customerId);
    const mode = body.mode === "REPLACE" ? "REPLACE" : body.mode === "ASSIGN" || !body.mode ? "ASSIGN" : null;
    if (!mode) fail(400, "VALIDATION_ERROR", "Chế độ ghép thẻ không hợp lệ.");

    return transaction(ops.pool, async (c) => {
      const port = body.portId
        ? await one(c, "SELECT * FROM port WHERE port_id=? AND source_id='esp-demo' FOR UPDATE", [body.portId])
        : await one(c, "SELECT * FROM port WHERE source_id='esp-demo' ORDER BY port_id LIMIT 1 FOR UPDATE");
      if (!port) fail(404, "READER_NOT_FOUND", "Không tìm thấy đầu đọc RFID ESP32-S3.");

      const hold = await one(c, "SELECT session_id FROM port_hold WHERE port_id=? LIMIT 1", [port.port_id]);
      if (hold) fail(409, "PORT_BUSY", "Cổng đang có phiên sạc, không thể ghép thẻ lúc này.");

      if (port.device_id) {
        const tel = await one(c, "SELECT payload FROM iot_telemetry WHERE device_id=?", [port.device_id]);
        const payload = tel?.payload ? json(tel.payload) : null;
        if (payload?.flameDetected === true || payload?.shortInput === true) {
          fail(409, "READER_ALARM", "Cảm biến an toàn đang kích hoạt, chưa thể ghép thẻ.");
        }
      }

      const now = ops.now();
      const expiresAt = now + 60000;
      await rows(
        c,
        `INSERT INTO iot_pair(port_id, customer_id, mode, state, message, expires_at, updated_at)
         VALUES(?,?,?,'WAITING',NULL,?,?)
         ON DUPLICATE KEY UPDATE
           customer_id=VALUES(customer_id),
           mode=VALUES(mode),
           state='WAITING',
           message=NULL,
           expires_at=VALUES(expires_at),
           updated_at=VALUES(updated_at)`,
        [port.port_id, customerId, mode, sqlTime(expiresAt), sqlTime(now)],
      );

      if (ops.smart?.pushLcdNotice) {
        await ops.smart.pushLcdNotice(c, {
          portId: port.port_id,
          line1: mode === "REPLACE" ? "Doi the RFID" : "Cap the RFID",
          line2: "Quet the moi...",
          tone: "INFO",
          durationMs: 8000,
        });
      }
      if (ops.audit) {
        await ops.audit(c, actor.id, "RFID_PAIR_REQUESTED", customerId, { portId: port.port_id, mode }, correlationId || randomUUID());
      }
      return {
        status: 200,
        body: {
          pairing: {
            portId: port.port_id,
            customerId,
            mode,
            state: "WAITING",
            message: null,
            expiresAt: new Date(expiresAt).toISOString(),
            remainingMs: 60000,
          },
        },
      };
    });
  };

  const cancelPair = async (actor) => {
    requireAdmin(actor);
    const now = ops.now();
    await transaction(ops.pool, async (c) => {
      await rows(
        c,
        "UPDATE iot_pair SET state='CANCELLED', message='Đã hủy chờ quét thẻ.', updated_at=? WHERE state='WAITING'",
        [sqlTime(now)],
      );
    });
    return { status: 200, body: { ok: true } };
  };

  const disableCard = async (actor, customerId, body = {}, correlationId = null) => {
    requireAdmin(actor);
    identifier(customerId);
    const reason = String(body.reason || "").trim().slice(0, 255);
    const now = ops.now();
    return transaction(ops.pool, async (c) => {
      const card = await one(c, "SELECT * FROM iot_card WHERE customer_id=? FOR UPDATE", [customerId]);
      if (!card) fail(404, "CARD_NOT_FOUND", "Tài khoản này chưa có thẻ RFID để vô hiệu hóa.");
      await rows(
        c,
        "UPDATE iot_card SET status='DISABLED', disabled_reason=?, updated_at=? WHERE customer_id=?",
        [reason || null, sqlTime(now), customerId],
      );
      if (ops.audit) {
        await ops.audit(c, actor.id, "RFID_CARD_DISABLED", customerId, { reason: reason || null }, correlationId || randomUUID());
      }
      if (ops.smart?.notify) {
        await ops.smart.notify(c, {
          accountId: customerId,
          kind: "RFID",
          severity: "WARNING",
          title: "Thẻ RFID đã bị vô hiệu hóa",
          message: reason ? `Lý do: ${reason}` : "Vui lòng liên hệ quản trị viên để cấp lại thẻ.",
        });
      }
      return {
        status: 200,
        body: cardView({ ...card, status: "DISABLED", disabled_reason: reason || null, updated_at: now }),
      };
    });
  };

  const enableCard = async (actor, customerId, correlationId = null) => {
    requireAdmin(actor);
    identifier(customerId);
    const now = ops.now();
    return transaction(ops.pool, async (c) => {
      const card = await one(c, "SELECT * FROM iot_card WHERE customer_id=? FOR UPDATE", [customerId]);
      if (!card) fail(404, "CARD_NOT_FOUND", "Tài khoản này chưa có thẻ RFID để kích hoạt.");
      await rows(
        c,
        "UPDATE iot_card SET status='ACTIVE', disabled_reason=NULL, updated_at=? WHERE customer_id=?",
        [sqlTime(now), customerId],
      );
      if (ops.audit) {
        await ops.audit(c, actor.id, "RFID_CARD_ENABLED", customerId, {}, correlationId || randomUUID());
      }
      if (ops.smart?.notify) {
        await ops.smart.notify(c, {
          accountId: customerId,
          kind: "RFID",
          title: "Thẻ RFID đã được kích hoạt lại",
          message: "Thẻ RFID của bạn đã có thể sử dụng bình thường tại trụ.",
        });
      }
      return {
        status: 200,
        body: cardView({ ...card, status: "ACTIVE", disabled_reason: null, updated_at: now }),
      };
    });
  };

  const unlinkCard = async (actor, customerId, body, correlationId) => {
    requireAdmin(actor);
    identifier(customerId);
    return transaction(ops.pool, async (c) => {
      const pairing = await one(c,
        "SELECT port_id FROM iot_pair WHERE customer_id=? AND state='WAITING' AND expires_at>? FOR UPDATE",
        [customerId, sqlTime(ops.now())]);
      if (pairing) fail(409, "PAIR_PENDING", "Hãy hủy lượt chờ quét thẻ trước khi hủy liên kết.");
      const busy = await one(c,
        "SELECT s.session_id FROM charging_session s JOIN port_hold h ON h.session_id=s.session_id WHERE s.customer_id=? AND s.source_id='esp-demo' LIMIT 1 FOR UPDATE",
        [customerId]);
      if (busy) fail(409, "PORT_BUSY", "Hãy kết thúc phiên sạc tại trụ RFID trước khi hủy liên kết.");
      const card = await one(c, "SELECT * FROM iot_card WHERE customer_id=? FOR UPDATE", [customerId]);
      if (!card) fail(404, "CARD_NOT_FOUND", "Tài khoản này chưa có thẻ RFID.");
      const { cardMask, updatedAt } = cardView(card);
      if (body?.cardMask !== cardMask || body.updatedAt !== updatedAt)
        fail(409, "CARD_CHANGED", "Thông tin thẻ đã thay đổi. Hãy làm mới danh sách rồi thử lại.");
      await rows(c, "DELETE FROM iot_card WHERE customer_id=?", [customerId]);
      await ops.audit?.(c, actor.id, "RFID_CARD_UNLINKED", customerId, { cardMask }, correlationId || randomUUID());
      await ops.smart?.notify?.(c, {
        accountId: customerId, kind: "RFID", title: "Đã hủy liên kết thẻ RFID",
        message: `Thẻ ${cardMask} không còn dùng được cho tài khoản của bạn.`,
      });
      return { status: 200, body: { customerId, unlinked: true } };
    });
  };

  return { listCards, startPair, cancelPair, disableCard, enableCard, unlinkCard };
}

export function installRfidAdmin(app, ops) {
  const h = createRfidHandlers(ops);
  app.post("/api/v1/admin/rfid/cards/:customerId/unlink", async (req, res) => {
    const result = await h.unlinkCard(req.actor, req.params.customerId, req.body, req.correlationId);
    res.status(result.status).json(result.body);
  });
  app.get("/api/v1/admin/rfid/cards", async (req, res) =>
    res.json(await h.listCards(req.actor)),
  );
  app.post("/api/v1/admin/rfid/pair", async (req, res) => {
    const result = await h.startPair(req.actor, req.body, req.correlationId);
    res.status(result.status).json(result.body);
  });
  app.post("/api/v1/admin/rfid/pair/cancel", async (req, res) => {
    const result = await h.cancelPair(req.actor);
    res.status(result.status).json(result.body);
  });
  app.post("/api/v1/admin/rfid/cards/:customerId/disable", async (req, res) => {
    const result = await h.disableCard(req.actor, req.params.customerId, req.body, req.correlationId);
    res.status(result.status).json(result.body);
  });
  app.post("/api/v1/admin/rfid/cards/:customerId/enable", async (req, res) => {
    const result = await h.enableCard(req.actor, req.params.customerId, req.correlationId);
    res.status(result.status).json(result.body);
  });
  return h;
}
