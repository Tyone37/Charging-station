import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../src/app.js";

test("Stripe Test checkout requires invoice ownership, fails closed when unavailable, returns Stripe link to owner", async t=>{
  let ready=false, reads=0, writes=0;
  const service=createServer((req,res)=>{
    assert.equal(req.headers["x-internal-key"],"internal-test");
    if(req.url==="/health")return res.end(JSON.stringify({provider:"stripe",ready}));
    assert.equal(req.url,"/internal/v1/checkout/attempt");
    reads++;
    res.end(JSON.stringify({state:"PENDING",checkoutUrl:"https://checkout.stripe.com/c/pay/cs_test_fixture"}));
  });
  const listen=async server=>{
    server.listen(0,"127.0.0.1");
    await new Promise(resolve=>server.once("listening",resolve));
    t.after(()=>server.close());
    return "http://127.0.0.1:"+server.address().port;
  };
  const paymentUrl=await listen(service);
  const app=createApp({internalKey:"internal-test",paymentUrl,upstream:async(_,path,o)=>{
    if(path.endsWith("sessions/validate"))return {status:200,body:{accountId:"user",role:"CUSTOMER",csrfToken:"csrf"}};
    if(path.includes("/other/"))return {status:404,body:{code:"NOT_FOUND"}};
    if(o.method==="POST"){writes++;return {status:202,body:{attemptId:"attempt"}};}
    return {status:200,body:{paymentAttempts:[{attemptId:"attempt",status:"VERIFY_PENDING"}]}};
  }});
  const url=await listen(createServer(app));
  const call=(id,method="GET")=>fetch(url+"/api/v1/invoices/"+id+"/payment-attempts",{method,
    headers:{origin:"http://localhost:3000",cookie:"ev_session=test","X-CSRF-Token":"csrf","Idempotency-Key":"abc"}});
  assert.equal((await call("mine","POST")).status,503);
  assert.equal(writes,0);
  ready=true;
  assert.equal((await call("other")).status,404);
  assert.equal(reads,0);
  assert.equal((await call("mine","POST")).status,202);
  const result=await (await call("mine")).json();
  assert.equal(result.checkout.checkoutUrl,"https://checkout.stripe.com/c/pay/cs_test_fixture");
  assert.equal(result.checkout.qr,undefined);
  assert.equal(result.checkout.qrCode,undefined);
  assert.equal(reads,1);
});
