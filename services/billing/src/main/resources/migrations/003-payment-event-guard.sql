-- step: payment-event-guard
CREATE TABLE IF NOT EXISTS payment_event_guards(source_id VARCHAR(64) NOT NULL,event_id VARCHAR(128) NOT NULL,PRIMARY KEY(source_id,event_id));
