CREATE TABLE weekly_reflections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  term_id INTEGER NOT NULL REFERENCES terms(id),
  module_code TEXT NOT NULL REFERENCES module_configs(module_code),
  user_id INTEGER NOT NULL REFERENCES users(id),
  week_start_date TEXT NOT NULL CHECK (week_start_date IS date(week_start_date) AND strftime('%w',week_start_date)='1'),
  summary TEXT NOT NULL CHECK (length(trim(summary))>0 AND length(summary)<=2000),
  blockers TEXT NOT NULL DEFAULT '' CHECK (length(blockers)<=1000),
  next_adjustments TEXT NOT NULL DEFAULT '' CHECK (length(next_adjustments)<=1000),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision>=1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(term_id,module_code,week_start_date) REFERENCES week_rules(term_id,module_code,week_start_date),
  UNIQUE(term_id,module_code,user_id,week_start_date)
) STRICT;

CREATE TABLE weekly_followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  term_id INTEGER NOT NULL REFERENCES terms(id),
  module_code TEXT NOT NULL REFERENCES module_configs(module_code),
  user_id INTEGER NOT NULL REFERENCES users(id),
  week_start_date TEXT NOT NULL CHECK (week_start_date IS date(week_start_date) AND strftime('%w',week_start_date)='1'),
  author_id INTEGER NOT NULL REFERENCES users(id),
  author_role TEXT NOT NULL CHECK (author_role IN ('DIRECTOR','COACH')),
  followup_status TEXT NOT NULL DEFAULT 'COMMENT' CHECK (followup_status IN ('COMMENT','FOLLOWING','RESOLVED')),
  content TEXT NOT NULL CHECK (length(trim(content))>0 AND length(content)<=2000),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision>=1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY(term_id,module_code,week_start_date) REFERENCES week_rules(term_id,module_code,week_start_date)
) STRICT;
CREATE INDEX followups_timeline ON weekly_followups(term_id,module_code,user_id,week_start_date,id);
CREATE TRIGGER followups_no_delete BEFORE DELETE ON weekly_followups
BEGIN
  SELECT RAISE(ABORT,'followups cannot be deleted');
END;
CREATE TRIGGER followups_keep_author BEFORE UPDATE OF id,term_id,module_code,user_id,week_start_date,author_id,author_role,created_at ON weekly_followups
BEGIN
  SELECT RAISE(ABORT,'followup identity is immutable');
END;
