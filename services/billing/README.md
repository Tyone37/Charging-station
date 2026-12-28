# Billing

Java 21 / Spring Boot, port 8081. Run `./mvnw verify` (Windows: `mvnw.cmd verify`). The local unit/integration suite uses H2 in MySQL compatibility mode; the composed application uses its own MySQL schema and credentials.

Required environment: `INTERNAL_KEY`, `PAYMENT_KEY` (at least 32 characters), `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`. Optional: `JDBC_URL`, `PORT`, `PAYMENT_URL`, `OPERATIONS_URL` (default `http://operations:3002`), `REGISTRY_URL`, `BASE_URL`, `INSTANCE_ID`, `REGISTRY_BILLING_KEY`, `REGISTRY_HEARTBEAT_MS`, `PAYMENT_RETRY_MS`, `PAYMENT_LEASE_MS`, `SOURCE_MAX_SKEW_SECONDS`, `WORKER_ENABLED`.

`schema.sql` bootstraps the P1 tables idempotently. The schema must already exist. `BillingMigrations` then applies `migrations/002-p2.sql` and `003-payment-event-guard.sql` under a MySQL advisory lock before the service can start. Version and step checksums reject changed migration contents. Each DDL step is independently resumable because MySQL DDL commits implicitly. Existing invoice/session IDs, snapshots and receipts are preserved. Historical collection dates are backfilled only from a matching SUCCEEDED attempt's valid `verified_at`; incomplete history stays `LEGACY_UNKNOWN`.

The public endpoints below require the gateway's `X-Internal-Key`, `X-Account-Id`, and `X-Role: CUSTOMER` context. The gateway validates session ownership with Operations before presenting invoice state for a session with no invoice.

- `GET /health` is public and returns `{status:"ok",service:"billing"}`.
- `GET /api/v1/sessions/{id}/invoice` returns `{invoiceState:"AVAILABLE",invoice}` or `PENDING_CREATION` when absent.
- `POST /api/v1/invoices/{id}/payment-attempts` requires `Idempotency-Key`, accepts an empty JSON object, returns `202 {attemptId,status:"PENDING"}`. A receipt remains immutable even when the current attempt status changes.
- `GET /api/v1/invoices/{id}/payment-attempts` returns `{paymentAttempts:[{attemptId,invoiceId,status,createdAt,verifiedAt,paymentRef}]}`.
- `PUT /internal/v1/invoices/by-session/{id}` accepts the exact `SessionFinalized.v1` contract; returns the invoice directly, with 201 on creation or 200 on equivalent replay. It authenticates `X-Internal-Key`.
- `GET /internal/v1/billing/by-session/{id}?bookingId=...&stationId=...` authenticates internal key and trusted actor context. It validates both supplied links. Customers also need ownership; managers need a current Operations station grant checked by Billing itself. Returns `{invoice:null}` or `{invoice,paymentAttempts}`. Invoice and attempt JSON include `version`.
- `POST /internal/v1/payment-results` accepts the payment proof contract, authenticating `X-Source-Id: payment`, `X-Sent-At` and `X-Signature`. The signature is HMAC-SHA256 of timestamp + newline + method + newline + path + newline + exact UTF-8 body. Results are acknowledged only after commit.

Invoice JSON contains every immutable snapshot field except transport event/correlation identifiers, plus `invoiceId`, `totalVnd`, `status`, `needsReview`, and `createdAt`. All energy, tariff, and money values are decimal strings. Totals use HALF_UP once on energyWh \* priceVndPerKwh / 1000.

Invoice locks serialize attempts, a nullable unique open-invoice key blocks concurrent open attempts, and collection uniqueness blocks a second collection or reused payment reference. Durable inboxes, idempotency receipts, immutable terminal proof hashes and rejected-event receipts preserve responses and quarantine conflicting evidence. The leased MySQL outbox commits before network I/O; it sends stable attempt IDs to the payment simulator, verifies signed PUT/GET responses, and queries after a lost response. Missing query results cause an idempotent resend. Process restarts recover expired leases.

Tables: `invoice_guards`, `invoices`, `billing_inbox`, `conflicts`, `payment_attempts`, `idempotency_receipts`, `payment_inbox`, `payment_rejections`, `payment_terminal_proofs`, `collections`, `payment_outbox`.

P2 manager routes require the same trusted context with `X-Role: MANAGER`; ADMIN has no implicit operating or reconciliation rights. Billing calls Operations with `X-Service-Name: billing` for current station grants and fails closed if that service is unavailable.

- `GET /api/v1/operator/collections/summary?from=2026-12-04&to=2026-12-04&stationId=...` uses inclusive Vietnamese dates converted to a half-open UTC interval. Omitting stationId uses all currently authorized stations. It sums unique positive collections by their first local verification time and returns exact decimal VND strings, groups and counts. Unknown legacy dates in any scoped station set `complete=false` and `legacyUnknownCount`, even when their period cannot be determined.
- `POST /api/v1/operator/payment-attempts/{id}/evidence/refresh` requires `Idempotency-Key` and `{expectedInvoiceVersion,expectedAttemptVersion,reason}`. It only GETs that existing attempt from the payment source, verifies its HMAC, and stores immutable evidence. A missing result is UNKNOWN; it does not create a charge, another attempt, or a manual conclusion.
- `POST /api/v1/operator/payment-attempts/{id}/reconcile` additionally accepts `evidenceId` and `decision: SUCCEEDED|FAILED`. Both routes require the current `can_verify_payment` grant on the invoice's actual station. Reconciliation uses the callback/worker proof engine, rejects missing/mismatched/conflicting evidence, and stores its receipt and audit atomically. A verified failure is required before a new payment attempt is allowed. Receipt replays recheck permission before returning the original response.
- `GET /internal/v1/audit?from=<instant>&to=<instant>` accepts optional actorId/action/resourceId/stationId and limit/cursor. Only `X-Service-Name: gateway`, ADMIN and `X-Audit-Read: true` can read it. It returns metadata only, sorted by occurredAt/auditId ascending, with an opaque nextCursor. Reasons, raw evidence and signatures are never returned.

Billing transactions use READ COMMITTED and explicit payment-event → invoice → attempt locks; durable provider-reference guards also serialize reference reuse across invoices. The event guard is shared by callback, worker, refresh and reconciliation, so conflicting source event IDs across different invoices retain both evidence records and produce a business conflict. This lets a request that waited for a lock observe the winning writer's evidence and receipt. Workers compare lease tokens and `done=false` before scheduling a retry or completing a delivery, so late responses cannot reopen a reconciled attempt or overwrite another worker's lease. `recorded_success_at` is set only when Billing first verifies success and never moves on replay; `collected_at` preserves the provider's time.

The default Maven suite runs P1 and P2 against H2 and skips the four MySQL-only migration tests. To run the same P2 concurrency tests against a dedicated MySQL/InnoDB instance as well as the populated-P1 upgrade tests:

```powershell
$env:BILLING_MYSQL_TEST = '1'
$env:BILLING_TEST_JDBC_URL = 'jdbc:mysql://127.0.0.1:3308/billing_tests?useSSL=false&allowPublicKeyRetrieval=true&connectionTimeZone=UTC'
$env:BILLING_UPGRADE_JDBC_URL = 'jdbc:mysql://127.0.0.1:3308/billing_upgrade?useSSL=false&allowPublicKeyRetrieval=true&connectionTimeZone=UTC'
$env:BILLING_TEST_DB_USER = 'billing_app'
$env:BILLING_TEST_DB_PASSWORD = 'local_billing_only'
.\mvnw.cmd verify
```

Create `billing_tests` and the separate `billing_upgrade` test databases and grant the test account both schemas first. The upgrade test checks that its database is named `billing_upgrade`. Use isolated databases: the tests create business fixtures and exercise migration restart/checksum recovery. MySQL-only skips do not count as verification of actual SQL behavior.
