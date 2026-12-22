import { audit, check, flag, found, hash, id, str, iso, type Row, type Ctx } from '../core.js'
import { calendar, schedule, monday, date, at, add } from './calendar.service.js'
import {
  readSub,
  roster,
  key,
  whereWeek,
  weeks,
  persist,
  syncParticipants,
  effective,
} from './participation.service.js'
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
    if (old && (old.sealedAt || x.openAt <= now)) continue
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
  const pending = (t: number) =>
    db
      .all(
        'select module_code,week_start_date,week_lock_at from week_rules where term_id=? and sealed_at is null and week_lock_at>? order by week_start_date',
        t,
        iso(now),
      )
      .filter(
        (w) =>
          at(add(w.weekStartDate, -2)) <= now ||
          db.one('select 1 from week_submissions where ' + whereWeek, t, w.moduleCode, w.weekStartDate),
      )
  const outstanding = (t: Row) =>
    !t.activatedAt
      ? []
      : pending(t.id).filter((w) => t.isCurrent || at(add(w.weekStartDate, -2)) <= t.switchedAt)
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
    // A frozen key must resolve to a sealed result or to a retained projection.
    const inconsistent = db.one(
      `with latest as (
 select *,row_number() over(partition by user_id,module_code order by week_start_date desc) seq
 from weekly_snapshots where term_id=?)
 select 1 from latest s where seq=1 and (
 coalesce(json_array_length(s.detail_json,'$.weekKeys'),0)<>s.term_week_count or
 (select count(*) from week_rules w where w.term_id=s.term_id and w.module_code=s.module_code
 and w.week_start_date in (select value from json_each(s.detail_json,'$.weekKeys'))
 and (w.sealed_at is null or exists(select 1 from weekly_snapshots p where p.term_id=w.term_id
 and p.module_code=w.module_code and p.user_id=s.user_id and p.week_start_date=w.week_start_date)))<>s.term_week_count) limit 1`,
      old.id,
    )
    check(!inconsistent, 'TERM_READ_ONLY', 409)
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
  if (isConfirmed && (!old?.isConfirmed || changed)) {
    for (const m of db.all('select module_code from module_configs where is_enabled=1'))
      generate(c, { ...changes, id: termId }, config(c, m.moduleCode))
  }
  if (isCurrent && (!old?.isCurrent || changed)) {
    // Weeks which elapsed entirely outside the active term never become obligations.
    db.update(
      'week_rules',
      { sealedAt: now },
      'term_id=? and sealed_at is null and week_lock_at<=?',
      termId,
      iso(now),
    )
    db.update('terms', { activatedAt: old?.activatedAt ?? now, switchedAt: null }, 'id=?', termId)
    if (old?.activatedAt == null || old?.switchedAt) {
      db.update(
        'participation_periods',
        { endsAt: now },
        'term_id=? and starts_at<? and ends_at is null',
        termId,
        iso(now),
      )
    }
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
  const previewVersion = hash([next, extension, deadline, people, affected, w, rosterVersion, terms])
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
    db.update(
      'notification_logs',
      { status: 'SKIPPED', errorMsg: '原截止已取消', updatedAt: now },
      "term_id=? and module_code=? and json_extract(payload_json,'$.weekStart')=? and notify_type in ('PLAN_REMIND','PLAN_DEADLINE') and status in ('PENDING','REVIEW','FAILED','UNKNOWN','SENDING')",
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
