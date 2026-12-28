export type Role = { isStudent: boolean; isCoach: boolean; directorModules: string[] }
export type Membership = Role & {
  termId: number
  name: string
  userId: number
  memberStatus: 'ACTIVE' | 'GRADUATED' | 'EXITED'
  allowExitedHistory: boolean
  revision: number
}
export type Account = {
  id: number
  username: string
  displayName: string
  mobile: string
  title: string
  avatarBg: string
  status: string
  isAdmin: boolean
  memberships: Membership[]
}
export const boards: Record<string, string> = {
  career: '事业',
  family: '家庭',
  health: '健康',
  inspiration: '感召',
}
export const roles = (x: Role) =>
  [
    x.isStudent ? '学员' : '',
    x.isCoach ? '教练' : '',
    ...x.directorModules.map((m) => boards[m] + '总监'),
  ]
    .filter(Boolean)
    .join('、') || '无班内角色'
export const status = { ACTIVE: '在班', GRADUATED: '已毕业', EXITED: '已退班' }
export const lifecycle = (t: {
  isCurrent: boolean
  isArchived: boolean
  activatedAt: number | null
  isConfirmed: boolean
}) =>
  t.isArchived
    ? '已归档'
    : t.isCurrent
      ? '当前执行中'
      : t.activatedAt
        ? '已切走'
        : t.isConfirmed
          ? '已确认待开班'
          : '候选准备中'
