import type { CopyPreviewDTO, TermDTO } from '../../shared/types.js'
import { audit, check, found, id, type Ctx, type Row } from '../core.js'
import { add, weekday } from './calendar.service.js'
import { ledger } from './ledger.service.js'
import { persist, writable } from './participation.service.js'
import { lower } from './goals.service.js'

function selection<T extends { id: number }>(rows: T[], ids: unknown = []) {
  check(Array.isArray(ids))
  const selected = new Set(ids.map(id))
  const result = rows.filter((x) => selected.has(x.id))
  check(selected.size === ids.length && result.length === selected.size)
  return result
}
export function copyWeek(c: Ctx, term: TermDTO, m: string, start: string, b: Row, apply: boolean) {
  const { actor, db, now } = c,
    u = actor.id
  check(actor.isStudent && (b.targetUserId === undefined || id(b.targetUserId) === u), 'FORBIDDEN', 403)
  const weeks = ledger(c, term.id, m, u).weeks
  const to = found(weeks.find((x) => x.weekStart === start))
  const s = writable(c, to.rule)
  if (apply) check(s.revision === b.revision, 'VERSION_CONFLICT', 409, { revision: s.revision })
  check(!to.submitted, 'ALREADY_SUBMITTED', 409)
  check(to.locks.L3.canEdit && to.locks.L4.canEdit, 'PLAN_LOCKED', 409)
  const sourceWeekStart = add(start, -7)
  check(b.sourceWeekStart === undefined || b.sourceWeekStart === sourceWeekStart)
  const from = weeks.find((x) => x.weekStart === sourceWeekStart)
  check(from?.participating, 'NO_SOURCE_PLAN', 409)
  // A MISSING snapshot intentionally excludes draft text. Only the owner may reuse the saved draft.
  const draft =
    from.isSealed && !from.submitted
      ? db.one(
          'select id from week_submissions where term_id=? and module_code=? and user_id=? and week_start_date=?',
          term.id,
          m,
          u,
          sourceWeekStart,
        )
      : undefined
  const source = draft ? lower(c, { ...from.submission, id: draft.id }) : from
  check(source.weekGoals.length || source.dailyTasks.length, 'NO_SOURCE_PLAN', 409)
  const goalsToAdd = source.weekGoals.map(({ id, content }) => ({ id, content }))
  const preview: CopyPreviewDTO = {
    sourceWeekStart,
    weekStart: start,
    revision: s.revision,
    goalOverflow: Math.max(0, to.weekGoals.length + goalsToAdd.length - 10),
    goalsToAdd,
    tasksToAdd: [],
    skippedTasks: [],
  }
  for (const item of source.dailyTasks) {
    const n = weekday(item.taskDate),
      taskDate = add(start, n - 1)
    const task = {
      id: item.id,
      content: item.content,
      weekGoalId: item.weekGoalId,
      weekday: n,
      taskDate,
    }
    if (!to.participation.editableDates.includes(taskDate)) {
      preview.skippedTasks.push({
        ...task,
        reason: to.rule.dates.includes(taskDate) ? 'EXEMPT' : 'NON_EXECUTION_DAY',
      })
    } else
      preview.tasksToAdd.push({
        ...task,
        duplicate: to.dailyTasks.some((t) => t.taskDate === taskDate && t.content === item.content),
      })
  }
  if (!apply) return preview
  check(b.skipDuplicates === undefined || typeof b.skipDuplicates === 'boolean')
  const goals = selection(goalsToAdd, b.goalIds)
  const selectedTasks = selection(preview.tasksToAdd, b.taskIds)
  check(goals.length + selectedTasks.length > 0)
  const tasks = selectedTasks.filter((t) => !t.duplicate || b.skipDuplicates === false)
  if (!goals.length && !tasks.length) return preview
  const overflow = to.weekGoals.length + goals.length - 10
  check(overflow <= 0, 'GOAL_OVERFLOW', 409, { goalOverflow: overflow })
  // Append only. Never rewrite existing tasks (including expired onboarding drafts).
  const submissionId = persist(c, to.rule, u, s)
  const ids = new Map<number, number>()
  let goalOrder = to.weekGoals.reduce((n, x) => Math.max(n, x.sortOrder), 0)
  let taskOrder = to.dailyTasks.reduce((n, x) => Math.max(n, x.sortOrder), 0)
  const fields = { submissionId, createdAt: now, updatedAt: now }
  for (const g of goals)
    ids.set(g.id, db.insert('week_goals', { ...fields, content: g.content, sortOrder: ++goalOrder }))
  for (const t of tasks)
    db.insert('daily_tasks', {
      ...fields,
      content: t.content,
      taskDate: t.taskDate,
      weekday: t.weekday,
      sortOrder: ++taskOrder,
      weekGoalId: t.weekGoalId === null ? null : (ids.get(t.weekGoalId) ?? null),
      isCompleted: false,
      completedAt: null,
    })
  audit(c, 'COPY_WEEK', 'submission', submissionId, {
    termId: term.id,
    moduleCode: m,
    userId: u,
    weekStart: start,
    sourceWeekStart,
    goalCount: goals.length,
    taskCount: tasks.length,
    revision: s.revision,
  })
  return preview
}
