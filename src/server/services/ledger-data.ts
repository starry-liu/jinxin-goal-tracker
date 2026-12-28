import { canonicalSnapshots, goalVersion } from './goal-fields.js'
import type { Ctx } from '../core.js'
import { found } from '../core.js'
import { weeks } from './participation.service.js'
import type { ReviewSummaryDTO, GoalDTO, Task, TermDTO } from '../../shared/types.js'
function group<T>(items: T[], key: (item: T) => number) {
  const result = new Map<number, T[]>()
  for (const item of items) {
    const k = key(item)
    if (!result.has(k)) result.set(k, [])
    result.get(k)!.push(item)
  }
  return result
}
// A request-local read model. Only the authorized target needs goal and action text.
export function loadLedger(c: Ctx, t: number, m: string, target?: number, allUsers = true) {
  const { db } = c,
    term = found(db.one('select * from terms where id=?', t)) as TermDTO & { updatedAt: number }
  const ws = weeks(c, t, m)
  const filter = ' where term_id=? and module_code=?' + (allUsers ? '' : ' and user_id=?')
  const params = allUsers ? [t, m] : [t, m, target]
  // Batch only presence and status. Reflection and coaching text stays in the private timeline.
  const reviews = new Map<string, ReviewSummaryDTO>()
  for (const row of db.all(
    'select user_id,week_start_date,null followup_status,0 id from weekly_reflections' +
      filter +
      ' union all select user_id,week_start_date,followup_status,id from weekly_followups' +
      filter +
      ' order by id',
    ...params,
    ...params,
  )) {
    const k = row.userId + '|' + row.weekStartDate
    const summary = reviews.get(k) ?? {
      hasReflection: false,
      followupCount: 0,
      latestFollowupStatus: null,
    }
    if (row.id === 0) summary.hasReflection = true
    else {
      summary.followupCount++
      summary.latestFollowupStatus = row.followupStatus
    }
    reviews.set(k, summary)
  }
  const snapshots = group(
    db.all(
      `select id,revision_no,user_id,week_start_date,week_total_tasks,week_done_tasks,week_progress,month_progress,term_progress,term_week_count,month_week_count,submission_final_status,
 case when user_id=? then detail_json else json_object(
 'submission',json_extract(detail_json,'$.submission'),
 'weekKeys',json_extract(detail_json,'$.weekKeys'),
 'dailyTasks',(select json_group_array(json_object('taskDate',json_extract(value,'$.taskDate'),'isCompleted',json_extract(value,'$.isCompleted'))) from json_each(detail_json,'$.dailyTasks'))
 ) end detail_json from effective_snapshots` +
        filter +
        ' order by week_start_date',
      target ?? null,
      ...params,
    ),
    (x) => x.userId,
  )
  if (target)
    canonicalSnapshots(c, { termId: t, moduleCode: m, userId: target }, snapshots.get(target) ?? [])
  const periods = group(
    db.all('select * from participation_periods' + filter + ' order by starts_at', ...params),
    (x) => x.userId,
  )
  const submissions = group(
    db.all('select * from week_submissions' + filter, ...params),
    (x) => x.userId,
  )
  const tasks = group(
    db.all<Task & { submissionId: number }>(
      `select d.submission_id,d.id,case when s.user_id=? then d.content else '' end content,d.sort_order,d.task_date,d.weekday,d.week_goal_id,d.is_completed,d.completed_at
 from daily_tasks d join week_submissions s on d.submission_id=s.id ` +
        filter +
        ' and not exists(select 1 from weekly_snapshots z where z.term_id=s.term_id and z.module_code=s.module_code and z.week_start_date=s.week_start_date and z.user_id=s.user_id) and (s.submitted_at is not null or s.user_id=?) order by d.sort_order,d.id',
      target ?? null,
      ...params,
      target ?? null,
    ),
    (x) => x.submissionId,
  )
  const goals = group(
    target
      ? db.all<GoalDTO & { submissionId: number }>(
          'select g.submission_id,g.id,g.content,g.updated_at,g.no_action_needed,g.sort_order,g.success_criteria,g.target_value,g.target_unit,g.shared_with_partner,g.share_revision from week_goals g join week_submissions s on g.submission_id=s.id where s.term_id=? and s.module_code=? and s.user_id=? order by g.sort_order,g.id',
          t,
          m,
          target,
        )
      : [],
    (x) => x.submissionId,
  )
  const upperScope = ' where term_id=? and module_code=? and user_id=? order by sort_order,id'
  const termGoals = target
    ? db.all<GoalDTO>(
        'select id,content,sort_order,updated_at,success_criteria,target_value,target_unit,shared_with_partner,share_revision from term_goals' +
          upperScope,
        t,
        m,
        target,
      )
    : []
  const monthly = target
    ? db.all<GoalDTO & { yearMonth: string }>(
        'select id,content,sort_order,updated_at,success_criteria,target_value,target_unit,shared_with_partner,share_revision,year_month from month_goals' +
          upperScope,
        t,
        m,
        target,
      )
    : []
  const termGoalsVersion = goalVersion(termGoals)
  const upper = new Map(
    [...new Set(ws.map((w) => w.yearMonth))].map((ym) => {
      const monthGoals = monthly.filter((x) => x.yearMonth === ym).map(({ yearMonth, ...g }) => g)
      return [
        ym,
        { termGoals, termGoalsVersion, monthGoals, monthGoalsVersion: goalVersion(monthGoals) },
      ]
    }),
  )
  const enabled = !!db.one(
    'select is_enabled from term_module_configs where term_id=? and module_code=?',
    t,
    m,
  )?.isEnabled
  // Graduation is a class role, not proof of participation in this particular module.
  const activeAtArchive = new Set<number>()
  if (term.isArchived) {
    for (const event of db.all(
      `select user_id,detail_json from term_member_events
       where term_id=? and (action='MIGRATE' or action='GRADUATED') order by id`,
      t,
    )) {
      const detail = JSON.parse(event.detailJson)
      // Older archives have only the closing timestamp. Manual graduation never qualifies.
      const atClose = detail.reason === 'ARCHIVE' || detail.memberStatus === 'GRADUATED'
      const participated =
        detail.activeModules?.includes(m) ??
        periods.get(event.userId)?.at(-1)?.endsAt === term.updatedAt
      if (atClose && participated) activeAtArchive.add(event.userId)
      else activeAtArchive.delete(event.userId)
    }
  }
  return {
    activeAtArchive,
    term,
    ws,
    snapshots,
    reviews,
    periods,
    submissions,
    tasks,
    goals,
    upper,
    termGoals,
    termGoalsVersion,
    enabled,
  }
}
