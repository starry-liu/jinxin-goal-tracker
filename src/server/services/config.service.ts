import { audit, check, flag, found, hash, id, str, iso, type Row, type Ctx } from '../core.js'
import { calendar, schedule, monday, date } from './calendar.service.js'
import {
  readSub,
  deriveSubmission,
  started,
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
export function config(c: Ctx, m: string) {
  const cfg = found(c.db.one('select * from module_configs where module_code=?', m))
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
function generate(c: Ctx, t: Row, cfg: Row) {
  const { db, now } = c,
    applied: string[] = []
  if (!cfg.isEnabled) return applied
  for (const x of calendar(t.startDate, t.endDate, now).weeks) {
    const params = [t.id, cfg.moduleCode, x.weekStart]
    const old = db.one('select * from week_rules where ' + whereWeek, ...params)
    if (
      old &&
      (old.sealedAt ||
        x.openAt <= now ||
        db.one('select 1 from week_submissions where ' + whereWeek, ...params))
    )
      continue
    const row = schedule(cfg, x.weekStart)
    if (old) db.update('week_rules', row, whereWeek, ...params)
    else db.insert('week_rules', { termId: t.id, moduleCode: cfg.moduleCode, ...row })
    applied.push(x.weekStart)
  }
  return applied
}
export function termInfo(c: Ctx, t: Row): Row {
  const hasData = ['term_goals', 'month_goals', 'week_submissions', 'weekly_snapshots'].some((k) =>
    c.db.one('select 1 from ' + k + ' where term_id=?', t.id),
  )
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
    hasData,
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
        'select user_id,term_week_count,detail_json from weekly_snapshots where ' + whereWeek,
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
export function saveTerm(c: Ctx, b: Row, edit: boolean) {
  const { db, now } = c
  const old = edit ? found(db.one('select * from terms where id=?', id(b.id ?? b.termId))) : undefined
  check(!old?.isArchived, 'TERM_READ_ONLY', 409)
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
        select 1 from week_submissions s where s.term_id=w.term_id and s.module_code=w.module_code and s.week_start_date=w.week_start_date
      ) has_plan from week_rules w where w.term_id=? and w.sealed_at is null and w.week_lock_at>? order by w.week_start_date`,
            t.id,
            iso(now),
          )
          .filter((w) => started(w.weekStartDate, t.switchedAt ?? now, !!w.hasPlan))
  const affected = leaving ? outstanding(current!) : []
  if (b.previewOnly)
    return {
      ...changes,
      ...cal,
      affected,
      warning: affected.length ? '切换后原学期停止写入，原周仍按期封存' : null,
    }
  if (isArchived) {
    check(old && !changed && outstanding(old).length === 0, 'TERM_READ_ONLY', 409)
    verifyArchive(c, old.id)
  }
  if (leaving) db.update('terms', { isCurrent: false, switchedAt: now }, 'id=?', current!.id)
  if (isCurrent) db.run('update terms set is_current=0 where is_current=1')
  const termId = old?.id ?? db.insert('terms', { ...changes, createdAt: now })
  if (old) db.update('terms', changes, 'id=?', termId)
  if (changed) {
    db.run('delete from week_rules where term_id=?', termId)
    db.run('delete from participation_periods where term_id=?', termId)
    db.run('delete from processed_events where event_key like ?', termId + '|%')
  }
  if (isConfirmed && (!old?.isConfirmed || changed || (isCurrent && !old?.isCurrent))) {
    for (const m of db.all('select module_code from module_configs where is_enabled=1'))
      generate(c, { ...changes, id: termId }, config(c, m.moduleCode))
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
    syncParticipants(c)
  }
  if (isArchived) {
    db.run('delete from participation_periods where term_id=? and starts_at=?', termId, iso(now))
    db.update('participation_periods', { endsAt: now }, 'term_id=? and ends_at is null', termId)
    // Keep every planned week. Frozen snapshots supply the participant-specific denominator.
  }
  audit(c, 'TERM_SAVE', 'term', termId, { old, changes, affected, previousCurrent: current?.id })
  return { ...termInfo(c, found(db.one('select * from terms where id=?', termId))), affected }
}
export function moduleView(c: Ctx, m: string) {
  const cfg = config(c, m),
    term = c.db.one('select * from terms where is_current=1')
  const ws = term ? weeks(c, term.id, m) : []
  return {
    ...mask(cfg),
    currentWeek: ws.find((x) => x.weekStart === monday(date(c.now))) ?? null,
    futureWeeks: ws.filter((x) => x.openAt > c.now),
  }
}
export function moduleChange(c: Ctx, m: string, b: Row, save: boolean) {
  const { db, now } = c,
    old = config(c, m),
    next: Row = { ...old }
  check(b.applyToCurrentWeek === undefined || typeof b.applyToCurrentWeek === 'boolean')
  const fields = [
    'isEnabled',
    'disabledTabDisplay',
    'activeWeekdays',
    'requireDailyEachDay',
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
  next.revision++
  const start = monday(date(now)),
    sample = schedule(next, start)
  const terms = db.all(
    'select * from terms where is_confirmed=1 and is_archived=0 and (is_current=1 or activated_at is null) order by id',
  )
  const current = terms.find((t) => t.isCurrent),
    w = current && weeks(c, current.id, m).find((x) => x.weekStart === start)
  const extension = b.applyToCurrentWeek === true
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
  const people =
    w && !w.sealedAt
      ? roster(c, w)
          .map((p) => {
            const original = readSub(c, w, p.userId, p),
              s = effective(original, now)
            return {
              userId: p.userId,
              displayName: db.one('select display_name from users where id=?', p.userId)?.displayName,
              status: s.status,
              submitted: !!s.submittedAt,
              deadlineAt: s.deadlineAt,
              unlockExpiresAt: s.unlockExpiresAt,
              exempt: s.isExempt,
              revision: s.revision + Number(original.status !== s.status),
            }
          })
          .filter((x) => !x.exempt)
      : []
  const affected = terms.flatMap((t) =>
    calendar(t.startDate, t.endDate, now)
      .weeks.filter(
        (x) =>
          next.isEnabled &&
          (x.openAt > now ||
            (!old.isEnabled &&
              !db.one('select 1 from week_rules where ' + whereWeek, t.id, m, x.weekStart))),
      )
      .map((x) => ({ termId: t.id, weekStart: x.weekStart })),
  )
  const counts = {
    submitted: people.filter((p) => p.submitted).length,
    missing: people.filter((p) => !p.submitted).length,
    unlocked: people.filter((p) => p.status === 'UNLOCKED').length,
  }
  const rosterVersion = db.all(
    "select id,display_name from users where status='ACTIVE' and is_student=1 order by id",
  )
  // Automatic timeout materialization changes hasPlan, not the previewed impact.
  const previewVersion = hash([
    next,
    extension,
    deadline,
    people,
    affected,
    w && { ...w, hasPlan: undefined },
    rosterVersion,
    terms,
  ])
  const result = {
    old: mask(old),
    next: mask(next),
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
    'module_configs',
    { ...next, activeWeekdays: JSON.stringify(next.activeWeekdays), updatedAt: now },
    'module_code=?',
    m,
  )
  for (const term of terms) generate(c, term, next)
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
  if (old.isEnabled !== next.isEnabled) syncParticipants(c, undefined, m)
  audit(c, 'MODULE_CONFIG_UPDATE', 'module', m, {
    ...result,
    people: people.map(({ displayName, ...p }) => p),
  })
  return moduleView(c, m)
}
