CREATE TABLE IF NOT EXISTS iot_telemetry (
 device_id VARCHAR(128) PRIMARY KEY,
 payload JSON NOT NULL,
 received_at DATETIME(6) NOT NULL,
 fire_open BOOLEAN NOT NULL DEFAULT FALSE,
 maintenance_id VARCHAR(128)
) ENGINE=InnoDB;
