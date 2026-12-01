CREATE TABLE IF NOT EXISTS station (
 station_id VARCHAR(128) PRIMARY KEY, name VARCHAR(200) NOT NULL, address VARCHAR(400) NOT NULL,
 latitude DECIMAL(10,7) NOT NULL, longitude DECIMAL(10,7) NOT NULL, service_status VARCHAR(32) NOT NULL DEFAULT 'AVAILABLE', tariff_revision INT NOT NULL DEFAULT 1
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS opening_window (station_id VARCHAR(128) NOT NULL, day_of_week INT NOT NULL, start_minute INT NOT NULL, end_minute INT NOT NULL, PRIMARY KEY(station_id,day_of_week,start_minute), FOREIGN KEY(station_id) REFERENCES station(station_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS station_grant (account_id VARCHAR(128) NOT NULL, station_id VARCHAR(128) NOT NULL, PRIMARY KEY(account_id,station_id), FOREIGN KEY(station_id) REFERENCES station(station_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS port (
 port_id VARCHAR(128) PRIMARY KEY, station_id VARCHAR(128) NOT NULL, label VARCHAR(200) NOT NULL, connector_type VARCHAR(32) NOT NULL,
 rated_power_w BIGINT UNSIGNED NOT NULL, source_id VARCHAR(32) NOT NULL, device_id VARCHAR(128) NOT NULL,
 service_status VARCHAR(32) NOT NULL DEFAULT 'AVAILABLE', last_signal_at DATETIME(6), FOREIGN KEY(station_id) REFERENCES station(station_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS tariff (
 tariff_version VARCHAR(128) PRIMARY KEY, station_id VARCHAR(128) NOT NULL, price_vnd_per_kwh BIGINT UNSIGNED NOT NULL,
 effective_at DATETIME(6) NOT NULL, changed_by VARCHAR(128) NOT NULL, UNIQUE(station_id,effective_at), FOREIGN KEY(station_id) REFERENCES station(station_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS customer_guard (customer_id VARCHAR(128) PRIMARY KEY) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS booking (
 booking_id VARCHAR(128) PRIMARY KEY, booking_code VARCHAR(32) NOT NULL UNIQUE, customer_id VARCHAR(128) NOT NULL,
 port_id VARCHAR(128) NOT NULL, station_id VARCHAR(128) NOT NULL, station_label VARCHAR(200) NOT NULL, port_label VARCHAR(200) NOT NULL,
 start_at DATETIME(6) NOT NULL, end_at DATETIME(6) NOT NULL, status VARCHAR(32) NOT NULL, created_at DATETIME(6) NOT NULL,
 cancellation_reason VARCHAR(200), session_id VARCHAR(128), handover_at DATETIME(6),
 INDEX(customer_id,created_at), INDEX(station_id,created_at), FOREIGN KEY(port_id) REFERENCES port(port_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS booking_slot (
 port_id VARCHAR(128) NOT NULL, customer_id VARCHAR(128) NOT NULL, slot_start DATETIME(6) NOT NULL, booking_id VARCHAR(128) NOT NULL,
 PRIMARY KEY(port_id,slot_start), UNIQUE(customer_id,slot_start), FOREIGN KEY(booking_id) REFERENCES booking(booking_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS charging_session (
 session_id VARCHAR(128) PRIMARY KEY, booking_id VARCHAR(128) NOT NULL, customer_id VARCHAR(128) NOT NULL, station_id VARCHAR(128) NOT NULL,
 port_id VARCHAR(128) NOT NULL, source_id VARCHAR(32) NOT NULL, device_id VARCHAR(128) NOT NULL, status VARCHAR(32) NOT NULL,
 accepted_at DATETIME(6) NOT NULL, started_at DATETIME(6), stopped_at DATETIME(6), finalized_at DATETIME(6), end_at DATETIME(6) NOT NULL,
 tariff_version VARCHAR(128) NOT NULL, price_vnd_per_kwh BIGINT UNSIGNED NOT NULL, pending_reason VARCHAR(128), stop_reason VARCHAR(128),
 last_energy_wh BIGINT UNSIGNED NOT NULL DEFAULT 0, last_meter_at DATETIME(6), final_energy_wh BIGINT UNSIGNED, final_meter_at DATETIME(6),
 handover_at DATETIME(6), needs_review BOOLEAN NOT NULL DEFAULT FALSE,
 open_customer VARCHAR(128) GENERATED ALWAYS AS (CASE WHEN status IN ('START_PENDING','CHARGING','STOP_PENDING','VERIFY_PENDING') THEN customer_id ELSE NULL END) STORED,
 open_port VARCHAR(128) GENERATED ALWAYS AS (CASE WHEN status IN ('START_PENDING','CHARGING','STOP_PENDING','VERIFY_PENDING') THEN port_id ELSE NULL END) STORED,
 used_booking VARCHAR(128) GENERATED ALWAYS AS (CASE WHEN started_at IS NOT NULL THEN booking_id ELSE NULL END) STORED,
 UNIQUE(open_customer), UNIQUE(open_port), UNIQUE(used_booking), INDEX(booking_id), FOREIGN KEY(booking_id) REFERENCES booking(booking_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS port_hold (port_id VARCHAR(128) PRIMARY KEY, session_id VARCHAR(128) NOT NULL UNIQUE, FOREIGN KEY(session_id) REFERENCES charging_session(session_id)) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS device_command (
 command_id VARCHAR(128) PRIMARY KEY, session_id VARCHAR(128) NOT NULL, kind VARCHAR(16) NOT NULL, source_id VARCHAR(32) NOT NULL,
 payload JSON NOT NULL, status VARCHAR(32) NOT NULL DEFAULT 'PENDING', outcome VARCHAR(32), proof JSON, created_at DATETIME(6) NOT NULL,
 UNIQUE(session_id,kind), FOREIGN KEY(session_id) REFERENCES charging_session(session_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS device_event (
 source_id VARCHAR(32) NOT NULL, event_id VARCHAR(128) NOT NULL, payload_hash CHAR(64) NOT NULL, payload JSON NOT NULL,
 received_at DATETIME(6) NOT NULL, response_status INT NOT NULL, response JSON NOT NULL, PRIMARY KEY(source_id,event_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS meter_reading (
 session_id VARCHAR(128) NOT NULL, sequence_no BIGINT UNSIGNED NOT NULL, energy_wh BIGINT UNSIGNED NOT NULL,
 power_w BIGINT UNSIGNED, occurred_at DATETIME(6) NOT NULL, is_final BOOLEAN NOT NULL, PRIMARY KEY(session_id,sequence_no), FOREIGN KEY(session_id) REFERENCES charging_session(session_id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS outbox (
 outbox_id VARCHAR(128) PRIMARY KEY, kind VARCHAR(32) NOT NULL, aggregate_id VARCHAR(128) NOT NULL, payload JSON NOT NULL,
 status VARCHAR(32) NOT NULL DEFAULT 'PENDING', attempts INT NOT NULL DEFAULT 0, next_attempt_at DATETIME(6) NOT NULL,
 lease_token VARCHAR(128), lease_until DATETIME(6), last_error VARCHAR(500), UNIQUE(kind,aggregate_id), INDEX(status,next_attempt_at)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS request_receipt (
 actor VARCHAR(128) NOT NULL, operation VARCHAR(64) NOT NULL, resource_id VARCHAR(128) NOT NULL, idempotency_key VARCHAR(128) NOT NULL,
 payload_hash CHAR(64) NOT NULL, response_status INT NOT NULL, response JSON NOT NULL,
 PRIMARY KEY(actor,operation,resource_id,idempotency_key)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS audit_log (
 audit_id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, occurred_at DATETIME(6) NOT NULL, actor VARCHAR(128) NOT NULL,
 action VARCHAR(100) NOT NULL, resource_id VARCHAR(128) NOT NULL, correlation_id VARCHAR(128), details JSON NOT NULL
) ENGINE=InnoDB;
