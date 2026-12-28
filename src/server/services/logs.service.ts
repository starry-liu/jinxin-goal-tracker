import { validDate } from './culture.service.js'
import { check, id, iso, type Ctx } from '../core.js'
import type { AuditLogDTO } from '../../shared/types.js'
import { at, day, date, zone } from './calendar.service.js'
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
function auditDetail(action: string, d: Row) {
  const label = (v: unknown) =>
    typeof v === 'string' && /^(?:\d{4}年\d{1,2}月)?第\d+周$/.test(v) ? v : ''
  const dayLabel = (v: unknown) =>
    typeof v === 'string' && /^\d{4}-\d{2}(-\d{2})?$/.test(v) ? v : ''
  const count = (v: unknown) => (Number.isSafeInteger(v) ? v : 0)
  const week = label(d.weekLabel)
  switch (action) {
    case 'COPY_WEEK':
      return (
        '从 ' +
        dayLabel(d.sourceWeekStart) +
        ' 复制到 ' +
        dayLabel(d.weekStart) +
        '，新增周目标 ' +
        count(d.goalCount) +
        ' 条、行动 ' +
        count(d.taskCount) +
        ' 项'
      )
    case 'REFLECTION_SAVE':
      return dayLabel(d.weekStartDate) + ' 保存周复盘 v' + count(d.revision)
    case 'FOLLOWUP_CREATE':
    case 'FOLLOWUP_UPDATE':
      return dayLabel(d.weekStartDate) + ' 跟进评语留档 v' + count(d.revision)
    case 'MODULE_CONFIG_UPDATE':
      if (
        [d.deadlineAt, d.currentWeek?.deadlineAt].every(
          (x) => Number.isFinite(x) && Math.abs(x) < 8640000000000000,
        )
      )
        return (
          (label(d.currentWeek.weekLabel) || '第' + count(d.currentWeek.weekNo) + '周') +
          '统一延期，原截止 ' +
          timestamp(d.currentWeek.deadlineAt) +
          '，新截止 ' +
          timestamp(d.deadlineAt) +
          '，影响 ' +
          count(d.counts?.missing) +
          ' 人'
        )
      return (
        '模块规则 v' +
        count(d.old?.revision) +
        ' → v' +
        count(d.next?.revision) +
        '，影响 ' +
        count(d.affected?.length) +
        ' 周'
      )
    case 'LAYER_LOCK':
      return (
        week +
        ' ' +
        (['L1', 'L2', 'L3', 'L4'].includes(d.next?.level) ? d.next.level : '') +
        ' ' +
        (['LOCKED', 'UNLOCKED', 'DEFAULT'].includes(d.action) ? d.action : '调整')
      )
    case 'DIRECTOR_CORRECTION':
      return (week || dayLabel(d.yearMonth)) + ' 总监修订'
    case 'DIRECTOR_SUBMIT':
      return week + ' 总监代交'
    case 'SNAPSHOT_REVISION':
      return week + ' 历史修订 v' + count(d.revisionNo)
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
      return '总监人数 ' + count(d.old?.length) + ' → ' + count(d.next?.length)
    case 'TIMEOUT':
      return week + '到期未交，锁定计划'
    case 'WEEK_SEAL':
      return week + '封周并冻结考核结果'
    case 'TASK_RESET':
      return week + '确认清除打卡 ' + count(d.taskIds?.length) + ' 项'
    case 'NOTIFICATION_REVIEW':
      return (d.delivered ? '核对已送达' : '核对未送达') + (d.invalidated ? '，原事件已失效' : '')
    case 'SUBMISSION_UNLOCK':
      return week + '开放填报 ' + count(d.hours) + ' 小时（不超过封周）'
    default:
      return (
        (
          {
            TERM_FEATURES: '调整班级功能开关',
            VISION_UPDATED: '更新成长愿景',
            PARTNER_SHARING: '调整伙伴共享授权',
            OUTCOME_RECORDED: '记录成果',
            SUPPORT_CREATE: '发起支持请求',
            SUPPORT_RESPOND: '回应支持请求',
            SUPPORT_CLOSE: '结束支持请求',
            SUPPORT_WITHDRAW: '撤回支持请求',
            MOMENT_CREATE: '发布团队动态',
            MOMENT_EDIT: '编辑团队动态',
            MOMENT_WITHDRAW: '撤下团队动态',
            CULTURE_UPDATED: '更新班级文化',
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

function boundary(value: string, end: boolean) {
  if (/^\d+$/.test(value)) {
    const n = Number(value)
    check(Number.isSafeInteger(n) && n <= 8640000000000000)
    return n
  }
  return at(validDate(value)) + (end ? day - 1 : 0)
}
export function auditLogs(c: Ctx, b: Row): AuditLogDTO[] {
  const filters: string[] = [],
    args: (number | string)[] = []
  function filter(sql: string, value: number | string) {
    filters.push(sql)
    args.push(value)
  }
  if (b.action) filter('a.action=?', b.action)
  if (b.operatorId) filter('a.operator_id=?', id(b.operatorId))
  if (b.from) filter('a.created_at>=?', iso(boundary(b.from, false)))
  if (b.to) filter('a.created_at<=?', iso(boundary(b.to, true)))
  if (b.termId === 'global' || b.termId === 'unknown') filters.push('t.id is null')
  else if (b.termId) filter('t.id=?', id(b.termId))
  const rows = c.db.all(
    `select a.id,a.operator_id,a.target_type,a.target_id,a.action,a.created_at,
 case when json_valid(a.detail_json) then a.detail_json else '{}' end detail_json,
 case when u.status='ACTIVE' then u.display_name end actor,t.id term_id,t.name term_name
 from audit_logs a left join users u on u.id=a.operator_id
 left join terms t on t.id=case when a.target_type='term' then a.target_id
 else coalesce(case when json_valid(a.detail_json) then coalesce(json_extract(a.detail_json,'$.termId'),json_extract(a.detail_json,'$.next.termId'),json_extract(a.detail_json,'$.currentWeek.termId')) end,
 case a.target_type
 when 'period' then (select min(json_extract(value,'$.termId')) from json_each(case when json_valid(a.detail_json) and substr(a.detail_json,1,1)='[' then a.detail_json else '[]' end) having count(distinct json_extract(value,'$.termId'))=1)
 when 'submission' then (select term_id from week_submissions where id=a.target_id)
 when 'notification' then (select term_id from notification_logs where id=a.target_id)
 when 'snapshot' then (select term_id from weekly_snapshots where id=a.target_id)
 when 'week' then (select term_id from week_rules where term_id=substr(a.target_id,1,instr(a.target_id,'/')-1) and term_id||'/'||module_code||'/'||week_start_date=a.target_id)
 end) end` +
      (filters.length ? ' where ' + filters.join(' and ') : '') +
      ' order by a.id desc',
    ...args,
  )
  return rows.map(({ detailJson, ...row }) => {
    const data = JSON.parse(detailJson)
    const detail = auditDetail(row.action, data ?? {})
    return {
      ...row,
      termScope: row.termId == null ? 'GLOBAL_OR_UNKNOWN' : 'TERM',
      detail,
    } as AuditLogDTO
  })
}
