-- Confirmation is a calendar preview. Only activation opens participation.
ALTER TABLE terms ADD COLUMN activated_at TEXT;
ALTER TABLE terms ADD COLUMN switched_at TEXT;
UPDATE terms SET activated_at=coalesce(
  (SELECT min(created_at) FROM audit_logs WHERE action='TERM_SAVE' AND target_id=cast(terms.id AS TEXT)
   AND json_extract(detail_json,'$.changes.isCurrent')=1),
  CASE WHEN is_current=1 THEN updated_at END);
UPDATE terms SET switched_at=coalesce(
  (SELECT max(created_at) FROM audit_logs WHERE action='TERM_SAVE'
   AND json_extract(detail_json,'$.previousCurrent')=terms.id),updated_at)
WHERE activated_at IS NOT NULL AND is_current=0;
CREATE TABLE backup_checks (
  filename TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK(type IN ('MANUAL','SCHEDULED')),
  verified_at TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms REAL NOT NULL
);
CREATE INDEX idx_notify_batch ON notification_logs(json_extract(payload_json,'$.batch'),channel,message_kind,status);
CREATE INDEX idx_period_scope ON participation_periods(term_id,module_code,user_id);
CREATE INDEX idx_snapshot_user ON weekly_snapshots(term_id,module_code,user_id,week_start_date);
