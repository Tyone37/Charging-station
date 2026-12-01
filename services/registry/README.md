# Registry

Java 21 / Spring Boot, port 8082. Run `./mvnw verify` (Windows: `mvnw.cmd verify`).

Required: `INTERNAL_KEY`. Optional: `PORT`, `REGISTRY_TTL_MS` (default 30000), `REGISTRY_IDENTITY_KEY`, `REGISTRY_OPERATIONS_KEY`, `REGISTRY_BILLING_KEY`.

- `GET /health` is public and returns `{status:"ok",service:"registry"}`.
- `PUT /internal/v1/registry/services/{name}/instances/{instanceId}` accepts `{baseUrl}`, renews server-owned TTL, and returns `{registered:true,instanceId}`.
- `DELETE` at the same URL removes an instance and returns 204.
- `GET /internal/v1/registry/services/{name}/instances` returns `{instances:[{instanceId,baseUrl,expiresAt}]}` for live instances, sorted by ID.

All registry endpoints require `X-Internal-Key`. Lookup uses the shared key. Registration/deletion uses the service-specific key if configured, otherwise the shared demo key. Only identity, operations, and billing may register. Instance IDs and HTTP(S) URLs are validated. Credentials, queries and fragments are rejected in base URLs.

Registry state is ephemeral and thread-safe. Services must heartbeat after restart. Expired entries are excluded at lookup time and cleaned every second. TTL is measured from receipt, with no caller-supplied expiry.
