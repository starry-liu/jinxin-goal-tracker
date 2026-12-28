import { growth } from '../services/growth.service.js'
import { communityRoutes, supportQueue } from '../services/community.service.js'
import { progressView } from '../services/commitments.service.js'
import { outcomeIndex, outcomeHistory, outcomes } from '../services/outcomes.service.js'
import { goalFields } from '../services/goal-fields.js'
import { reviews, review, amend, followupRole } from '../services/review.service.js'
import { todayActions, queue } from '../services/supervision.service.js'
import { copyWeek } from '../services/copy.service.js'
import { history, revise } from '../services/revisions.service.js'
import type {
  ReportPanoramaDTO,
  ReportKpiDTO,
  WorkbenchPanoramaDTO,
  TermDTO,
} from '../../shared/types.js'
import { population, readStudent, reportScope } from '../services/report-roster.js'
import { loadLedger } from '../services/ledger-data.js'
import type { Register } from '../app.js'
import { rosterView, reorder } from '../services/roster.service.js'
import {
  canInspectModule as canInspect,
  directors,
  isModuleDirector,
  check,
  found,
  id,
  member,
  visible,
  classId,
  type Ctx,
  type Row,
} from '../core.js'
import { ledger } from '../services/ledger.service.js'
import { weeks } from '../services/participation.service.js'
import { manage } from '../services/layers.service.js'
import { unlock } from '../services/lock.service.js'
import { target, saveUpper, savePlan, toggle } from '../services/goals.service.js'
import { add, date } from '../services/calendar.service.js'
import { mean, onTimeRate } from '../services/progress.service.js'
function scope(c: Ctx, b: Row, m: string, write = false): TermDTO {
  const cfg = found(
    c.db.one('select * from term_module_configs where term_id=? and module_code=?', classId(c), m),
  )
  check(cfg.isEnabled, 'MODULE_DISABLED')
  if (write) target(c, m, b)
  return found(
    c.db.one(
      'select * from terms where is_confirmed=1 and ' + (b.termId ? 'id=?' : 'is_current=1'),
      ...(b.termId ? [id(b.termId)] : []),
    ),
  ) as TermDTO
}
function focus<T extends { weekStart: string }>(list: T[], now: number, selected?: string) {
  return found(
    selected
      ? list.find((x) => x.weekStart === selected)
      : (list.filter((x) => x.weekStart <= date(now)).at(-1) ?? list[0]),
  )
}
function detail(c: Ctx, b: Row, m: string, u: number, panorama = false) {
  const user = member(readStudent(c, classId(c), m, u))
  const inspect = canInspect(c.actor, m)
  check(c.actor.id === u || inspect, 'FORBIDDEN', 403)
  const t = scope(c, b, m),
    batch = loadLedger(c, t.id, m, u, inspect && panorama),
    data = ledger(c, t.id, m, u, true, batch)
  // Attach observations only to authorized responses, never to score calculations or snapshot JSON.
  const { decorate } = outcomeIndex(c, t.id, u, m)(m, batch.ws, batch)
  decorate(batch.termGoals, 'L1', '')
  for (const month of data.months) decorate(month.monthGoals, 'L2', month.yearMonth)
  for (const w of data.weeks) {
    if (w.isSealed) {
      decorate(w.termGoals, 'L1', '')
      decorate(w.monthGoals, 'L2', w.yearMonth)
    }
    decorate(w.weekGoals, 'L3', w.weekStart)
  }
  if (!panorama) {
    const x = focus(data.weeks as (Row & { weekStart: string })[], c.now, b.weekStart)
    return { ...x, termId: t.id, targetUser: x.user ?? user }
  }
  const rank = (light: string | null) =>
    light === 'RED' ? 0 : light === 'YELLOW' || light === 'ORANGE' ? 1 : light === 'GREEN' ? 2 : 3
  const switcher = inspect
    ? population(c, t.id, m, 'active')
        .map((s) => {
          const student = s.id === u ? data : ledger(c, t.id, m, s.id, false, batch)
          const x = student.weeks.length
            ? focus(student.weeks, t.switchedAt ?? c.now, b.focusWeek || b.weekStart)
            : undefined
          return {
            ...member(s),
            light: x?.light ?? null,
            label: x?.label,
            weekProgress: x?.weekProgress ?? null,
            monthProgress:
              student.months.find((month) => month.yearMonth === x?.yearMonth)?.progress ?? null,
            hasReflection: x?.hasReflection ?? false,
            followupCount: x?.followupCount ?? 0,
            latestFollowupStatus: x?.latestFollowupStatus ?? null,
          }
        })
        .sort((x, y) =>
          b.order === 'WARNING'
            ? Number(y.id === c.actor.id) - Number(x.id === c.actor.id) || rank(x.light) - rank(y.light)
            : 0,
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
    ? first.weekLabel +
      '起参与（学期分母 ' +
      data.termStat.totalWeeks +
      ' 周）' +
      (unlockKind === 'ONBOARDING' ? ' · 入学宽限' : '')
    : '暂未参与'
  const owners = directors(c, m)
  return {
    directors: owners,
    missingDirector: !owners.length,
    targetUser: { ...user, joinedAt, joinWeekNo, exemptDates, unlockKind, joinNote },
    term: t,
    ...data,
    termGoals: batch.termGoals,
    termGoalsVersion: batch.termGoalsVersion,
    monthGoals: Object.fromEntries(data.months.map((x) => [x.yearMonth, x.monthGoals])),
    switcher,
  } satisfies WorkbenchPanoramaDTO
}

const pct = (v: number | null) => (v == null ? '—' : v.toFixed(1) + '%')
function csv(c: Parameters<Parameters<Register>[2]>[0], rows: any[][], filename = 'report.csv') {
  c.reply
    .header(
      'content-disposition',
      'attachment; filename="report.csv"; filename*=UTF-8\'\'' + encodeURIComponent(filename),
    )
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
  const meta = reportScope(c, b)
  const all = population(c, term.id, m, meta.scope).map((s) => {
    const data = ledger(c, term.id, m, s.id, false, batch)
    const canViewDetail = c.actor.id === s.id || canInspect(c.actor, m)
    const weeks = data.weeks.map((x) => {
      const { unlockReason, requiredDates, ...submission } = x.submission
      return {
        weekStart: x.weekStart,
        weekNo: x.weekNo,
        monthWeekNo: x.monthWeekNo,
        monthWeekIndex: x.monthWeekIndex,
        weekLabel: x.weekLabel,
        snapshotId: x.snapshotId,
        revisionNo: x.revisionNo,
        yearMonth: x.yearMonth,
        participating: x.participating,
        isSealed: x.isSealed,
        isFuture: x.isFuture,
        weekProgress: x.weekProgress,
        progress: x.progress,
        monthWeekCount: x.participation.monthWeekCount,
        termWeekCount: x.participation.termWeekCount,
        dueDone: x.dueDone,
        dueTotal: x.dueTotal,
        dueProgress: x.dueProgress,
        hasReflection: x.hasReflection,
        followupCount: x.followupCount,
        latestFollowupStatus: x.latestFollowupStatus,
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
      user: {
        ...member(s),
        isDirector: s.isDirector,
        memberStatus: s.memberStatus,
        accountStatus: s.status,
        isStudent: !!s.isStudent,
      },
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
      monthWeekNo: w.monthWeekNo,
      monthWeekIndex: w.monthWeekIndex,
      weekLabel: w.weekLabel,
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
  const groups: ReportPanoramaDTO['execution']['groups'] = {
    submitted: [],
    overdue: [],
    onboarding: [],
    makeup: [],
    pending: [],
    excluded: [],
  }
  for (const { user, focusWeek: x } of all)
    groups[
      !x.participating
        ? 'excluded'
        : x.submitted
          ? 'submitted'
          : x.status === 'UNLOCKED'
            ? x.unlockKind === 'ONBOARDING'
              ? 'onboarding'
              : 'makeup'
            : x.status === 'LATE_LOCKED' || x.isSealed
              ? 'overdue'
              : 'pending'
    ].push(user.id)
  const owners = directors(c, m)
  const execution = {
    weekEnd: add(selected.weekStart, 6),
    weekLabel: selected.weekLabel,
    weekNo: selected.weekNo,
    monthWeekIndex: selected.monthWeekIndex,
    monthWeekNo: selected.monthWeekNo,
    groups,
    counts: Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.length])),
    directors: owners,
    missingDirector: !owners.length,
    weekStart: selected.weekStart,
    normalDeadlineAt: selected.normalDeadlineAt,
    extendedDeadlineAt: selected.extended ? selected.deadlineAt : null,
    weekLockAt: selected.weekLockAt,
  }
  return {
    execution,
    followupsQueue:
      canInspect(c.actor, m) &&
      term.isCurrent &&
      !selected.sealedAt &&
      selected.weekStart <= date(c.now) &&
      date(c.now) <= add(selected.weekStart, 6)
        ? queue(
            all.filter(
              (x) =>
                x.user.memberStatus === 'ACTIVE' &&
                x.user.accountStatus === 'ACTIVE' &&
                x.user.isStudent,
            ),
            selected,
            c.now,
          )
        : undefined,
    ...meta,
    term,
    focusWeek: selected,
    weekRules: ws,
    kpi,
    rows,
    charts: { monthly, weekly },
  }
}
export function businessRoutes(r: Register) {
  r('GET', '/roster', (c) => rosterView(c))
  r('PUT', '/roster/order', reorder)
  const l = '/locks/:moduleCode'
  r('GET', l, (c, b, p) => {
    const m = p.moduleCode,
      t = scope(c, b, m)
    const u = id(b.targetUserId ?? c.actor.id)
    check(u === c.actor.id || canInspect(c.actor, m), 'FORBIDDEN', 403)
    found(c.db.one('select id from users where ' + visible(c) + ' and id=?', u))
    // Only expose authorizations in the selected scope, never raw administrative log JSON.
    return c.db
      .all(
        `select created_at,operator_id,action,detail_json from audit_logs where action in ('SUBMISSION_UNLOCK','LAYER_LOCK')
 and coalesce(json_extract(detail_json,'$.next.termId'),json_extract(detail_json,'$.termId'))=?
 and coalesce(json_extract(detail_json,'$.next.moduleCode'),json_extract(detail_json,'$.moduleCode'))=? order by id desc`,
        t.id,
        m,
      )
      .flatMap((row) => {
        const data = JSON.parse(row.detailJson),
          x = data.next ?? data
        if (x.userId != null && x.userId !== u) return []
        return [
          {
            createdAt: row.createdAt,
            operatorId: row.operatorId,
            action: data.action ?? x.kind,
            level: x.level,
            periodKey: x.periodKey ?? x.weekStart,
            scope: x.userId ? 'USER' : 'ALL',
            userId: x.userId ?? null,
            expiresAt: x.expiresAt ?? x.until ?? null,
            reason: x.reason,
          },
        ]
      })
  })
  for (const preview of [true, false]) {
    const suffix = preview ? '/preview' : ''
    r('POST', l + suffix, (c, b, p) => manage(c, p.moduleCode, b, preview || !!b.previewOnly))
    r('POST', l + '/unlock' + suffix, (c, b, p) =>
      unlock(c, { ...b, moduleCode: p.moduleCode, previewOnly: preview || !!b.previewOnly }),
    )
  }
  const a = '/workbench/:moduleCode',
    z = '/reports/:moduleCode'
  communityRoutes(r)
  for (const view of ['timeline', 'summary'] as const)
    r('GET', '/terms/:termId/growth-' + view, (c, b, p) => growth(c, id(p.termId), b, view))
  r('GET', a + '/reviews', (c, b, p) => reviews(c, b, scope(c, b, p.moduleCode), p.moduleCode))
  r('GET', z + '/outcomes', (c, b, p) => {
    const m = p.moduleCode,
      t = scope(c, b, m)
    const u = b.userId === undefined ? undefined : id(b.userId)
    if (u !== undefined) {
      check((c.actor.id === u && c.actor.isStudent) || canInspect(c.actor, m), 'FORBIDDEN', 403)
      readStudent(c, t.id, m, u)
    }
    return progressView(c, t, m, u, false, b)
  })
  r('GET', z + '/outcomes/export', (c, b, p) => {
    const m = p.moduleCode
    check(canInspect(c.actor, m), 'FORBIDDEN', 403)
    const t = scope(c, b, m)
    return csv(
      c,
      progressView(c, t, m, undefined, true, b) as any[][],
      '成果进展-' +
        (b.scope === 'active' ? '当前在班' : '含历史封存') +
        '-' +
        t.id +
        '-' +
        m +
        '.csv',
    )
  })
  r('GET', z + '/support-queue', (c, b, p) => {
    check(canInspect(c.actor, p.moduleCode), 'FORBIDDEN', 403)
    return supportQueue(c, report(c, { ...b, scope: 'active' }, p.moduleCode))
  })
  r('GET', '/today', (c) => todayActions(c))
  r('GET', a + '/outcomes/history', (c, b, p) =>
    outcomeHistory(c, p.moduleCode, scope(c, b, p.moduleCode).id, b),
  )
  for (const [method, path, mode] of [
    ['GET', '/outcomes', 'read'],
    ['PUT', '/outcomes', 'write'],
    ['PATCH', '/sharing', 'share'],
    ['PUT', '/sharing', 'share'],
  ] as const)
    r(method, a + path, (c, b, p) => outcomes(c, p.moduleCode, scope(c, b, p.moduleCode).id, b, mode))
  const weekPath = a + '/week/:weekStart'
  r('GET', weekPath + '/review', (c, b, p) =>
    review(c, b, scope(c, b, p.moduleCode), p.moduleCode, p.weekStart, 'read'),
  )
  r('PUT', weekPath + '/reflection', (c, b, p) =>
    review(c, b, scope(c, b, p.moduleCode), p.moduleCode, p.weekStart, 'reflect'),
  )
  function followupScope(c: Ctx, b: Row, m: string) {
    check(followupRole(c, m), 'FORBIDDEN', 403)
    return scope(c, b, m)
  }
  r('POST', weekPath + '/followups', (c, b, p) =>
    review(c, b, followupScope(c, b, p.moduleCode), p.moduleCode, p.weekStart, 'comment'),
  )
  r('PATCH', a + '/followups/:id', (c, b, p) => {
    followupScope(c, b, p.moduleCode)
    return amend(c, p.moduleCode, id(p.id), b)
  })
  for (const apply of [false, true])
    r(apply ? 'POST' : 'GET', weekPath + (apply ? '/copy-apply' : '/copy-preview'), (c, b, p) => {
      const t = scope(c, b, p.moduleCode, true)
      const preview = copyWeek(c, t, p.moduleCode, p.weekStart, b, apply)
      return apply
        ? detail(c, { termId: t.id, weekStart: p.weekStart }, p.moduleCode, c.actor.id)
        : preview
    })
  const revisions = z + '/snapshots/:snapshotId/revisions'
  r('GET', revisions, (c, b, p) => history(c, p.moduleCode, id(p.snapshotId)))
  for (const preview of [true, false])
    r('POST', revisions + (preview ? '/preview' : ''), (c, b, p) =>
      revise(c, p.moduleCode, id(p.snapshotId), b, preview),
    )
  r('GET', a, (c, b, p) => {
    check(
      [b.userId, b.targetUserId].every((x) => x === undefined || id(x) === c.actor.id),
      'FORBIDDEN',
      403,
    )
    return detail(c, b, p.moduleCode, c.actor.id)
  })
  r('GET', a + '/panorama', (c, b, p) => {
    // Only an unbound initial visit may select the first student. Never replace an explicit target.
    const selected = b.userId ?? b.targetUserId
    if (b.userId != null && b.targetUserId != null)
      check(id(b.userId) === id(b.targetUserId), 'FORBIDDEN', 403)
    if (selected === undefined && !c.actor.isStudent) {
      check(canInspect(c.actor, p.moduleCode), 'FORBIDDEN', 403)
      const first = found(
        population(c, classId(c), p.moduleCode, 'active')[0] ??
          population(c, classId(c), p.moduleCode, 'history')[0],
      )
      return detail(c, b, p.moduleCode, first.id, true)
    }
    return detail(c, b, p.moduleCode, id(selected ?? c.actor.id), true)
  })
  for (const [url, field] of [
    ['/term-goals', 'termGoals'],
    ['/months/:yearMonth/goals', 'monthGoals'],
    ['/week/:weekStart/goals', 'weekGoals'],
    ['/week/:weekStart/tasks', 'dailyTasks'],
  ] as const) {
    r('PUT', a + url, (c, b, p) => {
      const upper = field === 'termGoals' || field === 'monthGoals'
      const allowed = [
        'termId',
        'targetUserId',
        'reason',
        field,
        ...(field === 'dailyTasks' ? [] : ['confirmedGoalIds', 'outcomeConfirmationVersion']),
        ...(upper ? [field + 'Version'] : ['revision', 'confirmedTaskIds', 'confirmationVersion']),
      ]
      check(Object.keys(b).every((k) => allowed.includes(k)) && Array.isArray(b[field]))
      const itemKeys = [
        'content',
        'id',
        'clientId',
        ...(field === 'weekGoals' ? ['noActionNeeded'] : []),
        ...(field === 'dailyTasks' ? ['taskDate', 'weekGoalId'] : [...goalFields, 'shareRevision']),
      ]
      check(
        b[field].every(
          (x: unknown) =>
            x &&
            typeof x === 'object' &&
            !Array.isArray(x) &&
            Object.keys(x).every((k) => itemKeys.includes(k)),
        ),
      )
      const m = p.moduleCode,
        t = scope(c, b, m, true)
      if (upper)
        return saveUpper(
          c,
          m,
          { ...b, termId: t.id, yearMonth: p.yearMonth },
          field === 'termGoals' ? 'term' : 'month',
        )
      const w = found(weeks(c, t.id, m).find((x) => x.weekStart === p.weekStart))
      savePlan(c, w, b, false, field === 'weekGoals' ? 'L3' : 'L4')
      const saved: Row = detail(c, { termId: t.id, weekStart: w.weekStart }, m, target(c, m, b))
      // 拆分保存回执保持跨操作者可比。调用者权限从 locks 及工作台 GET 读取。
      for (const goal of saved.weekGoals) delete goal.canArrangeAction
      return saved
    })
  }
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
      return detail(c, { termId: t.id, weekStart: w.weekStart }, m, target(c, m, b))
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
    check(
      (b.targetUserId === undefined || id(b.targetUserId) === c.actor.id) && task.userId === c.actor.id,
      'FORBIDDEN',
      403,
    )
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
      notice: x.notice,
      scope: x.scope,
      asOfDate: x.asOfDate,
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
        ...x.weekRules.map((w) => w.weekLabel + ' ' + w.weekStart),
        '已修订周',
        '成员状态',
        '账号状态',
        '截至日期',
        'scope',
        x.notice,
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
        v.weeks
          .filter((y) => y.revisionNo)
          .map((y) => y.weekStart + ' v' + y.revisionNo)
          .join('、'),
        v.user.memberStatus,
        v.user.accountStatus,
        x.asOfDate,
        x.scope,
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
    const meta = reportScope(c, b)
    const rows = c.db.all(
      `select s.id snapshot_id,s.revision_no,s.user_id,coalesce(s.user_display_name,u.display_name) user_display_name,
      coalesce(json_extract(s.detail_json,'$.user.title'),u.title) title,tm.member_status,u.status account_status,
      s.week_start_date,s.submission_final_status,s.week_total_tasks,s.week_done_tasks,s.week_progress,s.month_progress,s.term_progress,s.month_week_count,s.term_week_count,s.snapshot_at
      from effective_snapshots s left join term_members tm on tm.user_id=s.user_id and tm.term_id=s.term_id
      left join users u on u.id=s.user_id where s.term_id=? and s.module_code=? and s.week_start_date=?
      and (?='history' or (tm.member_status='ACTIVE' and tm.is_student=1 and u.status='ACTIVE')) order by tm.sort_order,s.user_id`,
      t.id,
      p.moduleCode,
      w.weekStart,
      meta.scope,
    )
    if (b.format === 'csv')
      return csv(
        c,
        [
          [
            '姓名',
            '岗位',
            '状态',
            '学期累计',
            '个人参与周数',
            '月进度',
            '周进度',
            '修订版本',
            '成员状态',
            '账号状态',
            '截至日期',
            'scope',
            meta.notice,
          ],
          ...rows.map((x) => [
            x.userDisplayName,
            x.title,
            x.submissionFinalStatus,
            pct(x.termProgress),
            x.termWeekCount,
            pct(x.monthProgress),
            pct(x.weekProgress),
            x.revisionNo,
            x.memberStatus,
            x.accountStatus,
            meta.asOfDate,
            meta.scope,
            '',
          ]),
        ],
        w.weekLabel + '-' + w.weekStart + '.csv',
      )
    return {
      ...meta,
      week: w,
      rows,
      count: rows.length,
      avgWeekProgress: mean(rows.map((x) => x.weekProgress)),
    }
  })
}
