import { requireFeature } from './features.js'
import { audit, check, hash, type Ctx, type Row } from '../core.js'
import { bool, text } from './culture.service.js'
import type { GoalCriteria, GoalLocator } from '../../shared/types.js'

export const goalFields = ['successCriteria', 'targetValue', 'targetUnit', 'sharedWithPartner']
export function numberOrNull(n: unknown) {
  check(n === null || (typeof n === 'number' && Number.isFinite(n)))
  return n
}
export function criteria(x: Row, old?: Row, owner = true): GoalCriteria {
  const shared = old?.sharedWithPartner ?? false
  const sharedWithPartner = 'sharedWithPartner' in x ? bool(x.sharedWithPartner) : shared
  check(owner || shared === sharedWithPartner, 'FORBIDDEN', 403)
  return {
    successCriteria: 'successCriteria' in x ? text(x.successCriteria) : (old?.successCriteria ?? ''),
    targetValue: 'targetValue' in x ? numberOrNull(x.targetValue) : (old?.targetValue ?? null),
    targetUnit: 'targetUnit' in x ? text(x.targetUnit, 50) : (old?.targetUnit ?? ''),
    sharedWithPartner,
  }
}
// PATCH changes authorization independently of plan edits. Legacy forms without a
// shareRevision may change the flag only if no PATCH intervened since the last save.
export function savedShareRevision(input: Row, current?: Row, latest = current) {
  const version = current?.shareRevision ?? 0
  if (
    !('sharedWithPartner' in input) ||
    input.sharedWithPartner === (current?.sharedWithPartner ?? false)
  )
    return version
  const expected =
    input.shareRevision === undefined ? (current?.contentShareRevision ?? 0) : input.shareRevision
  check(expected === version, 'VERSION_CONFLICT', 409, latest)
  return version + 1
}

export function goalVersion(goals: Row[]) {
  return hash(goals.map(({ sharedWithPartner, shareRevision, contentShareRevision, ...plan }) => plan))
}

export function weeklyFields(input: Row, previous?: Row) {
  return {
    noActionNeeded:
      'noActionNeeded' in input ? bool(input.noActionNeeded) : (previous?.noActionNeeded ?? false),
  }
}
export function prepareGoals(
  c: Ctx,
  t: number,
  items: Row[],
  old: Row[],
  owner: boolean,
  weekly = false,
) {
  if (
    items.some(
      (x) => x.sharedWithPartner === true && !old.find((g) => g.id === x.id)?.sharedWithPartner,
    )
  )
    requireFeature(c, t, 'partnersEnabled')
  return items.map((x) => {
    const prev = old.find((g) => g.id === x.id)
    check(x.id == null || prev)
    check(weekly || !('noActionNeeded' in x))
    return {
      ...x,
      ...(weekly ? weeklyFields(x, prev) : {}),
      ...criteria(x, prev, owner),
      shareRevision: savedShareRevision(x, prev),
    } as Row
  })
}
export function sameGoal(a: Row, b: Row) {
  return (
    a.noActionNeeded === b.noActionNeeded &&
    a.content === b.content &&
    goalFields.every((k) => a[k] === b[k])
  )
}
export const goalWhere =
  'term_id=? and module_code=? and user_id=? and goal_level=? and period_key=? and goal_id=?'
export type GoalScope = { termId: number; moduleCode: string; userId: number }
export const scopeKeys = (s: GoalScope) => [s.termId, s.moduleCode, s.userId] as const
export const locatorKeys = (s: GoalScope, g: GoalLocator) =>
  [...scopeKeys(s), g.goalLevel, g.periodKey, g.goalId] as const
export function removed(level: GoalLocator['goalLevel'], periodKey: string, old: Row[], next: Row[]) {
  return old
    .filter((x) => !next.some((g) => g.id === x.id))
    .map((x) => ({ goalLevel: level, periodKey, goalId: x.id as number, content: x.content as string }))
}
export type Removed = ReturnType<typeof removed>
// Normalize copies only. New revisions already contain canonical IDs. Their
// revision numbers lie outside the migration ranges, so they pass through.
export function canonicalSnapshots(
  c: Ctx,
  s: Omit<GoalScope, 'userId'> & { userId?: number },
  rows: Row[],
) {
  const bySnapshot = new Map<number, Row[]>()
  for (const link of c.db.all(
    `select m.* from legacy_snapshot_goal_map m join weekly_snapshots w on w.id=m.snapshot_id
 where w.term_id=? and w.module_code=?` + (s.userId === undefined ? '' : ' and w.user_id=?'),
    s.termId,
    s.moduleCode,
    ...(s.userId === undefined ? [] : [s.userId]),
  )) {
    const list = bySnapshot.get(link.snapshotId) ?? []
    list.push(link)
    bySnapshot.set(link.snapshotId, list)
  }
  function normalize(id: number, revision: number, json: string) {
    const links = bySnapshot.get(id)
    if (!links || !revision) return json
    let detail: Row | undefined
    for (const link of links) {
      if (revision < link.firstRevision || revision > link.lastRevision) continue
      detail ??= JSON.parse(json) as Row
      const goals: Row[] = link.goalLevel === 'L1' ? detail.termGoals : detail.monthGoals
      const goal = goals.find((g) => g.id === link.localGoalId)
      if (goal) goal.id = link.canonicalGoalId
    }
    return detail ? JSON.stringify(detail) : json
  }
  for (const row of rows) row.detailJson = normalize(row.id, row.revisionNo, row.detailJson)
  return normalize
}

export function retainedUpper(c: Ctx, s: GoalScope, rows: Row[], except?: number) {
  const args = scopeKeys(s)
  const where = 'where term_id=? and module_code=? and user_id=?'
  const used = new Set<string>()
  const key = (period: string, id: number) => period + '|' + id
  for (const row of c.db.all(
    `select id,'' period_key from term_goals ${where}
 union all select id,year_month from month_goals ${where}`,
    ...args,
    ...args,
  ))
    used.add(key(row.periodKey, row.id))
  for (const row of rows) {
    if (row.id === except) continue
    const d = JSON.parse(row.detailJson)
    for (const g of d.termGoals) used.add(key('', g.id))
    for (const g of d.monthGoals) used.add(key(row.yearMonth, g.id))
  }
  return (g: GoalLocator) => g.goalLevel !== 'L3' && used.has(key(g.periodKey, g.goalId))
}
export function protectOutcomes(
  c: Ctx,
  s: GoalScope,
  b: Row,
  deleted: Removed,
  mode: 'preview' | 'revision' | 'live' = 'live',
) {
  if (!deleted.length) return
  const rows = c.db.all(
    'select * from goal_outcomes where term_id=? and module_code=? and user_id=? and goal_deleted_at is null',
    ...scopeKeys(s),
  )
  const details = deleted.flatMap((g) => {
    const row = rows.find(
      (r) => r.goalLevel === g.goalLevel && r.goalId === g.goalId && r.periodKey === g.periodKey,
    )
    return row
      ? [
          {
            ...g,
            revision: row.revision,
            outcomeStatus: row.outcomeStatus,
            actualOutcome: row.actualOutcome,
            actualValue: row.actualValue,
            actualUnit: row.actualUnit,
          },
        ]
      : []
  })
  if (!details.length) return
  const goalIds = [...new Set(details.map((g) => g.goalId))]
  const outcomeConfirmationVersion = hash([
    c.actor.id,
    s,
    b.revision,
    b.prevRevisionNo,
    b.termGoalsVersion,
    b.monthGoalsVersion,
    b.termGoals,
    b.monthGoals,
    b.weekGoals,
    details,
  ])
  const confirmation = { details, goalIds, outcomeConfirmationVersion }
  if (mode === 'preview') return confirmation
  check(
    b.outcomeConfirmationVersion === outcomeConfirmationVersion &&
      Array.isArray(b.confirmedGoalIds) &&
      b.confirmedGoalIds.length === goalIds.length &&
      goalIds.every((id) => b.confirmedGoalIds.includes(id)),
    'OUTCOME_CHANGE_CONFIRMATION_REQUIRED',
    409,
    confirmation,
  )
  // A live upper deletion still needs confirmation, but a surviving snapshot owns the result.
  let archived = details.map(({ goalLevel, periodKey, goalId, content }) => ({
    goalLevel,
    periodKey,
    goalId,
    content,
  }))
  if (mode === 'live' && details.some((g) => g.goalLevel !== 'L3')) {
    const snapshots = c.db.all(
      'select id,revision_no,year_month,detail_json from effective_snapshots where term_id=? and module_code=? and user_id=?',
      ...scopeKeys(s),
    )
    canonicalSnapshots(c, s, snapshots)
    const retained = retainedUpper(c, s, snapshots)
    archived = archived.filter((g) => !retained(g))
  }
  if (!archived.length) return
  for (const g of archived)
    c.db.update('goal_outcomes', { goalDeletedAt: c.now }, goalWhere, ...locatorKeys(s, g))
  audit(c, 'OUTCOMES_ARCHIVED', 'user', s.userId, { ...s, goals: archived, reason: b.reason })
}

// A sealed week cannot receive another live plan. L1/L2 can still gain live rows
// in later weeks, so reserve their snapshot-only IDs in the real allocator.
export function revisionIds(c: Ctx, s: GoalScope) {
  const tables = { termGoals: 'term_goals', monthGoals: 'month_goals', weekGoals: 'week_goals' }
  const seq = c.db.all(
    "select name,seq from sqlite_sequence where name in ('term_goals','month_goals','week_goals')",
  )
  const max =
    c.db.one(
      'select max(goal_id) n from goal_outcomes where term_id=? and module_code=? and user_id=?',
      ...scopeKeys(s),
    )?.n ?? 0
  const history = c.db.all(
    `select after_json from weekly_snapshot_revisions r join weekly_snapshots w on w.id=r.snapshot_id where w.term_id=? and w.module_code=? and w.user_id=? and r.snapshot_id=r.source_snapshot_id`,
    ...scopeKeys(s),
  )
  const bounds = new Map<string, number>()
  const previous = history.map((r) => JSON.parse(r.afterJson))
  for (const [field, name] of Object.entries(tables)) {
    let n = Math.max(max, seq.find((r) => r.name === name)?.seq ?? 0)
    for (const r of previous) for (const g of r[field]) n = Math.max(n, g.id)
    bounds.set(field, n)
  }
  const used = new Set<string>()
  return {
    next(field: string) {
      used.add(field)
      const id = bounds.get(field)! + 1
      bounds.set(field, id)
      return id
    },
    reserve() {
      for (const [field, name] of Object.entries(tables)) {
        if (!used.has(field) || field === 'weekGoals') continue
        const n = bounds.get(field)!
        if (!c.db.run('update sqlite_sequence set seq=? where name=?', n, name).changes)
          c.db.run('insert into sqlite_sequence(name,seq) values(?,?)', name, n)
      }
    },
  }
}
