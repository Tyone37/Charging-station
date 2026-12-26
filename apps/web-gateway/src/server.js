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
  googleMapsApiKey: env.GOOGLE_MAPS_API_KEY || "",
});
const server = app.listen(port, "0.0.0.0", () =>
  console.log(`Gateway listening on ${port}`),
);
const phone = app.locals.phone.listen(3011, "0.0.0.0");
function shutdown() {
  phone.close();
  server.close();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
