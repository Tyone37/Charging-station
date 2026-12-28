import test from "node:test";
import assert from "node:assert/strict";
import {createUpstream} from "../src/upstream.js";

function setup() {
  const calls=[];
  let discoveries=0;
  const upstream=createUpstream({registryUrl:"http://registry",fetchImpl:async (url,opts)=>{
    if(url.startsWith("http://registry/")){
      discoveries++;
      return Response.json({instances:[{instanceId:"a",baseUrl:"http://one/"},{baseUrl:"http://one"},{instanceId:"b",baseUrl:"http://two"}]});
    }
    calls.push(url);
    if (opts.body) assert.equal(opts.headers["Content-Type"],"application/json");
    if(url==="http://one/down") return Response.json({}, {status:503});
    return Response.json({method:opts.method});
  }});
  return {calls,upstream,discoveries:()=>discoveries};
}
test("concurrent requests share discovery and rotate per service",async()=>{
  const {calls,upstream,discoveries}=setup();
  await Promise.all(Array.from({length:4},()=>upstream("identity","/ok")));
  assert.equal(discoveries(),1);
  assert.deepEqual(calls,["http://one/ok","http://two/ok","http://one/ok","http://two/ok"]);
  await upstream("billing","/ok");
  assert.equal(calls.at(-1),"http://one/ok");
  const snapshot=upstream.identityTraffic();
  assert.equal(snapshot.samples.length,20);
  assert.deepEqual(snapshot.active,["a","b"]);
  for(const id of snapshot.active) assert.equal(snapshot.samples.reduce((n,s)=>n+(s.values[id]||0),0),2);
});
test("retry failed GET on another instance but never replay POST",async()=>{
  const a=setup(),b=setup();
  assert.equal((await a.upstream("identity","/down")).status,200);
  assert.deepEqual(a.calls,["http://one/down","http://two/down"]);
  assert.equal((await b.upstream("identity","/down",{method:"POST",body:{value:1}})).status,503);
  assert.equal(b.calls.length,1);
  await b.upstream("identity","/ok");
  assert.equal(b.calls.at(-1),"http://two/ok");
});
test("demo routes every request to the enabled instance, protects the last one and resumes rotation",async()=>{
  const {upstream,calls}=setup();
  await upstream("identity","/ok");
  assert.equal(upstream.setIdentityEnabled("unknown",false),false);
  for (const [id,other,host] of [["a","b","two"],["b","a","one"]]) {
    assert.equal(upstream.setIdentityEnabled(id,false),true);
    assert.equal(upstream.setIdentityEnabled(other,false),false);
    await Promise.all(Array.from({length:10},()=>upstream("identity","/ok")));
    assert.deepEqual(calls.slice(-10),Array(10).fill("http://"+host+"/ok"));
    assert.deepEqual(upstream.identityTraffic().active,[other]);
    assert.equal(upstream.setIdentityEnabled(id,true),true);
  }
  await Promise.all(Array.from({length:10},()=>upstream("identity","/ok")));
  assert.equal(calls.slice(-10).filter(url=>url==="http://one/ok").length,5);
});
