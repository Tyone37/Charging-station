import test from "node:test";
import assert from "node:assert/strict";
import {allocate,pillarHistory} from "../src/power.js";
const port=(pillar,id,rating=7200)=>({station_id:"s",pillar_id:pillar,session_id:id,
  source_id:"charger-a",rated_power_w:rating,rated_power_w_snapshot:rating});
test("history isolates a station, distinguishes gaps from zero and simulates without writes",async()=>{
  const payload=allocate([port("a","1"),port("a","2"),{...port("a","3"),station_id:"other"}],{},6000);
  const pool={execute:async sql=>{
    assert.match(sql,/^SELECT/);
    if (sql.includes("FROM port p")) return [[]];
    return sql.includes("FROM power_plan") ? [[{starts_ms:60000,payload},{starts_ms:57000,payload:{allocations:[]}}]]
      : [[{pillar_id:"a",label:"Trụ A"}]];
  }};
  const view=await pillarHistory(pool,"s",61000);
  assert.equal(view.samples.length,20);
  assert.equal(view.samples.at(-3).values,null);
  assert.equal(view.samples.at(-2).values.a,0);
  assert.equal(view.samples.at(-1).values.a,6000);
  assert.deepEqual(view.demo,[[3600],[3000,3000],[2000,2000,2000],[3000,3000],[3600]]);
});
test("ESP estimates follow session boundaries without changing A/B grants",async()=>{
  const payload=allocate([port("a","1"),{...port("a",null,7000),source_id:"esp-demo"}],{},6000);
  const pool={execute:async sql=>{
    if(sql.includes("FROM port p"))return [[{port_id:"esp",rated_power_w:7000,
      rated_power_w_snapshot:7000,started_at:new Date(57000),stopped_at:new Date(60500)}]];
    if(sql.includes("FROM power_plan"))return [[57000,60000].map(starts_ms=>({starts_ms,payload}))];
    return [[{pillar_id:"a",label:"A"}]];
  }};
  const view=await pillarHistory(pool,"s",61000);
  assert.equal(view.limit,13000);
  assert.equal(view.budget,6000);
  assert.equal(view.samples.at(-3).missingAB,true);
  assert.deepEqual(view.samples.slice(-3).map(s=>s.values["esp-demo"]),[0,7000,0]);
  assert.equal(view.samples.at(-2).values.a,3600);
});
test("split by pillar then port and return unused capacity",()=>{
  const a=port("a","1"),b=port("a","2"),c=port("b","3");
  const watts=ports=>allocate(ports,{},6000).allocations.map(p=>p.watts);
  assert.deepEqual(watts([a,b,c]),[1500,1500,3000]);
  assert.deepEqual(watts([a,c]),[3000,3000]);
  assert.deepEqual(watts([c]),[3600]);
  assert.deepEqual(watts([a,b,port("b","3",1000)]),[2500,2500,1000]);
});
test("reserve fixed devices and isolate stations",()=>{
  const esp={...port("a",null,7000),source_id:"esp-demo"};
  const other={...port("b","2"),station_id:"other"};
  const plan=allocate([port("a","1"),esp,other],{s:8500},6000);
  assert.deepEqual(plan.allocations.map(p=>p.watts),[1500,3600]);
  assert.equal(plan.summary[0].reserved,7000);
});
