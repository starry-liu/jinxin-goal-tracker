import { onBeforeUnmount, ref, shallowRef } from 'vue'
import type { FollowupDTO, MemberDTO, FollowupStatus } from '../shared/types'
import { useSession } from './session'

export const statuses: Record<FollowupStatus, string> = {
  COMMENT: '支持与反馈',
  FOLLOWING: '待继续支持',
  RESOLVED: '已完成本次跟进',
}
type WeekRef = {
  historyOnly?: boolean
  participating?: boolean
  weekStart: string
  weekLabel: string
}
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
  return (
    user: MemberDTO,
    w: WeekRef,
    valid: () => boolean,
    moduleCode = s.code,
    termId = s.termId,
  ) => {
    review.value = {
      historyOnly: w.historyOnly,
      participating: w.participating ?? true,
      termId,
      moduleCode,
      weekStart: w.weekStart,
      weekLabel: w.weekLabel,
      target: {
        id: user.id,
        title: user.title,
        displayName: user.displayName,
        avatarBg: user.avatarBg,
      },
      valid: () => mounted.value && valid(),
      refresh,
    }
  }
}
export const feedbackLabels = {
  observation: '观察事实',
  appreciation: '欣赏/肯定',
  question: '启发提问',
  suggestedNextStep: '学员可选择的下一步',
}
export function additional(f: FollowupDTO) {
  const lines = Object.keys(feedbackLabels)
    .map((k) => f[k as keyof typeof feedbackLabels])
    .filter(Boolean)
    .join('\n')
  return f.content === Array.from(lines).slice(0, 2000).join('') ? '' : f.content
}
