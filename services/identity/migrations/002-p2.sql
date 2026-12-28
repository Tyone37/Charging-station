-- step: account-version
ALTER TABLE accounts ADD COLUMN version BIGINT NOT NULL DEFAULT 1;
-- step: account-auth-version
ALTER TABLE accounts ADD COLUMN auth_version BIGINT NOT NULL DEFAULT 1;
-- step: account-station-create
ALTER TABLE accounts ADD COLUMN station_create BOOLEAN NOT NULL DEFAULT FALSE;
-- step: account-audit-read
ALTER TABLE accounts ADD COLUMN audit_read BOOLEAN NOT NULL DEFAULT FALSE;
-- step: account-created-at
ALTER TABLE accounts ADD COLUMN created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6);
-- step: account-updated-at
ALTER TABLE accounts ADD COLUMN updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6);
-- step: session-auth-version
ALTER TABLE auth_sessions ADD COLUMN auth_version BIGINT NOT NULL DEFAULT 1;
-- step: request-guard
CREATE TABLE IF NOT EXISTS admin_request_guard (
  guard_key CHAR(64) PRIMARY KEY
) ENGINE=InnoDB;
-- step: receipts
CREATE TABLE IF NOT EXISTS admin_request_receipt (
  actor VARCHAR(128) NOT NULL, operation VARCHAR(40) NOT NULL,
  resource_id VARCHAR(128) NOT NULL, idempotency_key VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  payload_hash CHAR(64) NOT NULL, fingerprint_key_id VARCHAR(80) NOT NULL,
  response_status INT NOT NULL, response_json JSON NOT NULL,
  occurred_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  PRIMARY KEY(actor,operation,resource_id,idempotency_key)
) ENGINE=InnoDB;
-- step: audit
CREATE TABLE IF NOT EXISTS audit_log (
  audit_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  occurred_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  actor VARCHAR(128) NOT NULL, action VARCHAR(80) NOT NULL,
  resource_type VARCHAR(40) NOT NULL, resource_id VARCHAR(128) NOT NULL,
  result_code VARCHAR(60) NOT NULL, correlation_id VARCHAR(128) NOT NULL,
  details_json JSON NULL, INDEX audit_page(occurred_at,audit_id)
) ENGINE=InnoDB;
