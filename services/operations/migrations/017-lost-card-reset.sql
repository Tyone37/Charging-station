ALTER TABLE lost_card ADD COLUMN loss_id INT UNSIGNED NOT NULL AUTO_INCREMENT UNIQUE;
ALTER TABLE lost_card ADD COLUMN customer_id VARCHAR(128) NULL;
UPDATE lost_card l JOIN iot_card c ON c.card_hash=l.card_hash SET l.customer_id=c.customer_id WHERE c.status='LOST';
UPDATE lost_card l JOIN (SELECT requested_at, MIN(customer_id) AS customer_id FROM card_profile WHERE request_type='LOST' GROUP BY requested_at HAVING COUNT(*)=1) p ON l.reported_at=p.requested_at SET l.customer_id=p.customer_id WHERE l.customer_id IS NULL;
