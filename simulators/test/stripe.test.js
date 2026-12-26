import test from "node:test";
import assert from "node:assert/strict";
import { Payments } from "../payment/stripe.js";

const input = {invoiceId:"inv", amountVnd:"25000", currency:"VND"};
const session = {
  id:"cs_test_1", livemode:false, mode:"payment", amount_total:25000, currency:"vnd",
  client_reference_id:"a", metadata:{attempt:"a",invoice:"inv"},
  status:"open", payment_status:"unpaid", url:"https://checkout.stripe.com/c/pay/cs_test_1"
};
function fixture(create=async()=>session) {
  let now=Date.now();
  const sessions={create,retrieve:async()=>({...session,status:"complete",payment_status:"paid"})};
  const orders=new Payments(":memory:",{checkout:{sessions}},"http://localhost:3000",()=>now);
  return {orders,sessions,tick:()=>{now+=16000;}};
}
test("polling settles exactly once after lost create response",async()=>{
  const keys=[];
  const {orders,tick}=fixture(async (params,options)=>{
    keys.push(options.idempotencyKey);
    if(keys.length===1)throw Error("timeout");
    return session;
  });
  await orders.check("a",input);
  tick();
  await orders.check("a");
  assert.deepEqual(keys,["charging-a","charging-a"]);
  assert.equal(orders.checkout("a").state,"PENDING");
  tick();
  const proof=await orders.check("a");
  assert.equal(proof.outcome,"SUCCEEDED");
  assert.deepEqual(await orders.check("a"),proof);
  await assert.rejects(orders.check("b",input),/INVOICE_BUSY/);
});
test("expired unpaid checkout permits a new attempt",async()=>{
  const {orders,sessions,tick}=fixture();
  await orders.check("a",input);
  sessions.retrieve=async()=>({...session,status:"expired"});
  tick();
  assert.equal((await orders.check("a")).outcome,"FAILED");
  sessions.create=async()=>({...session,id:"cs_test_2",client_reference_id:"b",metadata:{attempt:"b",invoice:"inv"}});
  await orders.check("b",input);
  assert.equal(orders.checkout("b").state,"PENDING");
});
for(const diff of [{amount_total:1},{livemode:true},{currency:"usd"},{client_reference_id:"other"},{metadata:{}}]){
  test("rejects mismatched checkout "+JSON.stringify(diff),async()=>{
    const {orders}=fixture(async()=>({...session,status:"complete",payment_status:"paid",...diff}));
    assert.equal(await orders.check("a",input),null);
    assert.equal(orders.checkout("a").state,"MISMATCH");
  });
}

test("Stripe minimum rejection explains a failed payment without changing its amount",async()=>{
  const {orders}=fixture(async()=>{throw Object.assign(new Error("The Checkout Session's total amount must convert to at least 50 cents."),{type:"StripeInvalidRequestError",statusCode:400});});
  const result=await orders.check("a",{...input,amountVnd:"100"});
  assert.equal(result.outcome,"FAILED");
  assert.equal(result.amountVnd,"100");
  assert.equal(orders.checkout("a").reason,"AMOUNT_TOO_SMALL");
});

test("wallet checkout returns to the wallet and preserves VND amounts",async()=>{
  const id="wallet-test";
  const opened={...session,amount_total:20000,client_reference_id:id,metadata:{attempt:id,invoice:id}};
  let checkout;
  const {orders,sessions,tick}=fixture(async params=>{checkout=params;return opened;});
  await orders.check(id,{invoiceId:id,amountVnd:"20000",currency:"VND"});
  assert.equal(checkout.line_items[0].price_data.unit_amount,20000);
  assert.equal(checkout.success_url,"http://localhost:3000/?stripe=return&wallet=1&attempt=wallet-test");
  assert.equal(checkout.cancel_url,"http://localhost:3000/?stripe=cancel&wallet=1");
  assert.equal(orders.checkout(id).state,"PENDING");
  sessions.retrieve=async()=>({...opened,status:"complete",payment_status:"paid"});
  tick();
  assert.equal((await orders.check(id)).outcome,"SUCCEEDED");
});
