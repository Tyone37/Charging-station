import { createApp } from "./app.js";
import { createUpstream } from "./upstream.js";
const env = process.env;
if (!env.INTERNAL_KEY) throw new Error("INTERNAL_KEY is required");
const port = Number(env.PORT || 3000);
const upstream = createUpstream({
  registryUrl: env.REGISTRY_URL || "http://registry:8082",
  internalKey: env.INTERNAL_KEY,
});
const app = createApp({
  upstream,
  internalKey: env.INTERNAL_KEY,
  publicOrigin: env.PUBLIC_ORIGIN || `http://localhost:${port}`,
  secureCookie: env.COOKIE_SECURE === "true",
});
const server = app.listen(port, "0.0.0.0", () =>
  console.log(`Gateway listening on ${port}`),
);
process.on("SIGTERM", () => server.close());
process.on("SIGINT", () => server.close());
