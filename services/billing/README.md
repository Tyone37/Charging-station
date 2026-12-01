# Billing

Java 21 / Spring Boot, port 8081. Run `./mvnw verify` (Windows: `mvnw.cmd verify`). The local unit/integration suite uses H2 in MySQL compatibility mode; the composed application uses its own MySQL schema and credentials.

Required environment: `INTERNAL_KEY`, `PAYMENT_KEY` (at least 32 characters), `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`. Optional: `JDBC_URL`, `PORT`, `PAYMENT_URL`, `REGISTRY_URL`, `BASE_URL`, `INSTANCE_ID`, `REGISTRY_BILLING_KEY`, `REGISTRY_HEARTBEAT_MS`, `PAYMENT_RETRY_MS`, `PAYMENT_LEASE_MS`, `SOURCE_MAX_SKEW_SECONDS`, `WORKER_ENABLED`.

`schema.sql` runs on every startup using only the service account. It bootstraps the owned schema idempotently. The schema must already exist. Future incompatible schema evolution must use a numbered migration rather than changing existing table definitions.

The public endpoints below require the gateway's `X-Internal-Key`, `X-Account-Id`, and `X-Role: CUSTOMER` context. The gateway validates session ownership with Operations before presenting invoice state for a session with no invoice.

- `GET /health` is public and returns `{status:"ok",service:"billing"}`.
- `GET /api/v1/sessions/{id}/invoice` returns `{invoiceState:"AVAILABLE",invoice}` or `PENDING_CREATION` when absent.
- `POST /api/v1/invoices/{id}/payment-attempts` requires `Idempotency-Key`, accepts an empty JSON object, returns `202 {attemptId,status:"PENDING"}`. A receipt remains immutable even when the current attempt status changes.
- `GET /api/v1/invoices/{id}/payment-attempts` returns `{paymentAttempts:[{attemptId,invoiceId,status,createdAt,verifiedAt,paymentRef}]}`.
- `PUT /internal/v1/invoices/by-session/{id}` accepts the exact `SessionFinalized.v1` contract; returns the invoice directly, with 201 on creation or 200 on equivalent replay. It authenticates `X-Internal-Key`.
- `GET /internal/v1/billing/by-session/{id}?bookingId=...&stationId=...` authenticates internal key and trusted actor context. It validates both supplied links. Customers also need ownership; MANAGER/OPERATOR context is accepted only after the gateway validates Operations station scope. Returns `{invoice:null}` or `{invoice,paymentAttempts}`.
- `POST /internal/v1/payment-results` accepts the payment proof contract, authenticating `X-Source-Id: payment`, `X-Sent-At` and `X-Signature`. The signature is HMAC-SHA256 of timestamp + newline + method + newline + path + newline + exact UTF-8 body. Results are acknowledged only after commit.

Invoice JSON contains every immutable snapshot field except transport event/correlation identifiers, plus `invoiceId`, `totalVnd`, `status`, `needsReview`, and `createdAt`. All energy, tariff, and money values are decimal strings. Totals use HALF_UP once on energyWh * priceVndPerKwh / 1000.

Invoice locks serialize attempts, a nullable unique open-invoice key blocks concurrent open attempts, and collection uniqueness blocks a second collection or reused payment reference. Durable inboxes, idempotency receipts, immutable terminal proof hashes and rejected-event receipts preserve responses and quarantine conflicting evidence. The leased MySQL outbox commits before network I/O; it sends stable attempt IDs to the payment simulator, verifies signed PUT/GET responses, and queries after a lost response. Missing query results cause an idempotent resend. Process restarts recover expired leases.

Tables: `invoice_guards`, `invoices`, `billing_inbox`, `conflicts`, `payment_attempts`, `idempotency_receipts`, `payment_inbox`, `payment_rejections`, `payment_terminal_proofs`, `collections`, `payment_outbox`.
