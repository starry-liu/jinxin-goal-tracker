import {
  weeklyFields,
  criteria,
  revisionIds,
  canonicalSnapshots,
  retainedUpper,
  protectOutcomes,
  removed,
} from './goal-fields.js'
import {
  audit,
  check,
  found,
  hash,
  id,
  isModuleDirector,
  canInspectModule,
  str,
  visible,
  type Ctx,
  type Row,
} from '../core.js'
import { readStudent } from './report-roster.js'
import { activeTerm, weeks } from './participation.service.js'
import { weekday } from './calendar.service.js'
import { lines } from './goals.service.js'

function load(c: Ctx, m: string, snapshotId: number, write = false) {
  const original = found(
    c.db.one('select * from weekly_snapshots where id=? and module_code=?', snapshotId, m),
  )
  if (!write) readStudent(c, original.termId, m, original.userId)
  else
    found(
      c.db.one(
        'select id from users where ' + visible(c, original.termId) + ' and id=?',
        original.userId,
      ),
    )
  return original
}
// Older snapshot JSON was captured before the final status column was written.
function detailWithStatus(json: string, status: string) {
  const detail = JSON.parse(json)
  for (const goal of detail.weekGoals) goal.noActionNeeded ??= false
  detail.submission.submissionFinalStatus = status
  return detail
}
export function history(c: Ctx, m: string, snapshotId: number) {
  const original = load(c, m, snapshotId)
  check(c.actor.id === original.userId || canInspectModule(c.actor, m), 'FORBIDDEN', 403)
  check(
    c.db.one(
      'select is_enabled from term_module_configs where term_id=? and module_code=?',
      original.termId,
      m,
    )?.isEnabled,
    'MODULE_DISABLED',
  )
  const current = found(c.db.one('select * from effective_snapshots where id=?', snapshotId))
  const normalize = canonicalSnapshots(
    c,
    { termId: original.termId, moduleCode: m, userId: original.userId },
    [current],
  )
  const versions = c.db.all(
    'select * from weekly_snapshot_revisions where snapshot_id=? order by revision_no',
    snapshotId,
  )
  return {
    original: detailWithStatus(original.detailJson, original.submissionFinalStatus),
    current: detailWithStatus(current.detailJson, current.submissionFinalStatus),
    revisionNo: current.revisionNo,
    versions: versions.map(({ beforeJson, afterJson, ...v }, i) => ({
      ...v,
      before: detailWithStatus(
        normalize(snapshotId, v.prevRevisionNo, beforeJson),
        i ? versions[i - 1].submissionFinalStatus : original.submissionFinalStatus,
      ),
      after: detailWithStatus(normalize(snapshotId, v.revisionNo, afterJson), v.submissionFinalStatus),
    })),
  }
}
// Only the editable structure may come from the client. Carry completion from identical historical tasks.
function reviseDetail(b: Row, d: Row, ids: ReturnType<typeof revisionIds>) {
  const refs = new Map<string, number>()
  function items(k: string, max = Infinity) {
    const old: Row[] = d[k]
    let nextId = Math.max(0, ...old.map((x) => x.id)) + 1
    const values = lines(b[k] === undefined ? old : b[k], max)
    check(values.length, 'PLAN_INCOMPLETE')
    return values.map((x, i) => {
      const prev = old.find((o) => o.id === x.id)
      check(prev || x.id == null)
      const item = {
        id: x.id ?? (k === 'dailyTasks' ? nextId++ : ids.next(k)),
        sortOrder: i + 1,
        content: x.content,
      }
      if (k === 'weekGoals' && x.clientId) refs.set(x.clientId, item.id)
      return { item, x, prev }
    })
  }
  const goals = (k: string, n: number) =>
    items(k, n).map((x) => {
      check(k === 'weekGoals' || !('noActionNeeded' in x.x))
      return {
        ...x.prev,
        ...x.item,
        ...criteria(x.x, x.prev, false),
        ...(k === 'weekGoals' ? weeklyFields(x.x, x.prev) : {}),
      }
    })
  const termGoals = goals('termGoals', 5),
    monthGoals = goals('monthGoals', 5),
    weekGoals = goals('weekGoals', 10)
  const dates: string[] = d.participation.requiredDates
  // Exempt actions remain read-only evidence, outside both the revision and the score.
  const excluded: Row[] = d.dailyTasks.filter((t: Row) => !dates.includes(t.taskDate))
  const dailyTasks: Row[] = items('dailyTasks')
    .filter(({ x, prev }) => {
      if (!prev || dates.includes(prev.taskDate)) return true
      check(
        x.taskDate === prev.taskDate && x.content === prev.content && x.weekGoalId === prev.weekGoalId,
      )
      return false
    })
    .map(({ item, x, prev }) => {
      const { taskDate } = x
      check(dates.includes(taskDate))
      check(x.weekGoalId == null || x.weekGoalClientId == null)
      let weekGoalId = x.weekGoalClientId == null ? (x.weekGoalId ?? null) : refs.get(x.weekGoalClientId)
      if (weekGoalId !== null && !weekGoals.some((g) => g.id === weekGoalId)) {
        check(d.weekGoals.some((g: Row) => g.id === weekGoalId))
        weekGoalId = null
      }
      check(
        (x.isCompleted == null || x.isCompleted === !!prev?.isCompleted) &&
          (x.completedAt == null || x.completedAt === prev?.completedAt),
      )
      const isCompleted =
        !!prev?.isCompleted &&
        prev.content === item.content &&
        prev.taskDate === taskDate &&
        prev.weekGoalId === weekGoalId
      return {
        ...prev,
        ...item,
        taskDate,
        weekGoalId,
        weekday: weekday(taskDate),
        isCompleted,
        completedAt: isCompleted ? prev!.completedAt : null,
      }
    })
  check(
    !d.rule.requireDailyEachDay || dates.every((day) => dailyTasks.some((t) => t.taskDate === day)),
    'PLAN_INCOMPLETE',
  )
  check(dailyTasks.length, 'PLAN_INCOMPLETE')
  dailyTasks.push(...excluded)
  const resets: Row[] = d.dailyTasks.filter(
    (x: Row) => x.isCompleted && !dailyTasks.some((t) => t.id === x.id && t.isCompleted),
  )
  return {
    after: {
      ...d,
      submission: { ...d.submission },
      termGoals,
      monthGoals,
      weekGoals,
      dailyTasks,
    } as Row,
    resets,
  }
}

export function revise(c: Ctx, m: string, snapshotId: number, b: Row, preview: boolean) {
  check(isModuleDirector(c.actor, m), 'FORBIDDEN', 403)
  if (b.snapshotId !== undefined) check(id(b.snapshotId) === snapshotId)
  const { db, now } = c,
    original = load(c, m, snapshotId, true),
    { termId, userId } = original
  activeTerm(c, termId)
  const w = found(weeks(c, termId, m).find((x) => x.weekStart === original.weekStartDate))
  check(w.sealedAt && w.isAssessed, 'NOT_PARTICIPATING', 409)
  const reason = str(b.reason)
  const rows = db.all(
    'select * from effective_snapshots where term_id=? and module_code=? and user_id=? order by week_start_date',
    termId,
    m,
    userId,
  )
  const scope = { termId, moduleCode: m, userId }
  canonicalSnapshots(c, scope, rows)
  const current = found(rows.find((r) => r.id === snapshotId))
  check(current.revisionNo === b.prevRevisionNo, 'VERSION_CONFLICT', 409, {
    revisionNo: current.revisionNo,
  })
  const before = detailWithStatus(current.detailJson, current.submissionFinalStatus)
  check(before.participation.participating, 'NOT_PARTICIPATING', 409)
  const ids = revisionIds(c, scope)
  const { after, resets } = reviseDetail(b, before, ids)
  const retained = retainedUpper(c, scope, rows, snapshotId)
  const deleted = [
    ...removed('L1', '', before.termGoals, after.termGoals),
    ...removed('L2', w.yearMonth, before.monthGoals, after.monthGoals),
    ...removed('L3', w.weekStart, before.weekGoals, after.weekGoals),
  ].filter((g) => !retained(g))
  const outcomeConfirmation = protectOutcomes(c, scope, b, deleted, 'preview')
  const supplement = current.submissionFinalStatus === 'MISSING'
  const finalStatus = supplement ? 'LATE_MAKEUP' : current.submissionFinalStatus
  const assessed = after.dailyTasks.filter((t: Row) =>
    after.participation.requiredDates.includes(t.taskDate),
  )
  const total = assessed.length,
    done = assessed.filter((t: Row) => t.isCompleted).length
  const progress = Math.round((done / total) * 1000) / 10
  const previewVersion = hash([
    c.actor.id,
    snapshotId,
    reason,
    outcomeConfirmation,
    after,
    rows.map((r) => [r.id, r.revisionNo]),
  ])
  if (!preview) {
    check(b.previewVersion === previewVersion, 'VERSION_CONFLICT', 409)
    protectOutcomes(c, scope, b, deleted, 'revision')
    ids.reserve()
    check(
      Array.isArray(b.confirmedTaskIds) &&
        b.confirmedTaskIds.length === resets.length &&
        resets.every((t) => b.confirmedTaskIds.includes(t.id)),
      'TASK_CHANGE_CONFIRMATION_REQUIRED',
      409,
      { details: resets },
    )
  }
  if (supplement)
    Object.assign(after.submission, {
      submittedAt: now,
      structureLockAt: now,
      isLate: true,
      status: 'FINAL_LOCKED',
      submissionFinalStatus: finalStatus,
    })
  const scores = new Map(
    rows.map((r) => [r.weekStartDate, r.id === snapshotId ? progress : r.weekProgress]),
  )
  const impacts = []
  for (const row of rows) {
    if (row.weekStartDate < w.weekStart) continue
    const target = row.id === snapshotId,
      detail = target ? after : detailWithStatus(row.detailJson, row.submissionFinalStatus)
    const keys: string[] = detail.weekKeys
    if (!target && (!keys.includes(w.weekStart) || progress === current.weekProgress)) continue
    const cumulative = (monthly: boolean) => {
      const sum = keys
        .filter((k) => k <= row.weekStartDate && (!monthly || k.startsWith(row.yearMonth)))
        .reduce((a, k) => a + (scores.get(k) ?? 0), 0)
      return Math.round((sum * 10) / (monthly ? row.monthWeekCount : row.termWeekCount)) / 10
    }
    const change = {
      snapshotId: row.id,
      sourceSnapshotId: snapshotId,
      prevRevisionNo: row.revisionNo,
      revisionNo: row.revisionNo + 1,
      submissionFinalStatus: target ? finalStatus : row.submissionFinalStatus,
      weekTotalTasks: target ? total : row.weekTotalTasks,
      weekDoneTasks: target ? done : row.weekDoneTasks,
      weekProgress: target ? progress : row.weekProgress,
      monthProgress: row.yearMonth === w.yearMonth ? cumulative(true) : row.monthProgress,
      termProgress: cumulative(false),
    }
    impacts.push({
      ...change,
      weekStart: row.weekStartDate,
      oldWeekProgress: row.weekProgress,
      oldMonthProgress: row.monthProgress,
      oldTermProgress: row.termProgress,
    })
    if (!preview)
      db.insert('weekly_snapshot_revisions', {
        ...change,
        reason,
        operatorId: c.actor.id,
        revisedAt: now,
        beforeJson: JSON.stringify(detailWithStatus(row.detailJson, row.submissionFinalStatus)),
        afterJson: JSON.stringify(detail),
      })
  }
  if (!preview)
    audit(c, 'SNAPSHOT_REVISION', 'snapshot', snapshotId, {
      termId,
      moduleCode: m,
      userId,
      weekLabel: w.weekLabel,
      reason,
      revisionNo: current.revisionNo + 1,
      impacts,
      taskIds: resets.map((t) => t.id),
    })
  return {
    snapshotId,
    before,
    after,
    resets,
    impacts,
    previewVersion,
    outcomeConfirmation,
    revisionNo: current.revisionNo + Number(!preview),
  }
}
