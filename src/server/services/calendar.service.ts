import { check, type Row } from '../core.js'
export const zone = 'Asia/Shanghai',
  day = 86400000
const dateFormat = new Intl.DateTimeFormat('sv-SE', {
  timeZone: zone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
export const date = (n: number) => dateFormat.format(n)
export const at = (d: string, t = '00:00') => Date.parse(d + 'T' + t + ':00+08:00')
export const add = (d: string, n: number) => date(at(d) + n * day)
export const weekday = (d: string) => new Date(d + 'T00:00:00Z').getUTCDay() || 7
export const monday = (d: string) => add(d, 1 - weekday(d))
export function weekIdentity(start: string, index: number) {
  const monthWeekNo = Math.floor((Number(start.slice(8, 10)) - 1) / 7) + 1
  return {
    monthWeekNo,
    monthWeekIndex: index,
    weekLabel: start.slice(0, 4) + '年' + Number(start.slice(5, 7)) + '月第' + monthWeekNo + '周',
  }
}
export function calendar(start: string, end: string, now: number) {
  for (const d of [start, end])
    check(
      typeof d === 'string' &&
        /^\d{4}-\d\d-\d\d$/.test(d) &&
        Number.isFinite(at(d)) &&
        date(at(d)) === d,
    )
  check(start <= end && end.slice(0, 4) !== '9999')
  const startDate = monday(start),
    endDate = add(end, 7 - weekday(end)),
    today = date(now)
  const weeks = []
  for (let d = startDate; d <= endDate; d = add(d, 7)) {
    weeks.push({
      ...weekIdentity(d, Math.min(Math.floor((+d.slice(8) - 1) / 7) + 1, weeks.length + 1)),
      weekStart: d,
      weekEnd: add(d, 6),
      weekNo: weeks.length + 1,
      yearMonth: d.slice(0, 7),
      isCurrent: monday(today) === d,
      isFuture: d > today,
      openAt: at(add(d, -2)),
    })
  }
  return {
    startDate,
    endDate,
    weeks,
    weekCount: weeks.length,
    months: [...new Set(weeks.map((w) => w.yearMonth))],
    currentWeek: weeks.find((w) => w.isCurrent) || null,
  }
}
export function schedule(c: Row, ws: string) {
  const days = c.activeWeekdays
  check(
    Array.isArray(days) &&
      days.length > 0 &&
      days.every((x) => Number.isInteger(x) && x >= 1 && x <= 7) &&
      new Set(days).size === days.length,
  )
  const time = (n: number, t: string, lock = false) => {
    check(
      Number.isInteger(n) &&
        n >= 1 &&
        n <= 7 &&
        (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t) || (lock && t === '24:00')),
    )
    return at(add(ws, n - 1), t)
  }
  const remindAt = time(c.planRemindDay, c.planRemindTime),
    deadlineAt = time(c.planDeadlineDay, c.planDeadlineTime),
    weekGoalLockAt = time(
      c.weekGoalLockDay ?? c.planDeadlineDay,
      c.weekGoalLockTime ?? c.planDeadlineTime,
    ),
    weekLockAt = time(c.weekLockDay, c.weekLockTime, true)
  check(
    remindAt < deadlineAt &&
      weekGoalLockAt <= deadlineAt &&
      deadlineAt < weekLockAt &&
      Number.isSafeInteger(c.dailyWarnLeadMinutes) &&
      c.dailyWarnLeadMinutes >= 0,
  )
  const dates = [...days].sort().map((n) => {
    check(time(n, c.dailyCutoffTime) <= weekLockAt)
    return add(ws, n - 1)
  })
  return {
    weekStartDate: ws,
    weekGoalLockAt,
    normalDeadlineAt: deadlineAt,
    remindAt,
    deadlineAt,
    weekLockAt,
    revision: c.revision,
    ruleJson: JSON.stringify({
      dates,
      dailyCutoffTime: c.dailyCutoffTime,
      dailyWarnLeadMinutes: c.dailyWarnLeadMinutes,
      requireDailyEachDay: c.requireDailyEachDay,
    }),
  }
}
