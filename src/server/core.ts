import { createHash } from 'node:crypto'
import type { Store } from './db/connection.js'
import type { Actor } from '../shared/types.js'
export type Row = Record<string, any>
export type Ctx = { db: Store; now: number; actor: Actor }
export const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
export const iso = (n: number) => new Date(n).toISOString()
export const snake = (k: string) => k.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())
export function fail(code = 'INVALID_INPUT', status = 400, data?: unknown): never {
  const messages: Record<string, string> = {
    UNAUTHORIZED: '登录失效或账号密码错误',
    FORBIDDEN: '没有操作权限',
    ACCOUNT_DISABLED: '账号已停用',
    MUST_CHANGE_PASSWORD: '请先修改密码',
    MODULE_DISABLED: '该模块暂未开放',
    PLAN_LOCKED: '当前不可修改周计划',
    WEEK_FINAL_LOCKED: '该周已封存',
    FUTURE_TASK_FORBIDDEN: '不可提前打卡',
    PLAN_INCOMPLETE: '请补全目标与每日行动',
    NOT_PARTICIPATING: '该周未参与',
    PARTNER_CONFLICT: '已有有效伙伴，请先解除原配对',
    VERSION_CONFLICT: '数据已变化，请保留输入并刷新',
    OUTCOME_CHANGE_CONFIRMATION_REQUIRED: '请确认归档关联的成果记录',
    TASK_CHANGE_CONFIRMATION_REQUIRED: '请确认清除受影响的完成记录',
    TERM_READ_ONLY: '学期不可修改',
    NOT_FOUND: '记录不存在',
    INVALID_INPUT: '参数不符合要求',
    RATE_LIMIT: '请求过于频繁',
    FUTURE_WEEK: '未来周尚未开始',
    NO_SOURCE_PLAN: '同一学期上周暂无可复制的计划',
    ALREADY_SUBMITTED: '已提交的周不能复制计划',
    GOAL_OVERFLOW: '合并后周目标超过 10 条',
    SCHEDULE_FAILED: '配置已保存，正在恢复调度',
  }
  throw Object.assign(new Error(messages[code] || '操作未完成'), { business: true, code, status, data })
}
export function check(v: unknown, code = 'INVALID_INPUT', status = 400, data?: unknown): asserts v {
  if (!v) fail(code, status, data)
}
export function found<T>(v: T | null | undefined): T {
  check(v, 'NOT_FOUND', 404)
  return v
}
export function str(v: unknown, max = 5000) {
  check(typeof v === 'string' && v.trim() && v.length <= max)
  return v.trim()
}
export function flag(v: unknown) {
  check([true, false, 0, 1].includes(v as boolean))
  return !!v
}
export function id(v: any) {
  check(
    (typeof v === 'string' || typeof v === 'number') &&
      /^[1-9]\d*$/.test(String(v)) &&
      Number.isSafeInteger(+v),
  )
  return +v
}
export function audit(
  { db, actor, now }: Ctx,
  action: string,
  targetType: string,
  targetId: string | number,
  detail: unknown = {},
) {
  db.insert('audit_logs', {
    operatorId: actor.id || null,
    action,
    targetType,
    targetId: String(targetId),
    detailJson: JSON.stringify(detail),
    createdAt: now,
  })
}
export const system: Actor = {
  id: 0,
  displayName: '系统',
  title: '',
  avatarBg: '',
  isAdmin: false,
  isStudent: false,
  directorModules: [],
}
export const visible = "status='ACTIVE' AND is_student=1"
export function member(u: Row) {
  return { id: u.id, displayName: u.displayName, title: u.title, avatarBg: u.avatarBg }
}
export const isSystemAdmin = (a: Actor) => a.isAdmin
export const isModuleDirector = (a: Actor, m: string) => !!a.enabledDirectorModules?.includes(m)
export const canInspectModule = (a: Actor, m: string) =>
  isSystemAdmin(a) || !!a.isCoach || isModuleDirector(a, m)
export const canReorderRoster = (a: Actor) => isSystemAdmin(a) || !!a.enabledDirectorModules?.length
export function directors(c: Ctx, m: string) {
  return c.db.all<{ id: number; displayName: string }>(
    "select u.id,display_name from users u join module_directors d on d.user_id=u.id where d.module_code=? and status='ACTIVE' and is_coach=0 order by u.id",
    m,
  )
}
export function setting(db: Store, k: string) {
  return db.one('select value from system_settings where key=?', k)?.value || ''
}
