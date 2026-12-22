import type { Week } from '../../shared/types.js'
import { audit, found, iso, type Ctx, type Row, check, id } from '../core.js'
import { at, date } from './calendar.service.js'
import {
  weeks,
  started,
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
        if (s.status !== 'DRAFT' || s.submittedAt || s.isLate || s.isExempt) continue
        const dates = s.requiredDates.filter((d) => !missedDates.includes(d))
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
        !!db.one('select 1 from week_submissions where ' + whereWeek, ...key(w)),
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
      audit(c, 'WEEK_SEAL', 'week', key(w).join('/'), { time })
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
  activeTerm(c, id(b.termId))
  check(
    c.db.one('select is_enabled from module_configs where module_code=?', b.moduleCode)?.isEnabled,
    'MODULE_DISABLED',
  )
  const w = found(weeks(c, +b.termId, b.moduleCode).find((x) => x.weekStart === b.weekStart))
  check(!w.sealedAt && c.now < w.weekLockAt, 'WEEK_FINAL_LOCKED', 409)
  const h = b.durationHours ?? 12,
    ids = b.userIds ?? [b.userId]
  check(
    Number.isFinite(h) &&
      h > 0 &&
      Array.isArray(ids) &&
      ids.length &&
      typeof (b.reason ?? '') === 'string',
  )
  const people = roster(c, w)
  return ids.map((v: any) => {
    const userId = id(v),
      p = people.find((x) => x.userId === userId)
    if (!p) return { userId, success: false, reason: 'NOT_PARTICIPATING' }
    const s = readSub(c, w, userId, p)
    if (s.status !== 'LATE_LOCKED' || s.isExempt)
      return { userId, success: false, reason: 'NOT_LOCKED', expiresAt: s.unlockExpiresAt }
    return { userId, success: true, expiresAt: grant(c, w, userId, s, 'ADMIN', h, b.reason) }
  })
}
