-- v6 identifiers, foreign keys and frozen records are never rewritten.
ALTER TABLE week_goals ADD COLUMN no_action_needed INTEGER NOT NULL DEFAULT 0 CHECK(no_action_needed IN (0,1));
CREATE TABLE term_members (
 term_id INTEGER NOT NULL REFERENCES terms(id),
 user_id INTEGER NOT NULL REFERENCES users(id),
 member_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(member_status IN ('ACTIVE','EXITED','GRADUATED')),
 is_student INTEGER NOT NULL DEFAULT 0 CHECK(is_student IN(0,1)),
 is_coach INTEGER NOT NULL DEFAULT 0 CHECK(is_coach IN(0,1)),
 allow_exited_history INTEGER NOT NULL DEFAULT 0 CHECK(allow_exited_history IN(0,1)),
 joined_at TEXT, ended_at TEXT, sort_order INTEGER NOT NULL DEFAULT 0,
 role_source TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK(role_source IN('CONFIRMED','MIGRATED','HISTORICAL_INFERRED')),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
 PRIMARY KEY(term_id,user_id), CHECK(is_student+is_coach<=1),
 CHECK(member_status='EXITED' OR allow_exited_history=0),
 CHECK(ended_at IS NULL OR member_status<>'ACTIVE')
) STRICT;
CREATE INDEX member_classes ON term_members(user_id,term_id);
CREATE INDEX member_order ON term_members(term_id,member_status,is_student,sort_order,user_id);
CREATE TABLE term_member_events (
 id INTEGER PRIMARY KEY, term_id INTEGER NOT NULL,user_id INTEGER NOT NULL,
 operator_id INTEGER REFERENCES users(id), action TEXT NOT NULL,
 detail_json TEXT NOT NULL CHECK(json_valid(detail_json)),created_at TEXT NOT NULL,
 FOREIGN KEY(term_id,user_id) REFERENCES term_members(term_id,user_id)
) STRICT;
CREATE INDEX member_history ON term_member_events(term_id,user_id,id);
CREATE TABLE term_module_directors (
 term_id INTEGER NOT NULL, module_code TEXT NOT NULL REFERENCES module_configs(module_code),
 user_id INTEGER NOT NULL,created_at TEXT NOT NULL,
 PRIMARY KEY(term_id,module_code,user_id),
 FOREIGN KEY(term_id,user_id) REFERENCES term_members(term_id,user_id)
) STRICT;
CREATE TRIGGER member_no_coach BEFORE UPDATE OF is_coach ON term_members
 WHEN NEW.is_coach=1 AND EXISTS(SELECT 1 FROM term_module_directors WHERE term_id=NEW.term_id AND user_id=NEW.user_id)
 BEGIN SELECT RAISE(ABORT,'class coach cannot direct'); END;
CREATE TRIGGER member_insert_no_coach BEFORE INSERT ON term_members
 WHEN NEW.is_coach=1 AND EXISTS(SELECT 1 FROM term_module_directors WHERE term_id=NEW.term_id AND user_id=NEW.user_id)
 BEGIN SELECT RAISE(ABORT,'class coach cannot direct'); END;
CREATE TRIGGER director_insert BEFORE INSERT ON term_module_directors
 WHEN EXISTS(SELECT 1 FROM term_members WHERE term_id=NEW.term_id AND user_id=NEW.user_id AND is_coach=1)
 BEGIN SELECT RAISE(ABORT,'class coach cannot direct'); END;
CREATE TRIGGER director_update BEFORE UPDATE ON term_module_directors
 WHEN EXISTS(SELECT 1 FROM term_members WHERE term_id=NEW.term_id AND user_id=NEW.user_id AND is_coach=1)
 BEGIN SELECT RAISE(ABORT,'class coach cannot direct'); END;
CREATE TABLE term_features (
 term_id INTEGER PRIMARY KEY REFERENCES terms(id),
 theme_key TEXT NOT NULL DEFAULT 'INDIGO' CHECK(theme_key IN ('INDIGO','TEAL','AMBER')),
 partners_enabled INTEGER NOT NULL DEFAULT 1 CHECK(partners_enabled IN(0,1)),
 support_enabled INTEGER NOT NULL DEFAULT 1 CHECK(support_enabled IN(0,1)),
 moments_enabled INTEGER NOT NULL DEFAULT 1 CHECK(moments_enabled IN(0,1)),
 reflections_enabled INTEGER NOT NULL DEFAULT 1 CHECK(reflections_enabled IN(0,1)),
 journey_enabled INTEGER NOT NULL DEFAULT 0 CHECK(journey_enabled IN(0,1)),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE term_module_prompts (
 term_id INTEGER NOT NULL REFERENCES terms(id), module_code TEXT NOT NULL REFERENCES module_configs(module_code),
 prompts_enabled INTEGER NOT NULL DEFAULT 1 CHECK(prompts_enabled IN(0,1)),
 goal_prompt TEXT NOT NULL,criteria_prompt TEXT NOT NULL,example TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),updated_at TEXT NOT NULL,
 PRIMARY KEY(term_id,module_code)
) STRICT;
CREATE TABLE migration_issues (
 id INTEGER PRIMARY KEY,term_id INTEGER NOT NULL REFERENCES terms(id),user_id INTEGER REFERENCES users(id),
 issue_code TEXT NOT NULL,detail TEXT NOT NULL,created_at TEXT NOT NULL
) STRICT;
CREATE TABLE term_module_configs (
    term_id INTEGER NOT NULL REFERENCES terms(id),
    term_lock_week_no INTEGER NOT NULL DEFAULT 1 CHECK(term_lock_week_no>=1),
    term_lock_day INTEGER NOT NULL DEFAULT 1 CHECK(term_lock_day BETWEEN 1 AND 7),
    term_lock_time TEXT NOT NULL DEFAULT '10:00' CHECK(term_lock_time GLOB '[0-2][0-9]:[0-5][0-9]' AND term_lock_time<'24:00'),
    month_lock_week_no INTEGER NOT NULL DEFAULT 1 CHECK(month_lock_week_no>=1),
    month_lock_day INTEGER NOT NULL DEFAULT 1 CHECK(month_lock_day BETWEEN 1 AND 7),
    month_lock_time TEXT NOT NULL DEFAULT '10:00' CHECK(month_lock_time GLOB '[0-2][0-9]:[0-5][0-9]' AND month_lock_time<'24:00'),
    week_goal_lock_day INTEGER NOT NULL DEFAULT 1 CHECK(week_goal_lock_day BETWEEN 1 AND 7),
    week_goal_lock_time TEXT NOT NULL DEFAULT '10:00' CHECK(week_goal_lock_time GLOB '[0-2][0-9]:[0-5][0-9]' AND week_goal_lock_time<'24:00'),
    module_code                TEXT NOT NULL REFERENCES module_configs(module_code) CHECK (module_code IN ('career', 'family', 'health', 'inspiration')),
    module_name                TEXT NOT NULL,
    sort_order                 INTEGER NOT NULL,
    is_enabled                 INTEGER NOT NULL DEFAULT 0 CHECK(is_enabled IN (0,1)),
    disabled_tab_display       TEXT NOT NULL DEFAULT 'GRAY' CHECK (disabled_tab_display IN ('GRAY', 'HIDDEN')),
    active_weekdays            TEXT NOT NULL DEFAULT '[1,2,3,4,5]' CHECK(json_type(active_weekdays)='array' AND json_array_length(active_weekdays) BETWEEN 1 AND 7),
    require_daily_each_day     INTEGER NOT NULL DEFAULT 1,
    plan_remind_day            INTEGER NOT NULL DEFAULT 1 CHECK (plan_remind_day BETWEEN 1 AND 7),
    plan_remind_time           TEXT NOT NULL DEFAULT '09:00',
    plan_deadline_day          INTEGER NOT NULL DEFAULT 1 CHECK (plan_deadline_day BETWEEN 1 AND 7),
    plan_deadline_time         TEXT NOT NULL DEFAULT '10:00',
    daily_cutoff_time          TEXT NOT NULL DEFAULT '22:00',
    daily_warn_lead_minutes    INTEGER NOT NULL DEFAULT 60,
    week_lock_day              INTEGER NOT NULL DEFAULT 5 CHECK (week_lock_day BETWEEN 1 AND 7),
    week_lock_time             TEXT NOT NULL DEFAULT '24:00',
    student_webhook_url        TEXT NOT NULL DEFAULT '',
    director_webhook_url       TEXT NOT NULL DEFAULT '',
    enable_remind_notify       INTEGER NOT NULL DEFAULT 1,
    enable_deadline_notify     INTEGER NOT NULL DEFAULT 1,
    enable_daily_notify        INTEGER NOT NULL DEFAULT 1,
    enable_weekly_notify       INTEGER NOT NULL DEFAULT 1,
    revision                   INTEGER NOT NULL DEFAULT 1,
    updated_at                 TEXT NOT NULL,
    webhook_version INTEGER NOT NULL DEFAULT 1 CHECK(webhook_version>0),
    config_source TEXT NOT NULL DEFAULT 'DEFAULT',
    PRIMARY KEY(term_id,module_code),
    CHECK(require_daily_each_day IN (0,1) AND daily_warn_lead_minutes>=0 AND revision>=1),
    CHECK(enable_remind_notify IN (0,1) AND enable_deadline_notify IN (0,1)
          AND enable_daily_notify IN (0,1) AND enable_weekly_notify IN (0,1))
) STRICT;
CREATE VIEW class_users AS
 SELECT m.term_id,u.id,u.username,u.display_name,u.title,u.mobile,u.avatar_bg,u.status,u.is_admin,
 u.session_version,m.sort_order,m.is_student,m.is_coach,m.member_status,m.allow_exited_history
 FROM term_members m JOIN users u ON u.id=m.user_id;
CREATE VIEW active_class_directors AS
 SELECT d.* FROM term_module_directors d JOIN term_members m USING(term_id,user_id)
 JOIN users u ON u.id=d.user_id WHERE m.member_status='ACTIVE' AND u.status='ACTIVE';
CREATE VIEW current_directors AS SELECT * FROM active_class_directors WHERE term_id=(SELECT id FROM terms WHERE is_current=1);
CREATE VIEW current_module_configs AS SELECT * FROM term_module_configs
 WHERE term_id=coalesce((SELECT id FROM terms WHERE is_current=1),(SELECT min(id) FROM terms WHERE activated_at IS NULL AND is_archived=0));
