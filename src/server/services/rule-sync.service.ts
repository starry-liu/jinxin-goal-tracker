import type { Week } from '../../shared/types.js'
import { iso, type Ctx, type Row } from '../core.js'
import { schedule, at, date } from './calendar.service.js'
import { key, whereWeek, requiredDates } from './participation.service.js'
import { onTime, resetGrant, taskCoverage } from './window.js'

function alignDeadline(s: Row, prior: Week, w: Week, now: number) {
  const onboarding =
    s.unlockKind === 'ONBOARDING' ||
    (s.submittedAt != null && !s.isLate && s.deadlineAt > prior.deadlineAt)
  const deadlineAt = onboarding
    ? Math.min(w.weekLockAt, Math.max(s.deadlineAt, w.deadlineAt))
    : w.deadlineAt
  const unlockExpiresAt = s.unlockExpiresAt == null ? null : Math.min(s.unlockExpiresAt, w.weekLockAt)
  if (s.submittedAt != null) {
    const late = !onTime(s.submittedAt, deadlineAt)
    return {
      deadlineAt,
      status: late ? 'LATE_SUBMITTED' : 'SUBMITTED',
      isLate: late,
      // Onboarding submissions are final immediately, even during their grace period.
      structureLockAt: late || onboarding ? s.submittedAt : deadlineAt,
      ...(late || onboarding ? { unlockExpiresAt } : resetGrant),
    }
  }
  if (
    s.status === 'UNLOCKED' &&
    unlockExpiresAt != null &&
    unlockExpiresAt > Math.max(now, w.deadlineAt)
  )
    return { deadlineAt, unlockExpiresAt }
  return now < deadlineAt
    ? { deadlineAt, status: 'DRAFT', isLate: false, ...resetGrant }
    : { deadlineAt, status: 'LATE_LOCKED', isLate: true, ...resetGrant }
}

// A submitted date set records participation and exemptions, not just the current roster.
function submittedDates(prior: Week, w: Week, old: string[]) {
  return w.dates.filter((d) => old.includes(d) || (!prior.dates.includes(d) && d > old[0]))
}

// Build the same all-or-nothing week changes for preview and save. Never rewrite goals or tasks.
export function syncPlan({ db, now }: Ctx, prior: Week, next: Row) {
  const row = schedule(next, prior.weekStart)
  if (row.weekLockAt <= now) return { reason: 'LOCK_PAST' } as const
  const updated: Week = { ...prior, ...row, ...JSON.parse(row.ruleJson) }
  const args = key(prior)
  const tasks = db.all(
    'select d.submission_id,d.task_date from daily_tasks d join week_submissions s on s.id=d.submission_id where ' +
      whereWeek,
    ...args,
  )
  if (tasks.some((t) => !updated.dates.includes(t.taskDate))) return { reason: 'HAS_PLAN' } as const
  const taskDates = new Map<number, Set<string>>()
  for (const t of tasks) {
    if (!taskDates.has(t.submissionId)) taskDates.set(t.submissionId, new Set())
    taskDates.get(t.submissionId)!.add(t.taskDate)
  }
  const subs = db.all(
    `select s.*,(select p.starts_at from participation_periods p where p.term_id=s.term_id
 and p.module_code=s.module_code and p.user_id=s.user_id and p.starts_at<? order by p.starts_at desc limit 1) starts_at
 from week_submissions s where ` +
      whereWeek +
      ' order by id',
    iso(updated.weekLockAt),
    ...args,
  )
  const changes = new Map<number, Row>()
  for (const s of subs) {
    if (s.isExempt) {
      changes.set(s.id, {
        deadlineAt: Math.min(s.deadlineAt, updated.weekLockAt),
        unlockExpiresAt:
          s.unlockExpiresAt == null ? null : Math.min(s.unlockExpiresAt, updated.weekLockAt),
        revision: s.revision + 1,
        updatedAt: now,
      })
      continue
    }
    const submitted = s.submittedAt != null
    const dates = submitted
      ? submittedDates(prior, updated, JSON.parse(s.requiredDatesJson))
      : requiredDates(updated, s.startsAt ?? s.createdAt)
    if (submitted) {
      const { hasTasks, missingDates } = taskCoverage(
        dates,
        taskDates.get(s.id) ?? new Set<string>(),
        updated.requireDailyEachDay,
      )
      if (s.submittedAt > updated.weekLockAt || !hasTasks || missingDates.length)
        return { reason: 'HAS_PLAN' } as const
    }
    changes.set(s.id, {
      ...alignDeadline(s, prior, updated, now),
      requiredDatesJson: JSON.stringify(dates),
      revision: s.revision + 1,
      updatedAt: now,
    })
  }
  return {
    reason: null,
    updated,
    changes,
    apply() {
      db.update('week_rules', row, whereWeek, ...args)
      for (const [id, values] of changes) db.update('week_submissions', values, 'id=?', id)
      db.run(
        `update lock_overrides set expires_at=?,updated_at=? where term_id=? and module_code=? and (period_key=? or makeup_week=?) and expires_at>?`,
        iso(updated.weekLockAt),
        iso(now),
        ...args,
        prior.weekStart,
        iso(updated.weekLockAt),
      )
      for (const log of db.all(
        `select id,json_extract(payload_json,'$.time') event_time from notification_logs
 where term_id=? and module_code=? and json_extract(payload_json,'$.weekStart')=? and status='PENDING' and invalidated_at is null and notify_type='DAILY_REPORT'`,
        ...args,
      )) {
        const day = date(log.eventTime),
          cutoff = at(day, updated.dailyCutoffTime)
        if (!updated.dates.includes(day) || log.eventTime !== cutoff || now < cutoff) {
          db.run(
            'delete from processed_events where event_key=?',
            [...args, 'DAILY_REPORT', log.eventTime].join('|'),
          )
          db.update(
            'notification_logs',
            {
              status: 'SKIPPED',
              invalidatedAt: now,
              updatedAt: now,
              errorMsg: '时间规则已更新',
              nextTryAt: null,
            },
            'id=?',
            log.id,
          )
        }
      }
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
