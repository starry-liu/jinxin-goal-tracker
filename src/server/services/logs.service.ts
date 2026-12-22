import { date, zone } from './calendar.service.js'
import type { Row } from '../core.js'
const types: Record<string, string> = {
  PLAN_REMIND: '周计划催填',
  PLAN_DEADLINE: '截止通报',
  DAILY_REPORT: '每日行动日报',
  WEEKLY_LOCK: '周末封存报告',
  TEST: '机器人连接测试',
}
const localTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: zone,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
const timestamp = (time: number) => date(time) + ' ' + localTime.format(time)
export function eventDetail(
  type: string,
  weekNo: number,
  time: number,
  total: number,
  unfinished: number,
  missing: boolean,
  skip: boolean,
) {
  if (type === 'TEST') return '机器人连接测试'
  const prefix = '第' + weekNo + '周'
  const day = date(time).slice(5)
  if (missing || skip)
    return (
      prefix + types[type] + '（' + day + ' · ' + (missing ? '缺少原时点数据' : '已过期未发送') + '）'
    )
  switch (type) {
    case 'PLAN_REMIND':
      return prefix + '计划催填提醒（' + day + ' · ' + total + '人待填）'
    case 'PLAN_DEADLINE':
      return prefix + '计划截止锁定通报（' + total + '人逾期锁定） · ' + day
    case 'DAILY_REPORT':
      return prefix + '每日检核日报（' + day + ' · ' + unfinished + '人未完成）'
    default:
      return (
        prefix + '周末终态封周快照战报（' + day + ' · ' + total + '人参与，' + unfinished + '人未完成）'
      )
  }
}
export function notificationDetail(x: {
  eventDetail: string | null
  notifyType: string
  messageKind: string
  partNo: number
  partTotal: number
}) {
  return (
    (x.eventDetail ?? types[x.notifyType]) +
    ' · ' +
    (x.messageKind === 'MENTION' ? '手机号提醒' : '正文 ' + x.partNo + '/' + x.partTotal)
  )
}
// Only allowlisted labels and numeric counts are exposed, never free-form reasons or internal JSON.
export function auditDetail(action: string, d: Row) {
  switch (action) {
    case 'MODULE_CONFIG_UPDATE':
      if (d.deadlineAt != null && d.currentWeek?.deadlineAt != null)
        return (
          '第' +
          Number(d.currentWeek.weekNo) +
          '周统一延期，原截止 ' +
          timestamp(d.currentWeek.deadlineAt) +
          '，新截止 ' +
          timestamp(d.deadlineAt) +
          '，影响 ' +
          Number(d.counts.missing) +
          ' 人'
        )
      return (
        '模块规则 v' +
        Number(d.old?.revision) +
        ' → v' +
        Number(d.next?.revision) +
        '，影响 ' +
        (d.affected?.length ?? 0) +
        ' 周'
      )
    case 'USER_SAVE':
      return (
        (d.before ? '更新' : '新建') +
        '成员，' +
        (d.status === 'ACTIVE' ? '启用' : '停用') +
        (d.after?.isStudent ? '，学员' : '，非学员') +
        (d.after?.isAdmin ? '，管理员' : '')
      )
    case 'TERM_SAVE':
      return d.changes?.isArchived
        ? '归档学期'
        : d.changes?.isCurrent
          ? '启用学期'
          : d.changes?.isConfirmed
            ? '确认学期'
            : '保存候选学期'
    case 'PARTICIPATION':
      return '调整参与区间 ' + (Array.isArray(d) ? d.length : 0) + ' 条'
    case 'DIRECTORS':
      return '总监人数 ' + d.old.length + ' → ' + d.next.length
    case 'TASK_RESET':
      return '确认清除打卡 ' + d.taskIds.length + ' 项'
    case 'NOTIFICATION_REVIEW':
      return (d.delivered ? '核对已送达' : '核对未送达') + (d.invalidated ? '，原事件已失效' : '')
    case 'SUBMISSION_UNLOCK':
      return '开放填报 ' + Number(d.hours) + ' 小时（不超过封周）'
    default:
      return (
        (
          {
            BACKUP: '手工创建并校验在线备份',
            DOWNLOAD: '二次验密下载备份',
            WEEK_SEAL: '封周并冻结考核结果',
            TIMEOUT: '到期未交，锁定计划',
            EXEMPT: '当周无可执行日，免考',
            PASSWORD_CHANGED: '本人改密',
            RESET_PASSWORD: '管理员重置密码',
            SETTINGS: '更新系统设置',
          } as Record<string, string>
        )[action] ?? '系统操作'
      )
  }
}
