import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
const require = createRequire(
  new URL("../../services/operations/package.json", import.meta.url),
);
const mysql = require("mysql2/promise");
export const base = process.env.P1_URL || "http://localhost:3000";
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function sql(query, values = []) {
  const c = await mysql.createConnection({
    host: process.env.E2E_DB_HOST || "127.0.0.1",
    port: Number(process.env.E2E_DB_PORT || 3307),
    user: "operations_app",
    password: "local_operations_only",
    database: "operations",
    timezone: "Z",
    supportBigNumbers: true,
    bigNumberStrings: true,
  });
  try {
    return (await c.execute(query, values))[0];
  } finally {
    await c.end();
  }
}
export async function beginWindow(id) {
  await sql(
    "UPDATE booking SET start_at=FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(UTC_TIMESTAMP())/1800)*1800) WHERE booking_id=?",
    [id],
  );
}
export async function supplyPaymentProof(attemptId, invoice) {
  const body = {
    invoiceId: invoice.invoiceId,
    amountVnd: invoice.totalVnd,
    currency: "VND",
    correlationId: attemptId,
  };
  if (process.env.E2E_PAYMENT_URL) {
    const result = await fetch(
      `${process.env.E2E_PAYMENT_URL}/internal/v1/simulated-charges/${encodeURIComponent(attemptId)}`,
      {
        method: "PUT",
        headers: {
          "X-Internal-Key":
            process.env.INTERNAL_KEY ||
            "local_internal_key_32_characters_demo_only",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      },
    );
    assert.equal(result.status, 200, await result.text());
  } else {
    const script =
      "const [id,body]=JSON.parse(process.argv[1]);fetch('http://127.0.0.1:4003/internal/v1/simulated-charges/'+encodeURIComponent(id),{method:'PUT',headers:{'X-Internal-Key':process.env.INTERNAL_KEY,'Content-Type':'application/json'},body:JSON.stringify(body)}).then(r=>{if(!r.ok)process.exitCode=1}).catch(e=>{console.error(e.message);process.exitCode=1})";
    execFileSync(
      "docker",
      [
        "compose",
        "exec",
        "-T",
        "payment",
        "node",
        "-e",
        script,
        JSON.stringify([attemptId, body]),
      ],
      { stdio: "pipe", timeout: 10000 },
    );
  }
}
export function control(action, service) {
  if (process.env.E2E_HOST_CONTROL)
    execFileSync(
      "pwsh",
      [
        "-NoProfile",
        "-File",
        process.env.E2E_HOST_CONTROL,
        "-Action",
        action,
        "-Service",
        service,
      ],
      { stdio: "ignore", timeout: 30000 },
    );
  else
    execFileSync("docker", ["compose", action, service], {
      stdio: "pipe",
      timeout: 60000,
    });
}
export async function client(identifier, password = "Demo123!") {
  let response;
  for (let i = 0; i < 30; i++) {
    response = await fetch(base + "/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: base },
      body: JSON.stringify({ identifier, password }),
      signal: AbortSignal.timeout(12000),
    });
    if (response.status !== 503) break;
    await pause(500);
  }
  assert.equal(response.status, 200, await response.clone().text());
  const account = await response.json(),
    cookie = response.headers.get("set-cookie").split(";")[0];
  const call = async (
    path,
    { method = "GET", body, key = randomUUID() } = {},
  ) => {
    const result = await fetch(base + "/api/v1" + path, {
      method,
      headers: {
        cookie,
        Origin: base,
        "Content-Type": "application/json",
        "X-CSRF-Token": account.csrfToken,
        "Idempotency-Key": key,
      },
      body: body == null ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    return {
      status: result.status,
      body: result.status === 204 ? null : await result.json(),
    };
  };
  return Object.assign(call, { account });
}
export async function until(read, accept, description) {
  let last;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    try {
      last = await read();
      if (accept(last)) return last;
    } catch (error) {
      last = { error: error.message };
    }
    await pause(500);
  }
  assert.fail(`${description}: ${JSON.stringify(last)}`);
}
