import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { installGps } from "../src/gps.js";

test("GPS pairing belongs to one session, can be cancelled, and expires", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const app = express();
  app.use(express.json(), (req, res, next) => {
    req.sessionToken = req.get("owner");
    next();
  });
  const phone = installGps(app, async () => "https://example.test");
  const listen = async server => {
    const listener = server.listen(0, "127.0.0.1");
    await new Promise(resolve => listener.once("listening", resolve));
    t.after(() => listener.close());
    return "http://127.0.0.1:" + listener.address().port;
  };
  const mobile = await listen(phone);
  const root = await listen(app) + "/api/v1/gps";
  const post = (url, owner = "one", body = {}) => fetch(url, {
    method: "POST", headers: { owner, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const create = async () => root + "/" + (await (await post(root)).json()).id;
  const first = await create();
  assert.equal((await post(first, "two")).status, 410);
  assert.deepEqual(await (await post(first)).json(), { coords: null });
  await post(first, "one", { cancel: true });
  assert.equal((await post(first)).status, 410);
  const second = await create();
  now += 121000;
  assert.equal((await post(second)).status, 410);
  assert.equal((await post(mobile + "/position", "one", { secret: "invalid" })).status, 410);
  assert.equal((await fetch(mobile + "/api/v1/auth/me")).status, 404);
});
