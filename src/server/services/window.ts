import type { Submission, Week } from '../../shared/types.js'
export const onTime = (submittedAt: number, deadlineAt: number) => submittedAt < deadlineAt
export const resetGrant = {
  unlockKind: 'NONE',
  unlockedBy: null,
  unlockExpiresAt: null,
  unlockReason: null,
}
export function taskCoverage(dates: string[], assigned: ReadonlySet<string>, strict: boolean) {
  return {
    hasTasks: dates.some((d) => assigned.has(d)),
    missingDates: strict ? dates.filter((d) => !assigned.has(d)) : [],
  }
}
export function planWindow(now: number, week: Week, sub: Submission) {
  if (now >= week.weekLockAt || sub.status === 'FINAL_LOCKED') return 'WEEK_FINAL_LOCKED'
  if (sub.submittedAt != null) return now < sub.structureLockAt! ? 'EDIT_SUBMITTED' : 'PLAN_LOCKED'
  if (sub.status === 'UNLOCKED' && now < sub.unlockExpiresAt!)
    return onTime(now, sub.deadlineAt) ? 'ON_TIME' : 'LATE_MAKEUP'
  return sub.status === 'DRAFT' && onTime(now, sub.deadlineAt) ? 'ON_TIME' : 'PLAN_LOCKED'
}
