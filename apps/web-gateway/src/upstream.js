export function createUpstream({
  registryUrl,
  internalKey,
  fetchImpl = fetch,
}) {
  const cache = new Map();
  async function resolve(service) {
    const cached = cache.get(service);
    if (cached && cached.expires > Date.now()) return cached.baseUrl;
    const res = await fetchImpl(
      `${registryUrl}/internal/v1/registry/services/${service}/instances`,
      {
        headers: { "X-Internal-Key": internalKey },
        signal: AbortSignal.timeout(4000),
      },
    );
    if (!res.ok) throw new Error("Registry unavailable");
    const body = await res.json();
    const instance = body.instances?.find(
      (i) => typeof i.baseUrl === "string" && /^https?:\/\//.test(i.baseUrl),
    );
    if (!instance) throw new Error(`No healthy ${service} instance`);
    cache.set(service, {
      baseUrl: instance.baseUrl.replace(/\/$/, ""),
      expires: Date.now() + 5000,
    });
    return instance.baseUrl.replace(/\/$/, "");
  }
  return async (service, path, options = {}) => {
    try {
      const baseUrl = await resolve(service);
      const response = await fetchImpl(baseUrl + path, {
        method: options.method || "GET",
        headers: {
          Accept: "application/json",
          "X-Internal-Key": internalKey,
          ...options.headers,
          ...(options.body !== undefined
            ? { "Content-Type": "application/json" }
            : {}),
        },
        ...(options.body !== undefined
          ? { body: JSON.stringify(options.body) }
          : {}),
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
      const body = response.status === 204 ? undefined : await response.json();
      if (response.status >= 500) cache.delete(service);
      return { status: response.status, body };
    } catch (error) {
      cache.delete(service);
      console.error(`${service} unavailable:`, error.message);
      return {
        status: 503,
        body: {
          code: "DEPENDENCY_UNAVAILABLE",
          message:
            "Dịch vụ tạm thời chưa sẵn sàng. Vui lòng thử lại với cùng yêu cầu.",
        },
      };
    }
  };
}
