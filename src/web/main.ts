import { createApp } from 'vue'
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
  routes: [
    { path: '/login', component: Auth },
    { path: '/change-password', component: Auth },
    { path: '/today', component: () => import('./Today.vue') },
    { path: '/reports', component: () => import('./Reports.vue') },
    { path: '/workbench', component: () => import('./Workbench.vue') },
    { path: '/admin', component: () => import('./Admin.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/reports' },
  ],
})
router.beforeEach(async (to) => {
  // A cached shell has no business data. Keep the session intact until bootstrap can reach the server.
  if (offlineStart) return false
  if (session.token && !session.user)
    try {
      await session.refresh()
    } catch {
      session.clear()
    }
  if (!session.token) return to.path === '/login' || { path: '/login', query: { redirect: to.fullPath } }
  if (session.user?.mustChangePassword)
    return (
      to.path === '/change-password' || {
        path: '/change-password',
        query: { redirect: to.path === '/login' ? to.query.redirect : to.fullPath },
      }
    )
  if (to.path === '/login') return '/reports'
  session.select(to.query)
  if (
    (to.path === '/today' && !session.user?.isStudent) ||
    (to.path === '/admin' && !session.user?.isAdmin) ||
    (to.path === '/workbench' && !session.canEnter)
  ) {
    toast('当前身份无权访问该页面', 'warn')
    return '/reports'
  }
})
window.addEventListener('online', () => {
  if (!offlineStart) void session.calibrate()
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void session.calibrate()
})
window.addEventListener('offline', () => toast('网络离线，无法保存或打卡', 'warn'))
api.interceptors.response.use(
  (r) => r,
  (e) => {
    const code = e.response?.data?.code
    if (e.response?.status === 409 && e.config?.method !== 'get') void session.calibrate()
    if (
      session.token &&
      (code === 'ACCOUNT_DISABLED' ||
        (e.response?.status === 401 && !/change-password|download/.test(e.config.url))) &&
      e.config?.headers?.Authorization === 'Bearer ' + session.token
    ) {
      const redirect = router.currentRoute.value.fullPath
      session.clear()
      void router.replace({ path: '/login', query: { redirect } })
    }
    return Promise.reject(e)
  },
)
app.use(router)
app.config.errorHandler = (e) => {
  console.error(e)
  toast('页面加载失败，请刷新重试', 'error')
}
app.mount('#app')
