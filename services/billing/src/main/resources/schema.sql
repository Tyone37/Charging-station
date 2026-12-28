CREATE TABLE IF NOT EXISTS invoice_guards(session_id VARCHAR(128) PRIMARY KEY);
CREATE TABLE IF NOT EXISTS invoices (
 invoice_id VARCHAR(64) PRIMARY KEY, session_id VARCHAR(128) NOT NULL UNIQUE,
 booking_id VARCHAR(128) NOT NULL, station_id VARCHAR(128) NOT NULL, customer_id VARCHAR(128) NOT NULL,
 snapshot_json TEXT NOT NULL, snapshot_hash VARCHAR(64) NOT NULL, total_vnd VARCHAR(32) NOT NULL,
 status VARCHAR(32) NOT NULL, needs_review BOOLEAN NOT NULL DEFAULT FALSE, created_at VARCHAR(40) NOT NULL
);
CREATE TABLE IF NOT EXISTS service_ratings(
 invoice_id VARCHAR(64) PRIMARY KEY,
 score INT NOT NULL CHECK(score BETWEEN 1 AND 6),
 feedback VARCHAR(1000) NOT NULL, submitted_ms BIGINT NOT NULL,
 FOREIGN KEY(invoice_id) REFERENCES invoices(invoice_id)
);
CREATE TABLE IF NOT EXISTS billing_inbox(event_id VARCHAR(128) PRIMARY KEY, session_id VARCHAR(128) NOT NULL, payload_hash VARCHAR(64) NOT NULL, received_at VARCHAR(40) NOT NULL);
CREATE TABLE IF NOT EXISTS conflicts(conflict_id VARCHAR(64) PRIMARY KEY, invoice_id VARCHAR(64), kind VARCHAR(40) NOT NULL, payload_json TEXT NOT NULL, created_at VARCHAR(40) NOT NULL);
CREATE TABLE IF NOT EXISTS payment_attempts(
 attempt_id VARCHAR(64) PRIMARY KEY, invoice_id VARCHAR(64) NOT NULL, status VARCHAR(32) NOT NULL,
 open_invoice_id VARCHAR(64) UNIQUE, payment_ref VARCHAR(128), created_at VARCHAR(40) NOT NULL, verified_at VARCHAR(40),
 FOREIGN KEY(invoice_id) REFERENCES invoices(invoice_id)
);
CREATE TABLE IF NOT EXISTS idempotency_receipts(
 receipt_key VARCHAR(64) PRIMARY KEY, fingerprint VARCHAR(64) NOT NULL, attempt_id VARCHAR(64) NOT NULL,
 FOREIGN KEY(attempt_id) REFERENCES payment_attempts(attempt_id)
);
CREATE TABLE IF NOT EXISTS payment_inbox(event_id VARCHAR(128) PRIMARY KEY, attempt_id VARCHAR(64) NOT NULL, payload_hash VARCHAR(64) NOT NULL, received_at VARCHAR(40) NOT NULL);
CREATE TABLE IF NOT EXISTS collections(invoice_id VARCHAR(64) PRIMARY KEY, attempt_id VARCHAR(64) NOT NULL UNIQUE, payment_ref VARCHAR(128) NOT NULL UNIQUE, amount_vnd VARCHAR(32) NOT NULL, collected_at VARCHAR(40) NOT NULL);
CREATE TABLE IF NOT EXISTS payment_outbox(attempt_id VARCHAR(64) PRIMARY KEY, kind VARCHAR(16) NOT NULL, next_at BIGINT NOT NULL, lease_until BIGINT NOT NULL DEFAULT 0, done BOOLEAN NOT NULL DEFAULT FALSE, failures INT NOT NULL DEFAULT 0, FOREIGN KEY(attempt_id) REFERENCES payment_attempts(attempt_id));
CREATE TABLE IF NOT EXISTS payment_rejections(event_id VARCHAR(128) PRIMARY KEY, code VARCHAR(40) NOT NULL);
CREATE TABLE IF NOT EXISTS payment_terminal_proofs(attempt_id VARCHAR(64) PRIMARY KEY, proof_hash VARCHAR(64) NOT NULL);
CREATE TABLE IF NOT EXISTS wallets(
 customer_id VARCHAR(128) PRIMARY KEY, balance BIGINT NOT NULL DEFAULT 0 CHECK(balance>=0)
);
CREATE TABLE IF NOT EXISTS wallet_entries(
 entry_id VARCHAR(64) PRIMARY KEY, customer_id VARCHAR(128) NOT NULL, amount BIGINT NOT NULL,
 status VARCHAR(16) NOT NULL, created_at BIGINT NOT NULL, next_at BIGINT NOT NULL DEFAULT 0,
 invoice_id VARCHAR(64) UNIQUE, payment_ref VARCHAR(128) UNIQUE, request_hash VARCHAR(64) UNIQUE,
 FOREIGN KEY(customer_id) REFERENCES wallets(customer_id)
);
CREATE TABLE IF NOT EXISTS wallet_notifications(
 entry_id VARCHAR(64) PRIMARY KEY, customer_id VARCHAR(128) NOT NULL,
 notified_at BIGINT NOT NULL, is_read BOOLEAN NOT NULL DEFAULT FALSE,
 FOREIGN KEY(entry_id) REFERENCES wallet_entries(entry_id),
 INDEX wallet_notifications_user(customer_id,notified_at)
);
INSERT IGNORE INTO wallet_notifications(entry_id,customer_id,notified_at)
 SELECT entry_id,customer_id,created_at FROM wallet_entries WHERE status IN ('SUCCEEDED','FAILED');

CREATE TABLE IF NOT EXISTS wallet_security(
 customer_id VARCHAR(128) PRIMARY KEY, state VARCHAR(24) NOT NULL,
 pin_hash VARCHAR(180) NOT NULL, failures INT NOT NULL DEFAULT 0,
 blocked_until BIGINT NOT NULL DEFAULT 0, activated_at BIGINT NOT NULL,
 FOREIGN KEY(customer_id) REFERENCES wallets(customer_id)
);
CREATE TABLE IF NOT EXISTS wallet_audit_logs(
 id VARCHAR(64) PRIMARY KEY, actor VARCHAR(128) NOT NULL, customer_id VARCHAR(128) NOT NULL,
 action_type VARCHAR(40) NOT NULL, reason VARCHAR(256) NOT NULL, recorded BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS wallet_refunds(
 request_id VARCHAR(64) PRIMARY KEY,customer_id VARCHAR(128) NOT NULL,amount BIGINT NOT NULL,
 created_at BIGINT NOT NULL, FOREIGN KEY(customer_id) REFERENCES wallets(customer_id)
);
CREATE TABLE IF NOT EXISTS wallet_refund_allocations(
 entry_id VARCHAR(64) PRIMARY KEY,request_id VARCHAR(64) NOT NULL,original_id VARCHAR(64) NOT NULL,
 provider_id VARCHAR(128) UNIQUE, FOREIGN KEY(entry_id) REFERENCES wallet_entries(entry_id),
 FOREIGN KEY(request_id) REFERENCES wallet_refunds(request_id),
 FOREIGN KEY(original_id) REFERENCES wallet_entries(entry_id)
);
CREATE TABLE IF NOT EXISTS wallet_reminders(
 reminder_id VARCHAR(64) PRIMARY KEY, customer_id VARCHAR(128) NOT NULL, invoice_id VARCHAR(64) NOT NULL,
 notified_at BIGINT NOT NULL, is_read BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS wallet_policy(id INT PRIMARY KEY, minutes_list VARCHAR(64) NOT NULL);
INSERT IGNORE INTO wallet_policy(id,minutes_list) VALUES(1,'15,1440,4320');
CREATE TABLE IF NOT EXISTS wallet_batches(
 batch_id CHAR(64) PRIMARY KEY, customer_id VARCHAR(128) NOT NULL,
 amount BIGINT NOT NULL, invoice_count INT NOT NULL,
 FOREIGN KEY(customer_id) REFERENCES wallets(customer_id)
);

CREATE TABLE IF NOT EXISTS wallet_security_notifications(
 id VARCHAR(64) PRIMARY KEY,customer_id VARCHAR(128) NOT NULL,notified_at BIGINT NOT NULL,
 is_read BOOLEAN NOT NULL DEFAULT FALSE, FOREIGN KEY(customer_id) REFERENCES wallets(customer_id)
);
