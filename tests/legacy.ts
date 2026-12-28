import type { Store } from '../src/server/db/connection.js'
// Test-only rewind to populate the pre-v4 schema using the fixture's actual business records.
export function rewindV5(db: Store) {
  for (const table of [
    'support_requests',
    'partner_pairs',
    'team_moments',
    'legacy_snapshot_goal_map',
    'goal_outcome_revisions',
    'goal_outcomes',
    'snapshot_goal_shares',
    'growth_visions',
    'module_prompts',
    'term_milestones',
    'term_cultures',
  ])
    db.raw.exec('DROP TABLE ' + table)
  db.raw.exec('ALTER TABLE weekly_reflections DROP COLUMN discoveries')
  for (const field of [
    'observation',
    'appreciation',
    'question',
    'suggested_next_step',
    'next_checkin_date',
  ])
    db.raw.exec('ALTER TABLE weekly_followups DROP COLUMN ' + field)
  for (const base of ['term', 'month', 'week'])
    for (const field of [
      'content_share_revision',
      'share_revision',
      'success_criteria',
      'target_value',
      'target_unit',
      'shared_with_partner',
    ])
      db.raw.exec('ALTER TABLE ' + base + '_goals DROP COLUMN ' + field)
  db.raw.exec("delete from system_settings where key like 'brand_%'; pragma user_version=5")
}
export function legacy(db: Store) {
  rewindV5(db)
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
