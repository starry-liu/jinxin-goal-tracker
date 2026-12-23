import { onBeforeUnmount, ref, shallowRef } from 'vue'
import type { MemberDTO, FollowupStatus } from '../shared/types'
import { useSession } from './session'

export const statuses: Record<FollowupStatus, string> = {
  COMMENT: '常规点评',
  FOLLOWING: '待继续跟进',
  RESOLVED: '已跟进闭环',
}
type WeekRef = { participating?: boolean; weekStart: string; weekLabel: string }
export type ReviewContext = WeekRef & {
  termId: number
  moduleCode: string
  target: MemberDTO
  valid: () => boolean
  refresh: () => void
}
// 弹窗挂在路由外，页面切换后保留可复制的输入，但永久撤销该次操作。
export const review = shallowRef<ReviewContext>()
export function useReview(refresh: () => void) {
  const s = useSession(),
    mounted = ref(true)
  onBeforeUnmount(() => (mounted.value = false))
  return (user: MemberDTO, w: WeekRef, valid: () => boolean, moduleCode = s.code, termId = s.termId) => {
    review.value = {
      participating: w.participating ?? true,
      termId,
      moduleCode,
      weekStart: w.weekStart,
      weekLabel: w.weekLabel,
      target: { id: user.id, title: user.title, displayName: user.displayName, avatarBg: user.avatarBg },
      valid: () => mounted.value && valid(),
      refresh,
    }
  }
}
