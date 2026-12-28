-- No term or module is populated by this migration.
CREATE TABLE term_cultures (
  term_id INTEGER PRIMARY KEY REFERENCES terms(id),
  term_code TEXT NOT NULL DEFAULT '',
  team_nickname TEXT NOT NULL DEFAULT '',
  team_manifesto TEXT NOT NULL DEFAULT '',
  shared_vision TEXT NOT NULL DEFAULT '',
  partner_label TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE term_milestones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  term_id INTEGER NOT NULL REFERENCES terms(id),
  title TEXT NOT NULL CHECK(trim(title)<>''),
  start_date TEXT NOT NULL CHECK(date(start_date) IS start_date),
  end_date TEXT NOT NULL CHECK(date(end_date) IS end_date AND end_date>=start_date),
  sort_order INTEGER NOT NULL,
  description TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX milestones_order ON term_milestones(term_id,sort_order,id);
CREATE TABLE module_prompts (
  module_code TEXT PRIMARY KEY REFERENCES module_configs(module_code),
  prompts_enabled INTEGER NOT NULL DEFAULT 1 CHECK(prompts_enabled IN (0,1)),
  goal_prompt TEXT NOT NULL,
  criteria_prompt TEXT NOT NULL,
  example TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE growth_visions (
  term_id INTEGER NOT NULL REFERENCES terms(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  content TEXT NOT NULL DEFAULT '',
  shared_with_partner INTEGER NOT NULL DEFAULT 0 CHECK(shared_with_partner IN (0,1)),
  revision INTEGER NOT NULL CHECK(revision>0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(term_id,user_id)
) STRICT;

ALTER TABLE term_goals ADD COLUMN success_criteria TEXT NOT NULL DEFAULT '';
ALTER TABLE term_goals ADD COLUMN target_value REAL;
ALTER TABLE term_goals ADD COLUMN target_unit TEXT NOT NULL DEFAULT '';
ALTER TABLE term_goals ADD COLUMN shared_with_partner INTEGER NOT NULL DEFAULT 0 CHECK(shared_with_partner IN (0,1));

ALTER TABLE month_goals ADD COLUMN success_criteria TEXT NOT NULL DEFAULT '';
ALTER TABLE month_goals ADD COLUMN target_value REAL;
ALTER TABLE month_goals ADD COLUMN target_unit TEXT NOT NULL DEFAULT '';
ALTER TABLE month_goals ADD COLUMN shared_with_partner INTEGER NOT NULL DEFAULT 0 CHECK(shared_with_partner IN (0,1));

ALTER TABLE week_goals ADD COLUMN success_criteria TEXT NOT NULL DEFAULT '';
ALTER TABLE week_goals ADD COLUMN target_value REAL;
ALTER TABLE week_goals ADD COLUMN target_unit TEXT NOT NULL DEFAULT '';
ALTER TABLE week_goals ADD COLUMN shared_with_partner INTEGER NOT NULL DEFAULT 0 CHECK(shared_with_partner IN (0,1));

CREATE TABLE snapshot_goal_shares (
  term_id INTEGER NOT NULL REFERENCES terms(id),
  module_code TEXT NOT NULL REFERENCES module_configs(module_code),
  user_id INTEGER NOT NULL REFERENCES users(id),
  goal_level TEXT NOT NULL CHECK(goal_level IN ('L1','L2','L3')),
  period_key TEXT NOT NULL CHECK(
    (goal_level='L1' AND period_key='') OR
    (goal_level='L2' AND strftime('%Y-%m',period_key||'-01') IS period_key) OR
    (goal_level='L3' AND date(period_key) IS period_key AND strftime('%w',period_key)='1')),
  goal_id INTEGER NOT NULL CHECK(goal_id>0),
  shared_with_partner INTEGER NOT NULL CHECK(shared_with_partner IN (0,1)),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(term_id,module_code,user_id,goal_level,period_key,goal_id)
) STRICT;
CREATE TABLE goal_outcomes (
  term_id INTEGER NOT NULL REFERENCES terms(id),
  module_code TEXT NOT NULL REFERENCES module_configs(module_code),
  user_id INTEGER NOT NULL REFERENCES users(id),
  goal_level TEXT NOT NULL CHECK(goal_level IN ('L1','L2','L3')),
  period_key TEXT NOT NULL CHECK(
    (goal_level='L1' AND period_key='') OR
    (goal_level='L2' AND strftime('%Y-%m',period_key||'-01') IS period_key) OR
    (goal_level='L3' AND date(period_key) IS period_key AND strftime('%w',period_key)='1')),
  goal_id INTEGER NOT NULL CHECK(goal_id>0),
  revision INTEGER NOT NULL CHECK(revision>0),
  outcome_status TEXT NOT NULL CHECK(outcome_status IN ('UNRECORDED','ACHIEVED','PARTIAL','NOT_YET','PENDING_CONFIRM')),
  actual_outcome TEXT NOT NULL DEFAULT '',
  actual_value REAL,
  actual_unit TEXT NOT NULL DEFAULT '',
  occurred_date TEXT CHECK(occurred_date IS NULL OR date(occurred_date) IS occurred_date),
  evidence_note TEXT NOT NULL DEFAULT '',
  next_step_note TEXT NOT NULL DEFAULT '',
  reflection_week_start TEXT,
  shared_with_partner INTEGER NOT NULL DEFAULT 0 CHECK(shared_with_partner IN (0,1)),
  recorded_at TEXT NOT NULL,
  recorded_by INTEGER NOT NULL REFERENCES users(id),
  author_role TEXT NOT NULL CHECK(author_role IN ('STUDENT','DIRECTOR')),
  is_post_seal INTEGER NOT NULL CHECK(is_post_seal IN (0,1)),
  goal_content_snapshot TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  goal_deleted_at TEXT,
  PRIMARY KEY(term_id,module_code,user_id,goal_level,period_key,goal_id)
) STRICT;
CREATE TABLE goal_outcome_revisions (
  term_id INTEGER NOT NULL REFERENCES terms(id),
  module_code TEXT NOT NULL REFERENCES module_configs(module_code),
  user_id INTEGER NOT NULL REFERENCES users(id),
  goal_level TEXT NOT NULL CHECK(goal_level IN ('L1','L2','L3')),
  period_key TEXT NOT NULL CHECK(
    (goal_level='L1' AND period_key='') OR
    (goal_level='L2' AND strftime('%Y-%m',period_key||'-01') IS period_key) OR
    (goal_level='L3' AND date(period_key) IS period_key AND strftime('%w',period_key)='1')),
  goal_id INTEGER NOT NULL CHECK(goal_id>0),
  revision INTEGER NOT NULL CHECK(revision>0),
  outcome_status TEXT NOT NULL CHECK(outcome_status IN ('UNRECORDED','ACHIEVED','PARTIAL','NOT_YET','PENDING_CONFIRM')),
  actual_outcome TEXT NOT NULL DEFAULT '',
  actual_value REAL,
  actual_unit TEXT NOT NULL DEFAULT '',
  occurred_date TEXT CHECK(occurred_date IS NULL OR date(occurred_date) IS occurred_date),
  evidence_note TEXT NOT NULL DEFAULT '',
  next_step_note TEXT NOT NULL DEFAULT '',
  reflection_week_start TEXT,
  shared_with_partner INTEGER NOT NULL DEFAULT 0 CHECK(shared_with_partner IN (0,1)),
  recorded_at TEXT NOT NULL,
  recorded_by INTEGER NOT NULL REFERENCES users(id),
  author_role TEXT NOT NULL CHECK(author_role IN ('STUDENT','DIRECTOR')),
  is_post_seal INTEGER NOT NULL CHECK(is_post_seal IN (0,1)),
  goal_content_snapshot TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  PRIMARY KEY(term_id,module_code,user_id,goal_level,period_key,goal_id,revision),
  FOREIGN KEY(term_id,module_code,user_id,goal_level,period_key,goal_id) REFERENCES goal_outcomes(term_id,module_code,user_id,goal_level,period_key,goal_id)
) STRICT;
CREATE TRIGGER outcome_no_replace BEFORE INSERT ON goal_outcome_revisions
WHEN EXISTS (SELECT 1 FROM goal_outcome_revisions WHERE term_id=NEW.term_id
 AND module_code=NEW.module_code AND user_id=NEW.user_id AND goal_level=NEW.goal_level
 AND period_key=NEW.period_key AND goal_id=NEW.goal_id AND revision=NEW.revision)
BEGIN SELECT RAISE(ABORT,'immutable outcome revision'); END;
CREATE TRIGGER outcome_no_update BEFORE UPDATE ON goal_outcome_revisions BEGIN
  SELECT RAISE(ABORT,'immutable outcome revision');
END;
CREATE TRIGGER outcome_no_delete BEFORE DELETE ON goal_outcome_revisions BEGIN
  SELECT RAISE(ABORT,'immutable outcome revision');
END;

-- A v5 local ID belongs to one continuous run of revisions of one snapshot.
-- Revision zero is the immutable original. Runs starting there keep their live ID.
CREATE TABLE legacy_snapshot_goal_map (
  snapshot_id INTEGER NOT NULL REFERENCES weekly_snapshots(id),
  goal_level TEXT NOT NULL CHECK(goal_level IN ('L1','L2')),
  local_goal_id INTEGER NOT NULL CHECK(local_goal_id>0),
  first_revision INTEGER NOT NULL CHECK(first_revision>0),
  last_revision INTEGER NOT NULL CHECK(last_revision>=first_revision),
  canonical_goal_id INTEGER NOT NULL UNIQUE CHECK(canonical_goal_id>0),
  PRIMARY KEY(snapshot_id,goal_level,local_goal_id,first_revision)
) STRICT;

WITH versions(snapshot_id,rev,detail) AS (
  SELECT id,0,detail_json FROM weekly_snapshots
  WHERE EXISTS (SELECT 1 FROM weekly_snapshot_revisions r WHERE r.snapshot_id=weekly_snapshots.id)
  UNION ALL
  SELECT snapshot_id,revision_no,after_json FROM weekly_snapshot_revisions
), goals AS (
  SELECT snapshot_id,rev,'L1' level,json_extract(g.value,'$.id') local_id
  FROM versions,json_each(detail,'$.termGoals') g
  UNION ALL
  SELECT snapshot_id,rev,'L2',json_extract(g.value,'$.id')
  FROM versions,json_each(detail,'$.monthGoals') g
), numbered AS (
  SELECT *,rev-row_number() OVER (PARTITION BY snapshot_id,level,local_id ORDER BY rev) AS run
  FROM goals
), additions AS (
  SELECT snapshot_id,level,local_id,min(rev) first_rev,max(rev) last_rev
  FROM numbered GROUP BY snapshot_id,level,local_id,run HAVING min(rev)>0
), ceiling AS (
  SELECT max(n) AS n FROM (
    SELECT max(local_id) n FROM goals
    UNION ALL SELECT max(seq) FROM sqlite_sequence WHERE name IN ('term_goals','month_goals','week_goals')
    UNION ALL SELECT max(id) FROM term_goals
    UNION ALL SELECT max(id) FROM month_goals
    UNION ALL SELECT 0
  )
)
INSERT INTO legacy_snapshot_goal_map
SELECT snapshot_id,level,local_id,first_rev,last_rev,
       n+row_number() OVER (ORDER BY snapshot_id,level,first_rev,local_id)
FROM additions CROSS JOIN ceiling;
