import { createDiscovery } from "../../../shared/discovery.mjs";

export function createUpstream({
  registryUrl,
  internalKey,
  fetchImpl = fetch,
}) {
  const call = createDiscovery({ registryUrl, internalKey, fetchImpl });
  return async (service, path, options = {}) => {
    try {
      const replay =
        (options.method || "GET") === "GET" ||
        path === "/internal/v1/sessions/validate" ||
        (path.startsWith("/api/v1/") &&
          !path.startsWith("/api/v1/auth/") &&
          Boolean(options.headers?.["Idempotency-Key"]));
      const response = await call(
        service,
        path,
        {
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
        },
        replay,
      );
      const body = response.status === 204 ? undefined : await response.json();
      return { status: response.status, body };
    } catch (error) {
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
