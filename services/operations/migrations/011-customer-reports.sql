CREATE TABLE IF NOT EXISTS customer_incident_report (
  report_id VARCHAR(64) NOT NULL PRIMARY KEY,
  session_id VARCHAR(64) NOT NULL,
  booking_id VARCHAR(64) NOT NULL,
  station_id VARCHAR(64) NOT NULL,
  pillar_id VARCHAR(64) NULL,
  port_id VARCHAR(64) NOT NULL,
  customer_id VARCHAR(64) NOT NULL,
  category VARCHAR(48) NOT NULL,
  description VARCHAR(500) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'OPEN',
  manager_account_id VARCHAR(64) NULL,
  manager_reply VARCHAR(500) NULL,
  action_taken VARCHAR(64) NULL,
  acknowledged_at DATETIME(6) NULL,
  resolved_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  INDEX idx_cir_station_status (station_id, status, created_at),
  INDEX idx_cir_session (session_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS iot_notice (
  device_id VARCHAR(64) NOT NULL PRIMARY KEY,
  notice_id VARCHAR(64) NOT NULL,
  line1 VARCHAR(32) NOT NULL,
  line2 VARCHAR(32) NOT NULL,
  tone VARCHAR(16) NOT NULL DEFAULT 'INFO',
  expires_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
