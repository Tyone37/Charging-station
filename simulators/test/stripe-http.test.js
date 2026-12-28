import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:http";
import {createHmac} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import Stripe from "stripe";

async function listen(server){
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  return server.address().port;
}
async function port(){
  const s=createServer();
  const p=await listen(s);
  s.close();
  return p;
}
test("separate webhook listener -> Stripe lookup -> signed billing callback",async t=>{
  const key="fixture-key";
  const sdk=new Stripe("sk_test_fixture");
  let order, callback;
  const provider=createServer(async(req,res)=>{
    let raw="";
    for await (const chunk of req)raw+=chunk;
    if(req.url==="/internal/v1/payment-results"){
      callback=JSON.parse(raw);
      const input=[req.headers["x-sent-at"],"POST",req.url,raw].join("\n");
      assert.equal(req.headers["x-signature"],createHmac("sha256",key).update(input).digest("hex"));
      return res.end("{}");
    }
    const create=req.method==="POST";
    if(create){
      order=new URLSearchParams(raw);
      assert.equal(order.get("allowed_payment_method_types[0]"),"card");
      assert.equal(order.has("payment_method_types[0]"),false);
      assert.equal(req.headers["idempotency-key"],"charging-attempt1");
      assert.equal(order.get("line_items[0][price_data][unit_amount]"),"7100");
    }
    res.setHeader("content-type","application/json");
    res.end(JSON.stringify({id:"cs_test_1",mode:"payment",livemode:false,
      amount_total:7100,currency:"vnd",client_reference_id:"attempt1",metadata:{attempt:"attempt1",invoice:"inv"},
      status:create?"open":"complete",payment_status:create?"unpaid":"paid",
      url:"https://checkout.stripe.com/c/pay/cs_test_1"}));
  });
  const base="http://127.0.0.1:"+await listen(provider);
  t.after(()=>provider.close());
  const internal=await port(),hook=await port();
  const child=spawn(process.execPath,["payment/server.js"],{cwd:new URL("../",import.meta.url),
    env:{...process.env,PORT:String(internal),STRIPE_HOOK_PORT:String(hook),STRIPE_STORE:":memory:",
      NODE_ENV:"test",TEST_PORT:String(provider.address().port),STRIPE_SECRET_KEY:"sk_test_fixture",STRIPE_WEBHOOK_SECRET:key,
      STRIPE_RETURN_ORIGIN:base,INTERNAL_KEY:key,SOURCE_KEY:key,CALLBACK_URL:base}});
  t.after(()=>child.kill());
  const url="http://127.0.0.1:"+internal+"/internal/v1/simulated-charges/attempt1";
  const webhook="http://127.0.0.1:"+hook+"/webhooks/stripe";
  for(let n=0;n<60;n++){
    if(await fetch(url).catch(()=>null))break;
    await delay(50);
  }
  assert.equal((await fetch(url)).status,403);
  const headers={"X-Internal-Key":key};
  const sent=await fetch(url,{method:"PUT",headers,body:JSON.stringify({invoiceId:"inv",amountVnd:"7100",currency:"VND"})});
  assert.equal((await sent.json()).outcome,"UNKNOWN");
  assert.ok(order);
  const payload=JSON.stringify({type:"checkout.session.completed",livemode:false,
    data:{object:{id:"cs_test_1",client_reference_id:"attempt1"}}});
  const post=signature=>fetch(webhook,{method:"POST",headers:{"stripe-signature":signature},body:payload});
  assert.equal((await post("invalid")).status,400);
  assert.equal(callback,undefined);
  assert.equal((await post(sdk.webhooks.generateTestHeaderString({payload,secret:key}))).status,200);
  assert.equal(callback.outcome,"SUCCEEDED");
  assert.deepEqual(await (await fetch(url,{headers})).json(),callback);
});
