import test from "node:test";
import assert from "node:assert/strict";
import {createServer} from "node:http";
import {createApp} from "../src/app.js";

test("card activation and unlock verify the signed-in account before contacting Operations",async t=>{
  const forwarded=[];
  let role="CUSTOMER";
  const server=createServer(createApp({internalKey:"test",upstream:async(service,path,options)=>{
    if(path==="/internal/v1/reauth"){
      assert.equal(options.headers["X-Account-Id"],"customer");
      return {status:200,body:{verified:options.body.password==="fixture"}};
    }
    if(service==="identity")return {status:200,body:{role,accountId:"customer",csrfToken:"csrf"}};
    forwarded.push({service,path,body:options.body});
    return {status:200,body:{ok:true}};
  }}));
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const call=(path,password)=>fetch("http://127.0.0.1:"+server.address().port+"/api/v1/"+path,{
    method:password?"POST":"GET",body:password?JSON.stringify({password,cardMask:"mask"}):undefined,
    headers:{origin:"http://localhost:3000",cookie:"ev_session=test","X-CSRF-Token":"csrf",
      "Idempotency-Key":"abc","Content-Type":"application/json"}});
  for(const action of ["activate","unlock"]){
    const path="my-card/"+action;
    const count=forwarded.length;
    assert.equal((await call(path,"wrong")).status,403);
    assert.equal(forwarded.length,count);
    assert.equal((await call(path,"fixture")).status,200);
    assert.deepEqual(forwarded.at(-1),{service:"operations",path:"/api/v1/"+path,body:{cardMask:"mask"}});
  }
  assert.equal((await call("admin/rfid/requests")).status,403);
  role="ADMIN";
  assert.equal((await call("my-card")).status,403);
  assert.equal((await call("admin/rfid/requests")).status,200);
});
