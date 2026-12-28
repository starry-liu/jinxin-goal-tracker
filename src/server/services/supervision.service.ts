import { features } from './features.js'
import { publicMoments, supportSummary } from './community.service.js'
import { cultureContext, vision } from './culture.service.js'
import { outcomeIndex } from './outcomes.service.js'
import { loadLedger } from './ledger-data.js'
import { check, type Ctx } from '../core.js'
import type {
  AdminHealthDTO,
  TermDTO,
  TodayDTO,
  TodayModuleDTO,
  QueueCardDTO,
  FollowupReason,
  ReportPanoramaDTO,
  Week,
  Level,
} from '../../shared/types.js'
import { date, at } from './calendar.service.js'
import { ledger } from './ledger.service.js'
import { pending } from './lock.service.js'

export function todayActions(c: Ctx): TodayDTO {
  const { db, actor, now } = c
  const today = date(now),
    term = c.termId
      ? (db.one('select * from terms where id=? and is_current=1 and is_archived=0', c.termId) as
          TermDTO | undefined)
      : undefined
  const modules: TodayModuleDTO[] = []
  const context = cultureContext(c, term)
  const commitments: TodayDTO['commitments'] = []
  if (!term) return { today, term: null, modules, ...context, commitments, growthVision: null }
  check(actor.isStudent, 'FORBIDDEN', 403)
  const flags = features(c, term.id)
  for (const { moduleCode, moduleName } of db.all(
    'select module_code,module_name from current_module_configs where is_enabled=1 order by sort_order',
  )) {
    const batch = loadLedger(c, term.id, moduleCode, actor.id, false)
    const board = ledger(c, term.id, moduleCode, actor.id, true, batch)
    const { decorate } = outcomeIndex(c, term.id, actor.id, moduleCode)(moduleCode, batch.ws, batch)
    if (board.weeks.some((x) => x.participating)) {
      decorate(batch.termGoals, 'L1', '')
      commitments.push(...batch.termGoals.map((g) => ({ ...g, moduleCode })))
    }
    const w = board.weeks.find((x) => x.isCurrent && x.participating)
    if (!w) continue
    const { submitted, submission: s, deadlines: d, rule, participation: p } = w
    const daily = w.daily.find((x) => x.taskDate === today)
    const isRequired = p.requiredDates.includes(today)
    const tasks = submitted
      ? w.dailyTasks
          .filter((x) => p.requiredDates.includes(x.taskDate))
          .map((x) => ({
            ...x,
            weekGoalTitle: w.weekGoals.find((g) => g.id === x.weekGoalId)?.content ?? null,
          }))
      : []
    const missingDates =
      !submitted && rule.requireDailyEachDay
        ? p.editableDates.filter((day) => !w.dailyTasks.some((x) => x.taskDate === day))
        : []
    const missingLevels: Level[] = []
    if (!submitted) {
      if (!w.termGoals.length) missingLevels.push('L1')
      if (!w.monthGoals.length) missingLevels.push('L2')
      if (!w.weekGoals.length) missingLevels.push('L3')
      if (missingDates.length || !w.dailyTasks.some((x) => p.editableDates.includes(x.taskDate)))
        missingLevels.push('L4')
    }
    const grant = s.status === 'UNLOCKED' && s.unlockExpiresAt != null
    const onboarding = !submitted && !w.isSealed && grant && s.unlockKind === 'ONBOARDING'
    const dailyNext =
      submitted && !w.isSealed
        ? [...p.requiredDates]
            .sort()
            .map((day) => at(day, rule.dailyCutoffTime))
            .find((time) => time > now)
        : undefined
    const cutoff = !submitted
      ? grant
        ? s.unlockExpiresAt!
        : s.deadlineAt
      : (dailyNext ?? d.weekLockAt)
    decorate(w.weekGoals, 'L3', w.weekStart)
    modules.push({
      graceDailyCutoffAt: onboarding
        ? (p.editableDates.map((day) => at(day, rule.dailyCutoffTime)).find((time) => time > now) ?? null)
        : null,
      confirmExemption: onboarding && !p.editableDates.length,
      weekCommitments: w.weekGoals,
      moduleCode,
      moduleName,
      weekStart: w.weekStart,
      weekEnd: w.weekEnd,
      monthWeekNo: w.monthWeekNo,
      weekLabel: w.weekLabel,
      submitted,
      isSealed: w.isSealed,
      revision: w.revision,
      weekProgress: w.weekProgress,
      dueDone: w.dueDone,
      dueTotal: w.dueTotal,
      dueProgress: w.dueProgress,
      todayStats: {
        doneCount: daily?.done ?? 0,
        totalCount: daily?.total ?? 0,
        isRequired,
        status: daily?.status ?? 'EXEMPT',
      },
      todayTasks: tasks.filter((x) => x.taskDate === today),
      overdueTasks: tasks.filter(
        (x) => x.taskDate < today && !x.isCompleted && at(x.taskDate, rule.dailyCutoffTime) <= now,
      ),
      nextDeadline: w.isSealed
        ? null
        : {
            type: submitted
              ? dailyNext
                ? 'DAILY'
                : 'WEEK_LOCK'
              : grant
                ? s.unlockKind === 'ONBOARDING'
                  ? 'ONBOARDING'
                  : 'MAKEUP'
                : 'SUBMIT',
            at: cutoff,
            remainingMs: Math.max(0, cutoff - now),
            missingDates,
            missingLevels,
          },
      reflectionSummary: {
        hasReflection: w.hasReflection,
        followupCount: w.followupCount,
        latestFollowupStatus: w.latestFollowupStatus,
      },
    })
  }
  return {
    today,
    term,
    modules,
    features: flags,
    recentMoments: flags.momentsEnabled ? publicMoments(c, term.id, 3) : [],
    supportSummary: supportSummary(c, term.id),
    ...context,
    commitments,
    growthVision: vision(c, term.id),
  }
}
const actions: Record<FollowupReason, string> = {
  OVERDUE_UNSUBMITTED: '联系学员核对情况，必要时由板块总监授权补交',
  MAKEUP_EXPIRING: '提醒在许可到期前正式提交',
  CONSECUTIVE_OVERDUE: '重点跟进复盘卡点',
  PAST_TASK_OVERDUE: '督促核实补打卡或写明卡点',
  TODAY_CUTOFF_SOON: '提醒按时完成今日打卡',
}
export function queue(rows: ReportPanoramaDTO['rows'], w: Week, now: number): QueueCardDTO[] {
  const today = date(now),
    cutoff = at(today, w.dailyCutoffTime)
  const cards: QueueCardDTO[] = []
  for (const { user, focusWeek: x } of rows) {
    if (!x.participating) continue
    const reasons: FollowupReason[] = []
    let remainingMs: number | null = null,
      overdueMs: number | null = null,
      taskDate: string | null = null,
      consecutiveDays = 0,
      overdueCount = 0
    if (!x.submitted) {
      if (x.status === 'UNLOCKED' && x.unlockExpiresAt != null) {
        if (x.unlockExpiresAt - now <= 4 * 3600000) {
          reasons.push('MAKEUP_EXPIRING')
          remainingMs = x.unlockExpiresAt - now
        }
      } else if (x.status === 'LATE_LOCKED' || now >= x.deadlineAt) {
        reasons.push('OVERDUE_UNSUBMITTED')
        overdueMs = Math.max(0, now - x.deadlineAt)
      }
    } else {
      let streak = 0
      for (const day of x.daily ?? []) {
        if (day.exempt) continue
        if (day.overdue) {
          streak++
          if (streak > consecutiveDays) {
            consecutiveDays = streak
            taskDate = day.taskDate
          }
          if (day.taskDate < today) overdueCount += day.total - day.done
        } else streak = 0
      }
      if (consecutiveDays >= 2) reasons.push('CONSECUTIVE_OVERDUE')
      if (overdueCount) reasons.push('PAST_TASK_OVERDUE')
      if (
        now >= cutoff - w.dailyWarnLeadMinutes * 60000 &&
        now < cutoff &&
        x.daily?.some((d) => d.taskDate === today && d.total > d.done)
      ) {
        reasons.push('TODAY_CUTOFF_SOON')
        remainingMs = cutoff - now
        taskDate ??= today
      }
    }
    if (!reasons.length) continue
    cards.push({
      userId: user.id,
      displayName: user.displayName,
      weekStart: w.weekStart,
      taskDate,
      reasons,
      primaryReason: reasons[0],
      suggestedAction: actions[reasons[0]],
      overdueMs,
      remainingMs,
      remainingMinutes: remainingMs === null ? null : Math.ceil(remainingMs / 60000),
      consecutiveDays,
      overdueCount,
      followupStatus: x.latestFollowupStatus,
      followupCount: x.followupCount,
    })
  }
  return cards
}
export function health(c: Ctx): AdminHealthDTO {
  const { db } = c
  const totals = db.one(
    `select count(*) filter(where status='FAILED') failed,count(*) filter(where status in ('UNKNOWN','REVIEW') and review_conclusion is null) review from notification_logs`,
  )!
  return {
    dbStatus: 'ok',
    latestVerifiedBackupAt: db.list().find((x) => x.verified)?.createdAt ?? null,
    pendingSealWeeksCount: pending(c).filter((w) => w.weekLockAt <= c.now).length,
    failedNotificationsCount: totals.failed,
    reviewNotificationsCount: totals.review,
    missingDirectorModules:
      db.all(`select module_code,module_name from current_module_configs m where is_enabled=1 and not exists(
 select 1 from current_directors d join users u on d.user_id=u.id where d.module_code=m.module_code and u.status='ACTIVE') order by sort_order`),
  }
}
