export function createUpstream({ registryUrl, internalKey, fetchImpl = fetch }) {
  const cache = new Map();
  const pending = new Map();
  const last = new Map();
  const cooldown = new Map();
  const traffic = new Map();
  const labels = new Map();
  const paused = new Set();
  let identityUrls = [];
  const available = url => !(cooldown.get(url)>Date.now());
  const enabled = url => !paused.has(labels.get(url));
  const bucket = () => Math.floor(Date.now()/3000)*3000;

  async function discover(service) {
    const res = await fetchImpl(
      `${registryUrl}/internal/v1/registry/services/${service}/instances`,
      { headers: { "X-Internal-Key": internalKey }, signal: AbortSignal.timeout(4000) },
    );
    if (!res.ok) throw new Error("Registry unavailable");
    const body = await res.json();
    if (service === "identity") {
      for (const i of body.instances || []) {
        if (typeof i.baseUrl === "string" && i.instanceId)
          labels.set(i.baseUrl.replace(/\/$/,""),i.instanceId);
      }
    }
    const urls = [...new Set((body.instances || [])
      .map(i => i.baseUrl)
      .filter(url => typeof url === "string" && /^https?:\/\//.test(url))
      .map(url => url.replace(/\/$/, "")))];
    if (!urls.length) throw new Error("No healthy instance");
    if (service==="identity") identityUrls=urls;
    cache.set(service, { urls, expires: Date.now()+5000 });
    return urls;
  }

  async function resolve(service) {
    const cached = cache.get(service);
    if (cached?.expires > Date.now()) return cached.urls;
    if (!pending.has(service)) {
      pending.set(service, discover(service).finally(() => pending.delete(service)));
    }
    return pending.get(service);
  }

  const upstream = async (service, path, options = {}) => {
    const method = options.method || "GET";
    try {
      const urls = await resolve(service);
      const start = (urls.indexOf(last.get(service))+1) % urls.length;
      const ordered = urls.slice(start).concat(urls.slice(0,start));
      let ready = ordered.filter(available);
      if (service==="identity") {
        // Restore routing if the last live target disappears during a demo.
        if (!ready.some(enabled)) paused.clear();
        ready = ready.filter(enabled);
      }
      const candidates = ready.length ? ready : ordered;
      last.set(service, candidates[0]);
      // Never replay a write whose outcome might already have been committed.
      const attempts = method === "GET" ? Math.min(2,candidates.length) : 1;
      const deadline = Date.now()+8000;
      for (let i=0; i<attempts; i++) {
        const url = candidates[i];
        if (service === "identity") {
          if (!enabled(url)) throw new Error("Identity paused during retry");
          const at = bucket();
          for (const t of traffic.keys()) if (t <= at-60000) traffic.delete(t);
          if (!traffic.has(at)) traffic.set(at,new Map());
          const counts = traffic.get(at);
          const id = labels.get(url) || "identity";
          counts.set(id,(counts.get(id)||0)+1);
          options.onDispatch?.(id);
        }
        try {
          const response = await fetchImpl(url+path, {
            method,
            headers: { Accept:"application/json", "X-Internal-Key":internalKey, ...options.headers,
              ...(options.body === undefined ? {} : {"Content-Type":"application/json"}) },
            ...(options.body !== undefined ? {body:JSON.stringify(options.body)} : {}),
            signal: AbortSignal.timeout(Math.max(1,Math.floor((deadline-Date.now())/(attempts-i)))),
            redirect:"error",
          });
          const body = response.status === 204 ? undefined : await response.json();
          if (response.status >= 500) {
            cooldown.set(url, Date.now()+5000);
            cache.delete(service);
            if (i+1 < attempts && [502,503,504].includes(response.status)) continue;
          } else cooldown.delete(url);
          return {status:response.status,body};
        } catch (error) {
          cooldown.set(url,Date.now()+5000);
          cache.delete(service);
          if (i+1 === attempts) throw error;
        }
      }
    } catch (error) {
      console.error(`${service} unavailable:`, error.message);
      return {status:503,body:{code:"DEPENDENCY_UNAVAILABLE",
        message:"Dịch vụ tạm thời chưa sẵn sàng. Vui lòng thử lại với cùng yêu cầu."}};
    }
  };
  upstream.setIdentityEnabled = (id,on) => {
    if (typeof on!=="boolean" || !identityUrls.some(url=>labels.get(url)===id))
      return false;
    if (on) paused.delete(id);
    else {
      if (!identityUrls.some(url=>labels.get(url)!==id && available(url) && enabled(url))) return false;
      paused.add(id);
    }
    return true;
  };
  upstream.resetIdentityRouting = id => {
    paused.delete(id);
    cache.delete("identity");
    for(const [url,label] of labels) if(label===id) cooldown.delete(url);
  };
  upstream.identityTraffic = () => {
    const now = bucket();
    const active = identityUrls.filter(url=>available(url) && enabled(url))
      .map(url=>labels.get(url)||"identity");
    const instances=identityUrls.map(url=>({id:labels.get(url)||"identity",enabled:enabled(url),available:available(url)}));
    return {active, instances, samples:Array.from({length:20},(_,i)=>{
      const at=now-(19-i)*3000;
      return {at,values:Object.fromEntries(traffic.get(at)||[])};
    })};
  };
  return upstream;
}
