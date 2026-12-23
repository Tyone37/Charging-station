// A caller owns its cache. Only replay requests whose contract allows it.
export function createDiscovery({
  registryUrl,
  internalKey,
  fetchImpl = fetch,
  now = Date.now,
}) {
  const cache = new Map();
  async function resolve(service, deadline) {
    const cached = cache.get(service);
    if (cached?.until > now()) return cached;
    const response = await fetchImpl(
      registryUrl + "/internal/v1/registry/services/" + service + "/instances",
      {
        headers: { "X-Internal-Key": internalKey },
        signal: AbortSignal.any([deadline, AbortSignal.timeout(2500)]),
        redirect: "error",
      },
    );
    if (!response.ok) throw new Error("Registry unavailable");
    const { instances } = await response.json();
    const urls = new Set();
    let until = now() + 5000;
    for (const { baseUrl, expiresAt } of instances) {
      const expiry = expiresAt == null ? until : Date.parse(expiresAt);
      if (!(expiry > now()) || !/^https?:\/\/[^/]+\/?$/.test(baseUrl)) continue;
      urls.add(baseUrl.replace(/\/$/, ""));
      until = Math.min(until, expiry);
    }
    if (!urls.size) throw new Error("No ready " + service + " instance");
    const entry = { urls: [...urls], until, index: 0, failed: new Set() };
    cache.set(service, entry);
    return entry;
  }

  return async function call(service, path, options = {}, replay = false) {
    const deadline = AbortSignal.timeout(8500);
    const entry = await resolve(service, deadline);
    // Keep failed addresses out of subsequent requests until this lookup expires.
    const targets = entry.urls.filter((url) => !entry.failed.has(url));
    if (!targets.length) throw new Error("No ready " + service + " instance");
    const start = entry.index++ % targets.length;
    const count = replay ? Math.min(2, targets.length) : 1;
    function failed(base) {
      entry.failed.add(base);
      if (entry.failed.size === entry.urls.length && cache.get(service) === entry)
        cache.delete(service);
    }
    for (let i = 0; i < count; i++) {
      const base = targets[(start + i) % targets.length];
      try {
        const response = await fetchImpl(base + path, {
          ...options,
          redirect: "error",
          signal: AbortSignal.any([
            deadline,
            AbortSignal.timeout(count > 1 ? 3500 : 6000),
          ]),
        });
        if (response.status < 500) return response;
        failed(base);
        if (i + 1 === count) return response;
        await response.body?.cancel();
      } catch (error) {
        failed(base);
        if (deadline.aborted || i + 1 === count) throw error;
      }
    }
  };
}
