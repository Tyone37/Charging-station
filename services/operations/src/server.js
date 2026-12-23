import { lookup } from "node:dns/promises";
import { hostname } from "node:os";
import { createPool, migrate } from "./db.js";
import { createApp } from "./app.js";
import { Workers } from "./workers.js";

for (const key of ["INTERNAL_KEY", "CHARGER_A_KEY", "CHARGER_B_KEY"])
  if (!process.env[key] || process.env[key].length < 32)
    throw new Error(`${key} must contain at least 32 characters`);
if (process.env.ADVERTISE_CONTAINER_IP === "true") {
  const { address } = await lookup(hostname(), { family: 4 });
  process.env.BASE_URL = "http://" + address + ":" + process.env.PORT;
}
const pool = createPool();
await migrate(pool);
const { app, ops, events } = createApp(pool);
const workers = new Workers(ops, events);
const server = app.listen(Number(process.env.PORT || 3002), "0.0.0.0", () => {
  workers.start();
  console.log("Operations listening on " + (process.env.PORT || 3002));
});
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  const closed = new Promise((resolve) => server.close(resolve));
  await Promise.all([closed, workers.stop()]);
  await pool.end();
}
process.on("SIGTERM", () => shutdown().catch(console.error));
process.on("SIGINT", () => shutdown().catch(console.error));
