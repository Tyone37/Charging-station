ALTER TABLE charging_session ADD COLUMN rated_power_w_snapshot BIGINT UNSIGNED NULL;
UPDATE charging_session s JOIN port p ON p.port_id=s.port_id SET s.rated_power_w_snapshot=p.rated_power_w WHERE s.rated_power_w_snapshot IS NULL;
