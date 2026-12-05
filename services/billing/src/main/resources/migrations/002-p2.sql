-- step: invoice-version
ALTER TABLE invoices ADD COLUMN version BIGINT NOT NULL DEFAULT 1;
-- step: attempt-version
ALTER TABLE payment_attempts ADD COLUMN version BIGINT NOT NULL DEFAULT 1;
-- step: collection-recorded
ALTER TABLE collections ADD COLUMN recorded_success_at DATETIME(6) NULL;
-- step: collection-basis
ALTER TABLE collections ADD COLUMN recording_basis VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNKNOWN';
-- step: outbox-lease
ALTER TABLE payment_outbox ADD COLUMN lease_token VARCHAR(64) NULL;
-- step: collection-index
CREATE INDEX idx_collection_recorded ON collections(recorded_success_at,invoice_id);
-- step: payment-ref-guard
CREATE TABLE IF NOT EXISTS payment_ref_guards(payment_ref VARCHAR(128) PRIMARY KEY,invoice_id VARCHAR(64) NOT NULL);
-- step: payment-ref-backfill
INSERT INTO payment_ref_guards(payment_ref,invoice_id) SELECT c.payment_ref,c.invoice_id FROM collections c ON DUPLICATE KEY UPDATE invoice_id=payment_ref_guards.invoice_id;
-- step: evidence
CREATE TABLE IF NOT EXISTS payment_evidence(
 evidence_id VARCHAR(64) PRIMARY KEY, source_id VARCHAR(64) NOT NULL, source_event_id VARCHAR(128) NOT NULL,
 attempt_id VARCHAR(64) NOT NULL, invoice_id VARCHAR(64) NOT NULL, payment_ref VARCHAR(128) NOT NULL,
 raw_body TEXT NOT NULL, raw_hash VARCHAR(64) NOT NULL, signature_metadata TEXT NOT NULL,
 sent_at VARCHAR(40) NOT NULL, received_at DATETIME(6) NOT NULL, verification_status VARCHAR(32) NOT NULL,
 outcome VARCHAR(16) NOT NULL, provider_occurred_at VARCHAR(40) NOT NULL,
 UNIQUE(source_id,source_event_id,raw_hash)
);
-- step: reconciliation
CREATE TABLE IF NOT EXISTS payment_reconciliation(
 reconciliation_id VARCHAR(64) PRIMARY KEY, invoice_id VARCHAR(64) NOT NULL, attempt_id VARCHAR(64) NOT NULL,
 evidence_id VARCHAR(64) NOT NULL, actor VARCHAR(128) NOT NULL, decision VARCHAR(16) NOT NULL,
 reason TEXT NOT NULL, prior_version BIGINT NOT NULL, created_at DATETIME(6) NOT NULL
);
-- step: receipt
CREATE TABLE IF NOT EXISTS billing_request_receipt(
 actor VARCHAR(128) NOT NULL, operation VARCHAR(32) NOT NULL, resource_id VARCHAR(64) NOT NULL,
 idempotency_key VARCHAR(128) NOT NULL, payload_hash VARCHAR(64) NOT NULL, response_status INT NOT NULL,
 response_json TEXT NOT NULL, occurred_at DATETIME(6) NOT NULL,
 PRIMARY KEY(actor,operation,resource_id,idempotency_key)
);
-- step: audit
CREATE TABLE IF NOT EXISTS audit_log(
 audit_id BIGINT AUTO_INCREMENT PRIMARY KEY, occurred_at DATETIME(6) NOT NULL, actor VARCHAR(128) NOT NULL,
 action VARCHAR(64) NOT NULL, resource_type VARCHAR(32) NOT NULL, resource_id VARCHAR(128) NOT NULL,
 station_id VARCHAR(128) NULL, result_code VARCHAR(64) NOT NULL, correlation_id VARCHAR(128) NOT NULL
);
-- step: trusted-success-backfill-v1
-- Java backfill: only matching SUCCEEDED attempt/invoice/ref/amount with a valid verified_at UTC.
