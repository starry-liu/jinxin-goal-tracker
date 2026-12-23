import type { Store } from '../src/server/db/connection.js'
// Test-only rewind to populate the pre-v4 schema using the fixture's actual business records.
export function legacy(db: Store) {
  db.raw.exec(`DROP TABLE weekly_followups;
 DROP TABLE weekly_reflections;
 DROP VIEW effective_snapshots;
 DROP TABLE weekly_snapshot_revisions;
 DROP TABLE period_lock_rules;
 DROP TABLE lock_overrides;
 DROP INDEX roster_order;
 DROP TRIGGER coach_role;
 DROP TRIGGER coach_assignment;
 DROP TRIGGER coach_reassignment;
 DROP TRIGGER require_week_lock;
 DROP TRIGGER check_week_lock;
 ALTER TABLE users DROP COLUMN is_coach;
 ALTER TABLE users DROP COLUMN sort_order;
 ALTER TABLE week_rules DROP COLUMN week_goal_lock_at;
 ALTER TABLE week_rules DROP COLUMN normal_deadline_at;`)
  for (const prefix of ['term_lock', 'month_lock', 'week_goal_lock'])
    for (const suffix of prefix === 'week_goal_lock' ? ['day', 'time'] : ['day', 'time', 'week_no'])
      db.raw.exec('ALTER TABLE module_configs DROP COLUMN ' + prefix + '_' + suffix)
  db.raw.pragma('user_version=3')
}
