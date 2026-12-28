import {
  criteria,
  goalVersion,
  prepareGoals,
  sameGoal,
  removed,
  protectOutcomes,
  type Removed,
} from './goal-fields.js'
import type { Week, Submission, Task } from '../../shared/types.js'
import { evaluate } from './layers.service.js'
import { check, isModuleDirector, visible, hash, audit, str, id, type Row, type Ctx } from '../core.js'
import {
  weeks,
  readSub,
  roster,
  activeTerm,
  writable,
  persist,
  requiredDates,
} from './participation.service.js'
import { weekday, date } from './calendar.service.js'
import { planWindow, onTime, resetGrant, taskCoverage } from './window.js'
type UpperLevel = 'term' | 'month'
// Keep the legacy authorization baseline server-side, out of DTOs and snapshot JSON.
function storedGoal(row: Row) {
  return Object.defineProperty(row, 'contentShareRevision', { enumerable: false })
}
function readGoals(c: Ctx, t: number, m: string, u: number, ym: string, level: UpperLevel) {
  const month = level === 'month'
  return c.db
    .all(
      'select id,content,sort_order,updated_at,success_criteria,target_value,target_unit,shared_with_partner,share_revision,content_share_revision from ' +
        level +
        '_goals where term_id=? and module_code=? and user_id=?' +
        (month ? ' and year_month=?' : '') +
        ' order by sort_order,id',
      t,
      m,
      u,
      ...(month ? [ym] : []),
    )
    .map(storedGoal)
}
export function upper(c: Ctx, t: number, m: string, u: number, ym: string) {
  const termGoals = readGoals(c, t, m, u, ym, 'term'),
    monthGoals = readGoals(c, t, m, u, ym, 'month')
  return {
    termGoals,
    monthGoals,
    termGoalsVersion: goalVersion(termGoals),
    monthGoalsVersion: goalVersion(monthGoals),
  }
}
export function lower(c: Ctx, s: Submission) {
  const q = ' where submission_id=? order by sort_order,id'
  return {
    weekGoals: c.db
      .all(
        'select id,content,sort_order,no_action_needed,success_criteria,target_value,target_unit,shared_with_partner,share_revision,content_share_revision from week_goals' +
          q,
        s.id || 0,
      )
      .map(storedGoal),
    dailyTasks: c.db.all(
      'select id,content,sort_order,task_date,weekday,week_goal_id,is_completed,completed_at from daily_tasks' +
        q,
      s.id || 0,
    ) as Task[],
  }
}
export function lines(items: any, limit = Infinity): Row[] {
  check(Array.isArray(items))
  const out = items
    .map((x) => (typeof x === 'string' ? { content: x } : x))
    .map((x) => {
      check(x && typeof x.content === 'string')
      return { ...x, content: x.content.trim() }
    })
    .filter((x) => x.content)
  check(out.length <= limit)
  for (const k of ['id', 'clientId']) {
    const ids = out.filter((x) => x[k] != null).map((x) => (k === 'id' ? id(x.id) : str(x.clientId)))
    check(ids.length === new Set(ids).size)
  }
  return out
}
function version(ok: boolean, data: Row) {
  check(ok, 'VERSION_CONFLICT', 409, data)
}
export function target(c: Ctx, m: string, b: Row) {
  const u = b.targetUserId === undefined ? c.actor.id : id(b.targetUserId)
  check(
    (b.userId === undefined || id(b.userId) === u) &&
      (u === c.actor.id ? c.actor.isStudent : isModuleDirector(c.actor, m)),
    'FORBIDDEN',
    403,
  )
  check(c.db.one('select id from users where ' + visible(c) + ' and id=?', u), 'NOT_FOUND', 404)
  return u
}
function authorize(c: Ctx, b: Row, lock: import('../../shared/types.js').LayerLock, level: string) {
  if (lock.canEdit) return
  check(
    lock.canCorrect && b.targetUserId != null,
    lock.locked ? 'PLAN_LOCKED' : 'FORBIDDEN',
    lock.locked ? 409 : 403,
    { level, source: lock.source },
  )
  str(b.reason)
}
export function saveUpper(
  c: Ctx,
  m: string,
  b: Row,
  only?: undefined,
  pending?: Removed,
): ReturnType<typeof upper>
export function saveUpper(c: Ctx, m: string, b: Row, only: UpperLevel): Row
export function saveUpper(c: Ctx, m: string, b: Row, only?: UpperLevel, pending: Removed = []) {
  const t = id(b.termId),
    u = target(c, m, b),
    ym = b.yearMonth
  activeTerm(c, t)
  const ws = weeks(c, t, m)
  if (only === 'month') check(/^\d{4}-\d{2}$/.test(ym) && ws.some((x) => x.yearMonth === ym))
  const candidates = ws.filter(
    (x) =>
      (!b.weekStart || b.weekStart === x.weekStart) &&
      (only === 'term' || x.yearMonth === ym) &&
      !x.sealedAt &&
      x.weekLockAt > c.now,
  )
  check(candidates.length, 'TERM_READ_ONLY', 409)
  const w = candidates.find(
    (x) =>
      !readSub(
        c,
        x,
        u,
        roster(c, x).find((p) => p.userId === u),
      ).isExempt,
  )
  check(w, 'NOT_PARTICIPATING', 409)
  const locks = evaluate(c, w, u, writable(c, w, u))
  function readScope() {
    if (!only) return upper(c, t, m, u, ym)
    const list = readGoals(c, t, m, u, ym, only)
    // Return only this level's data and fingerprint to split callers.
    return only === 'term'
      ? { termGoals: list, termGoalsVersion: goalVersion(list) }
      : { yearMonth: ym, monthGoals: list, monthGoalsVersion: goalVersion(list) }
  }
  const old = readScope()
  if (only) {
    const key = only === 'term' ? 'termGoalsVersion' : 'monthGoalsVersion'
    version(b[key] === old[key], old)
    const layer = only === 'term' ? 'L1' : 'L2'
    authorize(c, b, locks[layer], layer)
  } else
    version(
      b.termGoalsVersion === old.termGoalsVersion && b.monthGoalsVersion === old.monthGoalsVersion,
      { termGoalsVersion: old.termGoalsVersion, monthGoalsVersion: old.monthGoalsVersion },
    )
  const deleted: Removed = [...pending]
  for (const level of ['term', 'month'] as const) {
    const month = level === 'month',
      k = month ? 'monthGoals' : 'termGoals',
      table = level + '_goals'
    if ((only && only !== level) || b[k] === undefined) continue
    const previous = old[k]!
    const raw = lines(b[k], 5)
    // Legacy submissions can repeat an unchanged list of plain strings without IDs.
    if (
      raw.length === previous.length &&
      raw.every((x, i) => x.id == null && x.content === previous[i].content)
    )
      raw.forEach((x, i) => {
        x.id = previous[i].id
      })
    const items = prepareGoals(c, t, raw, previous, u === c.actor.id)
    if (
      items.length === previous.length &&
      items.every((x, i) => sameGoal(x, previous[i]) && (x.id == null || x.id === previous[i].id))
    )
      continue
    const levelKey = month ? 'L2' : 'L1'
    authorize(c, b, locks[levelKey], levelKey)
    if (!locks[levelKey].canEdit)
      audit(c, 'DIRECTOR_CORRECTION', 'user', u, {
        termId: t,
        moduleCode: m,
        yearMonth: ym,
        level: levelKey,
        reason: b.reason,
        before: old[k],
        after: items.map((x) => ({ content: x.content, ...criteria(x) })),
      })
    if (!items.length)
      check(
        !c.db.one(
          'select 1 from week_submissions where submitted_at is not null and term_id=? and module_code=? and user_id=?' +
            (month ? ' and year_month=?' : ''),
          t,
          m,
          u,
          ...(month ? [ym] : []),
        ),
        'PLAN_INCOMPLETE',
        400,
        { missing: [k] },
      )
    deleted.push(...removed(levelKey, month ? ym : '', previous, items))
    items.forEach((x, i) => {
      const data = {
        ...criteria(x),
        shareRevision: x.shareRevision,
        contentShareRevision: x.shareRevision,
        content: x.content,
        sortOrder: i + 1,
        updatedAt: c.now,
      }
      const sharingChanged =
        (previous.find((g) => g.id === x.id)?.sharedWithPartner ?? false) !== data.sharedWithPartner
      let goalId = x.id
      if (x.id != null) {
        const prev = previous.find((g) => g.id === x.id)
        check(prev)
        if (!sameGoal(prev, x) || prev.sortOrder !== i + 1) c.db.update(table, data, 'id=?', x.id)
      } else
        goalId = c.db.insert(table, {
          ...data,
          termId: t,
          moduleCode: m,
          userId: u,
          ...(month ? { yearMonth: ym } : {}),
          createdAt: c.now,
        })
      if (sharingChanged)
        audit(c, 'PARTNER_SHARING', 'user', u, {
          termId: t,
          moduleCode: m,
          goalLevel: levelKey,
          periodKey: month ? ym : '',
          goalId,
          sharedWithPartner: data.sharedWithPartner,
        })
    })
    for (const g of previous)
      if (!items.some((x) => x.id === g.id)) c.db.run('delete from ' + table + ' where id=?', g.id)
  }
  protectOutcomes(c, { termId: t, moduleCode: m, userId: u }, b, deleted)
  return readScope()
}
export function editableDates(w: Week, s: Submission, now: number) {
  return s.status === 'UNLOCKED' && s.unlockKind === 'ONBOARDING' && now < s.unlockExpiresAt!
    ? s.requiredDates.filter((d) => requiredDates(w, now).includes(d))
    : s.requiredDates
}
export function savePlan(c: Ctx, w: Week, b: Row, submit: boolean, only?: 'L3' | 'L4') {
  const { db, now } = c,
    u = target(c, w.moduleCode, b),
    s = writable(c, w, u)
  version(b.revision === s.revision, { revision: s.revision })
  const mode = planWindow(now, w, s),
    locks = evaluate(c, w, u, s)
  if (only) authorize(c, b, locks[only], only)
  const goalsOnly = only === 'L3'
  const cleanSubmit =
    submit &&
    ![
      'termGoals',
      'monthGoals',
      'termGoalsVersion',
      'monthGoalsVersion',
      'weekGoals',
      'dailyTasks',
    ].some((k) => Object.hasOwn(b, k))
  const behalf = submit && b.confirmSubmit === true
  if (behalf) {
    check(isModuleDirector(c.actor, w.moduleCode) && b.targetUserId != null, 'FORBIDDEN', 403)
    check(!s.submittedAt && s.isLate, 'PLAN_LOCKED', 409)
    str(b.reason)
  } else if (submit) {
    check(u === c.actor.id, 'FORBIDDEN', 403)
    check(!mode.endsWith('LOCKED'), mode, 409)
  }
  if (
    !submit &&
    mode.endsWith('LOCKED') &&
    !locks.L3.canEdit &&
    !locks.L4.canEdit &&
    !locks.L3.canCorrect &&
    !locks.L4.canCorrect
  )
    check(false, mode, 409)
  const confirming = b.confirmationVersion !== undefined || !!b.confirmedTaskIds?.length
  const old = lower(c, s),
    dates = editableDates(w, s, now)
  // Exempt tasks on an already submitted plan are evidence, never draft removals.
  const excluded = old.dailyTasks.filter(
    (t) => !goalsOnly && s.submittedAt && !dates.includes(t.taskDate),
  )
  const active = old.dailyTasks.filter((t) => !excluded.includes(t))
  const expired = goalsOnly ? [] : active.filter((t) => !dates.includes(t.taskDate)).map((t) => t.id)
  const goals = prepareGoals(
    c,
    w.termId,
    lines(b.weekGoals === undefined ? old.weekGoals : b.weekGoals, 10),
    old.weekGoals,
    u === c.actor.id,
    true,
  )
  if (goalsOnly && s.submittedAt)
    check(goals.length, 'PLAN_INCOMPLETE', 400, { missing: ['weekGoals'], missingDates: [] })
  const requested = lines(b.dailyTasks === undefined ? active : b.dailyTasks)
  const tasks = requested.filter((t) => {
    const original = excluded.find((x) => x.id === t.id)
    if (original) {
      check(
        t.content === original.content &&
          t.taskDate === original.taskDate &&
          t.weekGoalId === original.weekGoalId,
        'NOT_PARTICIPATING',
        409,
      )
      return false
    }
    return !expired.includes(t.id)
  })
  // A removed same-plan goal unlinks its tasks, without accepting cross-plan IDs.
  for (const task of tasks)
    if (task.weekGoalId != null && !goals.some((g) => g.id === task.weekGoalId)) {
      check(old.weekGoals.some((g) => g.id === task.weekGoalId))
      task.weekGoalId = null
    }
  check(
    (b.dailyTasks ?? []).every((x: Row) => typeof x === 'object' && !invalidCompletion(x)),
    'INVALID_INPUT',
  )
  function invalidCompletion(x: Row) {
    return (
      'isCompleted' in x ||
      'completedAt' in x ||
      'completed' in x ||
      'is_completed' in x ||
      'completed_at' in x
    )
  }
  const exempt = submit && !dates.length
  check(goalsOnly || exempt || tasks.every((x) => dates.includes(x.taskDate)))
  const reference = (t: Row) =>
    t.weekGoalClientId == null
      ? (t.weekGoalId ?? null)
      : goals.find((g) => g.clientId === t.weekGoalClientId)?.id
  const differs = (prev: Task, t: Row) =>
    prev.content !== t.content || prev.taskDate !== t.taskDate || prev.weekGoalId !== reference(t)
  const changedGoals =
    goals.length !== old.weekGoals.length ||
    goals.some((g, i) => g.id !== old.weekGoals[i]?.id || !sameGoal(g, old.weekGoals[i]))
  const changedTasks =
    tasks.length !== active.length ||
    tasks.some((t, i) => t.id !== active[i].id || differs(active[i], t))
  if (!exempt) {
    if (changedGoals) authorize(c, b, locks.L3, 'L3')
    if (changedTasks) authorize(c, b, locks.L4, 'L4')
    if (!only && !submit && !changedGoals && !changedTasks && mode.endsWith('LOCKED'))
      check(false, mode, 409)
  }
  // Compute the confirmation against the current persisted state before any SQL mutations.
  const details = active.filter((prev) => {
    const t = tasks.find((item) => item.id === prev.id)
    return expired.includes(prev.id) || (prev.isCompleted && (!t || differs(prev, t)))
  })
  const affected = details.map((x) => x.id)
  if (affected.length || confirming) {
    const normalizedGoals = (items: Row[]) =>
      items.map((g) => [g.id, g.clientId, g.content, g.noActionNeeded, criteria(g)])
    const confirmationVersion = hash([
      c.actor.id,
      u,
      w.termId,
      w.moduleCode,
      w.weekStart,
      s.revision,
      submit,
      behalf,
      dates,
      old.dailyTasks.map((t) => [t.id, t.isCompleted, t.completedAt]),
      normalizedGoals(goals),
      requested.map((t) => [t.id, t.taskDate, t.content, t.weekGoalId ?? null, t.weekGoalClientId]),
      submit || b.saveUpper === true
        ? [
            b.termGoalsVersion,
            b.monthGoalsVersion,
            b.termGoals && normalizedGoals(lines(b.termGoals, 5)),
            b.monthGoals && normalizedGoals(lines(b.monthGoals, 5)),
          ]
        : null,
      details,
    ])
    check(
      b.confirmationVersion === confirmationVersion &&
        Array.isArray(b.confirmedTaskIds) &&
        b.confirmedTaskIds.length === affected.length &&
        affected.every((x) => b.confirmedTaskIds.includes(x)),
      'TASK_CHANGE_CONFIRMATION_REQUIRED',
      409,
      { taskIds: affected, details, confirmationVersion, requiredDates: dates, revision: s.revision },
    )
  }
  if (exempt) {
    persist(c, w, u, s, { isExempt: true, requiredDatesJson: '[]', unlockReason: '宽限内已无可执行日' })
    audit(c, 'EXEMPT', 'submission', s.id!, { reason: '无可执行日', taskIds: affected })
    return
  }
  const correction = behalf || (changedGoals && !locks.L3.canEdit) || (changedTasks && !locks.L4.canEdit)
  const deleted = removed('L3', w.weekStart, old.weekGoals, goals)
  const writesUpper = !cleanSubmit && (submit || b.saveUpper === true)
  if (!writesUpper)
    protectOutcomes(c, { termId: w.termId, moduleCode: w.moduleCode, userId: u }, b, deleted)
  const up = writesUpper
    ? saveUpper(
        c,
        w.moduleCode,
        {
          ...b,
          termId: w.termId,
          yearMonth: w.yearMonth,
          weekStart: w.weekStart,
        },
        undefined,
        deleted,
      )
    : upper(c, w.termId, w.moduleCode, u, w.yearMonth)
  if (submit || (s.submittedAt && !goalsOnly)) {
    const { hasTasks, missingDates } = taskCoverage(
      dates,
      new Set(tasks.map((t) => t.taskDate)),
      w.requireDailyEachDay,
    )
    const missing = [
      !up.termGoals.length && 'termGoals',
      !up.monthGoals.length && 'monthGoals',
      !goals.length && 'weekGoals',
      !hasTasks && 'dailyTasks',
    ].filter(Boolean)
    check(!missing.length && !missingDates.length, 'PLAN_INCOMPLETE', 400, { missing, missingDates })
  }
  const late = !onTime(now, s.deadlineAt)
  if (submit) s.requiredDates = dates
  const submissionId = persist(
    c,
    w,
    u,
    s,
    submit && !s.submittedAt
      ? {
          status: late ? 'LATE_SUBMITTED' : 'SUBMITTED',
          isLate: late,
          submittedAt: now,
          structureLockAt: late || s.unlockKind === 'ONBOARDING' ? now : s.deadlineAt,
          ...(!late && s.unlockKind !== 'ONBOARDING' ? resetGrant : {}),
        }
      : {},
  )
  const refs = new Map<string, number>()
  goals.forEach((g, i) => {
    const data = {
      ...criteria(g),
      noActionNeeded: g.noActionNeeded,
      shareRevision: g.shareRevision,
      contentShareRevision: g.shareRevision,
      content: g.content,
      sortOrder: i + 1,
      updatedAt: now,
    }
    const sharingChanged =
      (old.weekGoals.find((x) => x.id === g.id)?.sharedWithPartner ?? false) !== data.sharedWithPartner
    if (g.id != null) {
      const prev = old.weekGoals.find((x) => x.id === g.id)
      check(prev)
      if (!sameGoal(prev, g) || prev.sortOrder !== i + 1) db.update('week_goals', data, 'id=?', g.id)
    } else g.id = db.insert('week_goals', { submissionId, ...data, createdAt: now })
    if (sharingChanged)
      audit(c, 'PARTNER_SHARING', 'user', u, {
        termId: w.termId,
        moduleCode: w.moduleCode,
        goalLevel: 'L3',
        periodKey: w.weekStart,
        goalId: g.id,
        sharedWithPartner: data.sharedWithPartner,
      })
    if (g.clientId) refs.set(g.clientId, g.id)
  })
  tasks.forEach((t, i) => {
    check(t.weekGoalClientId == null || t.weekGoalId == null)
    const weekGoalId = t.weekGoalClientId != null ? refs.get(t.weekGoalClientId) : (t.weekGoalId ?? null)
    check(weekGoalId === null || goals.some((g) => g.id === weekGoalId))
    const data = {
      content: t.content,
      taskDate: t.taskDate,
      weekday: weekday(t.taskDate),
      weekGoalId,
      sortOrder: i + 1,
      updatedAt: now,
    }
    if (t.id == null) {
      db.insert('daily_tasks', { submissionId, ...data, createdAt: now })
      return
    }
    const prev = old.dailyTasks.find((x) => x.id === t.id)
    check(prev)
    const reset = prev.isCompleted && affected.includes(t.id)
    if (changedTasks)
      db.update(
        'daily_tasks',
        { ...data, ...(reset ? { isCompleted: false, completedAt: null } : {}) },
        'id=?',
        t.id,
      )
  })
  for (const t of active)
    if (!tasks.some((x) => x.id === t.id)) db.run('delete from daily_tasks where id=?', t.id)
  if (affected.length) {
    audit(c, 'TASK_RESET', 'submission', submissionId, {
      taskIds: affected,
      details,
      userId: u,
      weekLabel: w.weekLabel,
      termId: w.termId,
      moduleCode: w.moduleCode,
      previousRevision: b.revision,
      revision: s.revision,
    })
  }
  for (const g of old.weekGoals)
    if (!goals.some((x) => x.id === g.id)) db.run('delete from week_goals where id=?', g.id)
  if (correction)
    audit(c, behalf ? 'DIRECTOR_SUBMIT' : 'DIRECTOR_CORRECTION', 'submission', submissionId, {
      termId: w.termId,
      moduleCode: w.moduleCode,
      weekStart: w.weekStart,
      weekLabel: w.weekLabel,
      userId: u,
      reason: b.reason,
      previousRevision: b.revision,
      revision: s.revision,
      before: old,
      after: lower(c, s),
      affected,
    })
}
export function toggle(c: Ctx, w: Week, task: Row, b: Row) {
  const s = writable(c, w)
  check(s.id === task.submissionId && s.submittedAt, 'PLAN_LOCKED', 409)
  check(typeof b.completed === 'boolean' && s.requiredDates.includes(task.taskDate))
  check(task.taskDate <= date(c.now), 'FUTURE_TASK_FORBIDDEN')
  version(s.revision === b.revision, { revision: s.revision })
  const completedAt = b.completed ? (task.completedAt ?? c.now) : null
  if (task.isCompleted !== b.completed) {
    c.db.update(
      'daily_tasks',
      { isCompleted: b.completed, completedAt, updatedAt: c.now },
      'id=?',
      task.id,
    )
    persist(c, w, c.actor.id, s)
  }
  return { completedAt, revision: s.revision }
}
