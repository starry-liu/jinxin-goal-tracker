import type { Submission, Task } from '../../shared/types.js'
import type { Row } from '../core.js'
export const mean = (values: (number | null)[]) => {
  const a = values.filter((x): x is number => x != null)
  return a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null
}
export function periodProgress(weeks: { participating: boolean; weekProgress: number | null }[]) {
  return mean(weeks.filter((w) => w.participating).map((w) => w.weekProgress))
}
export function onTimeRate(now: number, students: Row[]) {
  const due = students.filter((s) => s.participating && now >= s.deadlineAt)
  const count = due.filter((s) => s.submittedAt != null && !s.isLate).length
  return {
    onTime: count,
    due: due.length,
    rate: due.length ? Math.round((count / due.length) * 1000) / 10 : null,
  }
}
export function submissionResult(sub: Submission) {
  if (sub?.submittedAt == null) return 'MISSING'
  return sub.isLate ? 'LATE_MAKEUP' : 'ON_TIME'
}

export function computeTrafficLight(now: number, cfg: Row, sub: Submission, tasks: Task[]) {
  const result = (light: string | null, ...reasons: string[]) => ({ light, label: reasons[0], reasons })
  if (!cfg.participating) return result(null, '未参与')
  if (now >= cfg.weekLockAt) {
    const s = cfg.snapshot
    if (!s) return result(null, '待封存')
    if (s.submissionFinalStatus === 'MISSING') return result('RED', '未交')
    return s.weekTotalTasks > 0 && s.weekDoneTasks === s.weekTotalTasks
      ? result('GREEN', '已全部完成')
      : result('ORANGE', '已交未全部完成')
  }
  if (submissionResult(sub) === 'MISSING') {
    const open = sub?.status === 'UNLOCKED' && now < sub.unlockExpiresAt!
    if (open && sub.unlockKind === 'ONBOARDING' && !sub.isLate) return result('YELLOW', '入学宽限待填')
    if (now >= cfg.deadlineAt) return result('RED', open ? '超时待补交' : '计划未交已锁')
    return now >= cfg.remindAt ? result('YELLOW', '周计划待提交') : result('GREEN', '尚未到催填时间')
  }
  const todo = tasks.filter((t) => !t.isCompleted)
  const past = todo.filter((t) => t.taskDate < cfg.today).length
  const today = todo.filter((t) => t.taskDate === cfg.today).length
  const red = []
  if (past) red.push('往日逾期 ' + past + ' 项')
  if (today && now >= cfg.dailyCutoffAt) red.push('今日超时 ' + today + ' 项')
  if (red.length) return result('RED', ...red)
  if (today && now >= cfg.dailyWarnAt) return result('YELLOW', '今日剩 ' + today + ' 项临近截止')
  return result('GREEN', sub.isLate ? '正常推进（曾补交）' : '正常推进')
}
