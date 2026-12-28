import http from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import Stripe from "stripe";
import { Payments, fail } from "./stripe.js";

const env=process.env;
if(!env.INTERNAL_KEY || !env.SOURCE_KEY)throw Error("Missing internal credentials");
const ready=/^sk_test_[A-Za-z0-9]+$/.test(env.STRIPE_SECRET_KEY||"");
const client=ready ? new Stripe(env.STRIPE_SECRET_KEY,{maxNetworkRetries:0,timeout:3500,
  ...(env.NODE_ENV==="test" && env.TEST_PORT ? {host:"127.0.0.1",port:Number(env.TEST_PORT),protocol:"http"}:{})
}) : null;
const hookPath="/webhooks/stripe";
const orders=new Payments(env.STRIPE_STORE || "/data/stripe.sqlite",client,env.STRIPE_RETURN_ORIGIN||"http://localhost:3000");
  function sign(method,path,raw){
    const stamp=new Date().toISOString();
    return {"Content-Type":"application/json","X-Source-Id":"payment","X-Sent-At":stamp,
      "X-Signature":createHmac("sha256",env.SOURCE_KEY).update([stamp,method,path,raw].join("\n")).digest("hex")};
  }
  async function rawBody(req){
    const chunks=[];
    let size=0;
    for await (const chunk of req){
      size+=chunk.length;
      if(size>32768)fail(413,"PAYLOAD_TOO_LARGE");
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  async function json(req){
    const raw=await rawBody(req);
    try{return JSON.parse(raw.toString());}
    catch{fail(400,"BAD_JSON");}
  }
  async function callback(proof){
    const path="/internal/v1/payment-results", body=JSON.stringify(proof);
    const response=await fetch(env.CALLBACK_URL+path,{method:"POST",headers:sign("POST",path,body),
      body,signal:AbortSignal.timeout(3000)});
    if(!response.ok)fail(503,"BILLING_UNAVAILABLE");
  }
  function listen(port,hook){
    http.createServer(async(req,res)=>{
      const path=req.url;
      const send=(status,value)=>{
        const raw=JSON.stringify(value);
        res.writeHead(status,{"Cache-Control":"no-store",...(hook?{"Content-Type":"application/json"}:sign(req.method,path,raw))});
        res.end(raw);
      };
      try{
        if(hook){
          if(req.method!=="POST" || path!==hookPath)fail(404,"NOT_FOUND");
          const proof=await orders.webhook(await rawBody(req),req.headers["stripe-signature"],env.STRIPE_WEBHOOK_SECRET);
          if(proof)await callback(proof);
          return send(200,{accepted:true});
        }
        if(path==="/health")return send(200,{ready,provider:"stripe"});
        const given=Buffer.from(req.headers["x-internal-key"]||""),key=Buffer.from(env.INTERNAL_KEY);
        if(given.length!==key.length || !timingSafeEqual(given,key))fail(403,"FORBIDDEN");
        const verify=path.match(/^\/internal\/v1\/verify-wallet\/([\w-]+)$/);
        if(verify && req.method==="GET")return send(200,await orders.verifyWallet(verify[1]));
        const refund=path.match(/^\/internal\/v1\/refunds\/(refund-[\w-]+)$/);
        if(refund && req.method==="PUT")return send(200,await orders.refund(refund[1],await json(req)));
        const info=path.match(/^\/internal\/v1\/checkout\/([\w-]+)$/);
        if(info && req.method==="GET")return send(200,orders.checkout(info[1]));
        // Existing signed Billing worker contract, also used for manual reconciliation.
        const match=path.match(/^\/internal\/v1\/simulated-charges\/([\w-]+)$/);
        if(!match || !["PUT","GET"].includes(req.method))fail(404,"NOT_FOUND");
        const proof=await orders.check(match[1],req.method==="PUT"?await json(req):null);
        return send(200,proof || orders.read(match[1]).pending);
      }catch(e){
        if(!e.statusCode || e.statusCode>=500)console.error("Payment error",e.statusCode?e.message:"INTERNAL_ERROR");
        send(e.statusCode||500,{code:e.statusCode?e.message:"INTERNAL_ERROR"});
      }
    }).listen(port,"0.0.0.0");
  }
  listen(Number(env.PORT||4003),false);
  listen(Number(env.STRIPE_HOOK_PORT||4004),true);
