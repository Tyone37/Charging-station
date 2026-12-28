import test from "node:test";
import assert from "node:assert/strict";
import {identityControl} from "../src/identity-control.js";

const admin={role:"ADMIN",accountId:"admin-test"};
const stop={id:"identity-1",enabled:false};
test("deny unauthorized users and non-Identity container names before any Docker call",async()=>{
  let calls=0;
  const control=identityControl({},()=>{calls++});
  for(const role of ["CUSTOMER","MANAGER"]) {
    assert.equal((await control.change({role,accountId:"other"},stop)).status,403);
  }
  for(const id of ["operations","identity-3","identity-1/stop","../identity-1"]) {
    assert.equal((await control.change(admin,{...stop,id})).status,400);
  }
  assert.equal(calls,0);
});
test("reject overlapping stops and always clear the drain on Docker failure",async()=>{
  let release,resets=0;
  const controller=identityControl({
    setIdentityEnabled:()=>true,resetIdentityRouting:()=>resets++
  },()=>new Promise(resolve=>{release=resolve}));
  const first=controller.change(admin,stop);
  assert.equal((await controller.change(admin,{id:"identity-2",enabled:false})).status,409);
  release({status:409});
  assert.equal((await first).status,409);
  assert.equal(resets,1);
});
test("last registered instance cannot be stopped, but a stopped instance can be started",async()=>{
  const calls=[];
  const controller=identityControl({
    setIdentityEnabled:()=>false,resetIdentityRouting:()=>{},
    identityTraffic:()=>({active:["identity-1"]})
  },async path=>{calls.push(path);return {status:200,instances:[]}});
  assert.equal((await controller.change(admin,stop)).status,409);
  assert.equal((await controller.change(admin,{id:"identity-2",enabled:true})).status,200);
  assert.deepEqual(calls,["/identity-2/start"]);
});
