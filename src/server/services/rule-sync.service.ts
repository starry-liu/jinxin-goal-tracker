import type { Week } from '../../shared/types.js'
import { iso, type Ctx, type Row } from '../core.js'
import { schedule } from './calendar.service.js'
import { key, whereWeek, requiredDates } from './participation.service.js'

const resetGrant = { unlockKind: 'NONE', unlockedBy: null, unlockExpiresAt: null, unlockReason: null }
function alignDeadline(s: Row, deadlineAt: number, now: number) {
  if (s.submittedAt != null) {
    return s.submittedAt <= deadlineAt
      ? { deadlineAt, status: 'SUBMITTED', isLate: false, structureLockAt: deadlineAt, ...resetGrant }
      : {
          deadlineAt,
          status: 'LATE_SUBMITTED',
          isLate: true,
          structureLockAt: Math.max(s.submittedAt, s.structureLockAt ?? 0),
        }
  }
  if (s.status === 'UNLOCKED' && s.unlockExpiresAt > Math.max(now, deadlineAt))
    return { deadlineAt: s.unlockKind === 'ONBOARDING' ? s.unlockExpiresAt : deadlineAt }
  return deadlineAt > now
    ? { deadlineAt, status: 'DRAFT', isLate: false, ...resetGrant }
    : { deadlineAt, status: 'LATE_LOCKED', isLate: true, ...resetGrant }
}

// Build the same all-or-nothing week changes for preview and save. Never rewrite goals or tasks.
export function syncPlan({ db, now }: Ctx, prior: Week, next: Row) {
  const row = schedule(next, prior.weekStart)
  if (row.weekLockAt <= now) return { reason: 'LOCK_PAST' } as const
  const updated: Week = { ...prior, ...row, ...JSON.parse(row.ruleJson) }
  const args = key(prior)
  const tasks = db.all(
    'select d.task_date from daily_tasks d join week_submissions s on s.id=d.submission_id where ' +
      whereWeek,
    ...args,
  )
  if (tasks.some((t) => !updated.dates.includes(t.taskDate))) return { reason: 'HAS_PLAN' } as const
  const subs = db.all(
    `select s.*,(select p.starts_at from participation_periods p where p.term_id=s.term_id
 and p.module_code=s.module_code and p.user_id=s.user_id and p.starts_at<? order by p.starts_at desc limit 1) starts_at
 from week_submissions s where ` +
      whereWeek +
      ' and is_exempt=0 order by id',
    iso(updated.weekLockAt),
    ...args,
  )
  const changes: { id: number; values: Row }[] = []
  for (const s of subs) {
    const dates = requiredDates(updated, s.startsAt ?? s.createdAt)
    if (s.submittedAt != null && !dates.length) return { reason: 'HAS_PLAN' } as const
    changes.push({
      id: s.id,
      values: {
        ...alignDeadline(s, row.deadlineAt, now),
        requiredDatesJson: JSON.stringify(dates),
        revision: s.revision + 1,
        updatedAt: now,
      },
    })
  }
  return {
    reason: null,
    apply() {
      db.update('week_rules', row, whereWeek, ...args)
      for (const { id, values } of changes) db.update('week_submissions', values, 'id=?', id)
      db.run(
        `update notification_logs set status='SKIPPED',invalidated_at=?,updated_at=?,error_msg='时间规则已更新',next_try_at=null
 where term_id=? and module_code=? and json_extract(payload_json,'$.weekStart')=?
 and status='PENDING' and invalidated_at is null and notify_type in ('PLAN_REMIND','PLAN_DEADLINE')`,
        iso(now),
        iso(now),
        ...args,
      )
    },
  }
}
