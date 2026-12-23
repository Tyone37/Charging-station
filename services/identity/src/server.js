import { lookup } from "node:dns/promises";
import { hostname } from "node:os";
import { createApp } from "./app.js";
import { createStore } from "./store.js";

if (process.env.ADVERTISE_CONTAINER_IP === "true") {
  const { address } = await lookup(hostname(), { family: 4 });
  process.env.BASE_URL = "http://" + address + ":" + process.env.PORT;
}
const env = process.env;
if (!env.INTERNAL_KEY) throw new Error("INTERNAL_KEY is required");
const store = await createStore();
const port = Number(env.PORT || 3001);
const app = createApp({
  store,
  internalKey: env.INTERNAL_KEY,
  sessionTtlMs: Number(env.SESSION_TTL_MS || 86400000),
});
const server = app.listen(port, "0.0.0.0", () =>
  console.log(`Identity listening on ${port}`),
);
const registry = env.REGISTRY_URL || "http://registry:8082";
const instancePath = `${registry}/internal/v1/registry/services/identity/instances/${encodeURIComponent(env.INSTANCE_ID || crypto.randomUUID())}`;
async function register() {
  try {
    await store.ready();
    const res = await fetch(instancePath, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Key": env.REGISTRY_IDENTITY_KEY || env.INTERNAL_KEY,
      },
      body: JSON.stringify({
        baseUrl: env.BASE_URL || `http://identity:${port}`,
      }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) console.error("Identity registry status", res.status);
  } catch (error) {
    console.error("Identity registry unavailable:", error.message);
  }
}
await register();
const heartbeat = setInterval(register, 10000);
heartbeat.unref();
async function stop() {
  clearInterval(heartbeat);
  await fetch(instancePath, {
    method: "DELETE",
    headers: {
      "X-Internal-Key": env.REGISTRY_IDENTITY_KEY || env.INTERNAL_KEY,
    },
    signal: AbortSignal.timeout(2000),
  }).catch(() => {});
  server.close(async () => {
    await store.close();
    process.exit(0);
  });
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
