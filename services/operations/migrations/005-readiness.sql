ALTER TABLE incident ADD KEY incident_port(port_id,status);
ALTER TABLE maintenance_job ADD KEY maintenance_queue(state,job_id);
ALTER TABLE booking ADD KEY expiry_queue(status,booking_id,end_at);
ALTER TABLE outbox ADD KEY delivery_queue(kind,status,next_attempt_at);
UPDATE port p JOIN binding_revision r ON r.singleton=1 JOIN incident i ON i.port_id=p.port_id JOIN incident_issue x ON x.incident_id=i.incident_id JOIN charging_session s ON s.session_id=i.session_id SET r.revision=r.revision+1,p.service_status='FAULT',p.version=p.version+1 WHERE x.status='OPEN' AND x.code='DEVICE_FAULT' AND p.service_status='AVAILABLE' AND p.device_id=s.device_id AND p.source_id=s.source_id;
