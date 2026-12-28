import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { installIoT } from "../src/iot.js";

test("fire telemetry locks port, alerts recipients once and rejects wrong token", async t=>{
 let open=false,jobs=0,locked=false;
 const alarms=[];
 const notices=[];
 const c={
  query:async()=>{},beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){},
  execute:async(sql,args)=>{
   if(sql.startsWith("INSERT INTO device_incident"))alarms.push(args.slice(1));
   if(sql.startsWith("SELECT * FROM port"))return [[{port_id:"p",station_id:"st"}]];
   if(sql.startsWith("SELECT * FROM iot_telemetry"))return [[{fire_open:open}]];
   if(sql.startsWith("SELECT s.*"))return [[{session_id:"s",customer_id:"customer"}]];
   if(sql.startsWith("SELECT account_id"))return [[{account_id:"manager"}]];
   if(sql.includes("SET fire_open=TRUE"))open=true;
   if(sql.startsWith("UPDATE port"))locked=true;
   if(sql.startsWith("INSERT INTO maintenance_job"))jobs++;
   return [[]];
  },
 };
 const app=express();app.use(express.json());
 installIoT(app,{pool:{getConnection:async()=>c},now:()=>Date.now(),smart:{notify:async(_c,n)=>notices.push(n)}},{
  IOT_DEVICES_JSON:JSON.stringify({dev:{token:"secret",portId:"p",adminAccountIds:["admin"]}}),
 });
 app.use((err,req,res,next)=>res.status(err.status||401).json({error:err.message}));
 const server=app.listen(0,"127.0.0.1");await new Promise(r=>server.once("listening",r));t.after(()=>server.close());
 const send=(token,body)=>fetch("http://127.0.0.1:"+server.address().port+"/devices/dev/exchange",{
 method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(body)});
 assert.notEqual((await send("wrong",{type:"FIRE_DETECTED"})).status,200);
 for(let i=0;i<2;i++)assert.equal((await send("secret",{type:"TELEMETRY",firePending:true})).status,200);
 assert.equal(jobs,1);assert.equal(locked,true);
 assert.deepEqual(notices.map(n=>n.accountId).sort(),["admin","customer","manager"]);
 open=false;notices.length=0;
 for(let i=0;i<2;i++)assert.equal((await send("secret",{type:"TELEMETRY",shortPending:true})).status,200);
 assert.equal(jobs,2);assert.equal(notices.length,3);assert(notices.every(n=>n.kind==="SHORT_CIRCUIT_SIMULATED"));
 assert.deepEqual(alarms,[["FIRE","p"],["SHORT_CIRCUIT","p"]]);
});

test("fire/short on a port belonging to a pillar disables the entire pillar", async t=>{
 let open=false,pillarLocked=false,jobTargetType=null;
 const notices=[],stops=[];
 const c={
  query:async()=>{},beginTransaction:async()=>{},commit:async()=>{},rollback:async()=>{},release(){},
  execute:async(sql)=>{
   if(sql.startsWith("SELECT * FROM port"))return [[{port_id:"p1",station_id:"st",pillar_id:"pil-1",label:"Cổng 1"}]];
   if(sql.startsWith("SELECT * FROM iot_telemetry"))return [[{fire_open:open}]];
   if(sql.startsWith("SELECT s.*"))return [[{session_id:"s1",customer_id:"cust-1",started_at:new Date(),source_id:"charger-a"},{session_id:"s2",customer_id:"cust-2",started_at:new Date(),source_id:"charger-b"}]];
   if(sql.startsWith("SELECT account_id"))return [[{account_id:"manager"}]];
   if(sql.includes("SET fire_open=TRUE"))open=true;
   if(sql.startsWith("UPDATE pillar SET service_status='OUT_OF_SERVICE'"))pillarLocked=true;
   if(sql.startsWith("INSERT INTO maintenance_job"))jobTargetType=sql.includes("'PILLAR'")?"PILLAR":"PORT";
   return [[]];
  },
 };
 const app=express();app.use(express.json());
 installIoT(app,{queueCommand:async(_c,s,kind,reason)=>stops.push([s.source_id,kind,reason]),pool:{getConnection:async()=>c},now:()=>Date.now(),smart:{notify:async(_c,n)=>notices.push(n)}},{
  IOT_DEVICES_JSON:JSON.stringify({dev:{token:"secret",portId:"p1",adminAccountIds:["admin"]}}),
 });
 app.use((err,req,res,next)=>res.status(err.status||401).json({error:err.message}));
 const server=app.listen(0,"127.0.0.1");await new Promise(r=>server.once("listening",r));t.after(()=>server.close());
 const res=await fetch("http://127.0.0.1:"+server.address().port+"/devices/dev/exchange",{
  method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer secret"},body:JSON.stringify({type:"SHORT_CIRCUIT_SIMULATED"})
 });
 assert.equal(res.status,200);
 assert.equal(pillarLocked,true);
 assert.deepEqual(stops,[["charger-a","STOP","DEVICE_FAULT"],["charger-b","STOP","DEVICE_FAULT"]]);
 assert.equal(jobTargetType,"PILLAR");
 assert.deepEqual(notices.map(n=>n.accountId).sort(),["admin","cust-1","cust-2","manager"]);
});

test("exchangeDemo reports pillarMaintenance and LCD message for manual and post-fault maintenance", async()=>{
 const { exchangeDemo } = await import("../src/demo.js");
 const makeConn = ({ stationStatus="AVAILABLE", pillarStatus="AVAILABLE", openJob=null, jobById=null }) => ({
  execute: async(sql)=>{
   if(sql.startsWith("UPDATE port SET last_signal_at"))return [{}];
   if(sql.includes("FROM charging_session s JOIN port_hold"))return [[]];
   if(sql.startsWith("SELECT service_status FROM station"))return [[{service_status:stationStatus}]];
   if(sql.startsWith("SELECT service_status FROM pillar"))return [[{service_status:pillarStatus}]];
   if(sql.startsWith("SELECT job_id,mode,state FROM maintenance_job"))return [openJob?[openJob]:[]];
   if(sql.startsWith("SELECT state FROM maintenance_job WHERE job_id="))return [jobById?[jobById]:[]];
   if(sql.includes("FROM iot_notice"))return [[]];
   return [[]];
  },
 });
 const ops={now:()=>Date.parse("2026-12-26T16:00:00Z")};
 const basePort={device_id:"dev",port_id:"p1",station_id:"st",pillar_id:"pil-1",service_status:"AVAILABLE"};

 // Case (a): active pillar placed into maintenance by manager
 const manual=await exchangeDemo(
  makeConn({pillarStatus:"MAINTENANCE",openJob:{job_id:"j1",mode:"MAINTENANCE",state:"ACTIVE"}}),
  ops,{},basePort,{type:"POLL"},{fire_open:false,maintenance_id:null},false,"secret"
 );
 assert.equal(manual.pillarDisabled,true);
 assert.equal(manual.pillarMaintenance,true);
 assert.equal(manual.lcdLine1,"Tru dang bao tri");
 assert.equal(manual.lcdLine2,"Vui long doi tru");

 // Case (b): post-incident fire_open with alarm cleared and maintenance_job still ACTIVE
 const postFault=await exchangeDemo(
  makeConn({pillarStatus:"OUT_OF_SERVICE",openJob:{job_id:"j2",mode:"MAINTENANCE",state:"ACTIVE"},jobById:{state:"ACTIVE"}}),
  ops,{},basePort,{type:"POLL"},{fire_open:true,maintenance_id:"j2"},false,"secret"
 );
 assert.equal(postFault.pillarDisabled,true);
 assert.equal(postFault.pillarMaintenance,true);
 assert.equal(postFault.lcdLine1,"Tru dang bao tri");
 assert.equal(postFault.lcdLine2,"Vui long doi tru");
});
