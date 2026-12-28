import type { Store } from './connection.js'
import { check, type Row } from '../core.js'
import { at, date, weekday, add } from '../services/calendar.service.js'

const defaults = {
  career: [
    '经营、专业成果或关键协作',
    '什么变化可以验证问题已解决？',
    '推动一项流程落地，记录使用后的变化。',
  ],
  family: [
    '自主选择陪伴或沟通目标',
    '怎样判断交流符合双方意愿？',
    '完成一次双方愿意的交流，尊重他人隐私。',
  ],
  health: [
    '选择可持续的作息、运动或生活习惯',
    '哪些日常变化能说明习惯正在形成？',
    '尝试规律作息，记录自己的感受。',
  ],
  inspiration: [
    '表达愿景、支持他人或参与公共服务',
    '这次合作为对方带来了什么实际帮助？',
    '协助同伴解决具体问题，不公开联系人。',
  ],
}

export function blankConfigs(db: Store) {
  // Use the INSERT defaults, never the current class or its credentials.
  const fields = db
    .all('pragma table_info(term_module_configs)')
    .filter((col) => col.dfltValue !== null && col.name !== 'is_enabled')
    .map((col) => col.dfltValue + ' as ' + col.name)
  return db.all(
    "select module_code,module_name,sort_order,module_code='career' is_enabled," +
      fields.join(',') +
      ' from module_configs order by sort_order',
  )
}
export function initClass(db: Store, termId: number, now: number, source?: number, legacy = false) {
  const configs = source
    ? db.all('select * from term_module_configs where term_id=?', source)
    : db.all('select * from module_configs')
  check(configs.length === 4)
  for (const item of configs) {
    const { moduleCode, moduleName, sortOrder } = item
    const row: Row = {
      termId,
      moduleCode,
      moduleName,
      sortOrder,
      updatedAt: now,
      isEnabled: moduleCode === 'career',
    }
    if (legacy) Object.assign(row, item, { configSource: 'MIGRATED' })
    else if (source)
      Object.assign(row, item, {
        termId,
        studentWebhookUrl: '',
        directorWebhookUrl: '',
        revision: 1,
        webhookVersion: 1,
        configSource: 'TEMPLATE',
        updatedAt: now,
      })
    db.insert('term_module_configs', row)
  }
  const features = source ? db.one('select * from term_features where term_id=?', source) : undefined
  db.insert('term_features', { ...features, termId, revision: 1, updatedAt: now })
  const prompts = source
    ? db.all('select * from term_module_prompts where term_id=?', source)
    : legacy
      ? db.all('select * from module_prompts')
      : []
  for (const { moduleCode } of configs) {
    const [goalPrompt, criteriaPrompt, example] = defaults[moduleCode as keyof typeof defaults]
    db.insert('term_module_prompts', {
      moduleCode,
      goalPrompt,
      criteriaPrompt,
      example,
      updatedAt: now,
      ...prompts.find((p) => p.moduleCode === moduleCode),
      termId,
      revision: 1,
    })
  }
  if (source) {
    const label = db.one('select partner_label from term_cultures where term_id=?', source)?.partnerLabel
    if (label) db.insert('term_cultures', { termId, partnerLabel: label, updatedAt: now })
  }
}
function historicalRules(db: Store, t: number) {
  const hhmm = (ms: number) => new Date(ms + 8 * 3600000).toISOString().slice(11, 16)
  for (const cfg of db.all('select module_code from term_module_configs where term_id=?', t)) {
    const w = db.one(
      'select * from week_rules where term_id=? and module_code=? order by week_start_date desc limit 1',
      t,
      cfg.moduleCode,
    )
    const row: Row = {
      configSource: w ? 'WEEK_RULE' : 'UNKNOWN',
      isEnabled: !!w,
      enableRemindNotify: false,
      enableDailyNotify: false,
      enableDeadlineNotify: false,
      enableWeeklyNotify: false,
    }
    if (w) {
      const rule = JSON.parse(w.ruleJson)
      if (rule.dates?.length) row.activeWeekdays = JSON.stringify(rule.dates.map(weekday))
      for (const k of ['dailyCutoffTime', 'dailyWarnLeadMinutes', 'requireDailyEachDay'])
        if (rule[k] != null) row[k] = rule[k]
      for (const [prefix, ms] of Object.entries({
        planRemind: w.remindAt,
        planDeadline: w.normalDeadlineAt ?? w.deadlineAt,
        weekGoalLock: w.weekGoalLockAt ?? w.deadlineAt,
        weekLock: w.weekLockAt,
      })) {
        const midnight = prefix === 'weekLock' && hhmm(ms) === '00:00'
        row[prefix + 'Day'] = weekday(date(ms - Number(midnight)))
        row[prefix + 'Time'] = midnight ? '24:00' : hhmm(ms)
      }
    }
    db.update('term_module_configs', row, 'term_id=? and module_code=?', t, cfg.moduleCode)
  }
}
export function restoreClasses(db: Store, now: number) {
  for (const t of db.all('select * from terms')) {
    const termId = t.id
    initClass(db, termId, now, undefined, t.isCurrent)
    const issue = (issueCode: string, detail: string, userId?: number) =>
      db.insert('migration_issues', {
        termId,
        userId: userId ?? null,
        issueCode,
        detail,
        createdAt: now,
      })
    const history =
      !t.isCurrent &&
      (t.isArchived ||
        t.activatedAt != null ||
        db.one(
          `select 1 from weekly_snapshots where term_id=?
    union all select 1 from participation_periods where term_id=? union all select 1 from week_submissions where term_id=? limit 1`,
          termId,
          termId,
          termId,
        ))
    if (history) {
      historicalRules(db, termId)
      issue('UNKNOWN_SUPERVISORS', '历史督导未记录，须人工核实')
      issue('PARTIAL_CONFIG', '只还原最后可证周规则，原周规则保留。历史默认锁、群地址和模板未知')
    } else if (!t.isCurrent) continue
    // No current-day role or module assignment constitutes evidence of an older class.
    const rows = db.all(
      `with evidence as (
    select user_id,min(starts_at) joined,max(ends_at) ended,max(ends_at is null) opened,null last_week from participation_periods where term_id=? group by user_id
    union all select user_id,null,null,0,max(week_start_date) from weekly_snapshots where term_id=? group by user_id
    union all select user_id,null,null,0,null from week_submissions where term_id=?
    union all select user_id,null,null,0,null from term_goals where term_id=? and ?
    union all select user_id,null,null,0,null from month_goals where term_id=? and ?
   ), facts as (select user_id,min(joined) joined_at,max(ended) ended_at,max(opened) opened,max(last_week) last_week from evidence group by user_id)
   select u.*,f.*,exists(select 1 from module_directors d where d.user_id=u.id) directed from users u left join facts f on u.id=f.user_id
   where f.user_id is not null or (? and (is_student or is_coach or directed))`,
      termId,
      termId,
      termId,
      termId,
      t.isCurrent,
      termId,
      t.isCurrent,
      t.isCurrent,
    )
    const finalWeekLockAt = history
      ? (db.one(
          'select max(week_lock_at) final_at from week_rules where term_id=? and week_start_date=?',
          termId,
          add(t.endDate, -6),
        )?.finalAt ?? at(t.endDate, '24:00'))
      : null
    const hasModule =
      t.isCurrent && db.one('select 1 from term_module_configs where term_id=? and is_enabled=1', termId)
    for (const u of rows) {
      const student = history ? true : u.isStudent
      const reachedEnd = u.lastWeek && add(u.lastWeek, 6) >= t.endDate
      const closedOnArchive = t.isArchived && t.updatedAt === u.endedAt
      // A final snapshot, closure by the archive itself, or participation through
      // the last cut-off establishes graduation. An open legacy row alone does not.
      const uncertain =
        history &&
        t.isArchived &&
        !reachedEnd &&
        !closedOnArchive &&
        (u.opened || u.endedAt == null || u.endedAt < finalWeekLockAt)
      if (uncertain)
        issue('VERIFY_EXIT', '末周封存前退出或缺少正常结业证据，默认关闭本人历史访问，待核实', u.id)
      const former = history
        ? uncertain || (!t.isArchived && !u.opened && !reachedEnd)
        : !(student || u.isCoach || u.directed)
      const memberStatus = former ? 'EXITED' : history && t.isArchived ? 'GRADUATED' : 'ACTIVE'
      const roleSource = history ? 'HISTORICAL_INFERRED' : 'MIGRATED'
      if (u.opened && (!student || u.status !== 'ACTIVE'))
        issue('OPEN_PERIOD_CONFLICT', '存在未闭合参与区间，账号已停用或已非学员', u.id)
      if (t.isCurrent && u.userId != null && !student)
        issue('FORMER_STUDENT', '存在参训证据，当前已非学员，未授予学员权限', u.id)
      if (u.joinedAt == null && student) issue('UNKNOWN_JOIN', '无可证参与起点，不回填升级时刻', u.id)
      if (t.isCurrent && student && u.status === 'ACTIVE' && !u.opened && hasModule)
        issue('MISSING_PERIOD', '在班学员无当前参与区间，待核对', u.id)
      if (history && !u.opened && !u.endedAt) issue('UNKNOWN_END', '仅有周单或快照，结束时间未知', u.id)
      const record = {
        termId,
        userId: u.id,
        memberStatus,
        roleSource,
        joinedAt: u.joinedAt ?? null,
        endedAt: memberStatus === 'ACTIVE' ? null : (u.endedAt ?? null),
        isStudent: student,
        isCoach: !!(t.isCurrent && u.isCoach),
        sortOrder: u.sortOrder,
      }
      db.insert('term_members', { ...record, createdAt: now, updatedAt: now })
      db.insert('term_member_events', {
        termId,
        userId: u.id,
        action: 'MIGRATE',
        detailJson: JSON.stringify(record),
        createdAt: now,
      })
    }
    if (t.isCurrent)
      db.run(
        'insert into term_module_directors(term_id,module_code,user_id,created_at) select ?,module_code,user_id,created_at from module_directors',
        termId,
      )
  }
}
