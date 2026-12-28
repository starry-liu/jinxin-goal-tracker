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
export function prepareGoals(items: Row[], old: Row[], owner: boolean) {
  return items.map((x) => {
    const prev = old.find((g) => g.id === x.id)
    check(x.id == null || prev)
    return { ...x, ...criteria(x, prev, owner) } as Row
  })
}
export function sameGoal(a: Row, b: Row) {
  return a.content === b.content && goalFields.every((k) => a[k] === b[k])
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
export function protectOutcomes(c: Ctx, s: GoalScope, b: Row, deleted: Removed, preview = false) {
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
  if (preview) return confirmation
  check(
    b.outcomeConfirmationVersion === outcomeConfirmationVersion &&
      Array.isArray(b.confirmedGoalIds) &&
      b.confirmedGoalIds.length === goalIds.length &&
      goalIds.every((id) => b.confirmedGoalIds.includes(id)),
    'OUTCOME_CHANGE_CONFIRMATION_REQUIRED',
    409,
    confirmation,
  )
  for (const g of details)
    c.db.update('goal_outcomes', { goalDeletedAt: c.now }, goalWhere, ...locatorKeys(s, g))
  audit(c, 'OUTCOMES_ARCHIVED', 'user', s.userId, { ...s, goals: deleted, reason: b.reason })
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
