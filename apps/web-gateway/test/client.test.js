import test from "node:test";
import assert from "node:assert/strict";
import { createApiClient, withBusyButton } from "../public/client.js";

test("account password never enters persistent intent storage, while in-page retry keeps its key", async () => {
  const storageCalls = [],
    keys = [];
  let fail = true;
  const client = createApiClient({
    getUser: () => ({ accountId: "admin", csrfToken: "csrf" }),
    onSessionExpired() {},
    storage: {
      getItem: (...args) => storageCalls.push(args),
      setItem: (...args) => storageCalls.push(args),
      removeItem: (...args) => storageCalls.push(args),
    },
    fetchImpl: async (_url, request) => {
      keys.push(request.headers["Idempotency-Key"]);
      if (fail) {
        fail = false;
        throw new Error("lost");
      }
      return new Response("{}", { status: 201 });
    },
  });
  const options = {
    method: "POST",
    body: { identifier: "manager", password: "private!" },
  };
  await assert.rejects(client("/admin/accounts", options), {
    code: "NETWORK_ERROR",
  });
  await client("/admin/accounts", options);
  assert.deepEqual(storageCalls, []);
  assert.equal(keys[0], keys[1]);
});

test("ambiguous write retry survives a client reload and reuses the same intent key", async () => {
  const saved = new Map();
  const calls = [];
  let sequence = 0,
    keys = 0;
  const storage = {
    getItem: (key) => saved.get(key),
    setItem: (key, value) => saved.set(key, value),
    removeItem: (key) => saved.delete(key),
  };
  const options = {
    getUser: () => ({ accountId: "customer-1", csrfToken: "csrf" }),
    onSessionExpired: () => {},
    storage,
    randomUUID: () => `key-${++keys}`,
    fetchImpl: async (_url, request) => {
      calls.push(request);
      sequence++;
      if (sequence === 1) throw new Error("Lost response after commit");
      return new Response(
        JSON.stringify(
          sequence === 2
            ? { code: "DEPENDENCY_UNAVAILABLE" }
            : { bookingId: "stable-booking" },
        ),
        {
          status: sequence === 2 ? 503 : 201,
          headers: { "Content-Type": "application/json" },
        },
      );
    },
  };
  const body = {
    portId: "port-a-1",
    startAt: "2026-12-02T01:00:00Z",
    endAt: "2026-12-02T01:30:00Z",
  };
  const first = createApiClient(options);
  await assert.rejects(first("/bookings", { method: "POST", body }), {
    code: "NETWORK_ERROR",
  });
  const reloaded = createApiClient(options);
  await assert.rejects(reloaded("/bookings", { method: "POST", body }), {
    code: "DEPENDENCY_UNAVAILABLE",
  });
  assert.equal(
    (await reloaded("/bookings", { method: "POST", body })).bookingId,
    "stable-booking",
  );
  assert.equal(new Set(calls.map((c) => c.headers["Idempotency-Key"])).size, 1);
  assert.equal(saved.size, 0);
  assert.equal(calls[0].headers["X-CSRF-Token"], "csrf");
});
test("double click invokes one write while its button is in flight and releases after error", async () => {
  const icon = { textContent: "" };
  const label = { textContent: "Thanh toán" };
  const attributes = new Map();
  const button = {
    disabled: false,
    childNodes: [icon, label],
    get textContent() {
      return this.childNodes.map((node) => node.textContent).join("");
    },
    set textContent(value) {
      this.childNodes = [{ textContent: value }];
    },
    replaceChildren(...nodes) {
      this.childNodes = nodes;
    },
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    removeAttribute(name) {
      attributes.delete(name);
    },
    isConnected: true,
  };
  let release,
    calls = 0,
    error;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const action = async () => {
    calls++;
    await pending;
    throw new Error("timeout");
  };
  const first = withBusyButton(button, action, (value) => {
    error = value;
  });
  await withBusyButton(button, action, () => {});
  assert.equal(calls, 1);
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, "Đang xử lý…");
  assert.equal(attributes.get("aria-busy"), "true");
  release();
  await first;
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, "Thanh toán");
  assert.equal(button.childNodes[0], icon);
  assert.equal(button.childNodes[1], label);
  assert.equal(attributes.has("aria-busy"), false);
  assert.equal(error.message, "timeout");
});

test("wallet PINs and passwords never enter persistent intent keys",async()=>{
  const saved=[];
  const client=createApiClient({getUser:()=>({accountId:"u"}),storage:{
    getItem:k=>{saved.push(k)},setItem:k=>saved.push(k),removeItem:k=>saved.push(k)
  },fetchImpl:async()=>new Response("{}")});
  for(const path of ["/wallet/pay/invoice","/wallet/refunds","/wallet/security"])
    await client(path,{method:"POST",body:{pin:"560321",newPin:"876123",amount:40000}});
  assert.ok(saved.length);
  assert.doesNotMatch(JSON.stringify(saved),/560321|876123/);
});

test("401 only expires an active session and ignores /auth/me or unauthenticated calls", async () => {
  let user = null,
    expired = 0;
  const client = createApiClient({
    getUser: () => user,
    onSessionExpired: () => {
      expired++;
    },
    fetchImpl: async () =>
      new Response(JSON.stringify({ code: "UNAUTHORIZED" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
  });
  await assert.rejects(client("/auth/me"), { status: 401 });
  await assert.rejects(client("/admin/rfid/cards"), { status: 401 });
  assert.equal(expired, 0);

  user = { accountId: "admin-1", csrfToken: "csrf" };
  await assert.rejects(client("/auth/me"), { status: 401 });
  await assert.rejects(client("/auth/register", { method: "POST", body: {} }), { status: 401 });
  assert.equal(expired, 0);

  await assert.rejects(client("/bookings"), { status: 401 });
  assert.equal(expired, 1);
});
