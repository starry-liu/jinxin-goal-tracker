import type { Submission, Week } from '../../shared/types.js'
export function planWindow(now: number, week: Week, sub: Submission) {
  if (now >= week.weekLockAt || sub.status === 'FINAL_LOCKED') return 'WEEK_FINAL_LOCKED'
  if (now < week.openAt) return 'PLAN_LOCKED'
  if (sub.submittedAt != null) return now < sub.structureLockAt! ? 'EDIT_SUBMITTED' : 'PLAN_LOCKED'
  if (sub.status === 'UNLOCKED' && now < sub.unlockExpiresAt!)
    return sub.unlockKind === 'ONBOARDING' && !sub.isLate ? 'ON_TIME' : 'LATE_MAKEUP'
  return sub.status === 'DRAFT' && now < sub.deadlineAt ? 'ON_TIME' : 'PLAN_LOCKED'
}
