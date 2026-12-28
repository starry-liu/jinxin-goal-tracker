import type { Week } from '../../shared/types.js'
import { evaluate, setOverride, missingLevels } from './layers.service.js'
import {
  visible,
  isModuleDirector,
  str,
  audit,
  found,
  iso,
  type Ctx,
  type Row,
  check,
  id,
} from '../core.js'
import { at, date } from './calendar.service.js'
import {
  weeks,
  effective,
  started,
  realPlan,
  roster,
  readSub,
  deriveSubmission,
  enterWeek,
  align,
  persist,
  whereWeek,
  key,
  grant,
  activeTerm,
} from './participation.service.js'
import { snapshotWeek } from './ledger.service.js'
import { enqueue } from './notification.service.js'
export { planWindow } from './window.js'
export function events(w: Week): [number, string][] {
  return [
    [w.remindAt, 'PLAN_REMIND'],
    [w.deadlineAt, 'PLAN_DEADLINE'],
    ...w.dates.map((d) => [at(d, w.dailyCutoffTime), 'DAILY_REPORT'] as [number, string]),
    [w.weekLockAt, 'WEEKLY_LOCK'],
  ]
}
function recordEvent(c: Ctx, w: Week, type: string, time: number) {
  const eventKey = [...key(w), type, time].join('|')
  return c.db.run('insert or ignore into processed_events values(?,?)', eventKey, iso(c.now)).changes
}
// Consume events missed while read-only before scheduler reload. New members enter via syncParticipants.
export function resumeTerm(c: Ctx, termId: number, switchedAt: number) {
  for (const m of c.db.all(
    'select distinct module_code from week_rules where term_id=? and sealed_at is null',
    termId,
  )) {
    for (const w of weeks(c, termId, m.moduleCode)) {
      if (w.sealedAt || w.openAt > c.now || w.weekLockAt <= c.now) continue
      for (const [time, type] of events(w)) {
        if (time > switchedAt && time <= c.now) recordEvent(c, w, type, time)
      }
      if (w.deadlineAt <= switchedAt) continue
      // Daily cutoffs can precede the plan deadline. Keep days due before the switch.
      const missedDates = w.dates.filter((d) => {
        const cutoff = at(d, w.dailyCutoffTime)
        return switchedAt < cutoff && cutoff <= c.now
      })
      if (!missedDates.length && c.now < w.deadlineAt) continue
      for (const p of roster(c, w)) {
        const s = readSub(c, w, p.userId, p)
        if (s.isLate || s.isExempt) continue
        const dates = s.requiredDates.filter((d) => !missedDates.includes(d))
        // A remote submission is a saved plan, not an obligation during the absence.
        // Once the Saturday window was reached its original assessment stays intact.
        if (s.submittedAt) {
          if (switchedAt < w.openAt && dates.length !== s.requiredDates.length) {
            const previous = s.requiredDates
            s.requiredDates = dates
            persist(c, w, p.userId, s)
            audit(c, dates.length ? 'RESUME_DATES' : 'EXEMPT', 'submission', s.id!, {
              reason: '远期周切回时剔除离开期间已截止的执行日',
              previous,
              requiredDates: dates,
              weekLabel: w.weekLabel,
            })
          }
          continue
        }
        if (s.status !== 'DRAFT') continue
        if (dates.length !== s.requiredDates.length || c.now >= w.deadlineAt)
          enterWeek(c, w, p.userId, s, dates)
      }
    }
  }
}
export function pending(c: Ctx) {
  return c.db
    .all(
      'select distinct w.term_id,w.module_code,t.is_current,t.switched_at from week_rules w join terms t on w.term_id=t.id where w.sealed_at is null and t.activated_at is not null and t.is_archived=0',
    )
    .flatMap((x) =>
      weeks(c, x.termId, x.moduleCode).filter(
        (w) => !w.sealedAt && (x.isCurrent || started(w.weekStart, x.switchedAt, w.hasPlan)),
      ),
    )
    .sort((a, b) => a.weekLockAt - b.weekLockAt)
}
export function processWeek(c: Ctx, w: Week, source: 'live' | 'startup' = 'live') {
  const { db, now } = c
  const current = db.one('select revision,sealed_at from week_rules where ' + whereWeek, ...key(w))
  if (!current || current.revision !== w.revision || current.sealedAt || now < w.openAt) return
  const term = found(db.one('select * from terms where id=?', w.termId))
  if (
    !term.activatedAt ||
    term.isArchived ||
    (!term.isCurrent &&
      !started(
        w.weekStart,
        term.switchedAt,
        !!db.one('select 1 from week_submissions s where ' + whereWeek + ' and ' + realPlan, ...key(w)),
      ))
  )
    return
  const people = roster(c, w)
  const existing = new Map(
    db.all('select * from week_submissions where ' + whereWeek, ...key(w)).map((s) => [s.userId, s]),
  )
  for (const p of people) {
    const s = deriveSubmission(w, existing.get(p.userId), p)
    // Compensation runs before term edits. A read-only deadline cannot turn a draft into a real timeout.
    if (!term.isCurrent && term.switchedAt < w.deadlineAt && s.status === 'DRAFT') continue
    align(c, w, p.userId, s)
  }
  for (const [time, type] of events(w).sort((a, b) => a[0] - b[0])) {
    if (time > now) break
    if (!recordEvent(c, w, type, time)) continue
    const sealed = type === 'WEEKLY_LOCK'
    if (sealed) {
      for (const p of people) {
        const s = readSub(c, w, p.userId, p)
        if (!s.isExempt)
          persist(c, w, p.userId, s, { status: 'FINAL_LOCKED', finalLockedAt: w.weekLockAt })
      }
      snapshotWeek(c, w)
      db.update('week_rules', { sealedAt: now }, whereWeek, ...key(w))
      audit(c, 'WEEK_SEAL', 'week', key(w).join('/'), { time, weekLabel: w.weekLabel })
    }
    if (term.isCurrent && people.length && time >= term.activatedAt) {
      const missed =
        type === 'PLAN_REMIND'
          ? now >= w.deadlineAt
          : type === 'PLAN_DEADLINE'
            ? now >= w.weekLockAt
            : (source === 'startup' && now > time) || date(now) !== date(time)
      enqueue(c, w, type, time, missed)
    }
  }
}
export function compensate(c: Ctx, source: 'live' | 'startup' = 'live') {
  for (const w of pending(c)) if (w.openAt <= c.now) c.db.tx(() => processWeek(c, w, source))
}
export function unlock(c: Ctx, b: Row) {
  check(isModuleDirector(c.actor, b.moduleCode), 'FORBIDDEN', 403)
  str(b.reason)
  activeTerm(c, id(b.termId))
  check(
    c.db.one(
      'select is_enabled from term_module_configs where term_id=? and module_code=?',
      b.termId,
      b.moduleCode,
    )?.isEnabled,
    'MODULE_DISABLED',
  )
  const w = found(weeks(c, +b.termId, b.moduleCode).find((x) => x.weekStart === b.weekStart))
  check(!w.sealedAt && c.now < w.weekLockAt, 'WEEK_FINAL_LOCKED', 409)
  check(
    b.durationHours !== null &&
      (b.userIds === undefined || (b.userId === undefined && b.targetUserId === undefined)) &&
      (b.targetUserId === undefined || b.userId === undefined || id(b.targetUserId) === id(b.userId)),
  )
  const h = b.durationHours ?? 12,
    ids = b.userIds ?? [b.targetUserId ?? b.userId]
  check(
    [12, 24].includes(h) &&
      Array.isArray(ids) &&
      ids.length &&
      new Set(ids.map(id)).size === ids.length &&
      typeof (b.reason ?? '') === 'string',
  )
  const eligible = c.db.one(
    'select count(*) n from users where ' +
      visible(c, b.termId) +
      ' and id in (select value from json_each(?))',
    JSON.stringify(ids.map(id)),
  )
  check(eligible?.n === ids.length, 'NOT_FOUND', 404)
  const people = roster(c, w)
  return ids.map((v: any) => {
    const userId = id(v),
      p = people.find((x) => x.userId === userId)
    if (!p) return { userId, success: false, reason: 'NOT_PARTICIPATING' }
    const s = effective(readSub(c, w, userId, p), c.now)
    if (s.status !== 'LATE_LOCKED' || s.isExempt)
      return { userId, success: false, reason: 'NOT_LOCKED', expiresAt: s.unlockExpiresAt }
    const locks = evaluate(c, w, userId, s),
      missing = missingLevels(c, w, userId, s)
    const conflicts = ([...missing, 'L3', 'L4'] as (keyof typeof locks)[]).filter(
      (l, i, a) => a.indexOf(l) === i && locks[l].source === 'MANUAL_LOCK',
    )
    const expiresAt = Math.min(c.now + h * 3600000, w.weekLockAt)
    if (b.previewOnly)
      return { userId, deadlineAt: s.deadlineAt, success: true, expiresAt, conflicts, missing }
    check(!conflicts.length || b.openLockedLevels === true, 'PLAN_LOCKED', 409, { conflicts, userId })
    for (const l of conflicts) setOverride(c, w, l, userId, 'UNLOCKED', expiresAt, b.reason, w.weekStart)
    return {
      userId,
      deadlineAt: s.deadlineAt,
      success: true,
      expiresAt: grant(c, w, userId, s, 'ADMIN', h, b.reason),
    }
  })
}
