-- Distinguish elapsed calendar slots from weeks with a real assessment.
ALTER TABLE week_rules ADD COLUMN is_assessed INTEGER NOT NULL DEFAULT 1 CHECK(is_assessed IN (0,1));
UPDATE week_rules AS w SET is_assessed=0
WHERE sealed_at IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM processed_events e
 WHERE e.event_key=w.term_id||'|'||w.module_code||'|'||w.week_start_date||'|WEEKLY_LOCK|'||cast(round(unixepoch(w.week_lock_at,'subsec')*1000) AS INTEGER)
) AND NOT EXISTS (
 SELECT 1 FROM weekly_snapshots s WHERE s.term_id=w.term_id AND s.module_code=w.module_code AND s.week_start_date=w.week_start_date
);
-- A delivery result and the validity of its business event are independent.
ALTER TABLE notification_logs ADD COLUMN invalidated_at TEXT;
ALTER TABLE notification_logs ADD COLUMN review_conclusion TEXT CHECK(review_conclusion IN ('DELIVERED','NOT_DELIVERED'));
ALTER TABLE notification_logs ADD COLUMN event_detail TEXT;
