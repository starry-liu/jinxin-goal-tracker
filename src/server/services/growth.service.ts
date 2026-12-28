import { check, id, found, type Ctx, type Row } from '../core.js'
import { date, monday } from './calendar.service.js'
import { validDate } from './culture.service.js'
import { requireFeature, features } from './features.js'
import { markSupportViewed, supportHistory } from './community.service.js'
import { commitments, goalSummary } from './commitments.service.js'
import { ledger } from './ledger.service.js'
import { outcomeStatuses } from '../../shared/types.js'

const types = ['VISION', 'COMMITMENT', 'OUTCOME', 'REFLECTION', 'FOLLOWUP', 'SUPPORT', 'MOMENT']
const identity = (x: Row) => [x.moduleCode, x.goalLevel, x.periodKey, x.goalId].join('/')
function page(items: Row[], b: Row) {
  const limit = b.limit === undefined ? 30 : Math.min(100, id(b.limit))
  check(!b.type || types.includes(b.type))
  if (b.yearMonth) validDate(b.yearMonth + '-01')
  if (b.weekStart) check(monday(validDate(b.weekStart)) === b.weekStart)
  const cursor = b.cursor ? Buffer.from(String(b.cursor), 'base64url').toString() : ''
  check(!b.cursor || /^\d+:[\w/:-]+$/.test(cursor))
  const cut = cursor.indexOf(':'),
    time = Number(cursor.slice(0, cut)),
    key = cursor.slice(cut + 1)
  const rows = items.filter(
    (x) =>
      (!b.type || x.type === b.type) &&
      (!b.yearMonth || x.yearMonth === b.yearMonth) &&
      (!b.weekStart || x.weekStart === b.weekStart) &&
      (!cursor || x.recordedAt < time || (x.recordedAt === time && x.sortKey < key)),
  )
  const last = rows[limit - 1]
  return {
    items: rows.slice(0, limit),
    nextCursor:
      rows.length > limit
        ? Buffer.from(last.recordedAt + ':' + last.sortKey).toString('base64url')
        : null,
  }
}

export function growth(c: Ctx, t: number, b: Row, view: 'timeline' | 'summary') {
  const { actor, db } = c,
    u = id(b.userId ?? actor.id),
    self = u === actor.id
  const restricted = !self && !actor.isAdmin && !actor.isCoach
  const allowed = actor.enabledDirectorModules ?? []
  if (restricted)
    check(allowed.length && (!b.moduleCode || allowed.includes(b.moduleCode)), 'FORBIDDEN', 403)
  found(db.one('select 1 from term_members where term_id=? and user_id=?', t, u))
  requireFeature(c, t, 'journeyEnabled')
  const modules = db
    .all('select module_code from term_module_configs where term_id=? order by sort_order', t)
    .map((x) => x.moduleCode)
    .filter((m) => (!restricted || allowed.includes(m)) && (!b.moduleCode || m === b.moduleCode))
  check(modules.length)
  const milestone =
    view === 'summary' && b.milestoneId != null
      ? found(
          db.one('select * from term_milestones where term_id=? and id=?', t, id(b.milestoneId)),
        )
      : null
  const inStage = (day: string) =>
    !milestone || (day >= milestone.startDate && day <= milestone.endDate)
  const items: Row[] = [],
    goals = new Map<string, Row>(),
    actions: Row[] = []
  function add(
    type: string,
    sourceId: string | number,
    recordedAt: number,
    summary: string,
    fields: Row = {},
  ) {
    const moduleCode = fields.moduleCode ?? null
    if (moduleCode ? !modules.includes(moduleCode) : restricted || b.moduleCode) return
    const day = date(recordedAt)
    const weekStart = fields.weekStart ?? monday(day)
    const yearMonth = fields.yearMonth ?? (fields.weekStart ? weekStart : day).slice(0, 7)
    const stageDay = type === 'OUTCOME' ? day : (fields.weekStart ?? day)
    if (!inStage(stageDay)) return
    items.push({
      type,
      sourceId,
      moduleCode,
      recordedAt,
      sortKey: [type, moduleCode, sourceId, String(fields.revision ?? 0).padStart(16, '0')].join(
        ':',
      ),
      weekStart,
      yearMonth,
      periodKey: fields.periodKey ?? fields.weekStart ?? '',
      occurredDate: null,
      revision: null,
      sealPhase: null,
      summary,
      ...fields,
    })
  }
  const vision =
    self && !b.moduleCode
      ? db.one(
          'select content,updated_at,revision from growth_visions where term_id=? and user_id=?',
          t,
          u,
        )
      : null
  if (vision?.content)
    add('VISION', u, vision.updatedAt, vision.content, { revision: vision.revision })
  // One batch per module regardless of the number of weeks, plans or observation versions.
  for (const m of modules) {
    const board = ledger(c, t, m, u)
    const weeks = new Map(board.weeks.map((w) => [w.weekStart, w]))
    const links = new Map<string, Row>()
    for (const w of board.weeks) for (const g of w.weekGoals) links.set(w.weekStart + '/' + g.id, g)
    const included = board.weeks.filter((w) => w.participating && inStage(w.weekStart))
    if (included.length || board.termStat.totalWeeks) {
      actions.push({
        moduleCode: m,
        participatingWeeks: included.length,
        total: included.reduce((n, w) => n + w.total, 0),
        done: included.reduce((n, w) => n + w.done, 0),
        onTimeWeeks: included.filter((w) =>
          w.submission.submissionFinalStatus
            ? w.submission.submissionFinalStatus === 'ON_TIME'
            : w.submitted && !w.submission.isLate,
        ).length,
        termWeekCount: board.termStat.totalWeeks,
        termProgress: board.termStat.progress,
        weeks: included.map((w) => ({
          weekStart: w.weekStart,
          weekProgress: w.weekProgress,
          termProgress: w.progress.termProgress,
          isSealed: w.isSealed,
        })),
      })
    }
    for (const g of commitments(c, t, m, u)) {
      const key = identity(g)
      const w = g.goalLevel === 'L3' ? weeks.get(g.periodKey) : undefined
      const link = w ? links.get(g.periodKey + '/' + g.goalId) : undefined
      goals.set(key, g)
      add('COMMITMENT', key, g.goalUpdatedAt, g.content, {
        ...goalSummary(g),
        goalTitle: g.content,
        ...(g.goalLevel === 'L2' ? { yearMonth: g.periodKey } : {}),
        ...(w
          ? {
              weekStart: w.weekStart,
              revision: g.revisionNo ?? w.revision,
              noActionNeeded: !!link?.noActionNeeded,
              effectiveTaskCount: link?.effectiveTaskCount ?? 0,
              doneTaskCount: link?.doneTaskCount ?? 0,
              actionLinkLabel: link?.actionLinkLabel,
            }
          : {}),
      })
    }
  }
  const args = [t, u]
  for (const r of db.all(
    'select * from goal_outcome_revisions where term_id=? and user_id=?',
    ...args,
  )) {
    const key = identity(r)
    if (!goals.has(key)) continue
    add('OUTCOME', key, r.recordedAt, r.actualOutcome, {
      moduleCode: r.moduleCode,
      goalLevel: r.goalLevel,
      periodKey: r.periodKey,
      goalId: r.goalId,
      goalTitle: r.goalContentSnapshot,
      ...(r.goalLevel === 'L3'
        ? { weekStart: r.periodKey }
        : r.goalLevel === 'L2'
          ? { yearMonth: r.periodKey }
          : {}),
      occurredDate: r.occurredDate,
      outcomeStatus: r.outcomeStatus,
      actualValue: r.actualValue,
      actualUnit: r.actualUnit,
      nextStepNote: r.nextStepNote,
      revision: r.revision,
      sealPhase: r.isPostSeal ? 'POST_SEAL' : 'SEAL_TIME',
    })
  }
  for (const r of db.all(
    'select * from weekly_reflections where term_id=? and user_id=?',
    ...args,
  )) {
    add('REFLECTION', r.id, r.updatedAt, r.summary, {
      moduleCode: r.moduleCode,
      weekStart: r.weekStartDate,
      revision: r.revision,
      blockers: r.blockers,
      discoveries: r.discoveries,
      nextAdjustments: r.nextAdjustments,
    })
  }
  for (const r of db.all('select * from weekly_followups where term_id=? and user_id=?', ...args)) {
    add('FOLLOWUP', r.id, r.updatedAt, r.content, {
      moduleCode: r.moduleCode,
      weekStart: r.weekStartDate,
      revision: r.revision,
      authorId: r.authorId,
      authorRole: r.authorRole,
      followupStatus: r.followupStatus,
      observation: r.observation,
      appreciation: r.appreciation,
      question: r.question,
      suggestedNextStep: r.suggestedNextStep,
      nextCheckinDate: r.nextCheckinDate,
    })
  }
  for (const r of supportHistory(c, t, u)) {
    add('SUPPORT', r.id, r.updatedAt, r.needText, {
      moduleCode: r.moduleCode,
      revision: r.revision,
      supporterId: r.supporterId,
      viewedAt: r.viewedAt,
      status: r.status,
      responseKind: r.responseKind,
      responseText: r.responseText,
    })
  }
  if (features(c, t).momentsEnabled)
    for (const r of db.all(
      'select * from team_moments where term_id=? and user_id=? and withdrawn_at is null',
      ...args,
    )) {
      add('MOMENT', r.id, r.updatedAt, r.outcomeSummary, {
        moduleCode: r.moduleCode,
        revision: r.revision,
        kind: r.kind,
        helpToOthers: r.helpToOthers,
      })
    }
  items.sort(
    (x, y) =>
      y.recordedAt - x.recordedAt || (x.sortKey < y.sortKey ? 1 : x.sortKey > y.sortKey ? -1 : 0),
  )
  const base = { termId: t, userId: u }
  if (view === 'timeline') {
    const result = page(items, b)
    markSupportViewed(
      c,
      result.items.filter((x) => x.type === 'SUPPORT'),
    )
    return { ...base, ...result }
  }
  const latest = new Map<string, Row>()
  for (const x of items)
    if (
      x.type === 'OUTCOME' &&
      (!latest.has(x.sourceId) || Number(latest.get(x.sourceId)!.revision) < Number(x.revision))
    )
      latest.set(x.sourceId, x)
  const selected = new Set(
    items.filter((x) => x.type === 'COMMITMENT' || x.type === 'OUTCOME').map((x) => x.sourceId),
  )
  const outcomeSummary = ['L1', 'L2', 'L3'].map((goalLevel) => {
    const keys = [...goals.keys()].filter(
      (k) => goals.get(k)!.goalLevel === goalLevel && (!milestone || selected.has(k)),
    )
    const records = keys.map((k) => latest.get(k))
    const counts = Object.fromEntries(
      outcomeStatuses.map((s) => [
        s,
        records.filter((r) => (r?.outcomeStatus ?? 'UNRECORDED') === s).length,
      ]),
    )
    const recorded = records.filter((r) => r && r.outcomeStatus !== 'UNRECORDED')
    return {
      goalLevel,
      totalGoals: keys.length,
      counts,
      recordedCount: recorded.length,
      unrecordedCount: counts.UNRECORDED,
      achievedCount: counts.ACHIEVED,
      partialCount: counts.PARTIAL,
      notYetCount: counts.NOT_YET,
      pendingConfirmCount: counts.PENDING_CONFIRM,
      sealTimeCount: recorded.filter((r) => r?.sealPhase === 'SEAL_TIME').length,
      postSealCount: recorded.filter((r) => r?.sealPhase === 'POST_SEAL').length,
    }
  })
  const reflections = items.filter((x) => x.type === 'REFLECTION')
  const sum = (key: string) => actions.reduce((n, a) => n + a[key], 0)
  return {
    ...base,
    milestone,
    vision: vision ?? null,
    actionSummary: {
      modules: actions,
      participatingWeeks: sum('participatingWeeks'),
      total: sum('total'),
      done: sum('done'),
      onTimeWeeks: sum('onTimeWeeks'),
    },
    outcomeSummary,
    reflectionSummary: {
      reflectionWeeks: new Set(reflections.map((x) => x.weekStart)).size,
      followupCount: items.filter((x) => x.type === 'FOLLOWUP').length,
      recent: reflections.slice(0, 5),
    },
    contributionSummary: items.filter((x) => x.type === 'MOMENT'),
  }
}
