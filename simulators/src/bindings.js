import { createHmac, timingSafeEqual } from "node:crypto";
export function signBindings(source, key, sentAt, path, raw = "") {
  return {
    "X-Source-Id": source,
    "X-Sent-At": sentAt,
    "X-Signature": createHmac("sha256", key)
      .update(`${sentAt}\nGET\n${path}\n${raw}`)
      .digest("hex"),
  };
}
export async function fetchBindings({
  source,
  key,
  url,
  fetchImpl = fetch,
  now = Date.now,
}) {
  const path = `/internal/v1/device-bindings?sourceId=${encodeURIComponent(source)}`,
    sentAt = new Date(now()).toISOString();
  const response = await fetchImpl(`${url.replace(/\/$/, "")}${path}`, {
    method: "GET",
    headers: signBindings(source, key, sentAt, path),
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error(`Binding lookup HTTP ${response.status}`);
  const raw = await response.text(),
    sent = response.headers.get("x-sent-at"),
    sig = response.headers.get("x-signature");
  if (
    response.headers.get("x-source-id") !== source ||
    !sent ||
    !Number.isFinite(Date.parse(sent)) ||
    Math.abs(now() - Date.parse(sent)) > 300000 ||
    !/^\d{4}-\d{2}-\d{2}T/.test(sent) ||
    !sig ||
    !/^[a-f0-9]{64}$/i.test(sig)
  )
    throw new Error("Binding response authentication failed");
  const expected = signBindings(source, key, sent, path, raw)["X-Signature"];
  if (!timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(sig, "hex")))
    throw new Error("Binding response authentication failed");
  const data = JSON.parse(raw);
  validateBindings(source, data);
  return data;
}
export function validateBindings(source, data) {
  if (
    data.sourceId !== source ||
    !/^\d+$/.test(String(data.revision)) ||
    !Array.isArray(data.bindings)
  )
    throw new Error("Invalid binding snapshot");
  const devices = new Set(),
    ports = new Set();
  for (const b of data.bindings) {
    for (const k of [
      "deviceId",
      "portId",
      "stationId",
      "pillarId",
      "serviceStatus",
    ])
      if (typeof b[k] !== "string" || !b[k]) throw new Error("Invalid binding");
    if (devices.has(b.deviceId) || ports.has(b.portId))
      throw new Error("Duplicate binding");
    devices.add(b.deviceId);
    ports.add(b.portId);
  }
  return data;
}
export function applyBindings(simulator, data) {
  validateBindings(simulator.source, data);
  const old = simulator.state.bindingSnapshot;
  if (old && BigInt(data.revision) < BigInt(old.revision)) return false;
  if (old && String(old.revision) === String(data.revision)) {
    if (JSON.stringify(old.bindings) !== JSON.stringify(data.bindings))
      throw new Error("Changed immutable binding revision");
    return false;
  }
  simulator.state.bindingSnapshot = data;
  simulator.save();
  return true;
}
