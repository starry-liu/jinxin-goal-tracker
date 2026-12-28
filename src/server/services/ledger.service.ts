import { policy } from './layers.service.js'
import { isModuleDirector, found, member, type Ctx, type Row } from '../core.js'
import type { Week, Submission, Task } from '../../shared/types.js'
import { date, at, add } from './calendar.service.js'
import { effective, readSub, deriveSubmission, roster, started } from './participation.service.js'
import { loadLedger } from './ledger-data.js'
import type { WorkbenchWeekDTO, MonthDTO, UpperGoalsDTO, DailyDTO } from '../../shared/types.js'
import { editableDates } from './goals.service.js'
import { planWindow } from './window.js'
import { computeTrafficLight, periodProgress } from './progress.service.js'

// Both live and sealed plans pass their own submission's tasks and effective dates.
export function linkActions(
  goals: Row[],
  tasks: Row[],
  dates: string[],
  participating: boolean,
  editable = false,
) {
  const counts = new Map<number, { total: number; done: number }>()
  for (const task of tasks) {
    if (task.weekGoalId == null || !dates.includes(task.taskDate)) continue
    const count = counts.get(task.weekGoalId) ?? { total: 0, done: 0 }
    count.total++
    if (task.isCompleted) count.done++
    counts.set(task.weekGoalId, count)
  }
  return goals.map((g) => {
    const { total, done } = counts.get(g.id) ?? { total: 0, done: 0 }
    const noActionNeeded = !!g.noActionNeeded
    const needsActionPlan = participating && !total && !noActionNeeded
    return {
      ...g,
      noActionNeeded,
      effectiveTaskCount: total,
      doneTaskCount: done,
      needsActionPlan,
      canArrangeAction: participating && editable,
      actionLinkState: !participating
        ? 'INACTIVE'
        : total
          ? 'LINKED'
          : noActionNeeded
            ? 'NO_ACTION_NEEDED'
            : 'NEEDS_ACTION_PLAN',
      actionLinkLabel: !participating
        ? '未参与'
        : total
          ? '有效行动 ' + done + '/' + total
          : noActionNeeded
            ? '暂无关联行动'
            : '尚未安排有效行动',
    }
  })
}

type Batch = ReturnType<typeof loadLedger>
export function ledger<Full extends boolean = true>(
  c: Ctx,
  t: number,
  m: string,
  u: number,
  full: Full = true as Full,
  batch: Batch = loadLedger(c, t, m, u, false),
) {
  const { term, enabled } = batch
  const self = !c.actor.isReadOnly && term.isCurrent && c.actor.id === u && c.actor.isStudent && enabled
  const { now } = c
  const asOf = term.switchedAt ?? now,
    today = date(asOf)
  const ws = batch.ws
  const saved = batch.snapshots.get(u) ?? []
  const snapshots = new Map(saved.map((x) => [x.weekStartDate, x]))
  const periods = batch.periods.get(u) ?? []
  const submissions = new Map((batch.submissions.get(u) ?? []).map((x) => [x.weekStartDate, x]))
  const period = periods.find((p) => p.startsAt <= now && (!p.endsAt || p.endsAt > now))
  // Calendar membership frozen at the most recent seal includes projected weeks.
  const frozenKeys = new Set<string>(
    term.isArchived && saved.length ? JSON.parse(saved.at(-1)!.detailJson).weekKeys : [],
  )
  // Freeze the last recorded denominators for former students, without projecting obligations after exit.
  const historic = !batch.activeAtArchive.has(u) && saved.length > 0 && !period
  const resolve = full && ws.length ? policy(c, batch.ws, u) : null
  const director = !historic && enabled && term.isCurrent && isModuleDirector(c.actor, m)
  const cells = ws.map((w): Row => {
    const snapshot = snapshots.get(w.weekStart),
      frozen = snapshot && JSON.parse(snapshot.detailJson)
    const raw = deriveSubmission(w, submissions.get(w.weekStart), period)
    const projection =
      !term.isCurrent &&
      !w.sealedAt &&
      (term.isArchived ||
        !term.activatedAt ||
        !started(w.weekStart, asOf, w.hasPlan) ||
        (asOf < w.deadlineAt && raw.status === 'DRAFT'))
    const s: Submission = frozen?.submission ?? (projection ? raw : effective(raw, now))
    const participating = w.sealedAt
      ? !!snapshot
      : term.isArchived
        ? frozenKeys.has(w.weekStart) && !historic
        : !!term.activatedAt && !!period && !s.isExempt
    const submitted = participating && !!s.submittedAt
    const weekGoals = frozen?.weekGoals ?? (full ? (batch.goals.get(s.id!) ?? []) : [])
    const dailyTasks =
      frozen?.dailyTasks ?? (full || (participating && submitted) ? (batch.tasks.get(s.id!) ?? []) : [])
    const valid: Task[] = submitted
      ? dailyTasks.filter((task: Task) => s.requiredDates.includes(task.taskDate))
      : []
    const total = snapshot?.weekTotalTasks ?? valid.length,
      done = snapshot?.weekDoneTasks ?? valid.filter((x) => x.isCompleted).length
    const weekProgress = participating
      ? (snapshot?.weekProgress ?? (total ? Math.round((done / total) * 1000) / 10 : 0))
      : null
    const isFuture = !w.sealedAt && (projection || w.weekStart > today),
      isSealed = !!w.sealedAt,
      mode = planWindow(now, w, s)
    const locks = resolve?.(w, s, !!term.isCurrent && participating && !historic)
    if (locks && frozen?.automaticLocks)
      for (const k of Object.keys(locks) as (keyof typeof locks)[])
        locks[k].automaticAt = frozen.automaticLocks[k]
    const edit = !!(locks?.L3.canEdit || locks?.L4.canEdit)
    const up = batch.upper.get(w.yearMonth)
    const blocking = locks
      ? [
          locks.L1.locked && !up?.termGoals.length && 'L1',
          locks.L2.locked && !up?.monthGoals.length && 'L2',
          locks.L3.locked && !weekGoals.length && 'L3',
          locks.L4.locked &&
            (!dailyTasks.length ||
              (w.requireDailyEachDay &&
                s.requiredDates.some((d) => !dailyTasks.some((x: Task) => x.taskDate === d)))) &&
            'L4',
        ].filter(Boolean)
      : []
    const canCheckDaily = !!self && submitted && !isSealed && now < w.weekLockAt
    const todayCutoffAt = at(today, w.dailyCutoffTime),
      todayWarnAt = todayCutoffAt - w.dailyWarnLeadMinutes * 60000
    const deadlines = {
      remindAt: w.remindAt,
      deadlineAt: s.deadlineAt,
      todayCutoffAt,
      todayWarnAt,
      weekLockAt: w.weekLockAt,
    }
    const trafficLight =
      isFuture && participating
        ? { light: 'FUTURE', label: '待开启', reasons: ['待开启'] }
        : computeTrafficLight(
            now,
            {
              ...deadlines,
              participating,
              today,
              dailyCutoffAt: todayCutoffAt,
              dailyWarnAt: todayWarnAt,
              snapshot,
            },
            s,
            valid,
          )
    const reasonCode =
      trafficLight.light !== 'RED'
        ? null
        : !submitted
          ? s.status === 'UNLOCKED'
            ? 'MAKEUP_WAIT'
            : 'PLAN_MISSING'
          : trafficLight.label.startsWith('往日')
            ? 'PAST_OVERDUE'
            : 'TODAY_OVERDUE'
    const requiredDates = participating ? s.requiredDates : []
    const editable = participating ? editableDates(w, s, now) : []
    // Only onboarding drafts lose elapsed dates before confirmation. Never change scoring dates.
    const linkDates = !submitted && !isSealed ? editable : requiredDates
    const daily = w.dates.map((taskDate): DailyDTO => {
      const items = valid.filter((x) => x.taskDate === taskDate),
        done = items.filter((x) => x.isCompleted).length
      const exempt = !requiredDates.includes(taskDate),
        overdue = done < items.length && now >= at(taskDate, w.dailyCutoffTime)
      return {
        taskDate,
        done,
        total: items.length,
        exempt,
        overdue,
        status: exempt
          ? 'EXEMPT'
          : !submitted
            ? 'MISSING'
            : overdue
              ? 'OVERDUE'
              : !items.length
                ? 'NO_TASKS'
                : done === items.length
                  ? 'DONE'
                  : 'PENDING',
      }
    })
    const due = daily.filter((d) => isSealed || at(d.taskDate, w.dailyCutoffTime) <= asOf)
    const dueTotal = due.reduce((n, d) => n + d.total, 0)
    const dueDone = due.reduce((n, d) => n + d.done, 0)
    const submission = {
      revision: s.revision,
      status: isSealed ? 'FINAL_LOCKED' : s.status,
      submittedAt: s.submittedAt,
      isLate: s.isLate,
      unlockKind: s.unlockKind,
      unlockExpiresAt: s.unlockExpiresAt,
      structureLockAt: s.structureLockAt,
      submissionFinalStatus: snapshot?.submissionFinalStatus ?? null,
      deadlineAt: s.deadlineAt,
      ...(s.unlockReason == null ? {} : { unlockReason: s.unlockReason }),
      requiredDates,
      isExempt: !participating,
    } satisfies WorkbenchWeekDTO['submission']
    const permissions = {
      canRevise: !!(director && snapshot),
      canSubmitForUser: !!(director && participating && !submitted && !isSealed && s.isLate),
      blockedLevels: blocking,
      canEditUpperGoals: !!(locks?.L1.canEdit || locks?.L2.canEdit),
      canEditWeekStructure: edit,
      canSubmitWeek:
        !!self && participating && !submitted && !mode.endsWith('LOCKED') && !blocking.length,
      canCheckDaily,
      canUnlock:
        director && !!term.isCurrent && participating && !isSealed && s.status === 'LATE_LOCKED',
      lockReason: blocking.length
        ? 'PLAN_LOCKED'
        : edit
          ? null
          : !participating
            ? 'NOT_PARTICIPATING'
            : isSealed
              ? 'WEEK_FINAL_LOCKED'
              : !self
                ? 'READ_ONLY'
                : mode,
    }
    return {
      locks,
      monthWeekIndex: w.monthWeekIndex,
      monthWeekNo: w.monthWeekNo,
      weekLabel: w.weekLabel,
      snapshotId: snapshot?.id,
      revisionNo: snapshot?.revisionNo,
      weekNo: w.weekNo,
      weekStart: w.weekStart,
      weekEnd: add(w.weekStart, 6),
      yearMonth: w.yearMonth,
      isFuture,
      isSealed,
      isCurrent: term.isCurrent && w.weekStart <= today && today <= add(w.weekStart, 6),
      rule: w,
      submitted,
      participating,
      weekProgress,
      done,
      total,
      daily,
      reasonCode,
      ...trafficLight,
      trafficLight,
      deadlines,
      permissions,
      submission,
      revision: s.revision,
      participation: {
        participating,
        requiredDates,
        editableDates: editable,
        exemptReason: participating ? null : s.unlockReason || '未参与',
        calendarWeekNumber: w.weekNo,
      },
      ...(full
        ? {
            ...(isSealed ? (frozen ?? { termGoals: [], monthGoals: [] }) : batch.upper.get(w.yearMonth)),
            rule: frozen?.rule ? { ...w, ...frozen.rule } : w,
            submission,
            weekGoals: linkActions(
              weekGoals,
              dailyTasks,
              linkDates,
              participating && linkDates.length > 0,
              !!locks?.L4.canEdit && editable.length > 0,
            ),
            dailyTasks: dailyTasks.map((x: Task) => ({
              ...x,
              canCheck: canCheckDaily && requiredDates.includes(x.taskDate) && x.taskDate <= today,
              lockReason: !requiredDates.includes(x.taskDate)
                ? 'EXEMPT'
                : x.taskDate > today
                  ? 'FUTURE_TASK_FORBIDDEN'
                  : canCheckDaily
                    ? null
                    : isSealed
                      ? 'WEEK_FINAL_LOCKED'
                      : 'PLAN_LOCKED',
            })),
          }
        : {}),
      snapshot,
      dueDone,
      dueTotal,
      dueProgress: dueTotal ? Math.round((1000 * dueDone) / dueTotal) / 10 : null,
      ...(batch.reviews.get(u + '|' + w.weekStart) ?? {
        hasReflection: false,
        followupCount: 0,
        latestFollowupStatus: null,
      }),
    }
  })
  let lastSnapshot: Row | undefined
  for (const x of cells) {
    const included = cells.filter((y) => y.participating),
      month = included.filter((y) => y.yearMonth === x.yearMonth)
    const through = (a: Row[]) =>
      periodProgress(
        a.map((y) => ({
          participating: true,
          weekProgress: y.weekNo <= x.weekNo ? y.weekProgress : 0,
        })),
      )
    // Carry only cumulative values forward. Never turn an absent week into a graded week.
    if (x.snapshot) lastSnapshot = x.snapshot
    const frozen = historic || !!x.snapshot
    const monthSnapshot = lastSnapshot?.weekStartDate.startsWith(x.yearMonth) ? lastSnapshot : null
    x.participation.monthWeekCount = frozen ? (monthSnapshot?.monthWeekCount ?? 0) : month.length
    x.participation.termWeekCount = frozen ? (lastSnapshot?.termWeekCount ?? 0) : included.length
    x.progress = {
      weekProgress: x.weekProgress,
      monthProgress: frozen ? (monthSnapshot?.monthProgress ?? null) : through(month),
      termProgress: frozen ? (lastSnapshot?.termProgress ?? null) : through(included),
      weekDoneCount: x.done,
      weekTotalCount: x.total,
    }
    delete x.snapshot
  }
  const stats = (a: Row[], monthly = false) => {
    const included = a.filter((y) => y.participating),
      active = included.filter((y) => !y.isFuture)
    const avg = (rows: Row[]) =>
      periodProgress(rows.map((y) => ({ participating: true, weekProgress: y.weekProgress })))
    const last = historic ? active.at(-1) : undefined
    return {
      totalWeeks: last
        ? monthly
          ? last.participation.monthWeekCount
          : last.participation.termWeekCount
        : included.length,
      activeWeeks: active.length,
      progress: last
        ? monthly
          ? last.progress.monthProgress
          : last.progress.termProgress
        : avg(included),
      activeAvg: avg(active),
    }
  }
  const months = [...new Set(ws.map((w) => w.yearMonth))].map((yearMonth) => {
    const a = cells.filter((y) => y.yearMonth === yearMonth),
      sealed = a.every((x) => x.isSealed)
    return {
      yearMonth,
      weeks: a.map((x) => x.weekNo),
      isSealed: sealed,
      isFuture: a.every((x) => x.isFuture),
      canEdit: a.some((x) => x.locks?.L2.canEdit),
      ...stats(a, true),
      ...(full ? batch.upper.get(yearMonth) : {}),
    }
  })
  return {
    weeks: cells as (Full extends true
      ? WorkbenchWeekDTO
      : Omit<WorkbenchWeekDTO, 'weekGoals' | 'dailyTasks' | 'termGoals' | 'monthGoals'>)[],
    months: months as (Full extends true ? MonthDTO & UpperGoalsDTO : MonthDTO)[],
    termStat: stats(cells),
  }
}
export function snapshotWeek(c: Ctx, w: Week) {
  const { db } = c
  const term = found(db.one('select id,name,start_date,end_date from terms where id=?', w.termId))
  for (const p of roster(c, w)) {
    const u = p.userId,
      s = readSub(c, w, u, p)
    if (s.isExempt) continue
    const data = ledger({ ...c, now: w.weekLockAt - 1 }, w.termId, w.moduleCode, u)
    const x = data.weeks[w.weekNo - 1]
    const user = member(found(db.one('select * from users where id=?', u)))
    const submissionFinalStatus = !s.submittedAt ? 'MISSING' : s.isLate ? 'LATE_MAKEUP' : 'ON_TIME'
    const detail = {
      term,
      user,
      yearMonth: w.yearMonth,
      rule: w,
      automaticLocks: Object.fromEntries(Object.entries(x.locks).map(([k, v]) => [k, v.automaticAt])),
      submission: { ...x.submission, submissionFinalStatus },
      participation: x.participation,
      weekKeys: data.weeks.filter((y) => y.participating).map((y) => y.weekStart),
      termGoals: s.submittedAt ? x.termGoals : [],
      monthGoals: s.submittedAt ? x.monthGoals : [],
      weekGoals: s.submittedAt
        ? x.weekGoals.map(
            ({
              effectiveTaskCount,
              doneTaskCount,
              needsActionPlan,
              canArrangeAction,
              actionLinkState,
              actionLinkLabel,
              ...goal
            }) => goal,
          )
        : [],
      dailyTasks: s.submittedAt
        ? x.dailyTasks.map(({ canCheck, lockReason, ...task }) => task)
        : [],
    }
    db.insert('weekly_snapshots', {
      termId: w.termId,
      moduleCode: w.moduleCode,
      userId: u,
      userDisplayName: user.displayName,
      weekStartDate: w.weekStart,
      weekNumberInTerm: w.weekNo,
      yearMonth: w.yearMonth,
      submissionFinalStatus,
      weekTotalTasks: x.total,
      weekDoneTasks: x.done,
      weekProgress: x.weekProgress,
      monthProgress: x.progress.monthProgress,
      termProgress: x.progress.termProgress,
      monthWeekCount: x.participation.monthWeekCount,
      termWeekCount: x.participation.termWeekCount,
      detailJson: JSON.stringify(detail),
      snapshotAt: w.weekLockAt,
    })
  }
}
