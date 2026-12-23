ALTER TABLE users ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0 CHECK(sort_order>=0);
ALTER TABLE users ADD COLUMN is_coach INTEGER NOT NULL DEFAULT 0 CHECK(is_coach IN(0,1) AND (is_coach=0 OR (is_student=0 AND is_admin=0)));
UPDATE users SET sort_order=id*10;
CREATE INDEX roster_order ON users(status,is_student,sort_order,id);
CREATE TRIGGER coach_role BEFORE UPDATE OF is_coach ON users WHEN NEW.is_coach=1 AND EXISTS(SELECT 1 FROM module_directors WHERE user_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'coach cannot direct'); END;
CREATE TRIGGER coach_assignment BEFORE INSERT ON module_directors WHEN (SELECT is_coach FROM users WHERE id=NEW.user_id)=1
BEGIN SELECT RAISE(ABORT,'coach cannot direct'); END;
CREATE TRIGGER coach_reassignment BEFORE UPDATE OF user_id ON module_directors WHEN (SELECT is_coach FROM users WHERE id=NEW.user_id)=1
BEGIN SELECT RAISE(ABORT,'coach cannot direct'); END;

ALTER TABLE module_configs ADD COLUMN term_lock_week_no INTEGER NOT NULL DEFAULT 1 CHECK(term_lock_week_no>=1);
ALTER TABLE module_configs ADD COLUMN term_lock_day INTEGER NOT NULL DEFAULT 1 CHECK(term_lock_day BETWEEN 1 AND 7);
ALTER TABLE module_configs ADD COLUMN term_lock_time TEXT NOT NULL DEFAULT '10:00' CHECK(term_lock_time GLOB '[0-2][0-9]:[0-5][0-9]' AND term_lock_time<'24:00');
ALTER TABLE module_configs ADD COLUMN month_lock_week_no INTEGER NOT NULL DEFAULT 1 CHECK(month_lock_week_no>=1);
ALTER TABLE module_configs ADD COLUMN month_lock_day INTEGER NOT NULL DEFAULT 1 CHECK(month_lock_day BETWEEN 1 AND 7);
ALTER TABLE module_configs ADD COLUMN month_lock_time TEXT NOT NULL DEFAULT '10:00' CHECK(month_lock_time GLOB '[0-2][0-9]:[0-5][0-9]' AND month_lock_time<'24:00');
ALTER TABLE module_configs ADD COLUMN week_goal_lock_day INTEGER NOT NULL DEFAULT 1 CHECK(week_goal_lock_day BETWEEN 1 AND 7);
ALTER TABLE module_configs ADD COLUMN week_goal_lock_time TEXT NOT NULL DEFAULT '10:00' CHECK(week_goal_lock_time GLOB '[0-2][0-9]:[0-5][0-9]' AND week_goal_lock_time<'24:00');
UPDATE module_configs SET week_goal_lock_day=plan_deadline_day,week_goal_lock_time=plan_deadline_time,
 term_lock_day=plan_deadline_day,term_lock_time=plan_deadline_time,month_lock_day=plan_deadline_day,month_lock_time=plan_deadline_time;
ALTER TABLE week_rules ADD COLUMN week_goal_lock_at TEXT;
ALTER TABLE week_rules ADD COLUMN normal_deadline_at TEXT;
-- An extended v3 rule stores the last effective deadline. Only the first
-- extension's before-image identifies the original deadline. NULL means unknown.
UPDATE week_rules AS w SET normal_deadline_at =
 CASE WHEN json_extract(w.rule_json,'$.extended')=1 THEN (
   SELECT CASE WHEN json_type(a.detail_json,'$.currentWeek.deadlineAt')='integer'
                  AND coalesce(json_extract(a.detail_json,'$.currentWeek.extended'),0)=0
                  AND json_extract(a.detail_json,'$.currentWeek.deadlineAt') < json_extract(a.detail_json,'$.deadlineAt')
                  AND json_extract(a.detail_json,'$.deadlineAt') <= round(unixepoch(w.deadline_at,'subsec')*1000)
               THEN strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(a.detail_json,'$.currentWeek.deadlineAt')/1000.0,'unixepoch')
          END
   FROM audit_logs a
   WHERE a.action='MODULE_CONFIG_UPDATE' AND a.target_id=w.module_code
     AND json_type(a.detail_json,'$.deadlineAt')='integer'
     AND json_extract(a.detail_json,'$.currentWeek.termId')=w.term_id
     AND json_extract(a.detail_json,'$.currentWeek.weekStart')=w.week_start_date
     AND coalesce(json_extract(a.detail_json,'$.currentWeek.moduleCode'),a.target_id)=w.module_code
   ORDER BY a.id LIMIT 1
 ) ELSE w.deadline_at END;
-- v3 never had an independent early L3 lock.
UPDATE week_rules SET week_goal_lock_at=coalesce(normal_deadline_at,deadline_at);
CREATE TRIGGER require_week_lock BEFORE INSERT ON week_rules WHEN NEW.normal_deadline_at IS NULL OR NEW.week_goal_lock_at IS NULL OR NEW.week_goal_lock_at>NEW.normal_deadline_at OR NEW.normal_deadline_at>NEW.deadline_at
BEGIN SELECT RAISE(ABORT,'invalid L3 lock'); END;
CREATE TRIGGER check_week_lock BEFORE UPDATE OF week_goal_lock_at,normal_deadline_at,deadline_at ON week_rules
WHEN (NEW.normal_deadline_at IS NULL AND OLD.normal_deadline_at IS NOT NULL)
  OR NEW.week_goal_lock_at IS NULL OR NEW.week_goal_lock_at>coalesce(NEW.normal_deadline_at,NEW.deadline_at)
  OR NEW.normal_deadline_at>NEW.deadline_at
BEGIN SELECT RAISE(ABORT,'invalid L3 lock'); END;

-- Empty period key denotes the entire term. Overrides never modify the calendar.
CREATE TABLE period_lock_rules (
 term_id INTEGER NOT NULL REFERENCES terms(id), module_code TEXT NOT NULL REFERENCES module_configs(module_code),
 period_key TEXT NOT NULL CHECK(period_key='' OR length(period_key)=7),
 lock_at TEXT NOT NULL, is_transition INTEGER NOT NULL DEFAULT 0 CHECK(is_transition IN(0,1)),
 PRIMARY KEY(term_id,module_code,period_key)
);
-- Preserve v3 editing until each currently writable period closes or admin confirms new times.
INSERT INTO period_lock_rules
 SELECT t.id,w.module_code,'',max(w.week_lock_at),1 FROM terms t JOIN week_rules w ON t.id=w.term_id
 WHERE t.is_current=1 AND w.sealed_at IS NULL GROUP BY t.id,w.module_code
 UNION ALL
 SELECT t.id,w.module_code,substr(w.week_start_date,1,7),max(w.week_lock_at),1 FROM terms t JOIN week_rules w ON t.id=w.term_id
 WHERE t.is_current=1 AND w.sealed_at IS NULL GROUP BY t.id,w.module_code,substr(w.week_start_date,1,7);

CREATE TABLE lock_overrides (
 id INTEGER PRIMARY KEY, term_id INTEGER NOT NULL REFERENCES terms(id), module_code TEXT NOT NULL REFERENCES module_configs(module_code),
 level TEXT NOT NULL CHECK(level IN('L1','L2','L3','L4')), period_key TEXT NOT NULL,
 user_id INTEGER REFERENCES users(id), manual_lock INTEGER NOT NULL CHECK(manual_lock IN(0,1)),
 makeup_week TEXT, open_edit INTEGER NOT NULL CHECK(open_edit IN(0,1)), expires_at TEXT, operator_id INTEGER NOT NULL REFERENCES users(id),
 reason TEXT NOT NULL, updated_at TEXT NOT NULL, CHECK(open_edit=1 OR (expires_at IS NULL AND manual_lock=1))
);
CREATE UNIQUE INDEX lock_scope ON lock_overrides(term_id,module_code,level,period_key,ifnull(user_id,0));
CREATE TABLE weekly_snapshot_revisions (
 id INTEGER PRIMARY KEY AUTOINCREMENT, snapshot_id INTEGER NOT NULL REFERENCES weekly_snapshots(id),
 source_snapshot_id INTEGER NOT NULL REFERENCES weekly_snapshots(id), revision_no INTEGER NOT NULL,
 prev_revision_no INTEGER NOT NULL CHECK(prev_revision_no>=0 AND revision_no=prev_revision_no+1),
 operator_id INTEGER NOT NULL REFERENCES users(id), revised_at TEXT NOT NULL,reason TEXT NOT NULL CHECK(length(trim(reason))>0),
 before_json TEXT NOT NULL CHECK(json_valid(before_json)),after_json TEXT NOT NULL CHECK(json_valid(after_json)),
 submission_final_status TEXT NOT NULL CHECK(submission_final_status IN('MISSING','ON_TIME','LATE_MAKEUP')),
 week_total_tasks INTEGER NOT NULL,week_done_tasks INTEGER NOT NULL CHECK(week_done_tasks BETWEEN 0 AND week_total_tasks),
 week_progress REAL NOT NULL CHECK(week_progress BETWEEN 0 AND 100), month_progress REAL NOT NULL CHECK(month_progress BETWEEN 0 AND 100),
 term_progress REAL NOT NULL CHECK(term_progress BETWEEN 0 AND 100),UNIQUE(snapshot_id,revision_no)
);
CREATE TRIGGER no_revision_replace BEFORE INSERT ON weekly_snapshot_revisions
 WHEN EXISTS(SELECT 1 FROM weekly_snapshot_revisions WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'immutable revision'); END;
CREATE TRIGGER revision_chain BEFORE INSERT ON weekly_snapshot_revisions
 WHEN NEW.prev_revision_no<>ifnull((SELECT max(revision_no) FROM weekly_snapshot_revisions WHERE snapshot_id=NEW.snapshot_id),0)
 BEGIN SELECT RAISE(ABORT,'invalid revision chain'); END;
CREATE TRIGGER immutable_revision_update BEFORE UPDATE ON weekly_snapshot_revisions BEGIN SELECT RAISE(ABORT,'immutable revision'); END;
CREATE TRIGGER immutable_revision_delete BEFORE DELETE ON weekly_snapshot_revisions BEGIN SELECT RAISE(ABORT,'immutable revision'); END;
CREATE VIEW effective_snapshots AS
 SELECT s.id,s.term_id,s.module_code,s.week_start_date,s.week_number_in_term,s.year_month,s.user_id,s.user_display_name,
 s.month_week_count,s.term_week_count,s.snapshot_at,ifnull(r.revision_no,0) revision_no,ifnull(r.after_json,s.detail_json) detail_json,
 ifnull(r.submission_final_status,s.submission_final_status) submission_final_status,
 ifnull(r.week_total_tasks,s.week_total_tasks) week_total_tasks,
 ifnull(r.week_done_tasks,s.week_done_tasks) week_done_tasks,
 ifnull(r.week_progress,s.week_progress) week_progress,
 ifnull(r.month_progress,s.month_progress) month_progress,
 ifnull(r.term_progress,s.term_progress) term_progress
 FROM weekly_snapshots s LEFT JOIN weekly_snapshot_revisions r ON r.snapshot_id=s.id AND r.revision_no=(
 SELECT max(revision_no) FROM weekly_snapshot_revisions WHERE snapshot_id=s.id);
