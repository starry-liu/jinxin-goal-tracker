import type { Submission, Week } from '../../shared/types.js'
import { audit, check, found, iso, type Ctx, type Row } from '../core.js'
import { weekIdentity, at, add } from './calendar.service.js'
export const realPlan =
  '(s.submitted_at is not null or exists(select 1 from week_goals g where g.submission_id=s.id) or exists(select 1 from daily_tasks d where d.submission_id=s.id))'
export function weeks({ db }: Ctx, t: number, m: string): Week[] {
  return db
    .all(
      `select w.*,exists(select 1 from week_submissions s where s.term_id=w.term_id and s.module_code=w.module_code and s.week_start_date=w.week_start_date and ${realPlan}) has_plan
 from week_rules w where term_id=? and module_code=? order by week_start_date`,
      t,
      m,
    )
    .map((r, i) => ({
      termId: t,
      moduleCode: m,
      weekStart: r.weekStartDate,
      weekNo: i + 1,
      ...weekIdentity(
        r.weekStartDate,
        Math.min(Math.floor((Number(r.weekStartDate.slice(8)) - 1) / 7) + 1, i + 1),
      ),
      weekGoalLockAt: r.weekGoalLockAt,
      normalDeadlineAt: r.normalDeadlineAt,
      yearMonth: r.weekStartDate.slice(0, 7),
      openAt: at(add(r.weekStartDate, -2)),
      remindAt: r.remindAt,
      deadlineAt: r.deadlineAt,
      weekLockAt: r.weekLockAt,
      sealedAt: r.sealedAt,
      revision: r.revision,
      isAssessed: r.isAssessed,
      hasPlan: !!r.hasPlan,
      ...JSON.parse(r.ruleJson),
    }))
}
// Only real plans inside the original Saturday window start an assessment before Monday.
export function started(weekStart: string, asOf: number, hasPlan: boolean) {
  return at(weekStart) <= asOf || (hasPlan && at(add(weekStart, -2)) <= asOf)
}
export const key = (w: Week) => [w.termId, w.moduleCode, w.weekStart] as const
export const whereWeek = 'term_id=? and module_code=? and week_start_date=?'
export function roster(c: Ctx, w: Week, time = c.now) {
  const seal = time >= w.weekLockAt,
    x = iso(Math.min(time, w.weekLockAt))
  return c.db.all(
    'select * from participation_periods where term_id=? and module_code=? and starts_at' +
      (seal ? '<' : '<=') +
      '? and (ends_at is null or ends_at' +
      (seal ? '>=' : '>') +
      '?) order by (select sort_order from term_members m where m.user_id=participation_periods.user_id and m.term_id=participation_periods.term_id),user_id',
    w.termId,
    w.moduleCode,
    x,
    x,
  )
}
export function requiredDates(w: Week, start: number) {
  return w.dates.filter((d) => at(d, w.dailyCutoffTime) > start)
}
export function readSub(c: Ctx, w: Week, u: number, period?: Row): Submission {
  const row = c.db.one(
    'select * from week_submissions where ' + whereWeek + ' and user_id=?',
    ...key(w),
    u,
  )
  return deriveSubmission(w, row, period)
}
export function deriveSubmission(w: Week, row?: Row, period?: Row): Submission {
  if (row) {
    const requiredDates: string[] = JSON.parse(row.requiredDatesJson)
    // The v1 CHECK reserves is_exempt for unsubmitted plans. Preserve submitted_at
    // and use the persisted empty date set for a remote plan with no assessed days.
    return { ...row, requiredDates, isExempt: row.isExempt || !requiredDates.length } as Submission
  }
  const dates = period ? requiredDates(w, period.startsAt) : []
  return {
    status: 'DRAFT',
    deadlineAt: w.deadlineAt,
    revision: 0,
    submittedAt: null,
    structureLockAt: null,
    isLate: false,
    isExempt: !dates.length,
    unlockKind: 'NONE',
    unlockExpiresAt: null,
    requiredDates: dates,
  }
}
export function persist(c: Ctx, w: Week, u: number, s: Submission, changes: Row = {}) {
  const record = {
    requiredDatesJson: JSON.stringify(s.requiredDates),
    deadlineAt: s.deadlineAt,
    isExempt: s.isExempt,
    updatedAt: c.now,
    revision: s.revision + 1,
    ...changes,
  }
  if (s.id) c.db.update('week_submissions', record, 'id=?', s.id)
  else
    s.id = c.db.insert('week_submissions', {
      termId: w.termId,
      moduleCode: w.moduleCode,
      userId: u,
      yearMonth: w.yearMonth,
      weekStartDate: w.weekStart,
      weekNumberInTerm: w.weekNo,
      createdAt: c.now,
      ...record,
    })
  Object.assign(s, record)
  return s.id
}
export function effective(s: Submission, now: number) {
  if (
    !s.isExempt &&
    !s.submittedAt &&
    ((s.status === 'DRAFT' && now >= s.deadlineAt) ||
      (s.status === 'UNLOCKED' && now >= s.unlockExpiresAt!))
  )
    return { ...s, status: 'LATE_LOCKED', isLate: true }
  return s
}
export function align(c: Ctx, w: Week, u: number, s: Submission) {
  const e = effective(s, c.now)
  if (e.status !== s.status) {
    const id = persist(c, w, u, s, { status: e.status, isLate: true })
    audit(c, 'TIMEOUT', 'submission', id, {
      weekLabel: w.weekLabel,
      previous: s.unlockKind,
      deadline: s.deadlineAt,
    })
  }
}
export function grant(c: Ctx, w: Week, u: number, s: Submission, kind: string, hours = 24, reason = '') {
  const until = Math.min(w.weekLockAt, c.now + hours * 3600000),
    late = kind !== 'ONBOARDING'
  const id = persist(c, w, u, s, {
    status: 'UNLOCKED',
    unlockKind: kind,
    isLate: late,
    unlockExpiresAt: until,
    deadlineAt: late ? s.deadlineAt : until,
    unlockedBy: kind === 'ADMIN' ? c.actor.id : null,
    unlockReason: reason,
  })
  audit(c, 'SUBMISSION_UNLOCK', 'submission', id, {
    weekLabel: w.weekLabel,
    kind,
    until,
    hours,
    reason,
    userId: u,
    weekStart: w.weekStart,
    termId: w.termId,
    moduleCode: w.moduleCode,
    deadlineAt: s.deadlineAt,
  })
  return until
}
// Re-evaluate only this week's remaining work, never the original participation interval.
export function enterWeek(c: Ctx, w: Week, userId: number, s: Submission, resumedDates?: string[]) {
  s.requiredDates = resumedDates ?? requiredDates(w, c.now)
  s.isExempt = !s.requiredDates.length
  if (s.isExempt) {
    persist(c, w, userId, s, { unlockReason: '入场时无执行日' })
    audit(c, 'EXEMPT', 'user', userId, { termId: w.termId, week: w.weekStart, reason: '入场时无执行日' })
    return { exempt: true }
  }
  if (c.now >= w.deadlineAt)
    return { expiresAt: grant(c, w, userId, s, 'ONBOARDING'), kind: 'ONBOARDING' }
  // An open participation period still starts before the absence. Store the reduced
  // dates even without a saved draft so subsequent reads cannot restore missed days.
  if (s.id || resumedDates)
    persist(c, w, userId, s, {
      status: 'DRAFT',
      deadlineAt: w.deadlineAt,
      unlockKind: 'NONE',
      unlockExpiresAt: null,
    })
  return {}
}
export function syncParticipants(
  c: Ctx,
  termId: number,
  userId?: number | number[],
  moduleCode?: string,
) {
  const { db, now } = c,
    changes: Row[] = []
  const ids = userId ? JSON.stringify(Array.isArray(userId) ? userId : [userId]) : null
  for (const t of db.all('select * from terms where id=? and is_current=1 and is_archived=0', termId)) {
    for (const m of db.all('select * from term_module_configs where term_id=?', termId)) {
      if (moduleCode && m.moduleCode !== moduleCode) continue
      const scope = [t.id, m.moduleCode],
        calendar = weeks(c, t.id, m.moduleCode),
        ws = calendar.filter((w) => !w.sealedAt && now < w.weekLockAt && now >= w.openAt)
      for (const u of db.all(
        "select u.id,u.status,(m.is_student=1 and m.member_status='ACTIVE') is_student from users u left join term_members m on m.user_id=u.id and m.term_id=? where (m.user_id is not null or exists(select 1 from participation_periods p where p.term_id=? and p.user_id=u.id and p.ends_at is null))" +
          (ids ? ' and u.id in (select value from json_each(?))' : ''),
        termId,
        termId,
        ...(ids ? [ids] : []),
      )) {
        const p = db.one(
          'select * from participation_periods where term_id=? and module_code=? and user_id=? and ends_at is null',
          ...scope,
          u.id,
        )
        const active = !!(m.isEnabled && u.status === 'ACTIVE' && u.isStudent)
        if (active === !!p || (active && !t.isCurrent)) continue
        const row: Row = { termId: t.id, moduleCode: m.moduleCode, userId: u.id }
        if (active) {
          db.insert('participation_periods', { ...row, startsAt: now })
          const first = calendar.find(
            (x) => !x.sealedAt && x.weekLockAt > now && requiredDates(x, now).length,
          )
          if (first)
            Object.assign(row, {
              firstWeek: first.weekStart,
              weekLabel: first.weekLabel,
              exemptDates: first.dates.filter((x) => !requiredDates(first, now).includes(x)),
              deadlineAt: first.deadlineAt,
            })
          for (const w of ws) {
            const s = readSub(c, w, u.id, { startsAt: now })
            if (s.submittedAt) continue
            if (s.isLate) {
              row.expiresAt = grant(c, w, u.id, s, 'REACTIVATION')
              row.kind = 'REACTIVATION'
              continue
            }
            const entry = enterWeek(c, w, u.id, s)
            Object.assign(
              row,
              entry,
              entry.exempt
                ? { exemptReason: '入场时无执行日' }
                : entry.expiresAt
                  ? { deadlineAt: entry.expiresAt }
                  : {},
            )
          }
        } else {
          check(p!.startsAt <= now)
          if (p!.startsAt === now) db.run('delete from participation_periods where id=?', p!.id)
          else db.update('participation_periods', { endsAt: now }, 'id=?', p!.id)
        }
        changes.push({ ...row, active })
      }
    }
  }
  if (changes.length)
    audit(
      c,
      'PARTICIPATION',
      'period',
      Array.isArray(userId) ? (userId.length === 1 ? userId[0] : 'batch') : userId || 'all',
      changes,
    )
  return changes
}
export function activeTerm(c: Ctx, id: number) {
  const t = found(c.db.one('select * from terms where id=?', id))
  check(t.isCurrent && !t.isArchived, 'TERM_READ_ONLY', 409)
  return t
}
export function writable(c: Ctx, w: Week, u = c.actor.id) {
  activeTerm(c, w.termId)
  check(c.now < w.weekLockAt && !w.sealedAt, 'WEEK_FINAL_LOCKED', 409)
  const p = roster(c, w).find((r) => r.userId === u)
  check(p, 'NOT_PARTICIPATING', 409)
  const s = readSub(c, w, u, p)
  check(!s.isExempt, 'NOT_PARTICIPATING', 409)
  return s
}
