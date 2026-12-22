-- ============================================================================
-- 001_init.sql : 学员目标管理与数据报表系统核心表结构 (支持 4 模块解耦架构)
-- ============================================================================

-- 1. 系统全局配置表 (存储自动生成的 jwt_secret、站点访问外链基址 app_base_url 等)
CREATE TABLE IF NOT EXISTS system_settings (
    key         TEXT PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);

-- 2. 学期日历表
CREATE TABLE IF NOT EXISTS terms (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    start_date  TEXT NOT NULL,               -- 对齐周一 'YYYY-MM-DD'
    end_date    TEXT NOT NULL,               -- 对齐周日 'YYYY-MM-DD'
    is_confirmed INTEGER NOT NULL DEFAULT 0 CHECK (is_confirmed IN (0,1)),
    is_current  INTEGER NOT NULL DEFAULT 0 CHECK (is_current IN (0,1)),  -- 0 | 1 (全局最多1个活跃学期)
    is_archived INTEGER NOT NULL DEFAULT 0 CHECK (is_archived IN (0,1)),  -- 0 | 1 (归档后全学期只读)
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL,
    CHECK (is_current + is_archived <= 1),
    CHECK (is_current <= is_confirmed),
    CHECK (start_date <= end_date AND strftime('%w',start_date) IS '1'
                                  AND strftime('%w',end_date) IS '0')
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_current_term ON terms(is_current) WHERE is_current=1;

-- 3. 动态用户表
CREATE TABLE IF NOT EXISTS users (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    username             TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash        TEXT NOT NULL,
    display_name         TEXT NOT NULL,
    title                TEXT NOT NULL DEFAULT '',       -- 岗位/职务说明 (对齐原型报表首列、搜索与成员表单)
    avatar_bg            TEXT NOT NULL DEFAULT 'bg-indigo-600', -- 头像底色 Tailwind 类名
    mobile               TEXT NOT NULL DEFAULT '',       -- 企微手机号，用于群机器人 @ 提醒
    status               TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
    is_student           INTEGER NOT NULL DEFAULT 1 CHECK(is_student IN (0,1)),
    is_admin             INTEGER NOT NULL DEFAULT 0 CHECK(is_admin IN (0,1)),
    must_change_password INTEGER NOT NULL DEFAULT 1 CHECK(must_change_password IN (0,1)),
    session_version      INTEGER NOT NULL DEFAULT 1 CHECK (session_version >= 1),
    is_setup_pending     INTEGER NOT NULL DEFAULT 0 CHECK(is_setup_pending IN (0,1)),
    setup_expires_at     TEXT,               -- 首次初始化凭据的到期时刻
    disabled_at          TEXT,
    created_at           TEXT NOT NULL,
    updated_at           TEXT NOT NULL,
    CHECK(length(title)<=100 AND avatar_bg GLOB 'bg-?*' AND avatar_bg NOT GLOB '*[^a-z0-9-]*')
);
CREATE INDEX IF NOT EXISTS idx_users_active_student ON users(status, is_student);

-- 4. 模块总监权限关联表
CREATE TABLE IF NOT EXISTS module_directors (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    module_code TEXT NOT NULL CHECK (module_code IN ('career', 'family', 'health', 'inspiration')),
    created_at  TEXT NOT NULL,
    UNIQUE(user_id, module_code)
);
CREATE INDEX IF NOT EXISTS idx_module_directors_module ON module_directors(module_code);

-- 5. 四模块独立规则与企微配置表 (种子数据固定初始化 4 行)
CREATE TABLE IF NOT EXISTS module_configs (
    module_code                TEXT PRIMARY KEY CHECK (module_code IN ('career', 'family', 'health', 'inspiration')),
    module_name                TEXT NOT NULL,
    sort_order                 INTEGER NOT NULL,
    is_enabled                 INTEGER NOT NULL DEFAULT 0 CHECK(is_enabled IN (0,1)),
    disabled_tab_display       TEXT NOT NULL DEFAULT 'GRAY' CHECK (disabled_tab_display IN ('GRAY', 'HIDDEN')),
    active_weekdays            TEXT NOT NULL DEFAULT '[1,2,3,4,5]' CHECK(json_type(active_weekdays)='array' AND json_array_length(active_weekdays) BETWEEN 1 AND 7), -- JSON 数组 (1=周一 .. 7=周日)
    require_daily_each_day     INTEGER NOT NULL DEFAULT 1,          -- 1=每个有效执行日至少填1条
    plan_remind_day            INTEGER NOT NULL DEFAULT 1 CHECK (plan_remind_day BETWEEN 1 AND 7),
    plan_remind_time           TEXT NOT NULL DEFAULT '09:00',       -- 'HH:mm'
    plan_deadline_day          INTEGER NOT NULL DEFAULT 1 CHECK (plan_deadline_day BETWEEN 1 AND 7),
    plan_deadline_time         TEXT NOT NULL DEFAULT '10:00',       -- 'HH:mm'
    daily_cutoff_time          TEXT NOT NULL DEFAULT '22:00',       -- 'HH:mm'
    daily_warn_lead_minutes    INTEGER NOT NULL DEFAULT 60,         -- 截止前黄灯预警分钟数
    week_lock_day              INTEGER NOT NULL DEFAULT 5 CHECK (week_lock_day BETWEEN 1 AND 7),
    week_lock_time             TEXT NOT NULL DEFAULT '24:00',       -- 'HH:mm' 或 '24:00'
    student_webhook_url        TEXT NOT NULL DEFAULT '',            -- 学员大群机器人 Webhook
    director_webhook_url       TEXT NOT NULL DEFAULT '',            -- 总监督导群机器人 Webhook (可选)
    enable_remind_notify       INTEGER NOT NULL DEFAULT 1,
    enable_deadline_notify     INTEGER NOT NULL DEFAULT 1,
    enable_daily_notify        INTEGER NOT NULL DEFAULT 1,
    enable_weekly_notify       INTEGER NOT NULL DEFAULT 1,
    revision                   INTEGER NOT NULL DEFAULT 1,
    updated_at                 TEXT NOT NULL,
    CHECK(require_daily_each_day IN (0,1) AND daily_warn_lead_minutes>=0 AND revision>=1),
    CHECK(enable_remind_notify IN (0,1) AND enable_deadline_notify IN (0,1)
          AND enable_daily_notify IN (0,1) AND enable_weekly_notify IN (0,1))
);

-- 同一成员可有多段参与记录，服务层在写事务内同时校验历史区间不重叠
CREATE TABLE IF NOT EXISTS participation_periods (
    id          INTEGER PRIMARY KEY,
    term_id     INTEGER NOT NULL REFERENCES terms(id),
    module_code TEXT NOT NULL REFERENCES module_configs(module_code),
    user_id     INTEGER NOT NULL REFERENCES users(id),
    starts_at   TEXT NOT NULL,
    ends_at     TEXT,
    CHECK (ends_at IS NULL OR starts_at < ends_at),
    UNIQUE(term_id,module_code,user_id,starts_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_open_participation
    ON participation_periods(term_id,module_code,user_id) WHERE ends_at IS NULL;

-- 每个已排期周一行。规则、执行日和日截止随周保存，延期仅更新允许变更的字段
CREATE TABLE IF NOT EXISTS week_rules (
    term_id         INTEGER NOT NULL REFERENCES terms(id),
    module_code     TEXT NOT NULL REFERENCES module_configs(module_code),
    week_start_date TEXT NOT NULL CHECK (strftime('%w',week_start_date) IS '1'),
    revision        INTEGER NOT NULL DEFAULT 1,
    remind_at       TEXT NOT NULL,
    deadline_at     TEXT NOT NULL,
    week_lock_at    TEXT NOT NULL,
    rule_json       TEXT NOT NULL CHECK (json_valid(rule_json)),
    sealed_at       TEXT,
    PRIMARY KEY(term_id,module_code,week_start_date),
    CHECK(revision>=1),
    CHECK (remind_at < deadline_at AND deadline_at < week_lock_at)
);
CREATE INDEX IF NOT EXISTS idx_pending_weeks ON week_rules(week_lock_at) WHERE sealed_at IS NULL;

-- 6. 第一级　学期总目标表
CREATE TABLE IF NOT EXISTS term_goals (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    term_id     INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
    module_code TEXT NOT NULL REFERENCES module_configs(module_code),
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    content     TEXT NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_term_goals_lookup ON term_goals(term_id, module_code, user_id);

-- 7. 第二级　月目标表
CREATE TABLE IF NOT EXISTS month_goals (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    term_id     INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
    module_code TEXT NOT NULL REFERENCES module_configs(module_code),
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year_month  TEXT NOT NULL,               -- 'YYYY-MM'
    content     TEXT NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_month_goals_lookup ON month_goals(term_id, module_code, user_id, year_month);

-- 8. 周计划填报状态主单表
CREATE TABLE IF NOT EXISTS week_submissions (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    term_id             INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
    module_code         TEXT NOT NULL REFERENCES module_configs(module_code),
    user_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    year_month          TEXT NOT NULL,       -- 按周一归属的 'YYYY-MM'
    week_start_date     TEXT NOT NULL,       -- 该周周一 'YYYY-MM-DD'
    week_number_in_term INTEGER NOT NULL,    -- 学期第几周 (1..N)
    status              TEXT NOT NULL DEFAULT 'DRAFT'
                        CHECK (status IN ('DRAFT', 'SUBMITTED', 'LATE_LOCKED', 'UNLOCKED', 'LATE_SUBMITTED', 'FINAL_LOCKED')),
    is_late             INTEGER NOT NULL DEFAULT 0,
    deadline_at         TEXT NOT NULL,       -- 个人按时截止，与补交许可到期区分
    required_dates_json TEXT NOT NULL CHECK (json_valid(required_dates_json) AND json_type(required_dates_json)='array'),
    is_exempt           INTEGER NOT NULL DEFAULT 0 CHECK (is_exempt IN (0,1)),
    revision            INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
    structure_lock_at   TEXT,                -- 普通提交固定为原截止，宽限和补交固定为提交时刻
    submitted_at        TEXT,
    unlock_kind         TEXT NOT NULL DEFAULT 'NONE'
                        CHECK (unlock_kind IN ('NONE','ONBOARDING','ADMIN','REACTIVATION')),
    unlocked_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
    unlock_expires_at   TEXT,
    unlock_reason       TEXT,
    final_locked_at     TEXT,
    created_at          TEXT NOT NULL,
    updated_at          TEXT NOT NULL,
    FOREIGN KEY(term_id,module_code,week_start_date)
        REFERENCES week_rules(term_id,module_code,week_start_date),
    CHECK (year_month=substr(week_start_date,1,7) AND week_number_in_term>=1),
    CHECK (is_late IN (0,1)),
    CHECK ((submitted_at IS NULL) = (structure_lock_at IS NULL)),
    CHECK (status!='SUBMITTED' OR (submitted_at IS NOT NULL AND is_late=0)),
    CHECK (status!='LATE_SUBMITTED' OR (submitted_at IS NOT NULL AND is_late=1)),
    CHECK (status IN ('SUBMITTED','LATE_SUBMITTED','FINAL_LOCKED') OR submitted_at IS NULL),
    CHECK (status!='UNLOCKED' OR (unlock_kind!='NONE' AND unlock_expires_at IS NOT NULL)),
    CHECK (status!='UNLOCKED' OR (unlock_kind='ONBOARDING' AND is_late=0)
          OR (unlock_kind IN ('ADMIN','REACTIVATION') AND is_late=1)),
    CHECK ((status='FINAL_LOCKED') = (final_locked_at IS NOT NULL)),
    CHECK (is_exempt=0 OR submitted_at IS NULL),
    CHECK (submitted_at IS NULL OR structure_lock_at>=submitted_at),
    UNIQUE(term_id, module_code, user_id, week_start_date)
);
CREATE INDEX IF NOT EXISTS idx_week_sub_module_week ON week_submissions(term_id, module_code, week_start_date);
CREATE INDEX IF NOT EXISTS idx_week_sub_user ON week_submissions(term_id, module_code, user_id);

-- 9. 第三级　周目标明细表
CREATE TABLE IF NOT EXISTS week_goals (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_id INTEGER NOT NULL REFERENCES week_submissions(id) ON DELETE CASCADE,
    content       TEXT NOT NULL,
    sort_order    INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    UNIQUE(submission_id,id)
);
CREATE INDEX IF NOT EXISTS idx_week_goals_sub ON week_goals(submission_id);

-- 10. 第四级　每日行动计划与打卡表
CREATE TABLE IF NOT EXISTS daily_tasks (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_id INTEGER NOT NULL REFERENCES week_submissions(id) ON DELETE CASCADE,
    week_goal_id  INTEGER REFERENCES week_goals(id) ON DELETE SET NULL,
    task_date     TEXT NOT NULL,             -- 'YYYY-MM-DD'
    weekday       INTEGER NOT NULL CHECK (weekday BETWEEN 1 AND 7),
    content       TEXT NOT NULL,
    is_completed  INTEGER NOT NULL DEFAULT 0 CHECK (is_completed IN (0, 1)),
    completed_at  TEXT,
    sort_order    INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL,
    CHECK ((is_completed=1) = (completed_at IS NOT NULL)),
    CHECK (strftime('%w',task_date) IS NOT NULL AND CAST(strftime('%w',task_date) AS INTEGER)=weekday%7),
    FOREIGN KEY(submission_id,week_goal_id) REFERENCES week_goals(submission_id,id)
);
CREATE INDEX IF NOT EXISTS idx_daily_tasks_sub_date ON daily_tasks(submission_id, task_date);

-- 11. 周末终态锁定不可篡改快照表
CREATE TABLE IF NOT EXISTS weekly_snapshots (
    id                      INTEGER PRIMARY KEY AUTOINCREMENT,
    term_id                 INTEGER NOT NULL REFERENCES terms(id) ON DELETE CASCADE,
    module_code             TEXT NOT NULL REFERENCES module_configs(module_code),
    week_start_date         TEXT NOT NULL,
    week_number_in_term     INTEGER NOT NULL,
    year_month              TEXT NOT NULL,
    user_id                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_display_name       TEXT NOT NULL,
    submission_final_status TEXT NOT NULL CHECK (submission_final_status IN ('ON_TIME', 'LATE_MAKEUP', 'MISSING')),
    week_total_tasks        INTEGER NOT NULL,
    week_done_tasks         INTEGER NOT NULL,
    week_progress           REAL NOT NULL,
    month_progress          REAL NOT NULL,
    term_progress           REAL NOT NULL,
    month_week_count        INTEGER NOT NULL CHECK (month_week_count > 0),
    term_week_count         INTEGER NOT NULL CHECK (term_week_count >= month_week_count),
    detail_json             TEXT NOT NULL CHECK (json_valid(detail_json)),
    snapshot_at             TEXT NOT NULL,    -- 原计划封周时刻，实际生成时间见 week_rules.sealed_at
    FOREIGN KEY(term_id,module_code,week_start_date)
        REFERENCES week_rules(term_id,module_code,week_start_date),
    CHECK (week_total_tasks >= week_done_tasks AND week_done_tasks >= 0),
    CHECK (week_progress BETWEEN 0 AND 100 AND month_progress BETWEEN 0 AND 100 AND term_progress BETWEEN 0 AND 100),
    CHECK ((submission_final_status='MISSING' AND week_total_tasks=0 AND week_done_tasks=0 AND week_progress=0)
        OR (submission_final_status!='MISSING' AND week_total_tasks>0)),
    UNIQUE(term_id, module_code, week_start_date, user_id)
);
CREATE INDEX IF NOT EXISTS idx_snapshots_query ON weekly_snapshots(term_id, module_code, week_start_date);

CREATE TRIGGER IF NOT EXISTS immutable_snapshot_update BEFORE UPDATE ON weekly_snapshots
BEGIN SELECT RAISE(ABORT,'SNAPSHOT_READ_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS immutable_snapshot_delete BEFORE DELETE ON weekly_snapshots
BEGIN SELECT RAISE(ABORT,'SNAPSHOT_READ_ONLY'); END;

-- 12. 一条通知记录对应一个实际待发送的正文分片或文字提醒

CREATE TABLE IF NOT EXISTS notification_logs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    term_id       INTEGER REFERENCES terms(id),
    module_code   TEXT NOT NULL REFERENCES module_configs(module_code),
    robot_ref     TEXT NOT NULL,              -- 相同地址映射到同一内部标识，不记录明文地址
    message_kind  TEXT NOT NULL CHECK (message_kind IN ('MARKDOWN','MENTION')),
    part_no       INTEGER NOT NULL CHECK (part_no>=1),
    next_try_at   TEXT,
    expires_at    TEXT,
    notify_type   TEXT NOT NULL CHECK (notify_type IN ('PLAN_REMIND', 'PLAN_DEADLINE', 'DAILY_REPORT', 'WEEKLY_LOCK', 'TEST')),
    channel       TEXT NOT NULL CHECK (channel IN ('STUDENT_GROUP', 'DIRECTOR_GROUP')),
    dedupe_key    TEXT NOT NULL UNIQUE,      -- 按 §5.2 生成，测试批次使用独立 UUID
    payload_json  TEXT NOT NULL,
    response_json TEXT,
    status        TEXT NOT NULL CHECK (status IN ('PENDING','SENDING','SUCCESS','FAILED','UNKNOWN','SKIPPED','REVIEW')),
    retry_count   INTEGER NOT NULL DEFAULT 0,
    error_msg     TEXT,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
);

-- 同机器人各模块、各类型和重试共用限频记录
CREATE TABLE IF NOT EXISTS notification_attempts (
    id              INTEGER PRIMARY KEY,
    notification_id INTEGER NOT NULL REFERENCES notification_logs(id),
    robot_ref       TEXT NOT NULL,
    started_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_robot_window ON notification_attempts(robot_ref,started_at);
CREATE INDEX idx_queue ON notification_logs(status,next_try_at);
CREATE TABLE processed_events(event_key TEXT PRIMARY KEY,processed_at TEXT NOT NULL);
CREATE TRIGGER prevent_overlap BEFORE INSERT ON participation_periods
WHEN EXISTS (SELECT 1 FROM participation_periods p WHERE p.term_id=new.term_id
 AND p.user_id=new.user_id AND p.module_code=new.module_code
 AND p.starts_at<coalesce(new.ends_at,'Z') AND new.starts_at<coalesce(p.ends_at,'Z'))
BEGIN SELECT raise(ABORT,'PERIOD_OVERLAP'); END;
CREATE TRIGGER prevent_overlap_edit BEFORE UPDATE ON participation_periods
WHEN EXISTS (SELECT 1 FROM participation_periods p WHERE p.id<>old.id AND p.term_id=new.term_id
 AND p.user_id=new.user_id AND p.module_code=new.module_code
 AND p.starts_at<coalesce(new.ends_at,'Z') AND new.starts_at<coalesce(p.ends_at,'Z'))
BEGIN SELECT raise(ABORT,'PERIOD_OVERLAP'); END;

-- 13. 管理后台与关键业务操作审计表
CREATE TABLE IF NOT EXISTS audit_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    operator_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    action      TEXT NOT NULL,               -- 如 'USER_DISABLE', 'SUBMISSION_UNLOCK', 'MODULE_CONFIG_UPDATE'
    target_type TEXT NOT NULL,
    target_id   TEXT NOT NULL,
    detail_json TEXT NOT NULL,
    created_at  TEXT NOT NULL
);
