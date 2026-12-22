import type {
  ReportPanoramaDTO,
  ReportKpiDTO,
  WorkbenchPanoramaDTO,
  TermDTO,
} from '../../shared/types.js'
import { loadLedger } from '../services/ledger-data.js'
import type { Register } from '../app.js'
import { canInspect, check, found, id, member, visible, type Ctx, type Row } from '../core.js'
import { ledger } from '../services/ledger.service.js'
import { weeks } from '../services/participation.service.js'
import { saveUpper, savePlan, toggle } from '../services/goals.service.js'
import { date } from '../services/calendar.service.js'
import { mean, onTimeRate } from '../services/progress.service.js'
function scope(c: Ctx, b: Row, m: string, write = false): TermDTO {
  const cfg = found(c.db.one('select * from module_configs where module_code=?', m))
  if (write) {
    check(cfg.isEnabled, 'MODULE_DISABLED')
    check(
      c.actor.isStudent && [b.userId, b.targetUserId].every((x) => x == null || id(x) === c.actor.id),
      'FORBIDDEN',
      403,
    )
  }
  return found(
    c.db.one(
      'select * from terms where is_confirmed=1 and ' + (b.termId ? 'id=?' : 'is_current=1'),
      ...(b.termId ? [id(b.termId)] : []),
    ),
  ) as TermDTO
}
function students(c: Ctx, m: string) {
  return c.db.all(
    'select *,exists(select 1 from module_directors where module_code=? and user_id=users.id) as is_director from users where ' +
      visible +
      ' order by id',
    m,
  )
}
function focus<T extends { weekStart: string }>(list: T[], now: number, selected?: string) {
  return found(
    selected
      ? list.find((x) => x.weekStart === selected)
      : (list.filter((x) => x.weekStart <= date(now)).at(-1) ?? list[0]),
  )
}
function detail(c: Ctx, b: Row, m: string, u: number, panorama = false) {
  const user = member(found(c.db.one('select * from users where ' + visible + ' and id=?', u)))
  const inspect = canInspect(c.actor, m)
  check(c.actor.id === u || inspect, 'FORBIDDEN', 403)
  const t = scope(c, b, m),
    batch = loadLedger(c, t.id, m, u, inspect && panorama),
    data = ledger(c, t.id, m, u, true, batch)
  if (!panorama) {
    const x = focus(data.weeks as (Row & { weekStart: string })[], c.now, b.weekStart)
    return { ...x, termId: t.id, targetUser: x.user ?? user }
  }
  const switcher = inspect
    ? students(c, m)
        .map((s) => {
          const list = s.id === u ? data.weeks : ledger(c, t.id, m, s.id, false, batch, true).weeks
          const x = list.find((x) => x.isCurrent) ?? list.filter((x) => !x.isFuture).at(-1)
          return {
            ...member(s),
            light: x?.light ?? null,
            label: x?.label,
            weekProgress: x?.weekProgress,
          }
        })
        .sort(
          (a, b) =>
            Number(b.id === c.actor.id) - Number(a.id === c.actor.id) ||
            Number(b.light === 'RED') - Number(a.light === 'RED'),
        )
    : undefined
  const joinedAt =
    t.activatedAt == null
      ? null
      : (batch.periods.get(u)?.find((p) => p.startsAt >= t.activatedAt!)?.startsAt ?? null)
  const first = data.weeks.find((x) => x.participating)
  const joinWeekNo = first?.weekNo ?? null
  const exemptDates =
    first?.rule.dates.filter((d) => !first.participation.requiredDates.includes(d)) ?? []
  const unlockKind = first?.submission.unlockKind ?? 'NONE'
  const joinNote = first
    ? '第' +
      joinWeekNo +
      '周起参与（学期分母 ' +
      data.termStat.totalWeeks +
      ' 周）' +
      (unlockKind === 'ONBOARDING' ? ' · 入学宽限' : '')
    : '暂未参与'
  return {
    targetUser: { ...user, joinedAt, joinWeekNo, exemptDates, unlockKind, joinNote },
    term: t,
    ...data,
    termGoals: data.months[0]?.termGoals ?? [],
    termGoalsVersion: data.months[0]?.termGoalsVersion,
    monthGoals: Object.fromEntries(data.months.map((x) => [x.yearMonth, x.monthGoals])),
    switcher,
  } satisfies WorkbenchPanoramaDTO
}
const notice = '按当前可见学员汇总'
const pct = (v: number | null) => (v == null ? '—' : v.toFixed(1) + '%')
function csv(c: Parameters<Parameters<Register>[2]>[0], rows: any[][]) {
  c.reply
    .header('content-disposition', 'attachment; filename="report.csv"')
    .type('text/csv; charset=utf-8')
  return (
    '\uFEFF' +
    rows
      .map((row) =>
        row
          .map(
            (x) =>
              '"' +
              String(x)
                .replace(/^[\s]*[=+@-]/, "'$&")
                .replaceAll('"', '""') +
              '"',
          )
          .join(','),
      )
      .join('\r\n')
  )
}
function report(c: Ctx, b: Row, m: string): ReportPanoramaDTO {
  const term = scope(c, b, m),
    batch = loadLedger(c, term.id, m),
    ws = batch.ws
  const selected = focus(ws, term.switchedAt ?? c.now, b.focusWeek || b.weekStart)
  const all = students(c, m).map((s) => {
    const data = ledger(c, term.id, m, s.id, false, batch)
    const canViewDetail = c.actor.id === s.id || canInspect(c.actor, m)
    const weeks = data.weeks.map((x) => {
      const { unlockReason, requiredDates, ...submission } = x.submission
      return {
        weekStart: x.weekStart,
        weekNo: x.weekNo,
        yearMonth: x.yearMonth,
        participating: x.participating,
        isSealed: x.isSealed,
        isFuture: x.isFuture,
        weekProgress: x.weekProgress,
        progress: x.progress,
        done: x.done,
        total: x.total,
        submitted: x.submitted,
        ...submission,
        ...x.trafficLight,
        reasonCode: x.reasonCode,
        canViewDetail,
        canUnlock: x.permissions.canUnlock,
        daily: x.weekStart === selected.weekStart ? x.daily : undefined,
      }
    })
    return {
      user: { ...member(s), isDirector: s.isDirector },
      canViewDetail,
      termStat: data.termStat,
      termWeekCount: data.termStat.totalWeeks,
      termProgress: data.termStat.progress,
      months: data.months,
      weeks,
      focusWeek: weeks[selected.weekNo - 1],
    }
  })
  const rows = all.filter(
    (x) =>
      (!b.keyword ||
        [x.user.displayName, x.user.title].some((s) =>
          s.toLowerCase().includes(b.keyword.toLowerCase()),
        )) &&
      (!b.light || b.light === 'ALL' || x.focusWeek.light === b.light) &&
      (!b.reason || b.reason === 'ALL' || x.focusWeek.reasonCode === b.reason),
  )
  const weekly = ws.map((w, i) => {
    const list = all.map((x) => x.weeks[i]).filter((x) => x.participating)
    const rate = onTimeRate(
      c.now,
      list.filter((x) => !x.isFuture),
    )
    return {
      weekNo: w.weekNo,
      weekStart: w.weekStart,
      yearMonth: w.yearMonth,
      avgWeekProgress: mean(list.map((x) => x.weekProgress)),
      onTimeRate: rate.rate,
      onTime: rate.onTime,
      due: rate.due,
      isFuture: !w.sealedAt && w.weekStart > date(term.switchedAt ?? c.now),
    }
  })
  const monthly = [...new Set(ws.map((x) => x.yearMonth))].map((yearMonth, i) => ({
    yearMonth,
    progress: mean(all.map((r) => r.months[i].progress)),
    activeAvg: mean(all.map((r) => r.months[i].activeAvg)),
    weeks: weekly.filter((x) => x.yearMonth === yearMonth),
  }))
  const list = all.map((x) => x.focusWeek).filter((x) => x.participating)
  const counts = (keys: string[], k: string) =>
    Object.fromEntries(keys.map((v) => [v, list.filter((x: Row) => x[k] === v).length]))
  const kpi: ReportKpiDTO = {
    ...weekly[selected.weekNo - 1],
    totalActiveStudents: all.length,
    avgTermProgress: mean(all.map((x) => x.termProgress)),
    monthly,
    participatingCount: list.length,
    nonParticipatingCount: all.length - list.length,
    submittedCount: list.filter((x) => x.submitted).length,
    lateMakeup: list.filter((x) => x.submitted && x.isLate).length,
    onboardingGrace: list.filter(
      (x) => !x.submitted && x.status === 'UNLOCKED' && x.unlockKind === 'ONBOARDING',
    ).length,
    lights: counts(['RED', 'ORANGE', 'YELLOW', 'GREEN'], 'light'),
    reasonBreakdown: counts(
      ['PLAN_MISSING', 'MAKEUP_WAIT', 'PAST_OVERDUE', 'TODAY_OVERDUE'],
      'reasonCode',
    ),
  }
  return { notice, term, focusWeek: selected, weekRules: ws, kpi, rows, charts: { monthly, weekly } }
}
export function businessRoutes(r: Register) {
  const a = '/workbench/:moduleCode',
    z = '/reports/:moduleCode'
  r('GET', a, (c, b, p) => detail(c, b, p.moduleCode, c.actor.id))
  r('GET', a + '/panorama', (c, b, p) =>
    detail(c, b, p.moduleCode, id(b.userId || b.targetUserId || c.actor.id), true),
  )
  r('PUT', a + '/upper-goals', (c, b, p) => {
    scope(c, b, p.moduleCode, true)
    return saveUpper(c, p.moduleCode, b)
  })
  for (const submit of [false, true])
    r(submit ? 'POST' : 'PUT', a + '/week/:weekStart' + (submit ? '/submit' : ''), (c, b, p) => {
      const m = p.moduleCode,
        t = scope(c, b, m, true)
      const w = found(weeks(c, t.id, m).find((x) => x.weekStart === p.weekStart))
      savePlan(c, w, b, submit)
      return detail(c, { termId: t.id, weekStart: w.weekStart }, m, c.actor.id)
    })
  r('PATCH', a + '/daily-tasks/:taskId/toggle', (c, b, p) => {
    const m = p.moduleCode
    const task = found(
      c.db.one(
        'select d.*,s.term_id,s.user_id,s.week_start_date from daily_tasks d join week_submissions s on d.submission_id=s.id where d.id=? and s.module_code=?',
        id(p.taskId),
        m,
      ),
    )
    check(task.userId === c.actor.id, 'FORBIDDEN', 403)
    scope(c, { ...b, termId: task.termId }, m, true)
    const w = found(weeks(c, task.termId, m).find((x) => x.weekStart === task.weekStartDate))
    const state = toggle(c, w, task, b)
    const x = ledger(c, w.termId, m, c.actor.id, false).weeks[w.weekNo - 1]
    return { ...state, progress: x.progress, trafficLight: x.trafficLight }
  })
  r('GET', z + '/students/:userId/detail', (c, b, p) => detail(c, b, p.moduleCode, id(p.userId)))
  r('GET', z + '/panorama', (c, b, p) => report(c, b, p.moduleCode))
  r('GET', z + '/summary', (c, b, p) => {
    const x = report(c, b, p.moduleCode)
    return {
      notice,
      focusWeek: x.focusWeek,
      kpi: x.kpi,
      rows: x.rows.map((r) => ({ user: r.user, ...r.focusWeek })),
    }
  })
  r('GET', z + '/export.csv', (c, b, p) => {
    const x = report(c, b, p.moduleCode)
    return csv(c, [
      [
        '姓名',
        '岗位',
        '状态',
        '学期累计',
        '个人参与周数',
        ...x.kpi.monthly.map((v) => v.yearMonth),
        ...x.weekRules.map((w) => 'W' + w.weekNo + ' ' + w.weekStart),
        notice,
      ],
      ...x.rows.map((v) => [
        v.user.displayName,
        v.user.title,
        v.focusWeek.label,
        pct(v.termProgress),
        v.termWeekCount,
        ...v.months.map((y) => pct(y.progress)),
        ...v.weeks.map((y) =>
          !y.participating ? '未参与' : y.isFuture ? '待开启(0%)' : pct(y.weekProgress),
        ),
        '',
      ]),
    ])
  })
  r('GET', z + '/snapshots', (c, b, p) => {
    const t = scope(c, b, p.moduleCode),
      w = found(
        weeks(c, t.id, p.moduleCode)
          .filter((x) => x.sealedAt && (!b.weekStart || x.weekStart === b.weekStart))
          .at(-1),
      )
    const rows = c.db.all(
      "select s.user_id,s.user_display_name,json_extract(s.detail_json,'$.user.title') title,s.week_start_date,s.submission_final_status,s.week_total_tasks,s.week_done_tasks,s.week_progress,s.month_progress,s.term_progress,s.month_week_count,s.term_week_count,s.snapshot_at from weekly_snapshots s join users u on u.id=s.user_id where u.status='ACTIVE' and u.is_student=1 and term_id=? and module_code=? and week_start_date=?",
      t.id,
      p.moduleCode,
      w.weekStart,
    )
    if (b.format === 'csv')
      return csv(c, [
        ['姓名', '岗位', '状态', '学期累计', '个人参与周数', '月进度', '周进度', notice],
        ...rows.map((x) => [
          x.userDisplayName,
          x.title,
          x.submissionFinalStatus,
          pct(x.termProgress),
          x.termWeekCount,
          pct(x.monthProgress),
          pct(x.weekProgress),
          '',
        ]),
      ])
    return { notice, rows, count: rows.length, avgWeekProgress: mean(rows.map((x) => x.weekProgress)) }
  })
}
