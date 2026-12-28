import { Management } from "./management.js";
import { CatalogMethods } from "./catalog.js";
import { MaintenanceMethods } from "./maintenance.js";
import { IncidentMethods } from "./incidents.js";
import { rows, one } from "./db.js";
import { iso } from "./domain.js";
import { page } from "./management.js";
export function installManagement(ops, events, options) {
  const m = Object.assign(
    new Management(ops, options),
    CatalogMethods,
    MaintenanceMethods,
    IncidentMethods,
  );
  m.events = events;
  ops.management = m;
  return m;
}
export async function stationConfig(m, actor, id, opts = {}) {
  await m.access(m.pool, actor, id, null, opts);
  const s = await one(m.pool, "SELECT * FROM station WHERE station_id=?", [id]);
  const ps = await rows(
      m.pool,
      "SELECT * FROM pillar WHERE station_id=? ORDER BY code",
      [id],
    ),
    ports = await rows(
      m.pool,
      "SELECT * FROM port WHERE station_id=? ORDER BY code",
      [id],
    ),
    ws = await rows(
      m.pool,
      "SELECT * FROM opening_window WHERE station_id=? ORDER BY day_of_week,start_minute",
      [id],
    ),
    activeJobs = await rows(
      m.pool,
      "SELECT job_id,target_type,target_id,mode,state,reason,version,created_at FROM maintenance_job WHERE station_id=? AND state<>'RESTORED' ORDER BY created_at DESC",
      [id],
    );
  return {
    stationId: id,
    code: s.code,
    name: s.name,
    address: s.address,
    imageUrl: s.image_url || null,
    latitude: Number(s.latitude),
    longitude: Number(s.longitude),
    configVersion: s.config_version,
    serviceStatus: s.service_status,
    serverTime: iso(m.ops.now()),
    activeJobs: activeJobs.map((j) => ({
      jobId: j.job_id,
      targetType: j.target_type,
      targetId: j.target_id,
      mode: j.mode,
      state: j.state,
      reason: j.reason,
      version: j.version,
      createdAt: iso(j.created_at),
    })),
    openingWindows: ws.map((w) => ({
      dayOfWeek: w.day_of_week,
      startMinute: w.start_minute,
      endMinute: w.end_minute,
    })),
    pillars: ps.map((p) => ({
      pillarId: p.pillar_id,
      code: p.code,
      label: p.label,
      version: p.version,
      serviceStatus: p.service_status,
      ports: ports
        .filter((x) => x.pillar_id === p.pillar_id)
        .map((x) => ({
          portId: x.port_id,
          code: x.code,
          label: x.label,
          connectorType: x.connector_type,
          ratedPowerW: String(x.rated_power_w),
          sourceId: x.source_id,
          deviceId: x.device_id,
          version: x.version,
          serviceStatus: x.service_status,
          lastSignalAt: iso(x.last_signal_at),
        })),
    })),
  };
}
export async function adminStations(m, actor, query) {
  m.admin(actor);
  const p = page(
    await rows(m.pool, "SELECT station_id,code,name,created_at FROM station"),
    query,
    "station_id",
  );
  return {
    ...p,
    items: p.items.map((s) => ({
      stationId: s.station_id,
      code: s.code,
      name: s.name,
    })),
  };
}
