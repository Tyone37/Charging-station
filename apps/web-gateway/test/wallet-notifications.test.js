import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../src/app.js";

test("wallet notifications merge in date order and read actions reach the correct service", async t => {
  const writes = [];
  const app = createApp({ internalKey:"test", upstream:async (service,path,options) => {
    if (service === "identity") return {status:200,body:{accountId:"user",role:"CUSTOMER",csrfToken:"csrf"}};
    if (options.method === "POST") {
      writes.push(service+path);
      return {status:200,body:{isRead:true}};
    }
    const wallet = service === "billing";
    return {status:200,body:{unreadCount:wallet?1:2,items:[{
      notificationId:wallet?"wallet:test":"session",createdAt:wallet?"2026-12-26":"2026-12-25"
    }]}};
  }});
  const server = createServer(app);
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const call=(path,method="GET")=>fetch("http://127.0.0.1:"+server.address().port+"/api/v1/notifications"+path,
    {method,headers:{origin:"http://localhost:3000",cookie:"ev_session=test","X-CSRF-Token":"csrf","Idempotency-Key":"abc"}});
  const feed=await (await call("?limit=1")).json();
  assert.equal(feed.unreadCount,3);
  assert.deepEqual(feed.items.map(i=>i.notificationId),["wallet:test"]);
  assert.equal((await call("/wallet%3Atest/read","POST")).status,200);
  assert.equal((await call("/read-all","POST")).status,200);
  assert.deepEqual(writes.sort(),["billing/api/v1/wallet/notifications/read-all","billing/api/v1/wallet/notifications/test/read","operations/api/v1/notifications/read-all"]);
});
