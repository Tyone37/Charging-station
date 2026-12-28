import {exchangeDemo} from "./demo.js";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { rows, one, transaction } from "./db.js";
import { fail, sqlTime } from "./domain.js";

// Explicit provisioning maps physical device credentials to an existing port.
export function installIoT(app, ops, env, events) {
  const devices = JSON.parse(env.IOT_DEVICES_JSON || "{}");
  app.post("/devices/:id/exchange", async (req,res) => {
    const config = devices[req.params.id];
    const token = req.get("Authorization")?.replace(/^Bearer /,"") || "";
    if (!config?.token || Buffer.byteLength(token)!==Buffer.byteLength(config.token) ||
        !timingSafeEqual(Buffer.from(token),Buffer.from(config.token))) fail(401,"DEVICE_UNAUTHORIZED");
    const b=req.body;
    if (!b || !["POLL","TELEMETRY","FIRE_DETECTED","RFID_SCAN","EARLY_START_CONFIRM","STOP_REQUEST","COMMAND_RESULT","COMMAND_DUPLICATE","STOPPED","CHARGE_COMPLETED","SHORT_CIRCUIT_SIMULATED"].includes(b.type))
      fail(400,"INVALID_TELEMETRY");
    const fire=b.type==="FIRE_DETECTED" || b.firePending===true || b.flameDetected===true;
    const short=b.type==="SHORT_CIRCUIT_SIMULATED" || b.shortPending===true;
    const label=short?"Phát hiện ngắn mạch":"Phát hiện lửa";
    const response=await transaction(ops.pool,async c=>{
      const port=await one(c,"SELECT * FROM port WHERE port_id=? FOR UPDATE",[config.portId]);
      if(!port)fail(409,"DEVICE_NOT_BOUND");
      if(events && (port.source_id!=="esp-demo" || port.device_id!==req.params.id))fail(403,"DEVICE_NOT_BOUND");
      await rows(c,"INSERT IGNORE INTO iot_telemetry(device_id,payload,received_at) VALUES(?,?,?)",[req.params.id,JSON.stringify({...b,value:undefined}),sqlTime(ops.now())]);
      const record=await one(c,"SELECT * FROM iot_telemetry WHERE device_id=? FOR UPDATE",[req.params.id]);
      if(b.type==="TELEMETRY")await rows(c,"UPDATE iot_telemetry SET payload=?,received_at=? WHERE device_id=?",[JSON.stringify({...b,value:undefined}),sqlTime(ops.now()),req.params.id]);
      if((fire||short)&&!record.fire_open){
        const job=randomUUID();
        const lockPillar=Boolean(port.pillar_id);
        if(lockPillar){
          await rows(c,"UPDATE pillar SET service_status='OUT_OF_SERVICE',version=version+1 WHERE pillar_id=?",[port.pillar_id]);
          await rows(c,"INSERT INTO maintenance_job(job_id,station_id,target_type,target_id,mode,state,reason,version,created_at) VALUES(?,?,'PILLAR',?,'MAINTENANCE','ACTIVE',?,1,?)",
            [job,port.station_id,port.pillar_id,label+" tại cổng "+(port.label||port.code||port.port_id)+". Đã vô hiệu hóa cả trụ để kiểm tra an toàn.",sqlTime(ops.now())]);
        }else{
          await rows(c,"UPDATE port SET service_status='OUT_OF_SERVICE' WHERE port_id=?",[port.port_id]);
          await rows(c,"INSERT INTO maintenance_job(job_id,station_id,target_type,target_id,mode,state,reason,version,created_at) VALUES(?,?,'PORT',?,'MAINTENANCE','ACTIVE',?,1,?)",
            [job,port.station_id,port.port_id,label+". Kiểm tra an toàn trước khi phục hồi.",sqlTime(ops.now())]);
        }
        await rows(c,"INSERT INTO device_incident(job_id,kind,port_id) VALUES(?,?,?)",
          [job,short?"SHORT_CIRCUIT":"FIRE",port.port_id]);
        await rows(c,"UPDATE iot_telemetry SET fire_open=TRUE,maintenance_id=? WHERE device_id=?",[job,req.params.id]);
        const sessions=lockPillar
          ? await rows(c,"SELECT s.* FROM charging_session s JOIN port_hold h ON h.session_id=s.session_id JOIN port p2 ON p2.port_id=h.port_id WHERE p2.pillar_id=? ORDER BY s.session_id FOR UPDATE",[port.pillar_id])
          : await rows(c,"SELECT s.* FROM charging_session s JOIN port_hold h ON h.session_id=s.session_id WHERE h.port_id=? FOR UPDATE",[port.port_id]);
        // Trip every charging connector, including the other simulator sources.
        // START in flight is reconciled by deadlines once start evidence arrives.
        for(const s of sessions) {
          if(s.started_at && !s.stopped_at)
            await ops.queueCommand(c,s,"STOP","DEVICE_FAULT");
        }
        const managers=await rows(c,"SELECT account_id FROM station_grant WHERE enabled=TRUE AND station_id=?",[port.station_id]);
        const recipients=new Set([...managers.map(m=>m.account_id),...(config.adminAccountIds||[]),...sessions.map(s=>s.customer_id)]);
        for(const accountId of recipients)await ops.smart.notify(c,{
          accountId,kind:short?"SHORT_CIRCUIT_SIMULATED":"FIRE_ALERT",severity:"ERROR",title:label+(lockPillar?" · Đã khóa cả trụ":" tại cổng sạc"),
          message:"Thiết bị "+req.params.id+" báo "+label.toLowerCase()+(lockPillar?". Toàn bộ trụ đã bị vô hiệu hóa và tạo phiếu bảo trì.":". Cổng đã bị khóa và tạo phiếu bảo trì.")+" Giữ khoảng cách an toàn và liên hệ quản lý.",
          stationId:port.station_id,sessionId:sessions.find(s=>s.customer_id===accountId)?.session_id||null,
        });
      }
      if(events)return {fireAcknowledged:fire,shortAcknowledged:short,...await exchangeDemo(c,ops,events,port,b,record,fire||short,config.token)};
      if(b.type==="CHARGE_COMPLETED"){
        // A device must never report completion against another customer's session.
        const active=await one(c,"SELECT s.* FROM charging_session s JOIN port_hold h ON h.session_id=s.session_id WHERE h.port_id=? AND s.session_id=?",[port.port_id,b.sessionId||""]);
        const receipt=active?await rows(c,"INSERT IGNORE INTO iot_completion_receipt(device_id,session_id) VALUES(?,?)",[req.params.id,active.session_id]):null;
        if(receipt?.affectedRows===1) await ops.smart.notify(c,{accountId:active.customer_id,kind:"CHARGE_COMPLETED_SIMULATED",title:"Thiết bị báo đầy pin",message:"Đầu ra sạc đã tắt. Phiên cần đối soát trước khi chốt hóa đơn.",stationId:port.station_id,sessionId:active.session_id});
      }
      // No START or meter finalization until the device command/proof adapter is integrated.
      return {fireAcknowledged:fire,shortAcknowledged:short,command:null};
    });
    res.json(response);
  });
}
