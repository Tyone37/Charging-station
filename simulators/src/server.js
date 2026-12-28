import http from "node:http";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Simulator } from "./simulator.js";
import { flushEvents } from "./delivery.js";
import { fetchBindings, applyBindings } from "./bindings.js";

const source = process.env.SOURCE_ID || "charger-a";
const internalKey = process.env.INTERNAL_KEY;
const sourceKey = process.env.SOURCE_KEY;
if (!internalKey || !sourceKey || sourceKey.length < 32)
  throw new Error("Configure INTERNAL_KEY and SOURCE_KEY (32+ characters)");
const simulator = new Simulator({
  source,
  file: process.env.STATE_FILE || "/data/state.json",
  speed: Number(process.env.SIM_SPEED || 1),
  paymentOutcome: process.env.PAYMENT_OUTCOME || "SUCCEEDED",
});
const seedDevices =
  source === "charger-a"
    ? [
        ["device-a-1", "port-a-1"],
        ["device-a-31", "port-a-31"],
        ["device-a-33", "port-a-33"],
        ["device-a-41", "port-a-41"],
        ["device-a-51", "port-a-51"],
        ["device-a-53", "port-a-53"],
        ["device-a-61", "port-a-61"],
        ["device-a-71", "port-a-71"],
        ["device-a-qn11", "port-a-qn11"],
        ["device-a-qn21", "port-a-qn21"],
        ["device-a-qn23", "port-a-qn23"],
        ["device-a-qn32", "port-a-qn32"],
        ["device-a-qn41", "port-a-qn41"],
        ["device-a-qn51", "port-a-qn51"],
      ]
    : source === "charger-b"
      ? [
          ["device-b-1", "port-b-1"],
          ["device-b-2", "port-b-2"],
          ["device-b-32", "port-b-32"],
          ["device-b-42", "port-b-42"],
          ["device-b-43", "port-b-43"],
          ["device-b-52", "port-b-52"],
          ["device-b-62", "port-b-62"],
          ["device-b-72", "port-b-72"],
          ["device-b-qn12", "port-b-qn12"],
          ["device-b-qn22", "port-b-qn22"],
          ["device-b-qn31", "port-b-qn31"],
          ["device-b-qn42", "port-b-qn42"],
          ["device-b-qn52", "port-b-qn52"],
        ]
      : [];
let lastHeartbeat = 0;
const callbackPath =
  source === "payment"
    ? "/internal/v1/payment-results"
    : "/internal/v1/charger/events";
const callbackUrl =
  (process.env.CALLBACK_URL ||
    (source === "payment" ? "http://billing:8081" : "http://operations:3002")) +
  callbackPath;
function signature(method, path, timestamp, body) {
  return createHmac("sha256", sourceKey)
    .update(`${timestamp}\n${method}\n${path}\n${body}`)
    .digest("hex");
}
function authorized(value) {
  const a = Buffer.from(value || ""),
    b = Buffer.from(internalKey);
  return a.length === b.length && timingSafeEqual(a, b);
}
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url, "http://localhost").pathname;
  function reply(status, value) {
    const raw = JSON.stringify(value);
    const sentAt = new Date().toISOString();
    res.writeHead(status, {
      "content-type": "application/json",
      "X-Source-Id": source,
      "X-Sent-At": sentAt,
      "X-Signature": signature(req.method, path, sentAt, raw),
    });
    res.end(raw);
  }
  if (path === "/health") return reply(200, { status: "UP", source });
  if (!authorized(req.headers["x-internal-key"]))
    return reply(403, { code: "ACCESS_DENIED" });
  try {
    const match = path.match(
      source === "payment"
        ? /^\/internal\/v1\/simulated-charges\/([^/]+)$/
        : /^\/internal\/v1\/charger\/commands\/([^/]+)$/,
    );
    if (!match) return reply(404, { code: "NOT_FOUND" });
    const id = match[1];
    if (req.method === "PUT") {
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 65536)
          return reply(413, { code: "PAYLOAD_TOO_LARGE" });
      }
      const input = JSON.parse(raw);
      if (source !== "payment" && !simulator.state.commands[id]) {
        const known = simulator.state.bindingSnapshot?.bindings;
        const retained = simulator.state.sessions[input.sessionId];
        if (
          known &&
          !known.some(
            (b) => b.deviceId === input.deviceId && b.portId === input.portId,
          ) &&
          !(
            input.kind === "STOP" &&
            retained?.deviceId === input.deviceId &&
            retained?.portId === input.portId
          )
        )
          return reply(403, { code: "SOURCE_BINDING_MISMATCH" });
      }
      return reply(
        source === "payment" ? 200 : 202,
        source === "payment"
          ? simulator.charge(id, input)
          : simulator.command(id, input),
      );
    }
    if (req.method === "GET") {
      if (source === "payment") {
        const charge = simulator.state.charges[id];
        return charge
          ? reply(200, charge.proof)
          : reply(404, { code: "NOT_FOUND" });
      }
      const command = simulator.state.commands[id];
      if (!command) return reply(404, { code: "NOT_FOUND" });
      const events = simulator.state.events
        .map((x) => x.body)
        .filter((x) => x.sessionId === command.command.sessionId);
      return reply(200, {
        ...command.receipt,
        ...command.command,
        command: command.command,
        events,
      });
    }
    return reply(405, { code: "METHOD_NOT_ALLOWED" });
  } catch (error) {
    reply(error instanceof SyntaxError ? 400 : error.status || 500, {
      code: error.status ? error.message : "SIMULATOR_ERROR",
    });
  }
});
let delivering = false;
async function deliver() {
  if (delivering) return;
  delivering = true;
  try {
    await flushEvents(simulator, async (body) => {
      const raw = JSON.stringify(body);
      const timestamp = new Date().toISOString();
      return fetch(callbackUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-Source-Id": source,
          "X-Sent-At": timestamp,
          "X-Signature": signature("POST", callbackPath, timestamp, raw),
        },
        body: raw,
        signal: AbortSignal.timeout(4000),
      });
    });
  } catch (error) {
    console.error("Callback awaiting retry:", error.message);
  } finally {
    delivering = false;
  }
}
setInterval(
  () => {
    if (Date.now() - lastHeartbeat >= 10000) {
      const snapshot = simulator.state.bindingSnapshot;
      const devices = snapshot
        ? snapshot.bindings.map((b) => [b.deviceId, b.portId])
        : seedDevices;
      for (const [deviceId, portId] of devices)
        simulator.event({ deviceId, portId, sequence: 0 }, "HEARTBEAT");
      lastHeartbeat = Date.now();
    }
    simulator.tick();
    void deliver();
  },
  Number(process.env.TICK_MS || 1000),
);
server.listen(Number(process.env.PORT || 4001), "0.0.0.0", () =>
  console.log(`${source} ready`),
);

let refreshingBindings = false;
async function refreshBindings() {
  if (source === "payment" || refreshingBindings) return;
  refreshingBindings = true;
  try {
    const data = await fetchBindings({
      source,
      key: sourceKey,
      url:
        process.env.OPERATIONS_URL ||
        process.env.CALLBACK_URL ||
        "http://operations:3002",
    });
    applyBindings(simulator, data);
    if (simulator.dynamicPower) simulator.acceptPlans(data.powerPlans);
  } catch (error) {
    console.error("Binding refresh awaiting retry:", error.message);
  } finally {
    refreshingBindings = false;
  }
}
if (source !== "payment") {
  void refreshBindings();
  setInterval(() => void refreshBindings(), simulator.dynamicPower ? 1000 : 10000);
}
