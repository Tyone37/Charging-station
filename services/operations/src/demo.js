import { randomUUID, createHmac } from "node:crypto";
import { one, rows } from "./db.js";
import { fail, sqlTime } from "./domain.js";

export async function exchangeDemo(c,ops,events,port,b,record,alarm,token){
 const id=port.device_id,pid=port.port_id,now=ops.now();
 await rows(c,"UPDATE port SET last_signal_at=? WHERE port_id=?",[sqlTime(now),pid]);
 const reply={epoch:Math.floor(now/1000),command:null};
 const activeSession=()=>one(c,"SELECT s.* FROM charging_session s JOIN port_hold h ON h.session_id=s.session_id WHERE h.port_id=? FOR UPDATE",[pid]);
 let s=await activeSession();
 const fault=record.fire_open||alarm;
 const station=await one(c,"SELECT service_status FROM station WHERE station_id=?",[port.station_id]);
 const pillar=port.pillar_id?await one(c,"SELECT service_status FROM pillar WHERE pillar_id=?",[port.pillar_id]):null;
 const stationStatus=station?.service_status||"AVAILABLE";
 const pillarStatus=pillar?.service_status||"AVAILABLE";
 const openJob=await one(c,
   "SELECT job_id,mode,state FROM maintenance_job WHERE station_id=? AND state IN ('DRAINING','ACTIVE','OUT_OF_SERVICE') AND ((target_type='STATION' AND target_id=?) OR (target_type='PILLAR' AND target_id=?) OR (target_type='PORT' AND target_id=?)) ORDER BY created_at DESC LIMIT 1",
   [port.station_id,port.station_id,port.pillar_id||"",pid]);
 const isMaintenance=!alarm && (
   stationStatus==="MAINTENANCE" ||
   pillarStatus==="MAINTENANCE" ||
   port.service_status==="MAINTENANCE" ||
   (openJob?.mode==="MAINTENANCE" && ["DRAINING","ACTIVE"].includes(openJob.state))
 );
 const pillarDisabled=!alarm && (
   isMaintenance ||
   stationStatus!=="AVAILABLE" ||
   pillarStatus!=="AVAILABLE" ||
   port.service_status!=="AVAILABLE" ||
   Boolean(openJob)
 );
 if(pillarDisabled){
   reply.pillarDisabled=true;
   reply.pillarMaintenance=Boolean(isMaintenance);
   reply.lcdLine1=isMaintenance?"Tru dang bao tri":"Tru da vo hieu";
   reply.lcdLine2=isMaintenance?"Vui long doi tru":"Lien he quan ly";
 }
 try{
   const lcdNotice=await one(c,"SELECT notice_id,line1,line2,tone FROM iot_notice WHERE device_id=? AND expires_at>?",[id,sqlTime(now)]);
   if(lcdNotice){
     reply.lcdNoticeId=lcdNotice.notice_id;
     reply.lcdLine1=lcdNotice.line1;
     reply.lcdLine2=lcdNotice.line2;
     reply.lcdTone=lcdNotice.tone;
   }
 }catch{}
 const hash=v=>createHmac("sha256",token).update(v).digest("hex");
 if(!alarm&&!s){
   const pair=await one(c,"SELECT * FROM iot_pair WHERE port_id=? AND state='WAITING' AND expires_at>? FOR UPDATE",[pid,sqlTime(now)]);
   if(pair){
     if(b.type==="RFID_SCAN"&&/^[a-f0-9]{8,20}$/i.test(b.value)){
       const receipt=await rows(c,"INSERT IGNORE INTO iot_scan VALUES(?)",[hash(b.bootId+":"+b.sequence)]);
       if(receipt.affectedRows){
         const key=hash(b.value);
         const existingByHash=await one(c,"SELECT * FROM iot_card WHERE card_hash=?",[key]);
         const lost=await one(c,"SELECT card_hash FROM lost_card WHERE card_hash=? FOR UPDATE",[key]);
         if(lost||existingByHash){
           await rows(c,"UPDATE iot_pair SET state='CONFLICT',message=?,updated_at=? WHERE port_id=?",[lost?"Thẻ đã báo mất. Vui lòng dùng thẻ mới.":"Thẻ này đã được cấp. Vui lòng quét thẻ khác.",sqlTime(now),pid]);
           return {...reply,scanResult:"PAIR_CONFLICT",lcdNoticeId:randomUUID(),lcdLine1:"The da duoc dung",lcdLine2:"Chon the khac",lcdTone:"ALERT"};
         }
         const tariff=await ops.currentTariff(c,port.station_id,now);
         await rows(c,"DELETE FROM iot_card WHERE customer_id=?",[pair.customer_id]);
         await rows(c,"INSERT INTO iot_card(card_hash,customer_id,tariff_version,status,updated_at,disabled_reason) VALUES(?,?,?,'PENDING_ACTIVATION',?,NULL)",[key,pair.customer_id,tariff.tariffVersion,sqlTime(now)]);
         await rows(c,"UPDATE card_profile SET request_type=NULL,requested_at=NULL WHERE customer_id=?",[pair.customer_id]);
         await rows(c,"UPDATE iot_pair SET state='PAIRED',message=?,updated_at=? WHERE port_id=?",["Đã ghép thẻ RFID thành công.",sqlTime(now),pid]);
         await ops.audit(c,"admin","RFID_CARD_PAIRED",pair.customer_id,{portId:pid,mode:pair.mode},randomUUID());
         await ops.smart.notify(c,{accountId:pair.customer_id,kind:"RFID",title:pair.mode==="REPLACE"?"Thẻ RFID đã được thay đổi":"Đã cấp thẻ RFID mới",message:"Mở Thẻ của tôi và nhập mật khẩu tài khoản để kích hoạt trước khi quét tại trụ."});
         return {...reply,scanResult:"PAIRED",lcdNoticeId:randomUUID(),lcdLine1:"Ghep the OK!",lcdLine2:"Da gan cho khach",lcdTone:"INFO"};
       }
     }
     const remMs=Math.max(0,+new Date(pair.expires_at)-now);
     reply.cardWaitMs=remMs;
     if(pillarDisabled||fault){
       reply.pillarDisabled=true;
       reply.pillarMaintenance=false;
       reply.lcdLine1=pair.mode==="REPLACE"?"Doi the RFID":"Cap the RFID";
       reply.lcdLine2="Con "+Math.max(1,Math.ceil(remMs/1000))+" giay";
     }
     return reply;
   }
 }
 const waiting=s?.pending_reason==="AWAITING_RFID";
 if(waiting && (fault || now>=ops.rfidDeadline(s))){
   await ops.failCardWait(c,s,fault?"RFID_BLOCKED":"RFID_TIMEOUT");
   if(b.type==="RFID_SCAN")reply.scanResult="DENIED";
   return reply;
 }
 if(fault && !alarm && !s){
   const job=await one(c,"SELECT state FROM maintenance_job WHERE job_id=?",[record.maintenance_id]);
   if(job?.state==="RESTORED"){
     delete reply.pillarDisabled;
     delete reply.pillarMaintenance;
     delete reply.lcdLine1;
     delete reply.lcdLine2;
     if(b.type==="TELEMETRY"&&b.state==="IDLE"&&!b.outputEnabled&&!b.shortInput&&!b.flameDetected){
       await rows(c,"UPDATE iot_telemetry SET fire_open=FALSE WHERE device_id=?",[id]);
     }else reply.command={id:randomUUID(),type:"RESET_FAULT"};
   }else{
     reply.pillarDisabled=true;
     reply.pillarMaintenance=true;
     if(!reply.lcdNoticeId){
       reply.lcdLine1="Tru dang bao tri";
       reply.lcdLine2="Vui long doi tru";
     }
   }
   return reply;
 }
 if(b.type==="EARLY_START_CONFIRM"&&!fault&&!s&&typeof b.value==="string"&&b.value.length){
   reply.scanResult="DENIED";
   const receipt=await rows(c,"INSERT IGNORE INTO iot_scan VALUES(?)",[hash(b.bootId+":"+b.sequence)]);
   if(receipt.affectedRows){
     const booking=await one(c,"SELECT booking_id,customer_id FROM booking WHERE booking_id=? AND port_id=? AND status='CONFIRMED'",[b.value,pid]);
     if(booking){
       const price=await ops.currentTariff(c,port.station_id,now);
       await c.query("SAVEPOINT early_confirm");
       try{
         await ops.startInTransaction(c,{id:booking.customer_id,role:"CUSTOMER"},booking.booking_id,randomUUID(),{acceptedTariffVersion:price.tariffVersion},randomUUID(),true);
         s=await activeSession();
         reply.scanResult="START";
       }catch(error){
         if(error.status!==409)throw error;
         await c.query("ROLLBACK TO SAVEPOINT early_confirm");
         reply.scanResult="DENIED";
       }
     }
   }
 }
 const scan=b.type==="RFID_SCAN"&&/^[a-f0-9]{8,20}$/i.test(b.value);
 if(scan&&!fault&&(!pillarDisabled||s?.started_at)){
   reply.scanResult="DENIED";
   const receipt=await rows(c,"INSERT IGNORE INTO iot_scan VALUES(?)",[hash(b.bootId+":"+b.sequence)]);
   if(receipt.affectedRows){
     const key=hash(b.value);
     const card=await one(c,"SELECT * FROM iot_card WHERE card_hash=? FOR UPDATE",[key]);
     if(card&&card.status&&card.status!=="ACTIVE"){
       return {
         ...reply,
         ...(waiting?{cardWaitMs:Math.max(0,ops.rfidDeadline(s)-ops.now())}:{}),
         scanResult:"DENIED",
         lcdNoticeId:randomUUID(),
         lcdLine1:"The bi vo hieu",
         lcdLine2:"Lien he quan tri",
         lcdTone:"ALERT",
       };
     }
     if(waiting){
       if(card?.customer_id!==s.customer_id)return {...reply,cardWaitMs:Math.max(0,ops.rfidDeadline(s)-ops.now())};
       const {station,booking}=await ops.lockBooking(c,s.booking_id);
       const availability=await ops.availability(c,port,station);
       const at=ops.now();
       if(at>=ops.rfidDeadline(s) || booking.status!=="CONFIRMED" ||
          availability.serviceStatus!=="AVAILABLE" || availability.disconnected ||
          !availability.openNow){
         await ops.failCardWait(c,s,at>=ops.rfidDeadline(s)?"RFID_TIMEOUT":"RFID_BLOCKED");
         return reply;
       }
       await rows(c,"UPDATE charging_session SET version=version+1,pending_reason='AWAITING_START',accepted_at=? WHERE session_id=?",[sqlTime(at),s.session_id]);
       s.accepted_at=new Date(at);
       s.pending_reason="AWAITING_START";
       const commandId=await ops.queueCommand(c,s,"START");
       await ops.audit(c,s.customer_id,"START_ACCEPTED",s.session_id,{commandId,via:"RFID"},randomUUID());
       reply.scanResult="START";
     }else if(card&&s?.customer_id===card.customer_id&&s.started_at){
       reply.scanResult="STOP";
       await ops.queueCommand(c,s,"STOP","CUSTOMER_REQUEST");
     }else if(card){
       const booking=await one(c,"SELECT * FROM booking WHERE customer_id=? AND port_id=? AND status='CONFIRMED' AND end_at>? ORDER BY start_at LIMIT 1",[card.customer_id,pid,sqlTime(now)]);
       reply.scanResult="NO_BOOKING";
       if(booking && await one(c,"SELECT 1 FROM charging_session WHERE booking_id=? AND pending_reason IN ('RFID_TIMEOUT','RFID_BLOCKED') LIMIT 1",[booking.booking_id])){
         reply.scanResult="RETRY_WEB";
       }else if(booking){
         const start=+new Date(booking.start_at);
         const wait=()=>{
           reply.scanResult="WAIT";
           reply.startTime=new Date(start+7*3600000).toISOString().slice(11,16);
           reply.minutes=Math.ceil((start-now)/60000);
         };
         if(start>now){
           if(s){wait();}
           else{
             const station=await one(c,"SELECT * FROM station WHERE station_id=?",[port.station_id]);
             const check=station?await ops.checkEarlyStart(c,booking,port,station,now):{eligible:false};
             if(check.eligible){
               reply.scanResult="EARLY_CONFIRM";
               reply.earlyBookingId=booking.booking_id;
               reply.startTime=new Date(start+7*3600000).toISOString().slice(11,16);
               reply.minutes=Math.max(1,Math.ceil((start-now)/60000));
               reply.earlyDurationMin=check.durationMin;
               reply.earlyEndTime=new Date(Date.parse(check.newEndAt)+7*3600000).toISOString().slice(11,16);
             }else wait();
           }
         }else if(s)reply.scanResult="DENIED";
         else {
           const price=await ops.currentTariff(c,port.station_id,now);
           await c.query("SAVEPOINT card_start");
           try{
             await ops.startInTransaction(c,{id:card.customer_id,role:"CUSTOMER"},booking.booking_id,randomUUID(),{acceptedTariffVersion:price.tariffVersion},randomUUID(),true);
             s=await activeSession();
             reply.scanResult="START";
           }catch(error){
             if(error.status!==409)throw error;
             await c.query("ROLLBACK TO SAVEPOINT card_start");
             reply.scanResult="DENIED";
           }
         }
       }else await ops.smart.notify(c,{accountId:card.customer_id,kind:"RFID",title:"Chưa có lịch đang hiệu lực",message:"Chọn Sạc ngay trên app hoặc quay lại đúng giờ đặt."});
     }
   }
 }
 if(!s)return reply;
 if(s.pending_reason==="AWAITING_RFID"){
   reply.cardWaitMs=Math.max(0,ops.rfidDeadline(s)-ops.now());
   return reply;
 }
 const pending=()=>one(c,"SELECT * FROM device_command WHERE session_id=? AND status='PENDING' ORDER BY kind DESC LIMIT 1 FOR UPDATE",[s.session_id]);
 let cmd=await pending();
 const emit=async(eventType,extra)=>{
   const result=await events.apply(c,"esp-demo",{eventId:randomUUID(),deviceId:id,portId:pid,sessionId:s.session_id,occurredAt:new Date(Math.min(now,+new Date(s.end_at))).toISOString(),eventType,...extra});
   if(result.status!==200)fail(409,result.body.code);
 };
 // Only newly provisioned 7 kW simulations enter the standard invoice pipeline.
 const simulated=Number(s.rated_power_w_snapshot)===7000;
 const durationValid=b.sessionId===s.session_id && Number.isSafeInteger(b.elapsedMs) && b.elapsedMs>=0 && b.elapsedMs<=7805000;
 const limit=+new Date(s.end_at)-+new Date(s.accepted_at);
 if(s.status==="CHARGING" && !fault && !cmd){
   reply.activeSession=s.session_id;
   reply.activeStopAt=Math.floor(+new Date(s.end_at)/1000);
   reply.activeLimitMs=limit;
 }
 const estimate=()=>String(Math.round(Math.min(b.elapsedMs,limit)*7000/3600000));
 if(simulated && s.started_at && !s.stopped_at && durationValid && b.type==="TELEMETRY" && b.outputEnabled===true && !fault && !cmd){
   await emit("METER",{sequence:b.sequence,energyWh:estimate(),powerW:"7000",final:false});
 }
 if(cmd&&b.type==="COMMAND_RESULT"&&[cmd.command_id+":APPLIED",cmd.command_id+":REJECTED"].includes(b.value)){
   const ok=b.value.endsWith(":APPLIED");
   const start=cmd.kind==="START";
   if(!start&&ok)await emit("HANDOVER",{connectorOccupied:false});
   await emit(cmd.kind+"_RESULT",{commandId:cmd.command_id,outcome:ok?"SUCCEEDED":"FAILED",didEnergize:start?ok:true,connectorOccupied:start&&ok,
     ...(!start&&ok&&simulated&&durationValid?{final:true,energyWh:estimate()}: {})});
   if(start && !ok && !fault){
     // Capture the signal now, before telemetry from another vehicle replaces it.
     const sample=typeof record.payload==="string"?JSON.parse(record.payload):record.payload;
     const age=now-new Date(record.received_at).getTime();
     if(age>=0 && age<15000 && sample?.type==="TELEMETRY" && sample.state==="IDLE" &&
        sample.full===true && !sample.shortInput && !sample.flameDetected && !sample.outputEnabled){
       await rows(c,"UPDATE charging_session SET stop_reason='VEHICLE_FULL' WHERE session_id=? AND status='START_FAILED' AND stop_reason IS NULL",[s.session_id]);
     }
   }

   return reply;
 }
 if(s.started_at&&(fault||(s.session_id===b.sessionId&&["CHARGE_COMPLETED","STOP_REQUEST","STOPPED"].includes(b.type))||(b.type==="TELEMETRY"&&b.outputEnabled===false))){
   await ops.queueCommand(c,s,"STOP",fault?"DEVICE_FAULT":b.type==="CHARGE_COMPLETED"?"VEHICLE_FULL":"CUSTOMER_REQUEST");
   cmd=await pending();
 }
 if(cmd){
   const end=Math.floor(+new Date(s.end_at)/1000);
   reply.command={type:cmd.kind,id:cmd.command_id,sessionId:s.session_id,expiresAtEpoch:fault?0:Math.min(end,Math.floor(+new Date(cmd.created_at)/1000)+30),stopAtEpoch:end};
   if(cmd.kind==="START" && simulated){
     reply.command.powerW=7000;
     reply.command.priceVndPerKwh=Number(s.price_vnd_per_kwh);
     reply.command.limitMs=limit;
   }
 }
 return reply;
}
