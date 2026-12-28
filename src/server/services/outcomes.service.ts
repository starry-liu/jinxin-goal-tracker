import { requireFeature } from './features.js'
import {
  audit,
  canInspectModule,
  check,
  found,
  id,
  isModuleDirector,
  str,
  visible,
  type Ctx,
  type Row,
} from '../core.js'
import {
  outcomeStatuses,
  type GoalLocator,
  type OutcomeDTO,
  type OutcomePair,
  type Week,
  type GoalDTO,
} from '../../shared/types.js'
import { allowOnly, bool, text, validDate } from './culture.service.js'
import {
  criteria,
  goalWhere,
  locatorKeys,
  numberOrNull,
  scopeKeys,
  savedShareRevision,
  type GoalScope,
} from './goal-fields.js'
import { ledger } from './ledger.service.js'
import { loadLedger } from './ledger-data.js'
import { readStudent } from './report-roster.js'
import { activeTerm } from './participation.service.js'

const empty: OutcomeDTO = {
  outcomeStatus: 'UNRECORDED',
  actualOutcome: '',
  actualValue: null,
  actualUnit: '',
  occurredDate: null,
  evidenceNote: '',
  nextStepNote: '',
  reflectionWeekStart: null,
  sharedWithPartner: false,
  shareRevision: 0,
  revision: 0,
  recordedAt: null,
  recordedBy: null,
  authorRole: null,
  timing: null,
  goalContentSnapshot: null,
}
function observation(row?: Row): OutcomeDTO {
  if (!row) return { ...empty }
  const data = Object.fromEntries(Object.keys(empty).map((k) => [k, row[k]]))
  return { ...data, timing: row.isPostSeal ? 'POST_SEAL' : 'SEAL_TIME' } as OutcomeDTO
}
type Level = GoalLocator['goalLevel']
const key = (m: string, l: Level, p: string, id: number) => [m, l, p, id].join('|')
// Load once for the authorized student. A missing seal is distinct from a sealed, unrecorded result.
export function outcomeIndex(c: Ctx, t: number, u: number, m?: string) {
  const where = ' where term_id=? and user_id=? ' + (m ? 'and module_code=?' : "and goal_level='L1'")
  const args = m ? [t, u, m] : [t, u]
  function index(table: string, filter = '') {
    const rows = c.db.all('select * from ' + table + where + filter, ...args)
    return new Map(rows.map((r) => [key(r.moduleCode, r.goalLevel, r.periodKey, r.goalId), r]))
  }
  const heads = index('goal_outcomes')
  // The grouping key includes the module for the all-module /today request.
  // SQLite takes the other columns from the unique maximum revision in each scope.
  const seals = index(
    'goal_outcome_revisions',
    ' and is_post_seal=0 group by module_code,goal_level,period_key,goal_id having max(revision)>0',
  )
  const shares = index('snapshot_goal_shares')
  return (moduleCode: string, ws: Week[], batch?: ReturnType<typeof loadLedger>) => {
    // Authorization is live even when the displayed goal came from frozen JSON.
    const liveShares = new Map<string, Row>()
    if (batch) {
      for (const g of batch.termGoals) liveShares.set(key(moduleCode, 'L1', '', g.id), g)
      for (const [month, up] of batch.upper)
        for (const g of up.monthGoals) liveShares.set(key(moduleCode, 'L2', month, g.id), g)
      for (const sub of batch.submissions.get(u) ?? [])
        for (const g of batch.goals.get(sub.id) ?? [])
          liveShares.set(key(moduleCode, 'L3', sub.weekStartDate, g.id), g)
    }
    const cutoffs = new Map<string, number | null>()
    for (const w of ws)
      for (const p of ['', w.yearMonth, w.weekStart]) {
        const last = cutoffs.get(p)
        cutoffs.set(p, last === null || w.sealedAt == null ? null : Math.max(last ?? 0, w.sealedAt))
      }
    function pair(goalLevel: Level, periodKey: string, goalId: number): OutcomePair {
      const k = key(moduleCode, goalLevel, periodKey, goalId)
      const sealCutoffAt = cutoffs.get(periodKey) ?? null
      return {
        sealCutoffAt,
        sealedOutcome: sealCutoffAt === null ? null : observation(seals.get(k)),
        currentOutcome: observation(heads.get(k)),
      }
    }
    function decorate(goals: GoalDTO[], level: Level, period: string) {
      for (const g of goals) {
        const k = key(moduleCode, level, period, g.id)
        Object.assign(g, criteria(g), pair(level, period, g.id))
        if (level === 'L3' && g.currentOutcome) {
          const { outcomeStatus, actualOutcome, nextStepNote } = g.currentOutcome
          Object.assign(g, { outcomeStatus, actualOutcome, nextStepNote })
        }
        const grant = liveShares.get(k) ?? shares.get(k) ?? (batch ? undefined : g)
        g.sharedWithPartner = grant?.sharedWithPartner ?? false
        g.shareRevision = grant?.shareRevision ?? 0
      }
    }
    return { pair, decorate, archived: (k: string) => heads.get(k)?.goalDeletedAt != null }
  }
}

function locate(b: Row): GoalLocator {
  const goalLevel = b.goalLevel,
    periodKey = b.periodKey ?? ''
  check(
    typeof periodKey === 'string' &&
      ((goalLevel === 'L1' && periodKey === '') ||
        (goalLevel === 'L2' && /^\d{4}-\d\d$/.test(periodKey)) ||
        (goalLevel === 'L3' && validDate(periodKey))),
  )
  return { goalLevel, periodKey, goalId: id(b.goalId) }
}
function subject(c: Ctx, m: string, t: number, b: Row, write: boolean): GoalScope {
  const userId = id(b.targetUserId ?? b.userId ?? c.actor.id)
  if (userId === c.actor.id) {
    if (write) check(c.actor.isStudent, 'FORBIDDEN', 403)
  } else
    check(
      write ? isModuleDirector(c.actor, m) && b.targetUserId != null : canInspectModule(c.actor, m),
      'FORBIDDEN',
      403,
    )
  if (write) found(c.db.one('select id from users where ' + visible(c, t) + ' and id=?', userId))
  else readStudent(c, t, m, userId)
  return { termId: t, moduleCode: m, userId }
}
export function outcomeHistory(c: Ctx, m: string, t: number, b: Row) {
  const s = subject(c, m, t, b, false)
  if (b.archived === '1') {
    return c.db.all(
      `select goal_level, period_key, goal_id, goal_content_snapshot, goal_deleted_at
       from goal_outcomes where term_id=? and module_code=? and user_id=?
       and goal_deleted_at is not null order by goal_deleted_at desc, goal_id desc`,
      ...scopeKeys(s),
    )
  }
  const g = locate(b)
  const args = locatorKeys(s, g)
  const head = found(c.db.one('select * from goal_outcomes where ' + goalWhere, ...args))
  return {
    ...s,
    ...g,
    goalDeletedAt: head.goalDeletedAt,
    versions: c.db
      .all('select * from goal_outcome_revisions where ' + goalWhere + ' order by revision', ...args)
      .map(observation),
  }
}
const address = ['termId', 'goalLevel', 'periodKey', 'goalId']
export function outcomes(c: Ctx, m: string, t: number, b: Row, mode: 'read' | 'write' | 'share') {
  const { db, actor, now } = c
  const s = subject(c, m, t, b, mode !== 'read')
  const u = s.userId,
    self = u === actor.id
  if (mode !== 'read') {
    activeTerm(c, t)
    check(
      db.one(
        'select 1 from participation_periods where term_id=? and module_code=? and user_id=? and ends_at is null',
        ...scopeKeys(s),
      ),
      'NOT_PARTICIPATING',
      409,
    )
  }
  const batch = loadLedger(c, t, m, u, false)
  const board = ledger(c, t, m, u, true, batch)
  const { pair, decorate, archived } = outcomeIndex(c, t, u, m)(m, batch.ws, batch)
  const goals = new Map<
    string,
    GoalLocator & { content: string; sharedWithPartner: boolean; live: boolean }
  >()
  function collect(list: Row[], goalLevel: Level, periodKey: string, live: boolean) {
    for (const g of list) {
      const k = key(m, goalLevel, periodKey, g.id)
      if (!live && goals.get(k)?.live) continue
      goals.set(k, {
        goalLevel,
        periodKey,
        goalId: g.id,
        content: g.content,
        sharedWithPartner: !!g.sharedWithPartner,
        live,
      })
    }
  }
  collect(batch.termGoals, 'L1', '', true)
  for (const month of board.months) collect(month.monthGoals, 'L2', month.yearMonth, true)
  for (const w of board.weeks) {
    if (w.isSealed) {
      if (w.snapshotId == null) continue
      collect(w.termGoals, 'L1', '', false)
      collect(w.monthGoals, 'L2', w.yearMonth, false)
    }
    if (self || w.isSealed || w.submitted) collect(w.weekGoals, 'L3', w.weekStart, !w.isSealed)
  }
  // Backing rows can store sharing flags, never restore a superseded sealed goal.
  for (const sub of batch.submissions.get(u) ?? []) {
    for (const g of batch.goals.get(sub.id) ?? []) {
      const k = key(m, 'L3', sub.weekStartDate, g.id)
      const active = goals.get(k)
      if (active) active.live = true
    }
  }
  for (const k of goals.keys()) if (archived(k)) goals.delete(k)
  function result(g: GoalLocator) {
    const item = found(goals.get(key(m, g.goalLevel, g.periodKey, g.goalId)))
    const goal: GoalDTO = {
      id: g.goalId,
      content: item.content,
      sortOrder: 0,
      sharedWithPartner: item.sharedWithPartner,
    }
    decorate([goal], g.goalLevel, g.periodKey)
    return {
      ...s,
      ...g,
      content: item.content,
      sharedWithPartner: goal.sharedWithPartner,
      shareRevision: goal.shareRevision,
      ...pair(g.goalLevel, g.periodKey, g.goalId),
    }
  }
  if (mode === 'read') {
    if (b.goalId !== undefined) return result(locate(b))
    return [...goals.values()].map(({ goalLevel, periodKey, goalId }) =>
      result({ goalLevel, periodKey, goalId }),
    )
  }
  const g = locate(b),
    { goalLevel, periodKey, goalId } = g
  const item = found(goals.get(key(m, goalLevel, periodKey, goalId)))
  check(
    board.weeks.some(
      (w) =>
        w.participating &&
        (goalLevel === 'L1' || (goalLevel === 'L2' ? w.yearMonth : w.weekStart) === periodKey),
    ),
    'NOT_PARTICIPATING',
    409,
  )
  const args = locatorKeys(s, g)
  const old = db.one('select * from goal_outcomes where ' + goalWhere, ...args)
  check(old?.goalDeletedAt == null, 'NOT_FOUND', 404)
  const previous = observation(old)
  if (mode === 'share') {
    check(self, 'FORBIDDEN', 403)
    allowOnly(b, [...address, 'kind', 'sharedWithPartner', 'revision', 'shareRevision'])
    const sharedWithPartner = bool(b.sharedWithPartner)
    check(b.kind === 'GOAL' || (b.kind === 'OUTCOME' && old))
    const latest = b.kind === 'GOAL' ? result(g) : previous
    if (b.shareRevision !== undefined)
      check(b.shareRevision === latest.shareRevision, 'VERSION_CONFLICT', 409, latest)
    if (sharedWithPartner && !latest.sharedWithPartner) requireFeature(c, t, 'partnersEnabled')
    const grant = { sharedWithPartner, shareRevision: latest.shareRevision! + 1 }
    if (b.kind === 'GOAL') {
      if (item.live) {
        const table =
          goalLevel === 'L1' ? 'term_goals' : goalLevel === 'L2' ? 'month_goals' : 'week_goals'
        db.update(table, grant, 'id=?', goalId)
      } else if (
        !db.update('snapshot_goal_shares', { ...grant, updatedAt: now }, goalWhere, ...args).changes
      )
        db.insert('snapshot_goal_shares', { ...s, ...g, ...grant, updatedAt: now })
    } else {
      if (b.revision !== undefined)
        check(b.revision === previous.revision, 'VERSION_CONFLICT', 409, previous)
      db.update('goal_outcomes', grant, goalWhere, ...args)
    }
    audit(c, 'PARTNER_SHARING', 'user', u, { ...s, ...g, kind: b.kind, ...grant })
    return { ...g, kind: b.kind, ...grant }
  }
  allowOnly(b, [
    ...address,
    'revision',
    'reason',
    'targetUserId',
    'outcomeStatus',
    'actualOutcome',
    'actualValue',
    'actualUnit',
    'occurredDate',
    'evidenceNote',
    'nextStepNote',
    'reflectionWeekStart',
    'sharedWithPartner',
    'shareRevision',
  ])
  check(
    [
      'outcomeStatus',
      'actualOutcome',
      'actualValue',
      'actualUnit',
      'occurredDate',
      'evidenceNote',
      'nextStepNote',
      'reflectionWeekStart',
    ].some((k) => k in b),
  )
  const reason = self ? '' : str(b.reason)
  check(b.revision === previous.revision, 'VERSION_CONFLICT', 409, previous)
  const value = { ...previous, ...b }
  check(outcomeStatuses.includes(value.outcomeStatus))
  if (value.occurredDate !== null) validDate(value.occurredDate)
  if (value.reflectionWeekStart !== null)
    check(
      db.one(
        'select 1 from weekly_reflections where term_id=? and module_code=? and user_id=? and week_start_date=?',
        ...scopeKeys(s),
        validDate(value.reflectionWeekStart),
      ),
    )
  if (value.sharedWithPartner && !previous.sharedWithPartner)
    requireFeature(c, t, 'partnersEnabled')
  check(self || value.sharedWithPartner === previous.sharedWithPartner, 'FORBIDDEN', 403)
  const { sealCutoffAt, sealedOutcome } = pair(goalLevel, periodKey, goalId)
  const data = {
    revision: previous.revision + 1,
    recordedBy: actor.id,
    recordedAt: now,
    authorRole: self ? 'STUDENT' : 'DIRECTOR',
    reason,
    goalContentSnapshot: item.content,
    isPostSeal: sealCutoffAt !== null && now > sealCutoffAt,
    outcomeStatus: value.outcomeStatus,
    actualOutcome: text(value.actualOutcome),
    actualValue: numberOrNull(value.actualValue),
    actualUnit: text(value.actualUnit, 50),
    occurredDate: value.occurredDate,
    reflectionWeekStart: value.reflectionWeekStart,
    evidenceNote: text(value.evidenceNote),
    nextStepNote: text(value.nextStepNote),
    sharedWithPartner: bool(value.sharedWithPartner),
    shareRevision: savedShareRevision(b, old, previous),
  }
  const head = { ...data, contentShareRevision: data.shareRevision }
  if (old) db.update('goal_outcomes', head, goalWhere, ...args)
  else db.insert('goal_outcomes', { ...s, ...g, ...head })
  db.insert('goal_outcome_revisions', { ...s, ...g, ...data })
  audit(c, self ? 'OUTCOME_RECORDED' : 'DIRECTOR_CORRECTION', 'user', u, {
    ...s,
    ...g,
    reason,
    revision: data.revision,
    isPostSeal: data.isPostSeal,
  })
  if (data.sharedWithPartner !== previous.sharedWithPartner)
    audit(c, 'PARTNER_SHARING', 'user', u, {
      ...s,
      ...g,
      kind: 'OUTCOME',
      sharedWithPartner: data.sharedWithPartner,
    })
  const currentOutcome = observation(data)
  return {
    ...s,
    ...g,
    sealCutoffAt,
    currentOutcome,
    sealedOutcome: sealCutoffAt === now ? currentOutcome : sealedOutcome,
  }
}
