import { population, reportScope } from './report-roster.js'
import { type Ctx, type Row } from '../core.js'
import { canonicalSnapshots, criteria } from './goal-fields.js'
import type { GoalLocator } from '../../shared/types.js'
import { date } from './calendar.service.js'

// One batch per module. Only effective snapshot goals survive a sealed week.
// Live upper goals win when a shared ID also occurs in several frozen weeks.
export function commitments(c: Ctx, termId: number, moduleCode: string, userId?: number) {
  const args = [termId, moduleCode, ...(userId == null ? [] : [userId])]
  const load = (sql: string) =>
    c.db.all(
      sql +
        ` left join term_members u on u.user_id=s.user_id and u.term_id=s.term_id
 where s.term_id=? and s.module_code=?` +
        (userId == null ? '' : ' and s.user_id=?') +
        ' order by u.sort_order,s.user_id,s.id',
      ...args,
    )
  const goals = new Map<string, Row>()
  const shares = new Map<string, boolean>()
  const key = (u: number, l: string, p: string, i: number) => [u, l, p, i].join('|')
  function put(u: number, goalLevel: GoalLocator['goalLevel'], periodKey: string, g: Row) {
    const k = key(u, goalLevel, periodKey, g.id)
    goals.set(k, {
      userId: u,
      moduleCode,
      goalLevel,
      periodKey,
      goalId: g.id,
      goalUpdatedAt: g.updatedAt,
      content: g.content,
      ...criteria(g),
    })
  }
  // Consent must come from the live goal or a current snapshot grant, never frozen JSON.
  const snapshots =
    load(`select s.id,s.user_id,s.year_month,s.week_start_date,s.revision_no,s.snapshot_at,r.revised_at,json_object(
 'termGoals',json_extract(s.detail_json,'$.termGoals'),'monthGoals',json_extract(s.detail_json,'$.monthGoals'),'weekGoals',json_extract(s.detail_json,'$.weekGoals')) detail_json from effective_snapshots s left join weekly_snapshot_revisions r on r.snapshot_id=s.id and r.revision_no=s.revision_no`)
  canonicalSnapshots(c, { termId, moduleCode, userId }, snapshots)
  for (const x of snapshots) {
    const d = JSON.parse(x.detailJson)
    for (const g of [...d.termGoals, ...d.monthGoals, ...d.weekGoals])
      g.updatedAt ??= x.revisedAt ?? x.snapshotAt
    for (const g of d.termGoals) put(x.userId, 'L1', '', { ...g, sharedWithPartner: false })
    for (const g of d.monthGoals)
      put(x.userId, 'L2', x.yearMonth, { ...g, sharedWithPartner: false })
    for (const g of d.weekGoals) {
      put(x.userId, 'L3', x.weekStartDate, { ...g, sharedWithPartner: false })
      goals.get(key(x.userId, 'L3', x.weekStartDate, g.id))!.revisionNo = x.revisionNo
    }
  }
  for (const g of load('select s.* from term_goals s')) put(g.userId, 'L1', '', g)
  for (const g of load('select s.* from month_goals s')) put(g.userId, 'L2', g.yearMonth, g)
  for (const g of load(
    `select g.*,s.user_id,s.week_start_date,s.submitted_at,w.sealed_at from week_submissions s join week_goals g on g.submission_id=s.id join week_rules w on w.term_id=s.term_id and w.module_code=s.module_code and w.week_start_date=s.week_start_date`,
  )) {
    if (g.sealedAt == null) {
      if (g.submittedAt != null) put(g.userId, 'L3', g.weekStartDate, g)
    } else shares.set(key(g.userId, 'L3', g.weekStartDate, g.id), g.sharedWithPartner)
  }
  const where = ' where term_id=? and module_code=?' + (userId == null ? '' : ' and user_id=?')
  for (const r of c.db.all('select * from snapshot_goal_shares' + where, ...args))
    shares.set(key(r.userId, r.goalLevel, r.periodKey, r.goalId), r.sharedWithPartner)
  for (const [k, g] of goals) {
    g.sharedWithPartner = shares.get(k) ?? g.sharedWithPartner
    g.outcomeStatus = 'UNRECORDED'
    g.timing = null
  }
  for (const r of c.db.all(
    'select user_id,goal_level,period_key,goal_id,goal_deleted_at,shared_with_partner,outcome_status,actual_outcome,actual_value,actual_unit,recorded_at,is_post_seal,reflection_week_start from goal_outcomes' +
      where,
    ...args,
  )) {
    const k = key(r.userId, r.goalLevel, r.periodKey, r.goalId)
    if (r.goalDeletedAt != null) {
      goals.delete(k)
      continue
    }
    const g = goals.get(k)
    if (g)
      Object.assign(g, {
        outcomeStatus: r.outcomeStatus,
        actualOutcome: r.actualOutcome,
        actualValue: r.actualValue,
        actualUnit: r.actualUnit,
        recordedAt: r.recordedAt,
        outcomeShared: r.sharedWithPartner,
        reflectionWeekStart: r.reflectionWeekStart,
        timing: r.outcomeStatus === 'UNRECORDED' ? null : r.isPostSeal ? 'POST_SEAL' : 'SEAL_TIME',
      })
  }
  return [...goals.values()]
}
export const goalSummary = (g: Row) => ({
  moduleCode: g.moduleCode,
  goalLevel: g.goalLevel,
  periodKey: g.periodKey,
  goalId: g.goalId,
  content: g.content,
  successCriteria: g.successCriteria,
  targetValue: g.targetValue,
  targetUnit: g.targetUnit,
})
export const resultSummary = (g: Row) => ({
  moduleCode: g.moduleCode,
  goalLevel: g.goalLevel,
  periodKey: g.periodKey,
  goalId: g.goalId,
  outcomeStatus: g.outcomeStatus,
  actualOutcome: g.actualOutcome ?? '',
  actualValue: g.actualValue ?? null,
  actualUnit: g.actualUnit ?? '',
  recordedAt: g.recordedAt ?? null,
  timing: g.timing,
})
const statuses: Record<string, string> = {
  UNRECORDED: '未记录',
  ACHIEVED: '已达成',
  PARTIAL: '部分达成',
  NOT_YET: '尚未达成',
  PENDING_CONFIRM: '待确认',
}
export function progressView(
  c: Ctx,
  t: Row,
  m: string,
  detailUser?: number,
  exporting = false,
  b: Row = {},
) {
  const { scope, notice } = reportScope(c, b)
  const names = new Map(population(c, t.id, m, scope).map((x) => [x.id, x]))
  const goals = commitments(c, t.id, m, detailUser).filter((g) => names.has(g.userId))
  const asOf = date(c.now)
  if (exporting)
    return [
      [
        '统计日期',
        '范围说明',
        '学期',
        '板块',
        '学员ID',
        '学员',
        '层级',
        '周期',
        '目标ID',
        '目标',
        '达成标准',
        '目标值',
        '单位',
        '成果状态',
        '实际成果',
        '实际值',
        '单位',
        '记录时点',
        '记录日期',
        '成员状态',
        '账号状态',
        'scope',
        '封存周修订版本',
      ],
      ...goals.map((g) => [
        asOf,
        notice,
        t.name,
        m,
        g.userId,
        names.get(g.userId)?.displayName,
        g.goalLevel,
        g.periodKey,
        g.goalId,
        g.content,
        g.successCriteria,
        g.targetValue ?? '',
        g.targetUnit,
        statuses[g.outcomeStatus],
        g.timing ? (g.actualOutcome ?? '') : '',
        g.timing ? (g.actualValue ?? '') : '',
        g.timing ? (g.actualUnit ?? '') : '',
        g.timing === 'POST_SEAL' ? '封存后补充' : g.timing ? '封存时已记录' : '未记录',
        g.recordedAt == null ? '' : date(g.recordedAt),
        names.get(g.userId)?.memberStatus,
        names.get(g.userId)?.status,
        scope,
        g.revisionNo ?? '',
      ]),
    ]
  const periods = c.db.all(
    'select substr(week_start_date,1,7) year_month,week_start_date from week_rules where term_id=? and module_code=? order by week_start_date',
    t.id,
    m,
  )
  const groups = new Map<string, Row>()
  function group(level: string, p: string) {
    if (!groups.has(p))
      groups.set(p, {
        goalLevel: level,
        periodKey: p,
        totalGoals: 0,
        recordedCount: 0,
        achievedCount: 0,
        partialCount: 0,
        notYetCount: 0,
        pendingConfirmCount: 0,
        unrecordedCount: 0,
        sealTimeCount: 0,
        postSealCount: 0,
      })
    return groups.get(p)!
  }
  group('L1', '')
  for (const w of periods) {
    group('L2', w.yearMonth)
    group('L3', w.weekStartDate)
  }
  const counters: Record<string, string> = {
    UNRECORDED: 'unrecordedCount',
    ACHIEVED: 'achievedCount',
    PARTIAL: 'partialCount',
    NOT_YET: 'notYetCount',
    PENDING_CONFIRM: 'pendingConfirmCount',
  }
  for (const g of goals) {
    const x = group(g.goalLevel, g.periodKey)
    x.totalGoals++
    x[counters[g.outcomeStatus]]++
    if (g.timing) {
      x.recordedCount++
      x[g.timing === 'POST_SEAL' ? 'postSealCount' : 'sealTimeCount']++
    }
  }
  return {
    asOf,
    asOfDate: asOf,
    notice,
    scope,
    termId: t.id,
    moduleCode: m,
    groups: [...groups.values()],
    ...(detailUser
      ? {
          userId: detailUser,
          memberStatus: names.get(detailUser)?.memberStatus,
          accountStatus: names.get(detailUser)?.status,
          goals: goals.map((g) => ({
            ...goalSummary(g),
            ...resultSummary(g),
            revisionNo: g.revisionNo ?? null,
          })),
        }
      : {}),
  }
}
