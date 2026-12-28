import express from "express";
import QRCode from "qrcode";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isValidDevicePosition } from "../public/location.js";

async function tunnelOrigin() {
  const r = await fetch("http://gps-tunnel:20241/quicktunnel", { signal: AbortSignal.timeout(3000) });
  const { hostname } = await r.json();
  if (!/^[a-z0-9-]+\.trycloudflare\.com$/.test(hostname)) throw new Error("GPS offline");
  return "https://" + hostname;
}

export function installGps(app, origin = tunnelOrigin) {
  const pairs = new Map();
  function clear(id) {
    clearTimeout(pairs.get(id)?.timer);
    pairs.delete(id);
  }
  app.post("/api/v1/gps", async (req, res) => {
    let url;
    try { url = await origin(); }
    catch { return res.status(503).json({ message: "Kênh GPS chưa kết nối. Hãy bật dịch vụ gps-tunnel rồi thử lại." }); }
    for (const [id, p] of pairs) if (p.owner === req.sessionToken) clear(id);
    if (pairs.size >= 100) return res.sendStatus(429);
    const id = randomUUID();
    const secret = randomUUID();
    const timer = setTimeout(() => clear(id), 120000);
    timer.unref();
    pairs.set(id, { owner: req.sessionToken, secret, timer, expires: Date.now() + 120000 });
    const qr = await QRCode.toDataURL(url + "/#" + secret, { width: 480, margin: 4 });
    res.json({ id, qr });
  });
  app.post("/api/v1/gps/:id", (req, res) => {
    const p = pairs.get(req.params.id);
    if (!p || p.owner !== req.sessionToken || Date.now() >= p.expires)
      return res.status(410).json({ message: "Mã đã hết hạn. Hãy tạo mã mới." });
    if (req.body?.cancel || p.coords) clear(req.params.id);
    res.json({ coords: p.coords || null });
  });

  // Only this listener is reachable through the tunnel.
  const phone = express();
  phone.disable("x-powered-by");
  phone.use((req, res, next) => {
    res.set({
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": "default-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "Permissions-Policy": "geolocation=(self)",
    });
    next();
  });
  for (const [path, file] of Object.entries({ "/": "phone.html", "/phone.js": "phone.js", "/location.js": "location.js" })) {
    phone.get(path, (_, res) => res.sendFile(fileURLToPath(new URL("../public/" + file, import.meta.url))));
  }
  phone.post("/position", express.json({ limit: "1kb" }), (req, res) => {
    const { secret, latitude, longitude, accuracy, timestamp } = req.body || {};
    const pair = [...pairs.values()].find(p => p.secret === secret && !p.coords);
    if (!pair || Date.now() >= pair.expires) return res.sendStatus(410);
    const coords = { latitude, longitude, accuracy };
    if (!isValidDevicePosition({ coords, timestamp }, { now: Date.now() + 10000, maxAgeMs: 70000 }))
      return res.sendStatus(422);
    pair.coords = coords;
    res.sendStatus(200);
  });
  phone.use((_err, _req, res, _next) => res.sendStatus(400));
  return phone;
}
