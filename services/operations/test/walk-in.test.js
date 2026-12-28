
import test from "node:test";
import assert from "node:assert/strict";
import {Operations} from "../src/operations.js";
const now=Date.parse("2026-12-25T12:07:00Z");
function fixture(next=null, windows=Array.from({length:7},(_,day_of_week)=>({day_of_week,start_minute:0,end_minute:1440}))) {
  const ops=new Operations({}, {now:()=>now});
  ops.availability=async()=>({readyToStart:true,bookableIntervals:[{}]});
  const c={execute:async sql=>[sql.includes("booking_slot")?(next?[{slot_start:new Date(next)}]:[]):windows]};
  return {ops,c,p:{port_id:"p",station_id:"s"},station:{station_id:"s"}};
}
test("walk-in begins at current minute and ends five minutes before next reservation",async()=>{
  const {ops,c,p,station}=fixture("2026-12-25T13:00:00Z");
  const result=await ops.walkInWindow(c,p,station);
  assert.equal(result.startAt,new Date(now).toISOString());
  assert.equal(result.endAt,"2026-12-25T12:55:00.000Z");
  assert.deepEqual(result.slots,["2026-12-25T12:00:00.000Z","2026-12-25T12:30:00.000Z"]);
});
test("walk-in caps at two hours and rejects current reservations, short gaps, closed hours and shortened consent",async()=>{
  let f=fixture();assert.equal(Date.parse((await f.ops.walkInWindow(f.c,f.p,f.station)).endAt)-now,7200000);
  for(const next of ["2026-12-25T12:00:00Z","2026-12-25T12:20:00Z"]) {
    f=fixture(next);await assert.rejects(f.ops.walkInWindow(f.c,f.p,f.station),{code:"WALK_IN_UNAVAILABLE"});
  }
  f=fixture(null,[]);await assert.rejects(f.ops.walkInWindow(f.c,f.p,f.station),{code:"WALK_IN_UNAVAILABLE"});
  f=fixture("2026-12-25T13:00:00Z");
  await assert.rejects(f.ops.walkInWindow(f.c,f.p,f.station,"2026-12-25T13:30:00Z"),{code:"WALK_IN_CHANGED"});
});
test("walk-in respects chosen durationMinutes, locks only required slots and validates bounds",async()=>{
  const {ops,c,p,station}=fixture();
  const short=await ops.walkInWindow(c,p,station,"2026-12-25T12:22:00.000Z",15);
  assert.equal(short.endAt,"2026-12-25T12:22:00.000Z");
  assert.equal(short.maxMinutes,120);
  assert.deepEqual(short.slots,["2026-12-25T12:00:00.000Z"]);
  const medium=await ops.walkInWindow(c,p,station,"2026-12-25T12:37:00.000Z",30);
  assert.equal(medium.endAt,"2026-12-25T12:37:00.000Z");
  assert.deepEqual(medium.slots,["2026-12-25T12:00:00.000Z","2026-12-25T12:30:00.000Z"]);
  await assert.rejects(ops.walkInWindow(c,p,station,"2026-12-25T12:12:00.000Z",5),{code:"VALIDATION_ERROR"});
  await assert.rejects(ops.walkInWindow(c,p,station,"2026-12-25T14:30:00.000Z",130),{code:"VALIDATION_ERROR"});
  const tight=fixture("2026-12-25T13:00:00Z");
  await assert.rejects(tight.ops.walkInWindow(tight.c,tight.p,tight.station,"2026-12-25T12:55:00.000Z",60),{code:"WALK_IN_CHANGED"});
});
test("availability reports busyUntil and activeSessionStatus when port is held",async()=>{
  const ops=new Operations({},{now:()=>now});
  const endAt=new Date("2026-12-25T12:45:00Z");
  const c={execute:async sql=>{
    if(sql.includes("FROM pillar"))return [[]];
    if(sql.includes("FROM opening_window"))return [[{day_of_week:5,start_minute:0,end_minute:1440}]];
    if(sql.includes("FROM maintenance_block"))return [[]];
    if(sql.includes("FROM port_hold"))return [[{session_id:"s1",end_at:endAt,status:"CHARGING"}]];
    return [[]];
  }};
  const a=await ops.availability(c,{port_id:"p1",pillar_id:null,station_id:"st1",service_status:"AVAILABLE",source_id:"chargers-a",last_signal_at:new Date(now)},{station_id:"st1",service_status:"AVAILABLE"});
  assert.equal(a.readyToStart,false);
  assert.equal(a.busyUntil,"2026-12-25T12:45:00.000Z");
  assert.equal(a.activeSessionStatus,"CHARGING");
});
test("stop cancels AWAITING_RFID session, releases port_hold and cancels NOW booking slots",async()=>{
  const queries=[];
  const sessionRow={session_id:"s-rfid",booking_id:"b-rfid",customer_id:"c1",station_id:"st1",port_id:"esp-demo-01",source_id:"esp-demo",device_id:"esp32s3-001",status:"START_PENDING",pending_reason:"AWAITING_RFID",started_at:null,accepted_at:new Date(now),end_at:new Date(now+1800000),tariff_version:"t1",price_vnd_per_kwh:"7100",last_energy_wh:"0",rated_power_w_snapshot:"7000",version:1};
  let cancelled=false;
  const c={
    query:async()=>[[]],beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
    execute:async(sql,params)=>{
      queries.push({sql,params});
      if(sql.includes("UPDATE charging_session"))cancelled=true;
      if(sql.includes("UPDATE booking SET"))return [{affectedRows:1}];
      if(sql.includes("SELECT * FROM charging_session"))return [[cancelled?{...sessionRow,status:"START_FAILED",pending_reason:"RFID_CANCELLED"}:sessionRow]];
      return [[]];
    },
  };
  const ops=new Operations({getConnection:async()=>c},{now:()=>now});
  ops.lockSession=async()=>({session:sessionRow});
  ops.receipt=async(_c,_a,_op,_res,_k,_b,run)=>run();
  ops.audit=async()=>{};
  const res=await ops.stop({id:"c1",role:"CUSTOMER"},"s-rfid","k1",{},"corr-1");
  assert.equal(res.status,200);
  assert.equal(res.body.status,"START_FAILED");
  assert.equal(res.body.pendingReason,"RFID_CANCELLED");
  assert.ok(queries.some(q=>q.sql.includes("DELETE FROM port_hold")));
  assert.ok(queries.some(q=>q.sql.includes("DELETE FROM booking_slot")));
});
test("customer report, manager acknowledgement, and quick disable-pillar respond push LCD notices",async()=>{
  const {SmartFeatures}=await import("../src/smart.js");
  const executed=[];
  const notifications=[];
  const c={
    query:async()=>[[]],beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release:()=>{},
    execute:async(sql,params)=>{
      executed.push({sql,params});
      if(sql.includes("FROM charging_session WHERE session_id=? AND customer_id=?"))
        return [[{session_id:"sess-1",booking_id:"bk-1",station_id:"st-1",port_id:"esp-demo-01",customer_id:"cust-1",status:"CHARGING",started_at:new Date(now),stopped_at:null}]];
      if(sql.includes("FROM port WHERE port_id=?"))
        return [[{port_id:"esp-demo-01",pillar_id:"pil-1",label:"Cổng Demo",source_id:"esp-demo",device_id:"esp32s3-001"}]];
      if(sql.includes("FROM port WHERE pillar_id=? AND source_id='esp-demo'"))
        return [[{device_id:"esp32s3-001"}]];
      if(sql.includes("FROM port WHERE pillar_id=? FOR UPDATE"))
        return [[{port_id:"esp-demo-01",pillar_id:"pil-1"},{port_id:"port-a-1",pillar_id:"pil-1"}]];
      if(sql.includes("FROM pillar WHERE pillar_id=?"))
        return [[{pillar_id:"pil-1",label:"Trụ sạc 01",service_status:"AVAILABLE"}]];
      if(sql.includes("FROM station WHERE station_id=?"))
        return [[{station_id:"st-1",name:"Trạm VF988"}]];
      if(sql.includes("FROM station_grant"))
        return [[{account_id:"mgr-1"}]];
      if(sql.includes("FROM customer_incident_report WHERE report_id=?"))
        return [[{report_id:"rep-1",session_id:"sess-1",booking_id:"bk-1",station_id:"st-1",pillar_id:"pil-1",port_id:"esp-demo-01",customer_id:"cust-1",category:"OVERHEAT_SPARK",description:"Nóng bất thường",status:"OPEN",acknowledged_at:null,resolved_at:null}]];
      if(sql.includes("JOIN port_hold h ON h.session_id=s.session_id"))
        return [[{session_id:"sess-1",status:"CHARGING",started_at:new Date(now),stopped_at:null,pending_reason:null}]];
      return [[]];
    },
  };
  let queuedStop=0;
  const ops={
    pool:{getConnection:async()=>c},
    now:()=>now,
    customer:()=>{},
    granted:async()=>{},
    audit:async()=>{},
    queueCommand:async()=>{queuedStop++;return "cmd-stop";},
  };
  const smart=new SmartFeatures(ops);
  smart.notify=async(_c,n)=>{notifications.push(n);return "n1";};
  assert.equal(smart.toLcdAscii("Trụ sạc đã vô hiệu hóa!",16),"Tru sac da vo hi");

  const rep=await smart.reportSessionIncident({id:"cust-1",role:"CUSTOMER"},"sess-1",{category:"OVERHEAT_SPARK",description:"Có mùi khét ở đầu sạc"});
  assert.equal(rep.status,201);
  assert.ok(notifications.some(n=>n.accountId==="mgr-1"&&n.kind==="CUSTOMER_REPORT"));
  assert.ok(notifications.some(n=>n.accountId==="cust-1"&&n.kind==="CUSTOMER_REPORT_SENT"));
  assert.ok(executed.some(q=>q.sql.includes("INSERT INTO iot_notice")));

  const ack=await smart.acknowledgeCustomerReport({id:"mgr-1",role:"MANAGER"},"rep-1");
  assert.equal(ack.status,200);
  assert.equal(ack.body.status,"ACKNOWLEDGED");
  assert.ok(notifications.some(n=>n.accountId==="cust-1"&&n.kind==="CUSTOMER_REPORT_ACK"));

  const resp=await smart.respondCustomerReport({id:"mgr-1",role:"MANAGER"},"rep-1",{reply:"Đã vô hiệu hóa trụ để kiểm tra an toàn",action:"DISABLE_PILLAR",resolve:true});
  assert.equal(resp.status,200);
  assert.equal(resp.body.status,"RESOLVED");
  assert.equal(queuedStop,1);
  assert.ok(executed.some(q=>q.sql.includes("UPDATE pillar SET service_status=?")));
  assert.ok(executed.some(q=>q.sql.includes("INSERT INTO maintenance_job")));
  assert.ok(notifications.some(n=>n.accountId==="cust-1"&&n.kind==="CUSTOMER_REPORT_REPLY"));
});
