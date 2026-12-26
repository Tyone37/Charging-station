CREATE TABLE IF NOT EXISTS iot_completion_receipt (
 device_id VARCHAR(128) NOT NULL,
 session_id VARCHAR(128) NOT NULL,
 PRIMARY KEY(device_id,session_id)
) ENGINE=InnoDB;
