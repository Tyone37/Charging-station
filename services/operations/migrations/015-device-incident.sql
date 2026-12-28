CREATE TABLE IF NOT EXISTS device_incident (
  job_id VARCHAR(128) PRIMARY KEY,
  kind VARCHAR(64) NOT NULL,
  port_id VARCHAR(128) NULL
) ENGINE=InnoDB;

INSERT IGNORE INTO device_incident(job_id,kind)
SELECT job_id,CASE WHEN reason LIKE 'Phát hiện ngắn mạch%' THEN 'SHORT_CIRCUIT' ELSE 'FIRE' END
FROM maintenance_job
WHERE mode='MAINTENANCE' AND target_type IN ('PILLAR','PORT')
AND (reason LIKE 'Phát hiện ngắn mạch tại cổng %. Đã vô hiệu hóa cả trụ để kiểm tra an toàn.'
  OR reason LIKE 'Phát hiện lửa tại cổng %. Đã vô hiệu hóa cả trụ để kiểm tra an toàn.'
  OR reason IN ('Phát hiện ngắn mạch. Kiểm tra an toàn trước khi phục hồi.','Phát hiện lửa. Kiểm tra an toàn trước khi phục hồi.'));
