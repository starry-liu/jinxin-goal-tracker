import type { WorkbenchWeekDTO as Week } from '../shared/types'
export function submitMessage(w: Pick<Week, 'participating' | 'submission' | 'isFuture'>) {
  if (!w.participating || w.submission.isExempt || w.submission.submittedAt == null)
    return '本周已无剩余执行日，已自动免考，不计入个人考核'
  if (w.isFuture) return '计划已提前提交，到执行日后可打卡'
  return w.submission.isLate ? '补交成功，已按补交记录' : '正式提交成功，可执行当日及以前的有效任务'
}
export function futureStatus(w: Pick<Week, 'submitted' | 'weekGoals' | 'dailyTasks'>) {
  return w.submitted ? '已提交' : w.weekGoals.length || w.dailyTasks.length ? '草稿' : '待编排'
}
