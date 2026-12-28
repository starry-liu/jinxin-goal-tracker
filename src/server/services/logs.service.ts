import { date, zone } from './calendar.service.js'
import type { Row } from '../core.js'
const types: Record<string, string> = {
  PLAN_REMIND: '本周承诺提醒',
  PLAN_DEADLINE: '本周承诺截止检核',
  DAILY_REPORT: '今日行动检核',
  WEEKLY_LOCK: '本周承诺与行动封存总结',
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
  weekNo: string,
  time: number,
  total: number,
  unfinished: number,
  missing: boolean,
  skip: boolean,
) {
  if (type === 'TEST') return '机器人连接测试'
  const prefix = weekNo
  const day = date(time).slice(5)
  if (missing || skip)
    return (
      prefix + types[type] + '（' + day + ' · ' + (missing ? '缺少原时点数据' : '已过期未发送') + '）'
    )
  switch (type) {
    case 'PLAN_REMIND':
      return prefix + '本周承诺提醒（' + day + ' · ' + total + '人待填）'
    case 'PLAN_DEADLINE':
      return prefix + '本周承诺截止检核（' + total + '人逾期锁定） · ' + day
    case 'DAILY_REPORT':
      return prefix + '今日行动检核（' + day + ' · ' + unfinished + '人未完成）'
    default:
      return (
        prefix +
        '本周承诺与行动封存总结（' +
        day +
        ' · ' +
        total +
        '人参与，' +
        unfinished +
        '人未完成）'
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
    case 'COPY_WEEK':
      return (
        '从 ' +
        d.sourceWeekStart +
        ' 复制到 ' +
        d.weekStart +
        '，新增周目标 ' +
        d.goalCount +
        ' 条、行动 ' +
        d.taskCount +
        ' 项'
      )
    case 'REFLECTION_SAVE':
      return d.weekStartDate + ' 保存周复盘 v' + d.revision
    case 'FOLLOWUP_CREATE':
    case 'FOLLOWUP_UPDATE':
      return d.weekStartDate + ' 跟进评语留档 v' + d.revision
    case 'MODULE_CONFIG_UPDATE':
      if (d.deadlineAt != null && d.currentWeek?.deadlineAt != null)
        return (
          (d.currentWeek.weekLabel ?? '第' + d.currentWeek.weekNo + '周') +
          '统一延期，原截止 ' +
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
    case 'LAYER_LOCK':
      return d.weekLabel + ' ' + d.next.level + ' ' + d.action
    case 'DIRECTOR_CORRECTION':
      return (d.weekLabel ?? d.yearMonth) + ' 总监修订'
    case 'DIRECTOR_SUBMIT':
      return d.weekLabel + ' 总监代交'
    case 'SNAPSHOT_REVISION':
      return d.weekLabel + ' 历史修订 v' + d.revisionNo
    case 'ROSTER_ORDER':
      return '调整学员排序'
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
    case 'TIMEOUT':
      return (d.weekLabel ?? '') + '到期未交，锁定计划'
    case 'WEEK_SEAL':
      return (d.weekLabel ?? '') + '封周并冻结考核结果'
    case 'TASK_RESET':
      return (d.weekLabel ?? '') + '确认清除打卡 ' + d.taskIds.length + ' 项'
    case 'NOTIFICATION_REVIEW':
      return (d.delivered ? '核对已送达' : '核对未送达') + (d.invalidated ? '，原事件已失效' : '')
    case 'SUBMISSION_UNLOCK':
      return (d.weekLabel ?? '') + '开放填报 ' + Number(d.hours) + ' 小时（不超过封周）'
    default:
      return (
        (
          {
            BACKUP: '手工创建并校验在线备份',
            DOWNLOAD: '二次验密下载备份',
            EXEMPT: '当周无可执行日，免考',
            PASSWORD_CHANGED: '本人改密',
            RESET_PASSWORD: '管理员重置密码',
            SETTINGS: '更新系统设置',
          } as Record<string, string>
        )[action] ?? '系统操作'
      )
  }
}
