import {
  audit,
  check,
  found,
  hash,
  id,
  isModuleDirector,
  str,
  visible,
  type Ctx,
  type Row,
} from '../core.js'
import type { LayerLocks, Level, Submission, Week } from '../../shared/types.js'
import { at, add } from './calendar.service.js'
import {
  activeTerm,
  deriveSubmission,
  requiredDates,
  roster,
  weeks,
  readSub,
  effective,
} from './participation.service.js'

const levels: Level[] = ['L1', 'L2', 'L3', 'L4']
export const periodKey = (level: Level, w: Week) =>
  level === 'L1' ? '' : level === 'L2' ? w.yearMonth : w.weekStart
export function periodTime(ws: { weekStart: string; yearMonth: string }[], cfg: Row, key: string) {
  const list = key ? ws.filter((x) => x.yearMonth === key) : ws
  const prefix = key ? 'monthLock' : 'termLock'
  return at(
    add(list[Math.min(list.length, cfg[prefix + 'WeekNo']) - 1].weekStart, cfg[prefix + 'Day'] - 1),
    cfg[prefix + 'Time'],
  )
}
export interface RuleProjection {
  weeks: Map<string, Week>
  submissions: Map<number, Row>
  periodLocks: Map<string, number>
}
export function policy(c: Ctx, ws: Week[], u: number, projection?: RuleProjection) {
  const { db } = c,
    { termId: t, moduleCode: m } = ws[0],
    args = [t, m, u]
  const cfg = found(db.one('select * from term_module_configs where term_id=? and module_code=?', t, m))
  const scope = ' where term_id=? and module_code=?'
  const exact = db.all('select * from period_lock_rules' + scope, t, m)
  const overrides = db.all(
    'select * from lock_overrides' + scope + ' and (user_id=? or user_id is null) order by user_id desc',
    ...args,
  )
  const plans = db.all('select * from week_submissions' + scope + ' and user_id=?', ...args)
  if (projection) {
    for (const plan of plans) Object.assign(plan, projection.submissions.get(plan.id))
    for (const lock of overrides) {
      const week = projection.weeks.get(lock.makeupWeek ?? lock.periodKey)
      if (week && lock.expiresAt > week.weekLockAt) lock.expiresAt = week.weekLockAt
    }
  }
  const periods = db.all(
    'select * from participation_periods' + scope + ' and user_id=? order by starts_at',
    ...args,
  )
  const first = ws.find(
    (w) =>
      w.isAssessed &&
      periods.some(
        (p) =>
          p.startsAt < w.weekLockAt &&
          (!p.endsAt || p.endsAt >= w.weekLockAt) &&
          requiredDates(w, p.startsAt).length,
      ) &&
      !plans.some(
        (s) => s.weekStartDate === w.weekStart && (s.isExempt || s.requiredDatesJson === '[]'),
      ),
  )
  const upperTime = (key: string) =>
    projection?.periodLocks.get(key) ??
    exact.find((x) => x.periodKey === key)?.lockAt ??
    periodTime(ws, cfg, key)
  // L1/L2 exceptions belong to a term or month, regardless of the card used to edit it.
  const activePeriod = periods.find((p) => p.startsAt <= c.now && (!p.endsAt || p.endsAt > c.now))
  const candidates = ws
    .filter((x) => !x.sealedAt && x.weekLockAt > c.now && x.isAssessed)
    .map((x) => ({
      week: x,
      sub: deriveSubmission(
        x,
        plans.find((p) => p.weekStartDate === x.weekStart),
        activePeriod,
      ),
    }))
  function exception(x: Week, sub: Submission, automaticAt: number) {
    if (sub.isExempt || sub.submittedAt) return
    if (sub.status === 'UNLOCKED' && sub.unlockExpiresAt! > c.now)
      return { source: sub.unlockKind, until: sub.unlockExpiresAt! }
    if (
      first === x &&
      c.now < sub.deadlineAt &&
      (periods[0]?.startsAt >= automaticAt || sub.requiredDates.length < x.dates.length)
    )
      return { source: 'FIRST_ENTRY', until: sub.deadlineAt }
  }
  return (w: Week, s: Submission, live = true): LayerLocks => {
    const end = s.structureLockAt ?? s.deadlineAt
    const automatic = {
      L1: upperTime(''),
      L2: upperTime(w.yearMonth),
      L3:
        w.normalDeadlineAt === null || w.weekGoalLockAt === w.normalDeadlineAt
          ? end
          : Math.min(end, w.weekGoalLockAt),
      L4: end,
    }
    const result = {} as LayerLocks
    for (const level of levels) {
      const key = periodKey(level, w),
        automaticAt = automatic[level]
      const isOpen = (x: Row) =>
        x.openEdit &&
        (!x.expiresAt || x.expiresAt > c.now) &&
        (!x.makeupWeek || !plans.some((p) => p.weekStartDate === x.makeupWeek && p.submittedAt))
      const override = overrides.find(
        (x) => x.level === level && x.periodKey === key && (x.manualLock || isOpen(x)),
      )
      const open = override && isOpen(override)
      const terminal = !live || !cfg.isEnabled || s.isExempt || !!w.sealedAt || w.weekLockAt <= c.now
      const upper = level === 'L1' || level === 'L2'
      let special: ReturnType<typeof exception>
      if (!terminal && !override && c.now >= automaticAt) {
        if (!upper) special = exception(w, s, automaticAt)
        else if (!plans.some((x) => x.submittedAt && (!key || x.yearMonth === key))) {
          for (const { week, sub } of candidates) {
            if (key && week.yearMonth !== key) continue
            // Rule previews can supply a projected deadline for the selected week.
            const grant = exception(week, week === w ? s : sub, automaticAt)
            if (grant && (!special || special.until < grant.until)) special = grant
          }
        }
      }
      const source = terminal
        ? 'READ_ONLY'
        : override
          ? open
            ? 'MANUAL_OPEN'
            : 'MANUAL_LOCK'
          : c.now < automaticAt
            ? 'AUTO_OPEN'
            : (special?.source ?? 'AUTO_LOCK')
      const locked = terminal || !!(override ? !open : c.now >= automaticAt && !special)
      const limit =
        level === 'L1'
          ? ws.at(-1)!.weekLockAt
          : level === 'L2'
            ? ws.filter((x) => x.yearMonth === key).at(-1)!.weekLockAt
            : w.weekLockAt
      const expiresAt = terminal
        ? null
        : open
          ? Math.min(override!.expiresAt ?? limit, limit)
          : (special?.until ?? null)
      result[level] = {
        source,
        automaticAt,
        locked,
        scope: override ? (override.userId ? 'USER' : 'ALL') : null,
        expiresAt,
        nextChangeAt: terminal
          ? null
          : (expiresAt ?? Math.min(limit, !override && automaticAt > c.now ? automaticAt : limit)),
        canEdit: !c.actor.isReadOnly && !locked && c.actor.id === u && c.actor.isStudent,
        canCorrect: !terminal && locked && isModuleDirector(c.actor, m),
      }
    }
    return result
  }
}
export function evaluate(c: Ctx, w: Week, u: number, s: Submission, projection?: RuleProjection) {
  const ws = weeks(c, w.termId, w.moduleCode).map((x) => projection?.weeks.get(x.weekStart) ?? x)
  return policy(c, ws, u, projection)(found(ws.find((x) => x.weekStart === w.weekStart)), s)
}
export function missingLevels(c: Ctx, w: Week, u: number, s: Submission) {
  const args = [w.termId, w.moduleCode, u],
    q = ' where term_id=? and module_code=? and user_id=?'
  const dates = c.db.all('select task_date from daily_tasks where submission_id=?', s.id ?? 0)
  return levels.filter((l) =>
    l === 'L1'
      ? !c.db.one('select 1 from term_goals' + q, ...args)
      : l === 'L2'
        ? !c.db.one('select 1 from month_goals' + q + ' and year_month=?', ...args, w.yearMonth)
        : l === 'L3'
          ? !c.db.one('select 1 from week_goals where submission_id=?', s.id ?? 0)
          : !dates.length ||
            (w.requireDailyEachDay && s.requiredDates.some((d) => !dates.some((x) => x.taskDate === d))),
  )
}
export function setOverride(
  c: Ctx,
  w: Week,
  level: Level,
  userId: number | null,
  action: string,
  expiresAt: number | null,
  reason: string,
  makeupWeek: string | null = null,
  affectedCount = 1,
) {
  const { termId, moduleCode } = w,
    period = periodKey(level, w)
  const old = c.db.one(
    'select * from lock_overrides where term_id=? and module_code=? and level=? and period_key=? and user_id is ?',
    termId,
    moduleCode,
    level,
    period,
    userId,
  )
  if (old) c.db.run('delete from lock_overrides where id=?', old.id)
  const next = {
    makeupWeek,
    termId,
    moduleCode,
    userId,
    level,
    periodKey: period,
    manualLock: action === 'LOCKED' || !!old?.manualLock,
    openEdit: action === 'UNLOCKED',
    expiresAt,
    operatorId: c.actor.id,
    reason,
    updatedAt: c.now,
  }
  if (action !== 'DEFAULT') c.db.insert('lock_overrides', next)
  audit(c, 'LAYER_LOCK', 'module', moduleCode, {
    old,
    next,
    action,
    affectedCount,
    weekLabel: w.weekLabel,
  })
}
export function manage(c: Ctx, m: string, b: Row, preview: boolean) {
  check(isModuleDirector(c.actor, m), 'FORBIDDEN', 403)
  const t = id(b.termId),
    ls: Level[] = b.levels
  activeTerm(c, t)
  check(
    Array.isArray(ls) &&
      ls.length &&
      ls.every((l) => levels.includes(l)) &&
      new Set(ls).size === ls.length &&
      (ls.length === 1 || ls.every((l) => l === 'L3' || l === 'L4')),
  )
  const all = b.targetScope === 'ALL'
  check(
    !('userId' in b) &&
      !('userIds' in b) &&
      ((all && !('targetUserId' in b)) || b.targetScope === 'USER'),
  )
  const u = all ? null : id(b.targetUserId),
    reason = str(b.reason),
    action = b.action
  check(['LOCKED', 'UNLOCKED', 'DEFAULT'].includes(action))
  if (action === 'UNLOCKED') check([null, 12, 24].includes(b.durationHours))
  else check(b.durationHours == null)
  if (ls[0] === 'L2') check(typeof b.yearMonth === 'string' && /^\d{4}-\d{2}$/.test(b.yearMonth))
  if (ls.includes('L3') || ls.includes('L4'))
    check(typeof b.weekStart === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.weekStart))
  if (u !== null) found(c.db.one('select id from users where ' + visible(c, t) + ' and id=?', u))
  const list = weeks(c, t, m)
    .filter(
      (x) =>
        ls[0] === 'L1' || (ls[0] === 'L2' ? x.yearMonth === b.yearMonth : x.weekStart === b.weekStart),
    )
    .filter((x) => !x.sealedAt && x.weekLockAt > c.now)
  check(list.length, 'WEEK_FINAL_LOCKED', 409)
  const w = list[0],
    expiresAt =
      action === 'UNLOCKED' && b.durationHours
        ? Math.min(c.now + b.durationHours * 3600000, list.at(-1)!.weekLockAt)
        : null
  const people = roster(c, w).flatMap((p) => {
    if (u && p.userId !== u) return []
    const user = found(
      c.db.one('select id,display_name from users where ' + visible(c, t) + ' and id=?', p.userId),
    )
    for (const x of list) {
      const raw = readSub(c, x, user.id, p),
        s = effective(raw, c.now)
      if (s.isExempt) continue
      const locks = evaluate(c, x, user.id, s)
      return [
        {
          ...user,
          revision: s.revision + Number(raw.status !== s.status),
          status: s.status,
          locks,
          missing: missingLevels(c, x, user.id, s),
          exceptions: ls.filter((l) => all && locks[l].scope === 'USER'),
        },
      ]
    }
    return []
  })
  check(people.length, 'NOT_PARTICIPATING', 409)
  const previewVersion = hash([
    c.db.one("select max(id) v from audit_logs where action='LAYER_LOCK' and target_id=?", m),
    c.actor.id,
    t,
    m,
    ls,
    u,
    reason,
    action,
    b.durationHours,
    list,
    people,
    c.db.all('select * from lock_overrides where term_id=? and module_code=? order by id', t, m),
  ])
  if (!preview) {
    if (all || b.previewVersion != null)
      check(b.previewVersion === previewVersion, 'VERSION_CONFLICT', 409)
    for (const level of ls)
      setOverride(
        c,
        w,
        level,
        u,
        action,
        expiresAt,
        reason,
        null,
        people.filter((p) => !p.exceptions.includes(level)).length,
      )
  }
  return {
    people,
    expiresAt,
    previewVersion,
    action,
    levels: ls,
    exceptions: people.filter((x) => x.exceptions.length),
  }
}
