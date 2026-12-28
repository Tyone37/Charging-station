import { rows, one, json } from "./db.js";

const slotMs = 3000;
const defaultPool = Number(process.env.STATION_POWER_W || 6000);
const limits = JSON.parse(process.env.STATION_LIMITS_W || "{}");
const valid = n => Number.isSafeInteger(n) && n > 0 && n <= 1e9;
if (!valid(defaultPool) || !limits || typeof limits !== "object" || Array.isArray(limits)
    || !Object.values(limits).every(valid)) throw Error("Invalid station power limits (integer watts)");

// Max-min fairness: satisfy small demands first, redistribute the unused watts.
function share(entries, watts) {
  const sorted = [...entries].sort((a,b)=>a.demand-b.demand || a.id.localeCompare(b.id));
  for (const [i,item] of sorted.entries()) {
    item.watts = Math.min(item.demand, Math.floor(watts/(sorted.length-i)));
    watts -= item.watts;
  }
}

export function allocate(ports, overrides=limits, pool=defaultPool) {
  const stations = new Map();
  for (const p of ports) {
    if (!stations.has(p.station_id)) stations.set(p.station_id,{reserved:0,pillars:new Map()});
    const st = stations.get(p.station_id);
    if (p.source_id === "esp-demo") {
      st.reserved += Math.max(7000, Number(p.rated_power_w));
      continue;
    }
    if (!p.session_id) continue;
    const pillars = st.pillars;
    if (!pillars.has(p.pillar_id)) pillars.set(p.pillar_id,{id:p.pillar_id,demand:0,ports:[]});
    const pillar = pillars.get(p.pillar_id);
    const demand = Math.min(3600,Number(p.rated_power_w_snapshot),Number(p.rated_power_w));
    pillar.ports.push({id:p.session_id,source:p.source_id,demand,stationId:p.station_id,pillarId:p.pillar_id});
    pillar.demand += demand;
  }
  const allocations = [], summary = [];
  for (const [stationId,{reserved,pillars}] of stations) {
    const limit = Object.hasOwn(overrides,stationId) ? overrides[stationId] : pool+reserved;
    const grants = [...pillars.values()];
    share(grants, Math.max(0,limit-reserved));
    for (const pillar of grants) {
      share(pillar.ports,pillar.watts);
      allocations.push(...pillar.ports);
    }
    summary.push({stationId,limit,reserved,allocated:grants.reduce((n,p)=>n+p.watts,0)});
  }
  return {allocations,summary};
}

// Both sources receive the same immutable allocation for a given time slot.
// INSERT IGNORE chooses a single winner even across Operations instances.
export async function powerPlans(c,source,now) {
  const start = Math.floor(now/slotMs)*slotMs;
  const plans = [];
  for (const at of [start,start+slotMs]) {
    const read = () => one(c,"SELECT payload FROM power_plan WHERE starts_ms=?",[at]);
    let row = await read();
    if (!row) {
      const ports = await rows(c,`SELECT p.station_id,p.pillar_id,p.source_id,p.rated_power_w,
        s.session_id,s.rated_power_w_snapshot FROM port p
        LEFT JOIN port_hold h ON h.port_id=p.port_id
        LEFT JOIN charging_session s ON s.session_id=h.session_id AND s.stopped_at IS NULL
        AND s.status IN ('START_PENDING','CHARGING','STOP_PENDING','VERIFY_PENDING')
        WHERE p.source_id='esp-demo' OR (h.session_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM iot_telemetry t JOIN maintenance_job j ON j.job_id=t.maintenance_id
          WHERE t.fire_open=TRUE AND j.state IN ('ACTIVE','OUT_OF_SERVICE') AND j.station_id=p.station_id
          AND ((j.target_type='PILLAR' AND j.target_id=p.pillar_id)
            OR (j.target_type='PORT' AND j.target_id=p.port_id))))`);
      await rows(c,"INSERT IGNORE INTO power_plan(starts_ms,payload) VALUES(?,?)",[at,JSON.stringify(allocate(ports))]);
      row = await read();
      await rows(c,"DELETE FROM power_plan WHERE starts_ms<?",[start-60000]);
    }
    const grants = json(row.payload).allocations.filter(a=>a.source===source);
    plans.push({start:at,end:at+slotMs,watts:Object.fromEntries(grants.map(a=>[a.id,a.watts]))});
  }
  return plans;
}

export async function powerSummary(pool,now) {
  const row = await one(pool,"SELECT payload FROM power_plan WHERE starts_ms=?",[Math.floor(now/slotMs)*slotMs]);
  if (!row) return () => undefined;
  const result = new Map(json(row.payload).summary.map(s=>[s.stationId,s]));
  return id=>result.get(id) ?? {limit:Object.hasOwn(limits,id)?limits[id]:defaultPool,reserved:0,allocated:0};
}

export async function pillarHistory(pool,stationId,now) {
  const end = Math.floor(now/slotMs)*slotMs;
  const pillars = await rows(pool,`SELECT DISTINCT p.pillar_id, p.label FROM pillar p
    JOIN port c ON c.pillar_id=p.pillar_id WHERE p.station_id=? AND c.source_id IN ('charger-a','charger-b')
    ORDER BY p.label,p.pillar_id`,[stationId]);
  const labels = Object.fromEntries(pillars.map(p=>[p.pillar_id,p.label]));
  // ESP firmware uses the session rating, not a live wattmeter. Keep it out of A/B grants.
  const esp = await rows(pool,`SELECT p.port_id,p.rated_power_w,s.started_at,s.stopped_at,s.rated_power_w_snapshot
    FROM port p LEFT JOIN charging_session s ON s.port_id=p.port_id
      AND s.started_at <= ? AND (s.stopped_at > ? OR
        (s.stopped_at IS NULL AND s.status IN ('CHARGING','STOP_PENDING','VERIFY_PENDING')))
    WHERE p.station_id=? AND p.source_id='esp-demo'`,
    [new Date(now),new Date(end-19*slotMs),stationId]);
  const devices = new Map(esp.map(p=>[p.port_id,Math.max(7000,Number(p.rated_power_w))]));
  if (devices.size) labels["esp-demo"]="ESP32 (ước tính)";
  const plans = await rows(pool,"SELECT starts_ms,payload FROM power_plan WHERE starts_ms BETWEEN ? AND ?",
    [end-19*slotMs,end]);
  const byTime = new Map(plans.map(p=>[Number(p.starts_ms),json(p.payload)]));
  const samples = Array.from({length:20},(_,i)=>{
    const at=end-(19-i)*slotMs;
    const plan=byTime.get(at);
    if (!plan && !devices.size) return {at,values:null};
    const values=Object.fromEntries(pillars.map(p=>[p.pillar_id,0]));
    for (const a of plan?.allocations ?? []) {
      if (a.stationId===stationId && Object.hasOwn(values,a.pillarId)) values[a.pillarId]+=a.watts;
    }
    if (devices.size) {
      const instant=at===end ? now : at;
      values["esp-demo"]=esp.reduce((total,s)=>total+
        (s.started_at && +s.started_at<=instant && (!s.stopped_at || instant<+s.stopped_at)
          ? Number(s.rated_power_w_snapshot) : 0),0);
    }
    return {at,values,missingAB:!plan};
  });
  const current=byTime.get(end);
  const summary=current?.summary.find(s=>s.stationId===stationId);
  const reserved=summary?.reserved ?? [...devices.values()].reduce((a,b)=>a+b,0);
  const limit=summary?.limit ?? (Object.hasOwn(limits,stationId)?limits[stationId]:defaultPool+reserved);
  const budget=Math.max(0,limit-reserved);
  // Illustration only. It uses the real allocator without creating sessions or commands.
  const demo=[1,2,3,2,1].map(count=>{
    const ports=Array.from({length:count},(_,i)=>({station_id:"preview",pillar_id:String(i),
      session_id:String(i),rated_power_w:7200,rated_power_w_snapshot:7200,source_id:"charger-a"}));
    return allocate(ports,{},budget).allocations.map(a=>a.watts);
  });
  return {stationId,labels,samples,budget,reserved,limit,demo};
}
