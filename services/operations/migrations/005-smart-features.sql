ALTER TABLE charging_session ADD COLUMN initial_soc_pct INT NULL;
ALTER TABLE charging_session ADD COLUMN current_soc_pct INT NULL;
ALTER TABLE charging_session ADD COLUMN target_soc_pct INT NULL;
ALTER TABLE charging_session ADD COLUMN battery_capacity_wh BIGINT UNSIGNED NULL;
ALTER TABLE charging_session ADD COLUMN last_power_w BIGINT UNSIGNED NULL;
ALTER TABLE meter_reading ADD COLUMN soc_pct INT NULL;
CREATE TABLE IF NOT EXISTS booking_waitlist (
  waitlist_id VARCHAR(128) PRIMARY KEY,
  station_id VARCHAR(128) NOT NULL,
  customer_id VARCHAR(128) NOT NULL,
  connector_type VARCHAR(32) NULL,
  start_at DATETIME(6) NOT NULL,
  end_at DATETIME(6) NOT NULL,
  battery_percent INT NOT NULL DEFAULT 50,
  priority_score INT NOT NULL DEFAULT 0,
  status VARCHAR(32) NOT NULL DEFAULT 'WAITING',
  promoted_booking_id VARCHAR(128) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  INDEX idx_waitlist_station_status (station_id, status, priority_score DESC, created_at ASC),
  INDEX idx_waitlist_customer (customer_id, created_at DESC),
  FOREIGN KEY (station_id) REFERENCES station(station_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS user_notification (
  notification_id VARCHAR(128) PRIMARY KEY,
  account_id VARCHAR(128) NOT NULL,
  kind VARCHAR(64) NOT NULL,
  severity VARCHAR(16) NOT NULL DEFAULT 'INFO',
  title VARCHAR(200) NOT NULL,
  message VARCHAR(600) NOT NULL,
  session_id VARCHAR(128) NULL,
  booking_id VARCHAR(128) NULL,
  station_id VARCHAR(128) NULL,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DATETIME(6) NOT NULL,
  INDEX idx_notif_account (account_id, is_read, created_at DESC)
) ENGINE=InnoDB;
