import { createApp, nextTick } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import Auth from './Auth.vue'
import { useSession, api, toast } from './session'
import './style.css'
const offlineStart = !navigator.onLine
const app = createApp(App, { offlineStart })
if (offlineStart) window.addEventListener('online', () => window.location.reload(), { once: true })
app.use(createPinia())
const session = useSession()
const router = createRouter({
  history: createWebHistory(),
  scrollBehavior: () => ({ top: 0 }),
  routes: [
    { path: '/login', component: Auth },
    { path: '/change-password', component: Auth },
    // A passive tab must not reopen a roster or another student's workspace after a login elsewhere.
    { path: '/session', component: { render: () => null } },
    { path: '/', component: { render: () => null } },
    { path: '/reviews', component: () => import('./Reviews.vue') },
    { path: '/team', component: () => import('./Team.vue') },
    { path: '/today', component: () => import('./Today.vue') },
    { path: '/reports', component: () => import('./Reports.vue') },
    { path: '/workbench', component: () => import('./Workbench.vue') },
    { path: '/admin', component: () => import('./Admin.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/reports' },
  ],
})
let navigation = 0
let switchingRoute: object | undefined
router.afterEach((to, _from, failure) => {
  if (!failure || to === switchingRoute) {
    session.switching = false
    switchingRoute = undefined
  }
})
router.beforeEach(async (to) => {
  const nav = ++navigation
  // A cached shell has no business data. Keep the session intact until bootstrap can reach the server.
  if (offlineStart) return false
  if (session.token && !session.user) {
    try {
      await session.refresh()
    } catch {
      // Authentication failures redirect via expire(); transient failures show the retry screen.
      return false
    }
  }
  if (!session.token)
    return to.path === '/login' || { path: '/login', query: { redirect: to.fullPath } }
  if (session.user?.mustChangePassword)
    return (
      to.path === '/change-password' || {
        path: '/change-password',
        query: { redirect: to.path === '/login' ? to.query.redirect : to.fullPath },
      }
    )
  if (to.path === '/login' || to.path === '/') return session.home
  const target = Number(to.query.termId || session.termId)
  if (target && (target !== session.termId || (session.switching && !to.redirectedFrom))) {
    if (!session.terms.some((t) => t.id === target)) {
      toast('无权访问该班级', 'warn')
      return session.home
    }
    switchingRoute = to
    session.switching = true
    try {
      if (!(await session.refresh(target)) || nav !== navigation) return false
    } catch {
      toast('切班失败，请刷新班级名单', 'warn')
      return false
    }
  }
  session.select(to.query)
  if (
    to.path === '/reviews' &&
    to.query.userId &&
    Number(to.query.userId) !== session.user?.id &&
    !session.inspect
  )
    return session.home
  if (to.path === '/today' && session.isReadOnly) return session.home
  if (session.archiveOnly && session.canEnter && ['/reports', '/team'].includes(to.path))
    return '/workbench'
  if (to.path === '/today' || (to.path === '/reviews' && !to.query.userId))
    session.supervising = false
  if (
    session.mixed &&
    (to.path === '/reports' ||
      to.path === '/admin' ||
      (to.path === '/workbench' &&
        to.query.userId &&
        Number(to.query.userId) !== session.user?.id &&
        session.inspect))
  )
    session.supervising = true
  if (
    (to.path === '/today' && !session.user?.isStudent) ||
    (to.path === '/reviews' && !session.user?.isStudent && !(to.query.userId && session.inspect)) ||
    (to.path === '/admin' && !session.user?.isAdmin) ||
    (to.path === '/workbench' && !session.canEnter)
  ) {
    toast('当前身份无权访问该页面', 'warn')
    return to.path === '/admin' ? '/reports' : session.home
  }
})
window.addEventListener('online', () => {
  if (!offlineStart) void session.calibrate()
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void session.calibrate()
})
window.addEventListener('offline', () => toast('网络离线，无法保存或打卡', 'warn'))
async function syncIdentity() {
  const latest = localStorage.getItem('jwt') || ''
  if (latest === session.token) return
  session.clear(session.token)
  // Unmount drafts before another identity can send requests.
  await nextTick()
  if (latest !== (localStorage.getItem('jwt') || '') || session.token) return
  if (!latest) {
    await router.replace('/login')
    return
  }
  session.token = latest
  try {
    await session.refresh()
    if (session.token === latest)
      await router.replace(session.user?.mustChangePassword ? '/change-password' : '/session')
  } catch {
    // Keep the shared JWT on transport errors, as on initial navigation.
    return
  }
}
window.addEventListener('storage', (e) => {
  if (e.storageArea === localStorage && (e.key === 'jwt' || e.key === null)) void syncIdentity()
})
function expire(expected: string) {
  if (session.token !== expected) return
  if (localStorage.getItem('jwt') !== expected) {
    void syncIdentity()
    return
  }
  const redirect = router.currentRoute.value.fullPath
  session.clear(expected)
  toast('登录状态已失效，请使用最新密码重新登录', 'warn')
  void router.replace(
    redirect.startsWith('/change-password') ? '/login' : { path: '/login', query: { redirect } },
  )
}
api.interceptors.response.use(
  (r) => r,
  async (e) => {
    const status = e.response?.status
    const expected = session.token
    if (!expected || e.config?.headers?.Authorization !== 'Bearer ' + expected) throw e
    if (status === 409 && e.config.method !== 'get') void session.calibrate()
    const body = e.response?.data
    const code =
      status === 403 && body instanceof Blob ? JSON.parse(await body.text()).code : body?.code
    if (code === 'ACCOUNT_DISABLED') expire(expected)
    else if (status === 401) {
      const download = e.config.url.endsWith('/download')
      if (download || e.config.url === '/auth/change-password') {
        // Probe the exact failed credential without invoking the axios interceptors again.
        const probe = await fetch('/api/v1/auth/bootstrap', {
          headers: { Authorization: 'Bearer ' + expected },
          cache: 'no-store',
        })
        if (probe.ok) throw Error(download ? '管理员密码校验未通过' : '原密码输入错误')
        if (
          probe.status !== 401 &&
          !(probe.status === 403 && (await probe.json()).code === 'ACCOUNT_DISABLED')
        )
          throw e
      }
      expire(expected)
    }
    throw e
  },
)
app.use(router)
app.config.errorHandler = (e) => {
  console.error(e)
  toast('页面加载失败，请刷新重试', 'error')
}
app.mount('#app')
