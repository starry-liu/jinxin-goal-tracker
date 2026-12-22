import type { Week, Submission, Task } from '../../shared/types.js'
import { check, hash, audit, str, id, type Row, type Ctx } from '../core.js'
import { weeks, activeTerm, writable, persist, requiredDates } from './participation.service.js'
import { weekday, date } from './calendar.service.js'
import { planWindow } from './window.js'
export function upper(c: Ctx, t: number, m: string, u: number, ym: string) {
  const scope = [t, m, u],
    q = ' where term_id=? and module_code=? and user_id=?',
    order = ' order by sort_order,id'
  const termGoals = c.db.all(
    'select id,content,sort_order,updated_at from term_goals' + q + order,
    ...scope,
  )
  const monthGoals = c.db.all(
    'select id,content,sort_order,updated_at from month_goals' + q + ' and year_month=?' + order,
    ...scope,
    ym,
  )
  return {
    termGoals,
    monthGoals,
    termGoalsVersion: hash(termGoals),
    monthGoalsVersion: hash(monthGoals),
  }
}
export function lower(c: Ctx, s: Submission) {
  const q = ' where submission_id=? order by sort_order,id'
  return {
    weekGoals: c.db.all('select id,content,sort_order from week_goals' + q, s.id || 0),
    dailyTasks: c.db.all(
      'select id,content,sort_order,task_date,weekday,week_goal_id,is_completed,completed_at from daily_tasks' +
        q,
      s.id || 0,
    ) as Task[],
  }
}
function lines(items: any, limit = Infinity): Row[] {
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
export function saveUpper(c: Ctx, m: string, b: Row, formal = false) {
  const t = id(b.termId),
    u = c.actor.id,
    ym = b.yearMonth
  activeTerm(c, t)
  check(
    weeks(c, t, m).some((w) => w.yearMonth === ym && !w.sealedAt && c.now < w.weekLockAt),
    'TERM_READ_ONLY',
    409,
  )
  const old = upper(c, t, m, u, ym)
  version(b.termGoalsVersion === old.termGoalsVersion && b.monthGoalsVersion === old.monthGoalsVersion, {
    termGoalsVersion: old.termGoalsVersion,
    monthGoalsVersion: old.monthGoalsVersion,
  })
  for (const level of ['term', 'month'] as const) {
    const month = level === 'month',
      k = month ? 'monthGoals' : 'termGoals',
      table = level + '_goals'
    const items = lines(b[k], 5)
    if (!items.length && !formal)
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
    items.forEach((x, i) => {
      const data = { content: x.content, sortOrder: i + 1, updatedAt: c.now }
      if (x.id != null) {
        const prev = old[k].find((g) => g.id === x.id)
        check(prev)
        if (prev.content !== x.content || prev.sortOrder !== i + 1)
          c.db.update(table, data, 'id=?', x.id)
      } else
        c.db.insert(table, {
          ...data,
          termId: t,
          moduleCode: m,
          userId: u,
          ...(month ? { yearMonth: ym } : {}),
          createdAt: c.now,
        })
    })
    for (const g of old[k])
      if (!items.some((x) => x.id === g.id)) c.db.run('delete from ' + table + ' where id=?', g.id)
  }
  return upper(c, t, m, u, ym)
}
export function editableDates(w: Week, s: Submission, now: number) {
  return s.status === 'UNLOCKED' && s.unlockKind === 'ONBOARDING' && now < s.unlockExpiresAt!
    ? s.requiredDates.filter((d) => requiredDates(w, now).includes(d))
    : s.requiredDates
}
export function savePlan(c: Ctx, w: Week, b: Row, submit: boolean) {
  const { db, now } = c,
    u = c.actor.id,
    s = writable(c, w)
  const mode = planWindow(now, w, s)
  check(!mode.endsWith('LOCKED'), mode, 409)
  version(b.revision === s.revision, { revision: s.revision })
  const old = lower(c, s),
    dates = editableDates(w, s, now)
  if (!dates.length && submit) {
    persist(c, w, u, s, { isExempt: true, requiredDatesJson: '[]', unlockReason: '宽限内已无可执行日' })
    audit(c, 'EXEMPT', 'submission', s.id!, { reason: '无可执行日' })
    return
  }
  const expired = old.dailyTasks.filter((x) => !dates.includes(x.taskDate)).map((x) => x.id)
  if (expired.length)
    check(
      expired.every((x) => Array.isArray(b.confirmedTaskIds) && b.confirmedTaskIds.includes(x)),
      'TASK_CHANGE_CONFIRMATION_REQUIRED',
      409,
      { taskIds: expired, requiredDates: dates },
    )
  const goals = lines(b.weekGoals, 10),
    tasks = lines(b.dailyTasks)
  // A removed same-plan goal unlinks its tasks, without accepting cross-plan IDs.
  for (const task of tasks)
    if (task.weekGoalId != null && !goals.some((g) => g.id === task.weekGoalId)) {
      check(old.weekGoals.some((g) => g.id === task.weekGoalId))
      task.weekGoalId = null
    }
  check(
    b.dailyTasks.every((x: Row) => typeof x === 'object' && !invalidCompletion(x)),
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
  check(tasks.every((x) => dates.includes(x.taskDate)))
  const up = submit
    ? saveUpper(c, w.moduleCode, { ...b, termId: w.termId, yearMonth: w.yearMonth }, true)
    : upper(c, w.termId, w.moduleCode, u, w.yearMonth)
  if (submit || s.submittedAt) {
    const missing = [
      !up.termGoals.length && 'termGoals',
      !up.monthGoals.length && 'monthGoals',
      !goals.length && 'weekGoals',
      !tasks.length && 'dailyTasks',
    ].filter(Boolean)
    const missingDates = w.requireDailyEachDay
      ? dates.filter((d) => !tasks.some((x) => x.taskDate === d))
      : []
    check(!missing.length && !missingDates.length, 'PLAN_INCOMPLETE', 400, { missing, missingDates })
  }
  const late = mode === 'LATE_MAKEUP'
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
          structureLockAt: s.status === 'UNLOCKED' ? now : s.deadlineAt,
        }
      : {},
  )
  const refs = new Map<string, number>()
  goals.forEach((g, i) => {
    const data = { content: g.content, sortOrder: i + 1, updatedAt: now }
    if (g.id != null) {
      check(old.weekGoals.some((x) => x.id === g.id))
      db.update('week_goals', data, 'id=?', g.id)
    } else g.id = db.insert('week_goals', { submissionId, ...data, createdAt: now })
    if (g.clientId) refs.set(g.clientId, g.id)
  })
  const affected: number[] = []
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
    const reset =
      prev.isCompleted &&
      (prev.content !== data.content ||
        prev.taskDate !== data.taskDate ||
        prev.weekGoalId !== weekGoalId)
    if (reset) affected.push(t.id)
    db.update(
      'daily_tasks',
      { ...data, ...(reset ? { isCompleted: false, completedAt: null } : {}) },
      'id=?',
      t.id,
    )
  })
  for (const t of old.dailyTasks)
    if (!tasks.some((x) => x.id === t.id)) {
      if (t.isCompleted) affected.push(t.id)
      db.run('delete from daily_tasks where id=?', t.id)
    }
  if (affected.length) {
    check(
      Array.isArray(b.confirmedTaskIds) && affected.every((x) => b.confirmedTaskIds.includes(x)),
      'TASK_CHANGE_CONFIRMATION_REQUIRED',
      409,
      { taskIds: affected },
    )
    audit(c, 'TASK_RESET', 'submission', submissionId, { taskIds: affected })
  }
  for (const g of old.weekGoals)
    if (!goals.some((x) => x.id === g.id)) db.run('delete from week_goals where id=?', g.id)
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
