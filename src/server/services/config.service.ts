import { graduateClass } from './members.service.js'
import type { Week } from '../../shared/types.js'
import { initClass, blankConfigs } from '../db/classes.js'
import { classId } from '../core.js'
import { syncPlan } from './rule-sync.service.js'
import { directors, audit, check, flag, found, hash, id, str, iso, type Row, type Ctx } from '../core.js'
import { type RuleProjection, periodTime, evaluate, missingLevels } from './layers.service.js'
import { at, add, calendar, schedule, monday, date } from './calendar.service.js'
import {
  readSub,
  requiredDates,
  deriveSubmission,
  started,
  realPlan,
  roster,
  key,
  whereWeek,
  weeks,
  persist,
  syncParticipants,
  effective,
} from './participation.service.js'
import { resumeTerm } from './lock.service.js'
import { webhook } from './wecom.service.js'
export function config(c: Ctx, m: string, t = classId(c)) {
  const cfg = found(
    c.db.one('select * from term_module_configs where term_id=? and module_code=?', t, m),
  )
  cfg.activeWeekdays = JSON.parse(cfg.activeWeekdays)
  return cfg
}
function mask(cfg: Row) {
  const { studentWebhookUrl, directorWebhookUrl, ...rest } = cfg
  const masked = (url: string) => (url ? '****' + hash(url).slice(0, 6) : null)
  return {
    ...rest,
    studentWebhookMasked: masked(studentWebhookUrl),
    directorWebhookMasked: masked(directorWebhookUrl),
    studentWebhookConfigured: !!studentWebhookUrl,
    directorWebhookConfigured: !!directorWebhookUrl,
  }
}
// Both the preview and the writer must respect the existing window, real plans and seals.
function resolveWeek(
  cfg: Row,
  x: { weekStart: string; openAt: number },
  now: number,
  old?: Week,
  missingOnly = false,
) {
  if (
    old &&
    (missingOnly || old.sealedAt != null || old.weekLockAt <= now || x.openAt <= now || old.hasPlan)
  )
    return { retained: old } as const
  return { scheduled: schedule(cfg, x.weekStart) } as const
}
function generate(c: Ctx, t: Row, cfg: Row, missingOnly = false) {
  const { db, now } = c,
    applied: string[] = []
  if (!cfg.isEnabled) return applied
  const cal = calendar(t.startDate, t.endDate, now)
  check(cfg.termLockWeekNo <= cal.weekCount, 'INVALID_INPUT', 400, { maxWeekNo: cal.weekCount })
  const prior = new Map(weeks(c, t.id, cfg.moduleCode).map((w) => [w.weekStart, w]))
  for (const x of cal.weeks) {
    const params = [t.id, cfg.moduleCode, x.weekStart]
    const old = prior.get(x.weekStart)
    const { scheduled: row } = resolveWeek(cfg, x, now, old, missingOnly)
    if (!row) continue
    if (old) {
      db.update('week_rules', row, whereWeek, ...params)
      // Empty saved shells do not protect a future calendar. Keep their optimistic revision in sync.
      db.run(
        'update week_submissions set deadline_at=?,required_dates_json=?,revision=revision+1,updated_at=? where ' +
          whereWeek +
          " and status='DRAFT' and is_exempt=0",
        iso(row.deadlineAt),
        JSON.stringify(JSON.parse(row.ruleJson).dates),
        iso(now),
        ...params,
      )
    } else db.insert('week_rules', { termId: t.id, moduleCode: cfg.moduleCode, ...row })
    applied.push(x.weekStart)
  }
  return applied
}
const dataTables = [
  'participation_periods',
  'term_goals',
  'month_goals',
  'week_submissions',
  'weekly_snapshots',
  'weekly_reflections',
  'weekly_followups',
]
export function termList(c: Ctx, admin: boolean) {
  const populated = dataTables
    .map((k) => 'exists(select 1 from ' + k + ' where term_id=t.id)')
    .join(' or ')
  return c.db
    .all(
      `select t.*,(${populated}) has_data from terms t left join term_members m on m.term_id=t.id and m.user_id=?
    where ? or (t.is_confirmed and (m.member_status in ('ACTIVE','GRADUATED') or m.allow_exited_history)) order by t.start_date desc`,
      c.actor.id,
      admin,
    )
    .map((t) => termInfo(c, t))
}
export function termInfo(c: Ctx, t: Row): Row {
  const hasData =
    t.hasData != null
      ? !!t.hasData
      : dataTables.some((k) => c.db.one('select 1 from ' + k + ' where term_id=?', t.id))
  return {
    ...t,
    lifecycle: t.isArchived
      ? 'ARCHIVED'
      : t.isCurrent
        ? 'ACTIVE'
        : t.activatedAt
          ? 'SWITCHED'
          : t.isConfirmed
            ? 'READY'
            : 'CANDIDATE',
    ...calendar(t.startDate, t.endDate, c.now),
    hasData: hasData || t.activatedAt != null,
  }
}
function verifyArchive(c: Ctx, termId: number) {
  const { db } = c
  const modules = db.all('select distinct module_code from week_rules where term_id=?', termId)
  for (const { moduleCode } of modules) {
    const calendar = weeks(c, termId, moduleCode)
    const keys = new Set(calendar.map((w) => w.weekStart))
    for (const w of calendar) {
      if (!w.sealedAt || !w.isAssessed) continue
      const actual = new Set<number>()
      for (const snap of db.all(
        'select user_id,term_week_count,detail_json from effective_snapshots where ' + whereWeek,
        ...key(w),
      )) {
        const frozen: string[] = JSON.parse(snap.detailJson).weekKeys
        check(
          Array.isArray(frozen) &&
            new Set(frozen).size === snap.termWeekCount &&
            frozen.includes(w.weekStart) &&
            frozen.every((k) => keys.has(k)),
          'TERM_READ_ONLY',
          409,
        )
        actual.add(snap.userId)
      }
      // An earlier denominator is a projection. Use the same boundary and exemptions as sealing.
      const plans = new Map(
        db.all('select * from week_submissions where ' + whereWeek, ...key(w)).map((s) => [s.userId, s]),
      )
      for (const p of roster(c, w, w.weekLockAt)) {
        const s = deriveSubmission(w, plans.get(p.userId), p)
        if (!s.isExempt) check(actual.delete(p.userId), 'TERM_READ_ONLY', 409)
      }
      check(actual.size === 0, 'TERM_READ_ONLY', 409)
    }
  }
}
function firstWeekExemptions(
  c: Ctx,
  term: Row | undefined,
  w: Week | undefined,
  students: Row[],
  assessed: boolean,
  noDays: boolean,
): number[] {
  const ids = students.map((u) => u.id)
  if (!assessed) return ids
  if (!w || !term?.activatedAt) return noDays ? ids : []
  if (w.sealedAt != null) {
    const recorded = new Set(
      c.db
        .all('select user_id from weekly_snapshots where ' + whereWeek, ...key(w))
        .map((r) => r.userId),
    )
    return ids.filter((id) => !recorded.has(id))
  }
  const periods = new Map(roster(c, w).map((p) => [p.userId, p]))
  const plans = new Map(
    c.db.all('select * from week_submissions where ' + whereWeek, ...key(w)).map((s) => [s.userId, s]),
  )
  return ids.filter((id) => {
    const p = periods.get(id),
      s = deriveSubmission(w, plans.get(id), p)
    if (!p && !s.submittedAt && !s.isLate) return noDays
    if (s.isExempt || s.isLate || term.switchedAt == null || w.deadlineAt <= term.switchedAt)
      return s.isExempt
    if (s.submittedAt ? term.switchedAt >= w.openAt : s.status !== 'DRAFT') return false
    return s.requiredDates.every((d) => {
      const cutoff = at(d, w.dailyCutoffTime)
      return cutoff > term.switchedAt && cutoff <= c.now
    })
  })
}

export function saveTerm(c: Ctx, b: Row, edit: boolean) {
  const { db, now } = c
  const old = edit ? found(db.one('select * from terms where id=?', id(b.id ?? b.termId))) : undefined
  check(!old?.isArchived, 'TERM_READ_ONLY', 409)
  const template = b.templateTermId == null ? undefined : id(b.templateTermId)
  if (template) check(!edit && db.one('select id from terms where id=?', template))
  const cal = calendar(b.startDate ?? old?.startDate, b.endDate ?? old?.endDate, now)
  const isArchived = flag(b.isArchived ?? false),
    isCurrent = flag(b.isCurrent ?? (!isArchived && !!old?.isCurrent)),
    isConfirmed = flag(b.isConfirmed ?? (isCurrent || !!old?.isConfirmed))
  check(!(isArchived && isCurrent) && (!isCurrent || isConfirmed) && (!old?.isConfirmed || isConfirmed))
  const changes = {
    name: str(b.name ?? old?.name, 100),
    startDate: cal.startDate,
    endDate: cal.endDate,
    isConfirmed,
    isCurrent,
    isArchived,
    updatedAt: now,
  }
  const changed = old && (old.startDate !== cal.startDate || old.endDate !== cal.endDate)
  if (changed) check(!termInfo(c, old!).hasData, 'TERM_READ_ONLY', 409)
  const current = db.one('select * from terms where is_current=1')
  const leaving =
    current && ((isCurrent && current.id !== old?.id) || (!isCurrent && current.id === old?.id))
  const outstanding = (t: Row) =>
    !t.activatedAt
      ? []
      : db
          .all(
            `select w.module_code,w.week_start_date,w.week_lock_at,exists(
        select 1 from week_submissions s where s.term_id=w.term_id and s.module_code=w.module_code and s.week_start_date=w.week_start_date and ${realPlan}
      ) has_plan from week_rules w where w.term_id=? and w.sealed_at is null and w.week_lock_at>? order by w.week_start_date`,
            t.id,
            iso(now),
          )
          .filter((w) => started(w.weekStartDate, t.switchedAt ?? now, !!w.hasPlan))
  const affectedTasks =
    old?.switchedAt && isCurrent
      ? db
          .all(
            `select s.module_code,s.week_start_date,s.user_id,d.id,d.task_date,d.is_completed,json_extract(w.rule_json,'$.dailyCutoffTime') cutoff
 from week_submissions s join daily_tasks d on s.id=d.submission_id join week_rules w using(term_id,module_code,week_start_date)
 where s.term_id=? and w.sealed_at is null`,
            old.id,
          )
          .filter((d) => at(d.taskDate, d.cutoff) > old.switchedAt && at(d.taskDate, d.cutoff) <= now)
      : []
  const affected = leaving ? outstanding(current!) : []
  const from = old?.id ?? template
  if (old && isCurrent)
    check(
      !db.one(
        `select 1 from term_members m where m.term_id=? and m.is_coach=1 and
    (m.is_student=1 or exists(select 1 from term_module_directors d where d.term_id=m.term_id and d.user_id=m.user_id))`,
        old.id,
      ),
    )
  const students = old
    ? db.all(
        "select class_users.id,display_name,revision from class_users join term_members m on m.user_id=class_users.id and m.term_id=class_users.term_id where class_users.term_id=? and class_users.member_status='ACTIVE' and class_users.is_student=1 and status='ACTIVE' order by id",
        old.id,
      )
    : []
  const graduatingStudents =
    isArchived && old
      ? db.all(
          `select u.id,u.display_name,m.revision from term_members m join users u on u.id=m.user_id
    where m.term_id=? and m.is_student=1 and m.member_status='ACTIVE' order by u.id`,
          old.id,
        )
      : []
  const configs = from
    ? db.all('select * from term_module_configs where term_id=? order by sort_order', from)
    : blankConfigs(db)
  const owners = old
    ? db.all(
        'select module_code,user_id from active_class_directors where term_id=? order by user_id',
        old.id,
      )
    : []
  check(configs.length === 4)
  const ruleState = old && !changed ? configs.map((cfg) => weeks(c, old.id, cfg.moduleCode)) : []
  const enabledModules = configs
    .filter((x) => x.isEnabled)
    .map((x) => {
      const rule = {
        ...x,
        activeWeekdays:
          typeof x.activeWeekdays === 'string' ? JSON.parse(x.activeWeekdays) : x.activeWeekdays,
      }
      if (isCurrent) check(x.termLockWeekNo <= cal.weekCount)
      const prior = ruleState
        .find((ws) => ws[0]?.moduleCode === x.moduleCode)
        ?.find((w) => w.weekStart === cal.startDate)
      const { retained, scheduled } = resolveWeek(rule, cal.weeks[0], now, prior)
      const first = retained ?? { ...scheduled, ...JSON.parse(scheduled!.ruleJson) }
      const dates: string[] = first.dates
      const assessed = first.sealedAt != null ? first.isAssessed : first.weekLockAt > now
      const exempt = firstWeekExemptions(
        c,
        old,
        retained,
        students,
        assessed,
        requiredDates(first, now).length === 0,
      )
      return {
        moduleCode: x.moduleCode,
        directorIds: owners.filter((u) => u.moduleCode === x.moduleCode).map((u) => u.userId),
        studentWebhookConfigured: !!(old && x.studentWebhookUrl),
        directorWebhookConfigured: !!(old && x.directorWebhookUrl),
        firstWeekDates: dates,
        firstWeekIsAssessed: assessed,
        firstWeekDailyCutoffTime: first.dailyCutoffTime,
        firstWeekExemptCount: exempt.length,
        firstWeekExemptIds: exempt,
      }
    })
  const readiness = {
    students,
    studentCount: students.length,
    graduatingStudents,
    graduatingCount: graduatingStudents.length,
    enabledModules,
    firstWeekExemptCount: enabledModules.length
      ? students.filter((u) => enabledModules.every((m) => m.firstWeekExemptIds.includes(u.id))).length
      : 0,
    hasManifesto: !!(
      old && db.one('select team_manifesto from term_cultures where term_id=?', old.id)?.teamManifesto
    ),
    oldUnsealedWeeks: affected,
  }
  const warnings: string[] = []
  if (!readiness.hasManifesto) warnings.push('尚未填写团队宣言')
  if (!students.length) warnings.push('尚未选入考核学员')
  if (!enabledModules.length) warnings.push('无启用板块')
  for (const m of enabledModules) {
    if (!m.directorIds.length) warnings.push(m.moduleCode + ' 未配置总监')
    if (!m.studentWebhookConfigured || !m.directorWebhookConfigured)
      warnings.push(m.moduleCode + ' 机器人未配齐')
  }
  const previewVersion = hash([
    old?.id,
    template,
    { ...changes, updatedAt: old?.updatedAt },
    current?.id,
    configs,
    ruleState,
    readiness,
    affectedTasks,
    from && db.one('select * from term_features where term_id=?', from),
    from && db.all('select * from term_module_prompts where term_id=?', from),
    from && db.one('select partner_label from term_cultures where term_id=?', from),
  ])
  if (b.previewOnly)
    return {
      readiness: { ...readiness, warnings },
      previewVersion,
      ...changes,
      ...cal,
      affectedTasks,
      affected,
      warning: affected.length ? '切换后原学期停止写入，原周仍按期封存' : null,
    }
  if (b.previewVersion !== undefined)
    check(b.previewVersion === previewVersion, 'VERSION_CONFLICT', 409, { readiness, previewVersion })
  if (isArchived) {
    check(old && !changed && outstanding(old).length === 0, 'TERM_READ_ONLY', 409)
    verifyArchive(c, old.id)
  }
  if (leaving) {
    db.update('terms', { isCurrent: false, switchedAt: now }, 'id=?', current!.id)
    db.run(
      `update notification_logs set invalidated_at=?,updated_at=?,
      status=case when status='PENDING' then 'SKIPPED' else status end,
      payload_json=json_set(payload_json,'$.invalidationReason','班级已切换'),
      next_try_at=null,error_msg=case when status='PENDING' then '班级已切换' else error_msg end
      where term_id=? and notify_type<>'TEST' and invalidated_at is null and status<>'SUCCESS'`,
      iso(now),
      iso(now),
      current!.id,
    )
  }
  if (isCurrent) db.run('update terms set is_current=0 where is_current=1')
  const termId = old?.id ?? db.insert('terms', { ...changes, createdAt: now })
  if (!old) initClass(db, termId, now, template)
  if (old) db.update('terms', changes, 'id=?', termId)
  if (changed) {
    db.run('delete from period_lock_rules where term_id=?', termId)
    db.run('delete from lock_overrides where term_id=?', termId)
    db.run('delete from week_rules where term_id=?', termId)
    db.run('delete from processed_events where event_key like ?', termId + '|%')
  }
  if (isConfirmed && (!old?.isConfirmed || changed || (isCurrent && !old?.isCurrent))) {
    for (const m of db.all(
      'select module_code from term_module_configs where term_id=? and is_enabled=1',
      termId,
    ))
      generate(c, { ...changes, id: termId }, config(c, m.moduleCode, termId))
  }
  if (isCurrent && (!old?.isCurrent || changed)) {
    // Weeks which elapsed entirely outside the active term never become obligations.
    db.update(
      'week_rules',
      { sealedAt: now, isAssessed: false },
      'term_id=? and sealed_at is null and week_lock_at<=?',
      termId,
      iso(now),
    )
    db.update('terms', { activatedAt: old?.activatedAt ?? now, switchedAt: null }, 'id=?', termId)
    if (old?.switchedAt != null && !changed) resumeTerm(c, termId, old.switchedAt)
    // A term switch is not an account reactivation. Reconcile only real membership differences.
    syncParticipants(c, termId)
  }
  if (isArchived) {
    db.run('delete from participation_periods where term_id=? and starts_at=?', termId, iso(now))
    db.update('participation_periods', { endsAt: now }, 'term_id=? and ends_at is null', termId)
    graduateClass(c, termId, graduatingStudents)
    // Keep every planned week. Frozen snapshots supply the participant-specific denominator.
  }
  audit(c, 'TERM_SAVE', 'term', termId, {
    old,
    changes,
    affectedTasks,
    affected,
    previousCurrent: current?.id,
  })
  return {
    ...termInfo(c, found(db.one('select * from terms where id=?', termId))),
    affectedTasks,
    affected,
  }
}
export function moduleView(c: Ctx, m: string) {
  const cfg = config(c, m),
    term = c.db.one('select * from terms where id=?', classId(c))
  const ws = term ? weeks(c, term.id, m) : []
  return {
    ...mask(cfg),
    missingDirector: cfg.isEnabled && !directors(c, m).length,
    periodLocks: c.db.all(
      'select * from period_lock_rules where term_id=? and module_code=?',
      classId(c),
      m,
    ),
    currentWeek: ws.find((x) => x.weekStart === monday(date(c.now))) ?? null,
    futureWeeks: ws.filter((x) => x.openAt > c.now),
  }
}
export function moduleChange(c: Ctx, m: string, b: Row, save: boolean) {
  const { db, now } = c,
    termId = classId(c),
    old = config(c, m),
    next: Row = { ...old }
  check(!db.one('select is_archived from terms where id=?', termId)?.isArchived, 'TERM_READ_ONLY', 409)
  check(b.applyToCurrentWeek === undefined || typeof b.applyToCurrentWeek === 'boolean')
  const fields = [
    'isEnabled',
    'disabledTabDisplay',
    'activeWeekdays',
    'requireDailyEachDay',
    'termLockWeekNo',
    'termLockDay',
    'termLockTime',
    'monthLockWeekNo',
    'monthLockDay',
    'monthLockTime',
    'weekGoalLockDay',
    'weekGoalLockTime',
    'planRemindDay',
    'planRemindTime',
    'planDeadlineDay',
    'planDeadlineTime',
    'dailyCutoffTime',
    'dailyWarnLeadMinutes',
    'weekLockDay',
    'weekLockTime',
    'studentWebhookUrl',
    'directorWebhookUrl',
    'enableRemindNotify',
    'enableDeadlineNotify',
    'enableDailyNotify',
    'enableWeeklyNotify',
  ]
  for (const k of fields)
    if (b[k] !== undefined) next[k] = typeof old[k] === 'boolean' ? flag(b[k]) : b[k]
  for (const k of ['studentWebhookUrl', 'directorWebhookUrl']) if (next[k] !== '') webhook(next[k])
  check(['GRAY', 'HIDDEN'].includes(next.disabledTabDisplay))
  for (const k of ['termLock', 'monthLock']) {
    check(
      Number.isSafeInteger(next[k + 'WeekNo']) &&
        next[k + 'WeekNo'] >= 1 &&
        Number.isInteger(next[k + 'Day']) &&
        next[k + 'Day'] >= 1 &&
        next[k + 'Day'] <= 7 &&
        typeof next[k + 'Time'] === 'string' &&
        /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(next[k + 'Time']),
    )
  }
  if (
    b.weekGoalLockDay === undefined &&
    b.weekGoalLockTime === undefined &&
    old.weekGoalLockDay === old.planDeadlineDay &&
    old.weekGoalLockTime === old.planDeadlineTime
  ) {
    next.weekGoalLockDay = next.planDeadlineDay
    next.weekGoalLockTime = next.planDeadlineTime
  }
  if (
    next.studentWebhookUrl !== old.studentWebhookUrl ||
    next.directorWebhookUrl !== old.directorWebhookUrl
  )
    next.webhookVersion++
  next.revision++
  const start = monday(date(now)),
    sample = schedule(next, start)
  const periodTerms = db.all(
    'select * from terms where id=? and is_confirmed=1 and is_archived=0',
    termId,
  )
  // Switched terms still own their period locks, but their weekly calendars wait for activation.
  const terms = periodTerms.filter((t) => t.isCurrent || t.activatedAt == null)
  const current = terms.find((t) => t.isCurrent),
    w = current && weeks(c, current.id, m).find((x) => x.weekStart === start)
  const oldPeriods = db.all(
    'select * from period_lock_rules where term_id=? and module_code=? order by term_id,period_key',
    termId,
    m,
  )
  const exact: Record<string, number | null> = {}
  if (b.monthLockOverrides !== undefined) {
    check(
      b.monthLockOverrides &&
        typeof b.monthLockOverrides === 'object' &&
        !Array.isArray(b.monthLockOverrides) &&
        Object.keys(b.monthLockOverrides).every((k) => /^\d{4}-\d{2}$/.test(k)),
    )
    Object.assign(exact, b.monthLockOverrides)
  }
  if (b.termLockAt !== undefined) exact[''] = b.termLockAt
  if (b.monthLockAt !== undefined) {
    check(/^\d{4}-\d{2}$/.test(b.yearMonth))
    exact[b.yearMonth] = b.monthLockAt
  }
  if (Object.keys(exact).length) {
    b.termId ??= termId
    check(Number.isSafeInteger(b.termId))
    const t = found(terms.find((t) => t.id === b.termId))
    for (const [period, value] of Object.entries(exact)) {
      const rows = calendar(t.startDate, t.endDate, now).weeks.filter(
        (x) => !period || x.yearMonth === period,
      )
      check(
        rows.length &&
          (value === null ||
            (Number.isSafeInteger(value) &&
              value >= at(rows[0].weekStart) &&
              value <= at(add(rows.at(-1)!.weekStart, 7)))),
      )
    }
  }
  const extension = b.applyToCurrentWeek === true
  for (const k of ['syncUnsealedWeeks', 'clearTransitionLocks'])
    check(b[k] === undefined || typeof b[k] === 'boolean')
  const sync = !extension && next.isEnabled && b.syncUnsealedWeeks === true
  if (extension)
    check(
      (b.termId === undefined || b.termId === current?.id) &&
        (b.deadlineAt !== undefined || b.newDeadlineAt !== undefined) &&
        fields.every((k) => b[k] === undefined) &&
        !Object.keys(exact).length,
    )
  const deadline = b.deadlineAt ?? b.newDeadlineAt ?? sample.deadlineAt
  if (extension)
    check(
      w &&
        old.isEnabled &&
        next.isEnabled &&
        !w.sealedAt &&
        Number.isSafeInteger(deadline) &&
        deadline > Math.max(now, w.deadlineAt) &&
        deadline < w.weekLockAt,
      'PLAN_LOCKED',
      409,
    )
  // Changing defaults for future periods must not reopen a lock already in force.
  const periodChanges: Row[] = []
  for (const term of periodTerms) {
    const cal = calendar(term.startDate, term.endDate, now)
    for (const periodKey of ['', ...cal.months]) {
      const rule = oldPeriods.find((x) => x.termId === term.id && x.periodKey === periodKey)
      const explicit = term.id === b.termId && Object.hasOwn(exact, periodKey)
      const prefix = periodKey ? 'monthLock' : 'termLock'
      const clearedTransition =
        !extension &&
        !!rule?.isTransition &&
        (!explicit || exact[periodKey] === null) &&
        (b.clearTransitionLocks === true ||
          ['WeekNo', 'Day', 'Time'].some((k) => old[prefix + k] !== next[prefix + k]))
      const before = rule?.lockAt ?? periodTime(cal.weeks, old, periodKey)
      const after =
        (explicit ? exact[periodKey] : clearedTransition ? null : rule?.lockAt) ??
        periodTime(cal.weeks, next, periodKey)
      const pinned =
        term.activatedAt != null &&
        before <= now &&
        (explicit && !clearedTransition ? after > now : after !== before)
      check(!(explicit && !clearedTransition && pinned), 'PLAN_LOCKED', 409, { periodKey })
      periodChanges.push({
        termId: term.id,
        periodKey,
        before,
        after: pinned ? before : after,
        pinned,
        clearedTransition,
      })
    }
  }
  const projection: RuleProjection = {
    weeks: new Map(),
    submissions: new Map(),
    periodLocks: new Map(
      periodChanges.filter((x) => x.termId === current?.id).map((x) => [x.periodKey, x.after]),
    ),
  }
  const syncedWeeks: string[] = [],
    applySync: (() => void)[] = []
  const affected: Row[] = [],
    retained: Row[] = []
  for (const t of terms) {
    const cal = calendar(t.startDate, t.endDate, now)
    if (next.isEnabled)
      check(next.termLockWeekNo <= cal.weekCount, 'INVALID_INPUT', 400, {
        termId: t.id,
        maxWeekNo: cal.weekCount,
      })
    const existing = weeks(c, t.id, m)
    for (const x of cal.weeks) {
      const prior = existing.find((v) => v.weekStart === x.weekStart)
      const affectedCount = db.one(
        'select count(*) n from week_submissions s where ' + whereWeek + ' and ' + realPlan,
        t.id,
        m,
        x.weekStart,
      )!.n
      const week = { termId: t.id, weekStart: x.weekStart, weekLabel: x.weekLabel, affectedCount }
      if (sync && prior && !prior.sealedAt && prior.weekLockAt > now) {
        const plan = syncPlan(c, prior, next)
        if (plan.reason) retained.push({ ...week, reason: plan.reason })
        else {
          affected.push(week)
          syncedWeeks.push(x.weekStart)
          if (t.id === current?.id) {
            projection.weeks.set(x.weekStart, plan.updated)
            for (const [id, values] of plan.changes) projection.submissions.set(id, values)
          }
          applySync.push(plan.apply)
        }
        continue
      }
      const reason =
        prior && (prior.sealedAt || prior.weekLockAt <= now)
          ? 'SEALED'
          : prior && x.openAt <= now
            ? 'WINDOW_OPEN'
            : affectedCount
              ? 'HAS_PLAN'
              : null
      if (reason) retained.push({ ...week, reason })
      else if (next.isEnabled && !extension) affected.push(week)
    }
  }
  const projectedWeek = w && projection.weeks.get(w.weekStart)
  const people =
    w && !w.sealedAt && w.weekLockAt > now
      ? roster(c, w)
          .map((p) => {
            const original = readSub(c, w, p.userId, p),
              s = effective(original, now)
            const projected =
              extension && !s.submittedAt
                ? {
                    ...s,
                    status:
                      s.unlockKind === 'ONBOARDING' && s.status === 'UNLOCKED' ? s.status : 'DRAFT',
                    deadlineAt: Math.max(deadline, s.unlockExpiresAt ?? 0),
                  }
                : s
            const rule = projectedWeek ?? w
            const after = projectedWeek
              ? effective(
                  original.id
                    ? deriveSubmission(rule, { ...original, ...projection.submissions.get(original.id) })
                    : deriveSubmission(rule, undefined, p),
                  now,
                )
              : s
            const locks = evaluate(
              c,
              rule,
              p.userId,
              projectedWeek ? after : projected,
              projectedWeek ? projection : undefined,
            )
            const missing = missingLevels(c, rule, p.userId, after)
            const blockedLevels = s.submittedAt
              ? []
              : ([...missing, 'L3', 'L4'] as (keyof typeof locks)[]).filter(
                  (l, i, a) => a.indexOf(l) === i && locks[l].locked,
                )
            return {
              blockedLevels,
              personalDeadlineAt: projectedWeek ? after.deadlineAt : projected.deadlineAt,
              isLate: after.isLate,
              requiredDates: after.requiredDates,
              locks,
              userId: p.userId,
              displayName: db.one('select display_name from users where id=?', p.userId)?.displayName,
              status: after.status,
              submitted: !!after.submittedAt,
              deadlineAt: after.deadlineAt,
              unlockExpiresAt: after.unlockExpiresAt,
              exempt: after.isExempt,
              revision: s.revision + Number(original.status !== s.status),
            }
          })
          .filter((x) => !x.exempt)
      : []
  const counts = {
    submitted: people.filter((p) => p.submitted).length,
    missing: people.filter((p) => !p.submitted).length,
    unlocked: people.filter((p) => p.status === 'UNLOCKED').length,
  }
  const rosterVersion = db.all(
    "select id,display_name,session_version,sort_order from class_users where term_id=? and member_status='ACTIVE' and status='ACTIVE' and is_student=1 order by sort_order,id",
    termId,
  )
  // A timestamp-only timeout row is not a real plan. Bind preview to people and protected weeks.
  const previewVersion = hash([
    next,
    sync,
    syncedWeeks,
    b.clearTransitionLocks,
    sync
      ? db.all(
          `select id,revision+case when is_exempt=0 and required_dates_json!='[]' and
       ((status='DRAFT' and deadline_at<=?) or (status='UNLOCKED' and unlock_expires_at<=?)) then 1 else 0 end revision
       from week_submissions s where term_id=? and module_code=? and ` +
            realPlan +
            ' order by id',
          iso(now),
          iso(now),
          termId,
          m,
        )
      : [],
    periodChanges,
    oldPeriods,
    exact,
    b.termId,
    retained,
    db.all('select * from lock_overrides where term_id=? and module_code=? order by id', termId, m),
    extension,
    deadline,
    people,
    affected,
    w && { ...w, sealedAt: w.weekLockAt <= now ? true : w.sealedAt, hasPlan: undefined },
    rosterVersion,
    terms,
  ])
  const result = {
    old: mask(old),
    next: mask(next),
    syncedWeeks,
    periodChanges,
    oldPeriods,
    exact,
    retained,
    affected,
    people,
    counts,
    previewVersion,
    deadlineAt: extension ? deadline : null,
    currentWeek: w,
  }
  if (!save) return result
  check(
    b.previewVersion === previewVersion && (b.revision === undefined || b.revision === old.revision),
    'VERSION_CONFLICT',
    409,
    { revision: old.revision },
  )
  db.update(
    'term_module_configs',
    { ...next, activeWeekdays: JSON.stringify(next.activeWeekdays), updatedAt: now },
    'term_id=? and module_code=?',
    termId,
    m,
  )
  // One version covers both channels. Carry forward only an unchanged channel's validated version.
  if (next.webhookVersion !== old.webhookVersion) {
    for (const [channel, key] of [
      ['STUDENT_GROUP', 'studentWebhookUrl'],
      ['DIRECTOR_GROUP', 'directorWebhookUrl'],
    ]) {
      const where = ` where term_id=? and module_code=? and channel=? and invalidated_at is null and status not in ('SUCCESS','SKIPPED')`
      if (next[key] !== old[key]) {
        db.run(
          `update notification_logs set invalidated_at=?,updated_at=?,status=case when status='PENDING' then 'SKIPPED' else status end,
          payload_json=json_set(payload_json,'$.invalidationReason','机器人地址已变更'),
          next_try_at=null,error_msg=case when status='PENDING' then '机器人地址已变更' else error_msg end` +
            where,
          iso(now),
          iso(now),
          termId,
          m,
          channel,
        )
      } else {
        db.run(
          `update notification_logs set payload_json=json_set(payload_json,'$.validatedVersion',?)` +
            where +
            ` and coalesce(json_extract(payload_json,'$.validatedVersion'),json_extract(payload_json,'$.webhookVersion'))=?`,
          next.webhookVersion,
          termId,
          m,
          channel,
          old.webhookVersion,
        )
      }
    }
  }
  for (const x of periodChanges) {
    const explicit = x.termId === b.termId && Object.hasOwn(exact, x.periodKey)
    if (!explicit && !x.clearedTransition && !x.pinned) continue
    db.run(
      'delete from period_lock_rules where term_id=? and module_code=? and period_key=?',
      x.termId,
      m,
      x.periodKey,
    )
    const lockAt = x.pinned ? x.before : explicit ? exact[x.periodKey] : null
    if (lockAt !== null)
      db.insert('period_lock_rules', { termId: x.termId, moduleCode: m, periodKey: x.periodKey, lockAt })
  }
  if (!extension) {
    for (const apply of applySync) apply()
    for (const term of terms) generate(c, term, next, sync)
  }
  if (extension && w) {
    for (const p of roster(c, w)) {
      const s = readSub(c, w, p.userId, p)
      if (s.submittedAt || s.isExempt) continue
      const onboarding = s.status === 'UNLOCKED' && s.unlockKind === 'ONBOARDING'
      const until = Math.max(deadline, s.unlockExpiresAt || 0)
      persist(c, w, p.userId, s, {
        deadlineAt: until,
        isLate: false,
        status: onboarding ? 'UNLOCKED' : 'DRAFT',
        unlockKind: onboarding ? 'ONBOARDING' : 'NONE',
        unlockExpiresAt: onboarding ? until : null,
        unlockedBy: null,
        unlockReason: null,
      })
    }
    const rule = JSON.parse(
      found(db.one('select rule_json from week_rules where ' + whereWeek, ...key(w))).ruleJson,
    )
    db.update(
      'week_rules',
      {
        revision: next.revision,
        deadlineAt: deadline,
        ruleJson: JSON.stringify({ ...rule, extended: true }),
      },
      whereWeek,
      ...key(w),
    )
    // Cancel only unsent work. The sender exclusively owns in-flight delivery outcomes.
    db.run(
      `update notification_logs set invalidated_at=?,updated_at=?,
       status=case when status='PENDING' then 'SKIPPED' else status end,
       error_msg=case when status='PENDING' then '原截止已取消' else error_msg end,
       next_try_at=case when status='PENDING' then null else next_try_at end
       where term_id=? and module_code=? and json_extract(payload_json,'$.weekStart')=?
       and notify_type in ('PLAN_REMIND','PLAN_DEADLINE') and invalidated_at is null`,
      iso(now),
      iso(now),
      ...key(w),
    )
  }
  if (old.isEnabled !== next.isEnabled) syncParticipants(c, termId, undefined, m)
  audit(c, 'MODULE_CONFIG_UPDATE', 'module', m, {
    ...result,
    people: people.map(({ displayName, ...p }) => p),
  })
  return moduleView(c, m)
}
