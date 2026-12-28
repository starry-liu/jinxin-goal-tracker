import type { Store } from '../src/server/db/connection.js'
// Test-only rewind to populate the pre-v4 schema using the fixture's actual business records.
export function rewindV6(db: Store) {
  // Project the explicitly chosen fixture class back to the columns used by v6.
  const t = db.one('select id from terms where is_current=1')?.id
  if (t) {
    db.run(
      'update users set is_student=m.is_student,is_coach=m.is_coach,sort_order=m.sort_order from term_members m where m.user_id=users.id and m.term_id=?',
      t,
    )
    db.run(
      'insert or ignore into module_directors(user_id,module_code,created_at) select user_id,module_code,created_at from term_module_directors where term_id=?',
      t,
    )
    const cols = db
      .all('pragma table_info(module_configs)')
      .map((x) => x.name)
      .filter((k) => k !== 'module_code')
    db.run(
      'update module_configs set ' +
        cols.map((k) => k + '=m.' + k).join(',') +
        ' from term_module_configs m where m.term_id=? and module_configs.module_code=m.module_code',
      t,
    )
    db.run(
      'insert or replace into module_prompts select module_code,prompts_enabled,goal_prompt,criteria_prompt,example,updated_at from term_module_prompts where term_id=?',
      t,
    )
  }
  for (const name of [
    'class_users',
    'current_directors',
    'active_class_directors',
    'current_module_configs',
  ])
    db.raw.exec('drop view ' + name)
  for (const name of [
    'term_member_events',
    'term_module_directors',
    'term_members',
    'term_features',
    'term_module_prompts',
    'term_module_configs',
    'migration_issues',
  ])
    db.raw.exec('drop table ' + name)
  db.raw.exec('alter table week_goals drop column no_action_needed; pragma user_version=6')
}
export function rewindV5(db: Store) {
  rewindV6(db)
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
