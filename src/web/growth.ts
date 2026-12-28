import { ref, onBeforeUnmount, watch } from 'vue'
import { warn, useSession } from './session'
export const results = {
  UNRECORDED: '未记录',
  ACHIEVED: '已达成',
  PARTIAL: '部分达成',
  NOT_YET: '尚未达成',
  PENDING_CONFIRM: '待确认',
}
export const responses = { ASSIST: '同意协助', REPLY: '回应', DECLINE: '拒绝' }
export const states = { PENDING: '待回应', RESPONDED: '已回应', CLOSED: '已结束', WITHDRAWN: '已撤回' }
export const pairs = {
  PENDING: '待确认',
  ACTIVE: '已配对',
  ENDED: '已解除',
  WITHDRAWN: '已撤回',
  DECLINED: '已拒绝',
}
export function useRead<T>(fetch: () => Promise<T>, poll = 0) {
  const s = useSession(),
    data = ref<T>(),
    loading = ref(false)
  let serial = 0
  async function load() {
    const id = ++serial
    loading.value = true
    try {
      const value = await fetch()
      if (serial === id) data.value = value
    } catch (e) {
      if (serial === id) {
        data.value = undefined
        warn(e)
      }
    } finally {
      if (serial === id) loading.value = false
    }
  }
  watch(() => s.syncKey, load, { immediate: true })
  const timer = poll
    ? setInterval(() => {
        if (!document.hidden && !loading.value && navigator.onLine) void load()
      }, poll)
    : undefined
  onBeforeUnmount(() => {
    serial++
    clearInterval(timer)
  })
  return { data, load, loading }
}
