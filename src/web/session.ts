import axios from 'axios'
import { defineStore } from 'pinia'
import { ref, computed, onScopeDispose } from 'vue'
import type { Actor, TermDTO, TermAccess, ClassFeatures, CultureContext } from '../shared/types'
export interface Mod {
  moduleCode: string
  moduleName: string
  isEnabled: boolean
  disabledTabDisplay: string
  isMissingDirector: boolean
}
export interface Term extends TermDTO {
  weekCount: number
  months: string[]
  weeks: {
    weekStart: string
    weekEnd: string
    weekNo: number
    monthWeekNo: number
    weekLabel: string
    yearMonth: string
    isCurrent: boolean
    isFuture: boolean
  }[]
  currentWeek?: Term['weeks'][number]
  hasData: boolean
}
type User = Actor & { mustChangePassword: boolean }
export const api = axios.create({ baseURL: '/api/v1', timeout: 30000 })
api.interceptors.request.use((c) => {
  const state = useSession()
  if (c.method !== 'get' && (!navigator.onLine || state.syncing))
    throw Error('网络离线或正在校准权限，请稍后再试')
  const t = state.token
  if (t) c.headers.Authorization = 'Bearer ' + t
  return c
})
export async function request<T = unknown>(
  url: string,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  const { data } = await api.request({
    url,
    method,
    ...(method === 'GET' ? { params: body } : { data: body }),
  })
  return data.data
}
export async function download(url: string, name: string, params?: object, password?: string) {
  const { data } = await api.get(url, {
    responseType: 'blob',
    params,
    headers: password ? { 'X-Admin-Password': password } : {},
  })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(data)
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}
export const messages = ref<{ id: number; text: string; color: string }[]>([])
let serial = 0
export function toast(text: string, kind: 'warn' | 'error' | 'ok' = 'ok') {
  const id = ++serial
  // Repeated inline saves must not cover the workbench on small screens.
  messages.value = messages.value.filter((m) => m.text !== text).slice(-1)
  messages.value.push({
    id,
    text,
    color:
      kind === 'warn'
        ? 'bg-amber-500 border-amber-600'
        : kind === 'error'
          ? 'bg-rose-600 border-rose-700'
          : 'bg-emerald-600 border-emerald-700',
  })
  setTimeout(() => (messages.value = messages.value.filter((m) => m.id !== id)), 3200)
}
export function problem(e: unknown) {
  const err = axios.isAxiosError(e) ? e.response?.data : null
  if (err?.code === 'VERSION_CONFLICT')
    return 'VERSION_CONFLICT · 数据已更新，本地输入已保留，请复制后刷新核对。'
  if (err?.code === 'PLAN_INCOMPLETE')
    return '请补全四级目标及每日行动 ' + (err.data?.missingDates || []).join('、')
  return err?.message || (e instanceof Error ? e.message : '操作失败，请重试')
}
export function warn(e: unknown) {
  toast(problem(e), 'error')
}
export function local(n: number) {
  return new Date(n + 8 * 3600000).toISOString().slice(0, 16)
}
export const dateTime = (n?: number | null) => (n ? local(n).replace('T', ' ') : '—')
export const short = (d: string) => d.slice(5, 10).replace('-', '/')
export const weekday = (d: string) => '周' + '日一二三四五六'[new Date(d).getUTCDay()]
export function range(start: string) {
  const end = new Date(Date.parse(start) + 6 * 86400000).toISOString()
  return short(start) + '-' + short(end) + (start.slice(0, 7) === end.slice(0, 7) ? '' : '(跨月)')
}
export const month = (ym: string) => Number(ym.slice(5)) + '月'
export const yearMonth = (ym: string) => ym.slice(0, 4) + '年' + month(ym)
export const pct = (v?: number | null) => (v == null ? '—' : v.toFixed(1) + '%')
export function due(w: import('../shared/types').DueDTO) {
  return w.dueProgress == null
    ? '已到期：暂无到期任务'
    : `已到期 ${pct(w.dueProgress)} (${w.dueDone}/${w.dueTotal})`
}
export const tone = (v?: number | null) =>
  v == null
    ? 'text-slate-400 bg-slate-100'
    : v >= 85
      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
      : v >= 50
        ? 'text-indigo-700 bg-indigo-50 border-indigo-200'
        : v > 0
          ? 'text-amber-800 bg-amber-50 border-amber-200'
          : 'text-rose-700 bg-rose-50 border-rose-200'
export const dots: Record<string, string> = {
  GREEN: 'bg-emerald-500',
  YELLOW: 'bg-amber-500',
  ORANGE: 'bg-orange-500',
  RED: 'bg-rose-500',
}
export const useSession = defineStore('session', () => {
  const stored = localStorage.getItem('jwt') || sessionStorage.getItem('jwt')
  if (stored) localStorage.setItem('jwt', stored)
  sessionStorage.removeItem('jwt')
  const token = ref(stored || ''),
    user = ref<User>(),
    modules = ref<Mod[]>([]),
    terms = ref<Term[]>([]),
    title = ref('尽心致胜'),
    code = ref(''),
    termId = ref(0)
  const account = ref<
    Pick<User, 'id' | 'displayName' | 'isAdmin'> & { username: string; status: string }
  >()
  const termAccess = ref<TermAccess>()
  const features = ref<ClassFeatures>()
  const culture = ref<CultureContext['culture']>(),
    journey = ref<CultureContext['journey']>(),
    brand = ref<CultureContext['brand']>()
  const switching = ref(false)
  const isReadOnly = computed(() => !!termAccess.value?.isReadOnly)
  const archiveOnly = computed(
    () =>
      !user.value?.isAdmin &&
      ['EXITED', 'GRADUATED'].includes(termAccess.value?.memberStatus || ''),
  )
  const current = computed(() => terms.value.find((t) => t.isCurrent)),
    term = computed(() => terms.value.find((t) => t.id === termId.value))
  const mod = computed(() => modules.value.find((m) => m.moduleCode === code.value))
  const director = computed(() => !!user.value?.enabledDirectorModules?.includes(code.value))
  const canSort = computed(
    () => !!(user.value?.isAdmin || user.value?.enabledDirectorModules?.length),
  )
  const inspect = computed(() => !!(user.value?.isAdmin || user.value?.isCoach || director.value))
  const canEnter = computed(() => inspect.value || user.value?.isStudent)
  const now = ref(Date.now()),
    today = computed(() => local(now.value).slice(0, 10))
  let diff = 0
  const timer = setInterval(() => (now.value = Date.now() + diff), 1000)
  onScopeDispose(() => clearInterval(timer))
  function select(q: Record<string, unknown>) {
    const allowed = modules.value.filter(
      (m) =>
        m.isEnabled &&
        (user.value?.isAdmin ||
          user.value?.isStudent ||
          user.value?.isCoach ||
          user.value?.enabledDirectorModules?.includes(m.moduleCode)),
    )
    code.value =
      allowed.find((m) => m.moduleCode === (q.moduleCode || code.value))?.moduleCode ||
      allowed[0]?.moduleCode ||
      ''
  }
  const partnerLabel = ref('成长伙伴')
  const supervising = ref(false)
  const mixed = computed(
    () =>
      !!(
        user.value?.isStudent &&
        (user.value.isAdmin || user.value.isCoach || user.value.directorModules.length)
      ),
  )
  const personal = computed(() => !!user.value?.isStudent && !(mixed.value && supervising.value))
  const home = computed(() =>
    user.value?.isStudent ? (isReadOnly.value ? '/workbench' : '/today') : '/reports',
  )
  const bootstrapFailed = ref(false),
    syncKey = ref(0),
    syncing = ref(false)
  let generation = 0
  async function calibrate() {
    if (
      !user.value ||
      user.value.mustChangePassword ||
      !navigator.onLine ||
      syncing.value ||
      switching.value
    )
      return
    syncing.value = true
    try {
      try {
        if (!(await refresh())) return
      } catch (error) {
        if (
          !axios.isAxiosError(error) ||
          ![403, 404].includes(error.response?.status || 0) ||
          switching.value
        )
          return warn(error)
        if (!(await refresh(0))) return
      }
      syncKey.value++
    } catch (e) {
      warn(e)
    } finally {
      syncing.value = false
    }
  }
  async function refresh(target = termId.value) {
    const seq = ++generation,
      t = token.value
    type Bootstrap = CultureContext & {
      account: NonNullable<typeof account.value>
      termAccess: TermAccess
      features: ClassFeatures
      selectedTermId: number | null
      availableTerms: Term[]
      currentUser: User
      modules: Mod[]
      systemTitle: string
      serverTime: number
    }
    const read = (id?: number) =>
      request<Bootstrap>('/auth/bootstrap', 'GET', id ? { termId: id } : {})
    let b: Bootstrap
    try {
      b = await read(target)
      if (
        !target &&
        !b.currentUser.mustChangePassword &&
        !b.selectedTermId &&
        b.availableTerms.length
      )
        b = await read(b.availableTerms[0].id)
    } catch (error) {
      if (seq === generation && t === token.value && !user.value) bootstrapFailed.value = true
      throw error
    }
    if (seq !== generation || t !== token.value) return false
    bootstrapFailed.value = false
    user.value = b.currentUser
    if (b.currentUser.mustChangePassword) return true
    if (termId.value !== b.selectedTermId) {
      supervising.value = false
      code.value = ''
    }
    account.value = b.account
    termAccess.value = b.termAccess
    features.value = b.features
    culture.value = b.culture
    journey.value = b.journey
    brand.value = b.brand
    termId.value = b.selectedTermId || 0
    diff = b.serverTime - Date.now()
    now.value = b.serverTime
    modules.value = b.modules
    terms.value = b.availableTerms
    partnerLabel.value = b.culture?.partnerLabel || '成长伙伴'
    title.value = b.systemTitle
    document.title = title.value
    select({})
    return true
  }
  function clear(expectedToken = token.value) {
    if (token.value !== expectedToken) return
    generation++
    bootstrapFailed.value = false
    supervising.value = false
    messages.value = []
    token.value = ''
    user.value = undefined
    account.value = undefined
    termAccess.value = undefined
    features.value = undefined
    culture.value = null
    journey.value = null
    brand.value = undefined
    switching.value = false
    if (localStorage.getItem('jwt') === expectedToken) localStorage.removeItem('jwt')
    sessionStorage.removeItem('jwt')
    modules.value = []
    terms.value = []
    code.value = ''
    termId.value = 0
  }
  async function authenticate(path: string, data: object) {
    const previous = token.value
    const result = await request<{ token: string }>('/auth' + path, 'POST', data)
    if (previous !== token.value || previous !== (localStorage.getItem('jwt') || ''))
      throw Error('登录身份已变化，请重新核对')
    token.value = result.token
    localStorage.setItem('jwt', token.value)
    await refresh()
  }
  return {
    account,
    termAccess,
    features,
    culture,
    journey,
    brand,
    switching,
    isReadOnly,
    archiveOnly,
    selectedTermId: computed(() => termId.value || null),
    availableTerms: computed(() => terms.value),
    activeTerm: current,
    activeTermId: computed(() => current.value?.id ?? null),
    token,
    personal,
    mixed,
    supervising,
    home,
    partnerLabel,
    user,
    modules,
    terms,
    current,
    term,
    title,
    code,
    termId,
    mod,
    inspect,
    director,
    canSort,
    bootstrapFailed,
    syncKey,
    syncing,
    calibrate,
    canEnter,
    now,
    today,
    select,
    refresh,
    clear,
    authenticate,
  }
})
