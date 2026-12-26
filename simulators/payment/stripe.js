import { randomInt, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

export function fail(status, message) {
  throw Object.assign(new Error(message), {statusCode:status});
}

// One persistent orderCode per Billing attempt, including across a lost POST response.
export class Payments {
  constructor(file, client, origin, now = Date.now) {
    this.db = new DatabaseSync(file);
    this.db.exec(`CREATE TABLE IF NOT EXISTS orders(
      attempt TEXT PRIMARY KEY, code INTEGER UNIQUE NOT NULL, invoice TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS invoice_orders ON orders(invoice)`);
    this.client = client;
    this.origin = new URL(origin).origin;
    this.now = now;
    this.busy = new Map();
  }

  read(id) {
    const row = this.db.prepare("SELECT data FROM orders WHERE attempt=?").get(id);
    return row && JSON.parse(row.data);
  }

  save(o) {
    this.db.prepare("UPDATE orders SET data=? WHERE attempt=?").run(JSON.stringify(o),o.id);
  }

  create(id,input) {
    const amount = Number(input.amountVnd);
    if (!input.invoiceId || input.currency!=="VND" || !Number.isSafeInteger(amount) ||
        amount<=0 || String(amount)!==String(input.amountVnd)) fail(400,"INVALID_AMOUNT");
    const previous=this.db.prepare("SELECT data FROM orders WHERE invoice=?").all(input.invoiceId);
    if(previous.some(r=>JSON.parse(r.data).proof?.outcome!=="FAILED")) fail(409,"INVOICE_BUSY");
    const o={id, invoice:input.invoiceId, amount, code:randomInt(1000000000000,100000000000000),
      expires:Math.floor(this.now()/1000)+3600, next:0};
    o.pending={eventId:randomUUID(),attemptId:id,invoiceId:o.invoice,paymentRef:"stripe-"+o.code,
      amountVnd:String(amount),currency:"VND",outcome:"UNKNOWN",occurredAt:new Date(this.now()).toISOString()};
    this.db.prepare("INSERT INTO orders VALUES(?,?,?,?)").run(id,o.code,o.invoice,JSON.stringify(o));
    return o;
  }

  checkout(id) {
    const o=this.read(id);
    if(!o)return {state:"CREATING"};
    if(o.proof)return {state:o.proof.outcome,reason:o.reason};
    if(o.issue)return {state:o.issue};
    if(!o.link)return {state:"CREATING"};
    if(this.now()>=o.expires*1000)return {state:"VERIFYING"};
    return {state:"PENDING",orderCode:o.code,checkoutUrl:o.url,expires:o.expires};
  }

  finish(o,outcome) {
    o.proof={eventId:randomUUID(),attemptId:o.id,invoiceId:o.invoice,paymentRef:"stripe-"+o.code,
      amountVnd:String(o.amount),currency:"VND",outcome,occurredAt:new Date(this.now()).toISOString()};
    delete o.url;
    this.save(o);
    return o.proof;
  }

  async check(id,input,force=false) {
    if(!this.client)fail(503,"STRIPE_NOT_CONFIGURED");
    if(this.busy.has(id)){
      await this.busy.get(id);
      return this.check(id,input,force);
    }
    const job=this.sync(id,input,force);
    this.busy.set(id,job);
    try {return await job;} finally {this.busy.delete(id);}
  }

  async sync(id,input,force) {
    let o=this.read(id);
    if(!o && !input)fail(404,"NOT_FOUND");
    if(!o)o=this.create(id,input);
    if(input && (input.invoiceId!==o.invoice || String(input.amountVnd)!==String(o.amount) ||
        input.currency!=="VND"))fail(409,"KEY_REUSED");
    if(o.proof)return o.proof;
    if(!force && o.next>this.now())return null;
    o.next=this.now()+15000;
    this.save(o);
    const sessions=this.client.checkout.sessions;
    let r;
    try {
      // Never infer failure from a local timeout after a lost Stripe response.
      if(!o.link && this.now()>=o.expires*1000){
        o.issue="MISMATCH";
        this.save(o);
        return null;
      }
      const wallet=id.startsWith("wallet-");
      const destination=wallet?"&wallet=1":"";
      r=o.link ? await sessions.retrieve(o.link) : await sessions.create({
        mode:"payment",allowed_payment_method_types:["card"],client_reference_id:id,
        metadata:{attempt:id,invoice:o.invoice},expires_at:o.expires,
        success_url:this.origin+"/?stripe=return"+destination+"&attempt="+encodeURIComponent(id)
          +(wallet?"":"&invoice="+encodeURIComponent(o.invoice)),
        cancel_url:this.origin+"/?stripe=cancel"+destination,
        line_items:[{quantity:1,price_data:{currency:"vnd",unit_amount:o.amount,
          product_data:{name:wallet?"TrạmSạc · Nạp ví":"TrạmSạc · Phiếu "+o.invoice}}}]
      },{idempotencyKey:"charging-"+id});
    } catch(e) {
      if(!o.link && e.type==="StripeInvalidRequestError" && e.statusCode===400){
        if(e.code==="amount_too_small" || /amount must convert to at least|amount must be at least/i.test(e.message))
          o.reason="AMOUNT_TOO_SMALL";
        return this.finish(o,"FAILED");
      }
      o.issue="VERIFYING";
      this.save(o);
      return null;
    }
    if(r.livemode!==false || !r.id?.startsWith("cs_test_") || r.mode!=="payment" ||
       r.client_reference_id!==id || r.metadata?.invoice!==o.invoice || r.metadata?.attempt!==id ||
       r.amount_total!==o.amount || r.currency!=="vnd" || (o.link && r.id!==o.link)){
      o.issue="MISMATCH";
      this.save(o);
      return null;
    }
    o.link=r.id;
    if(r.status==="complete" && r.payment_status==="paid")return this.finish(o,"SUCCEEDED");
    if(r.status==="expired" && r.payment_status==="unpaid")return this.finish(o,"FAILED");
    o.issue="VERIFYING";
    if(r.status==="open" && r.payment_status==="unpaid" && r.url?.startsWith("https://checkout.stripe.com/")){
      o.url=r.url;
      o.issue=null;
    }
    this.save(o);
    return null;
  }

  async webhook(raw,signature,secret) {
    if(!this.client || !secret)fail(503,"WEBHOOK_DISABLED");
    let event;
    try {event=this.client.webhooks.constructEvent(raw,signature,secret);}
    catch {fail(400,"INVALID_SIGNATURE");}
    if(event.livemode!==false || !["checkout.session.completed","checkout.session.expired"].includes(event.type))return null;
    const session=event.data.object;
    const id=session.client_reference_id;
    if(!id || this.read(id)?.link!==session.id)return null;
    return this.check(id,null,true);
  }
}
