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
        "SELECT card_hash, customer_id, status, updated_at, disabled_reason,(SELECT design FROM card_profile WHERE customer_id=iot_card.customer_id) design FROM iot_card ORDER BY customer_id",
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
        cards: cardRows.map(row=>({...cardView(row),design:row.design || 1})),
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
      const pending=await one(c,"SELECT * FROM iot_pair WHERE port_id=? FOR UPDATE",[port.port_id]);
      if(pending?.state==="WAITING" && +new Date(pending.expires_at)>now && pending.customer_id!==customerId)
        fail(409,"PAIR_PENDING","Đầu đọc đang chờ thẻ của tài khoản khác.");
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
      if(card.status!=="ACTIVE") fail(409,"CARD_CHANGED","Chỉ có thể vô hiệu hóa thẻ đang hoạt động.");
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
      if(card.status!=="DISABLED") fail(409,"CARD_CHANGED","Thẻ này không thể mở bằng quyền quản trị.");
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

  const resetLostCard = async (actor, body, correlationId) => {
    requireAdmin(actor);
    if (!Number.isSafeInteger(body?.lossId) || body.lossId < 1) fail(400, "VALIDATION_ERROR");
    return transaction(ops.pool, async c => {
      const loss = await one(c, "SELECT * FROM lost_card WHERE loss_id=? FOR UPDATE", [body.lossId]);
      if (!loss || body.cardMask !== cardView(loss).cardMask)
        fail(409, "CARD_CHANGED", "Hồ sơ báo mất đã thay đổi. Hãy làm mới danh sách.");
      const linked = await one(c, "SELECT * FROM iot_card WHERE card_hash=? FOR UPDATE", [loss.card_hash]);
      if (linked && (linked.status !== "LOST" || linked.customer_id !== loss.customer_id))
        fail(409, "CARD_CHANGED", "Thẻ không còn ở trạng thái báo mất.");
      const id = loss.customer_id;
      if (id) {
        const pending = await one(c,
          "SELECT port_id FROM iot_pair WHERE customer_id=? AND state='WAITING' AND expires_at>? FOR UPDATE",
          [id, sqlTime(ops.now())]);
        if (pending) fail(409, "PAIR_PENDING", "Hãy hủy lượt chờ quét trước khi reset thẻ.");
        const busy = await one(c,
          "SELECT s.session_id FROM charging_session s JOIN port_hold h ON h.session_id=s.session_id WHERE s.customer_id=? AND s.source_id='esp-demo' LIMIT 1 FOR UPDATE", [id]);
        if (busy) fail(409, "PORT_BUSY", "Hãy kết thúc phiên sạc RFID trước khi reset thẻ.");
        await rows(c, "UPDATE card_profile SET request_type=NULL,requested_at=NULL WHERE customer_id=? AND request_type='LOST' AND requested_at=?",
          [id, sqlTime(loss.reported_at)]);
      }
      if (linked) await rows(c, "DELETE FROM iot_card WHERE card_hash=? AND status='LOST'", [loss.card_hash]);
      await rows(c, "DELETE FROM lost_card WHERE loss_id=?", [body.lossId]);
      await ops.audit(c, actor.id, "RFID_LOST_RESET", id || "lost-"+body.lossId,
        {cardMask:body.cardMask, lossId:body.lossId, reportedAt:loss.reported_at}, correlationId || randomUUID());
      return {ok:true};
    });
  };

  return { listCards, resetLostCard, startPair, cancelPair, disableCard, enableCard, unlinkCard };
}

export async function customerCard(ops,actor,action="read",body={}) {
  if(actor?.role!=="CUSTOMER") fail(403,"ACCESS_DENIED");
  const id=actor.id;
  return transaction(ops.pool,async c=>{
    const write=action!=="read";
    const card=await one(c,"SELECT * FROM iot_card WHERE customer_id=?"+(write?" FOR UPDATE":""),[id]);
    if(write) await rows(c,"INSERT IGNORE INTO card_profile(customer_id) VALUES(?)",[id]);
    const profile=await one(c,"SELECT * FROM card_profile WHERE customer_id=?"+(write?" FOR UPDATE":""),[id]);
    const status=card?.status || "NONE";
    if(!write) return {status,design:profile?.design || 1,request:profile?.request_type || null,
      ...(card ? cardView(card) : {})};
    const now=sqlTime(ops.now());
    if(action==="design"){
      if(!Number.isInteger(body.design)||body.design<1||body.design>6) fail(400,"VALIDATION_ERROR");
      await rows(c,"UPDATE card_profile SET design=? WHERE customer_id=?",[body.design,id]);
    }else if(action==="request"){
      if(card || profile.request_type) fail(409,"CARD_CHANGED","Đã có thẻ hoặc yêu cầu đang chờ.");
      await rows(c,"UPDATE card_profile SET request_type='ISSUE',requested_at=? WHERE customer_id=?",[now,id]);
    }else{
      const next={
        activate:{PENDING_ACTIVATION:"ACTIVE"},unlock:{LOCKED:"ACTIVE"},
        lock:{ACTIVE:"LOCKED"},lost:{ACTIVE:"LOST",LOCKED:"LOST",PENDING_ACTIVATION:"LOST",DISABLED:"LOST"}
      }[action]?.[status];
      if(!card || !next || body.cardMask!==cardView(card).cardMask || body.updatedAt!==cardView(card).updatedAt)
        fail(409,"CARD_CHANGED","Trạng thái thẻ đã thay đổi. Hãy làm mới trang.");
      if(action==="lost"){
        await rows(c,"INSERT INTO lost_card(card_hash,reported_at,customer_id) VALUES(?,?,?)",[card.card_hash,now,id]);
        await rows(c,"UPDATE card_profile SET request_type='LOST',requested_at=? WHERE customer_id=?",[now,id]);
      }
      await rows(c,"UPDATE iot_card SET status=?,updated_at=?,disabled_reason=? WHERE customer_id=?",
        [next,now,next==="LOST"?"Khách báo mất":next==="LOCKED"?"Khách tạm khóa":null,id]);
    }
    await ops.audit(c,id,"RFID_"+action.toUpperCase(),id,{previousStatus:status},randomUUID());
    return {ok:true};
  });
}

export function installRfidAdmin(app, ops) {
  const h = createRfidHandlers(ops);
  app.get("/api/v1/my-card",async(req,res)=>res.json(await customerCard(ops,req.actor)));
  for(const action of ["request","design","activate","unlock","lock","lost"])
    app.post("/api/v1/my-card/"+action,async(req,res)=>res.json(await customerCard(ops,req.actor,action,req.body)));
  app.get("/api/v1/admin/rfid/requests",async(req,res)=>{
    requireAdmin(req.actor);
    const items=await rows(ops.pool,"SELECT customer_id AS customerId,request_type AS requestType,requested_at AS requestedAt,design FROM card_profile WHERE request_type IS NOT NULL ORDER BY requested_at");
    const lost = await rows(ops.pool,"SELECT loss_id AS lossId, customer_id AS customerId, CONCAT('••••',RIGHT(card_hash,6)) AS cardMask, reported_at AS reportedAt FROM lost_card ORDER BY reported_at DESC");
    res.json({items,lost});
  });
  app.post("/api/v1/admin/rfid/reset-lost", async (req,res)=>{
    res.json(await h.resetLostCard(req.actor,req.body,req.correlationId));
  });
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
