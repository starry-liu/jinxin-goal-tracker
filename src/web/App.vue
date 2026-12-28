<script setup lang="ts">
import ReviewModal from './ReviewModal.vue'
import { review } from './reviews'
import InstallButton from './InstallButton.vue'
import { computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useSession, request, toast, messages, local, weekday } from './session'
defineProps<{ offlineStart: boolean }>()
function retry() {
  window.location.reload()
}
const s = useSession(),
  route = useRoute(),
  router = useRouter()
const main = computed(
  () => s.user && !s.user.mustChangePassword && !['/login', '/change-password'].includes(route.path),
)
watch(main, (visible) => {
  if (!visible) review.value = undefined
})
watch(
  () => s.user?.isStudent,
  (student) => {
    if (student === false && ['/today', '/reviews'].includes(route.path)) void router.replace('/reports')
  },
)
const personalLinks = [
  { path: '/today', label: '今日行动', icon: '⚡' },
  { path: '/workbench', label: '我的承诺', icon: '◎' },
  { path: '/reviews', label: '成长复盘', icon: '✎' },
  { path: '/team', label: '团队', icon: '♧' },
]
const nav = computed(() => [
  ...(s.personal
    ? personalLinks
    : [
        ...(s.canEnter
          ? [
              {
                path: '/workbench',
                label: s.user?.isCoach
                  ? '👁️ 教练巡检与跟进'
                  : s.mixed
                    ? '🎯 个人维护与督导巡检'
                    : '👁️ 学员巡检',
              },
            ]
          : []),
        { path: '/team', label: '团队' },
      ]),
  { path: '/reports', label: '📊 总报表' },
  ...(s.user?.isAdmin ? [{ path: '/admin', label: '⚙️ 系统设定后台' }] : []),
])
function switchView(supervise: boolean) {
  s.supervising = supervise
  const moduleCode = supervise && !s.inspect ? s.user?.enabledDirectorModules?.[0] : s.code
  router.push({ path: supervise ? '/reports' : '/today', query: { moduleCode, termId: s.current?.id } })
}
const week = computed(() => s.current?.weeks.find((w) => w.weekStart <= s.today && w.weekEnd >= s.today))
async function logout() {
  const expected = s.token
  try {
    await request('/auth/logout', 'POST')
  } catch {
    toast('服务端会话未能注销，已退出本机', 'warn')
  }
  if (expected !== s.token) return
  s.clear(expected)
  await router.replace('/login')
}
function change(moduleCode: string, termId = s.termId) {
  if (route.path === '/today')
    return router.push({ path: '/workbench', query: { moduleCode, termId: s.current?.id } })
  const path =
    route.path === '/workbench' &&
    !s.user?.isStudent &&
    !s.user?.isAdmin &&
    !s.user?.isCoach &&
    !s.user?.directorModules.includes(moduleCode)
      ? '/reports'
      : route.path
  router.push({ path, query: { moduleCode, termId } })
}
</script>
<template>
  <section v-if="s.bootstrapFailed" class="min-h-screen grid place-items-center p-4">
    <div class="panel w-full max-w-sm space-y-4 text-center" role="alert">
      <h1 class="font-bold">身份同步或连接暂时异常</h1>
      <p class="text-sm text-slate-600">暂时无法验证身份，请检查网络后重试。</p>
      <button class="primary" @click="retry">重试连接</button>
    </div>
  </section>
  <section v-else-if="offlineStart" class="min-h-screen grid place-items-center p-4">
    <div class="panel w-full max-w-sm space-y-4 text-center">
      <strong class="text-indigo-600">尽心致胜</strong>
      <h1 class="font-bold">当前处于离线状态</h1>
      <p class="text-sm text-slate-600">联网后将自动重新加载。离线时无法查看学员数据或提交打卡。</p>
      <button class="primary" @click="retry">重新连接</button>
    </div>
  </section>
  <header
    v-if="main && s.user"
    class="[overflow-wrap:anywhere] md:sticky top-0 z-30 bg-white border-b border-slate-200 shadow-sm"
  >
    <div class="max-w-[1440px] mx-auto px-4 sm:px-6">
      <div class="flex flex-wrap items-center justify-between gap-3 py-2.5">
        <div class="flex items-center gap-4 flex-wrap min-w-0 max-w-full">
          <div class="flex min-w-0 items-center gap-2.5">
            <div
              class="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center font-bold text-sm shadow-sm shrink-0"
            >
              尽心
            </div>
            <div>
              <div class="text-sm font-bold tracking-tight text-slate-900 flex items-center gap-1.5">
                {{ s.title }}
              </div>
              <div class="text-[11px] text-slate-500" id="headerClockInfo">
                <template v-if="s.current"
                  >{{ s.current.name }} ({{ s.current.startDate }} ~ {{ s.current.endDate }} · 共{{
                    s.current.weekCount
                  }}周) ·
                  {{
                    week ? '当前' + week.weekLabel : s.today < s.current.startDate ? '待开学' : '已结束'
                  }}
                  · 北京时间 {{ weekday(s.today) }} {{ local(s.now).slice(11) }}</template
                ><template v-else>当前尚无活跃学期 · 请管理员在系统设定后台确认排期</template>
              </div>
            </div>
          </div>
          <nav
            class="flex items-center bg-slate-100 p-1 rounded-lg border border-slate-200/80 max-w-full overflow-x-auto"
          >
            <RouterLink
              v-for="n in nav"
              :key="n.path"
              :aria-label="n.label"
              :to="{ path: n.path, query: { moduleCode: s.code, termId: s.termId } }"
              class="px-3 py-1.5 rounded-md text-xs font-semibold transition whitespace-nowrap"
              :class="[
                s.personal && personalLinks.some((x) => x.path === n.path) ? 'hidden md:block' : '',
                route.path === n.path
                  ? 'bg-white text-indigo-700 shadow-sm ring-1 ring-slate-200/80'
                  : 'text-slate-600 hover:text-slate-900',
              ]"
              >{{ n.label }}</RouterLink
            >
          </nav>
          <div v-if="s.mixed" class="flex gap-1">
            <button
              :class="s.personal ? 'primary' : 'btn'"
              :aria-pressed="s.personal"
              @click="switchView(false)"
            >
              👤 本人视角</button
            ><button
              :class="s.personal ? 'btn' : 'primary'"
              :aria-pressed="!s.personal"
              @click="switchView(true)"
            >
              👁️ 督导视角
            </button>
          </div>
        </div>
        <div
          class="flex items-center gap-1.5 bg-slate-100/90 p-1 rounded-lg border border-slate-200 max-w-full overflow-x-auto shrink-0 whitespace-nowrap modules"
        >
          <template v-for="m in s.modules" :key="m.moduleCode">
            <button
              v-if="m.isEnabled"
              class="px-3 py-1 rounded-md text-xs font-semibold transition"
              :class="
                s.code === m.moduleCode
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-700 hover:bg-white'
              "
              @click="change(m.moduleCode)"
            >
              {{ m.moduleName }}
            </button>
            <button
              v-else-if="m.disabledTabDisplay === 'GRAY'"
              class="px-2.5 py-1 rounded-md text-xs font-medium text-slate-400 cursor-not-allowed flex items-center gap-1"
              @click="toast(m.moduleName + '暂未开放', 'warn')"
            >
              {{ m.moduleName
              }}<span class="text-[10px] px-1 rounded bg-slate-200/70 text-slate-400">未开</span>
            </button>
          </template>
        </div>
        <div class="flex gap-2 items-center text-xs flex-wrap sm:ml-auto">
          <span
            :class="s.user.avatarBg"
            class="w-8 h-8 rounded-full grid place-items-center font-bold text-white"
            >{{ s.user.displayName[0] }}</span><strong>{{ s.user.displayName }}</strong>
          <span v-if="s.user.isCoach" class="badge">教练</span
          ><span v-if="s.user.isAdmin" class="badge">管理员</span
          ><span
            v-for="m in s.modules.filter((m) => s.user?.directorModules.includes(m.moduleCode))"
            :key="m.moduleCode"
            class="badge"
            >{{ m.moduleName.replace('模块', '') }}总监</span
          ><span v-if="s.user.isStudent" class="badge">学员</span>
          <InstallButton />
          <RouterLink class="btn" :to="{ path: '/change-password', query: { redirect: route.fullPath } }"
            >修改密码</RouterLink
          ><button class="btn" @click="logout">退出登录</button>
        </div>
      </div>
    </div>
  </header>
  <main
    v-if="!s.bootstrapFailed"
    :class="main ? 'flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5' : ''"
  >
    <div
      v-if="main && s.terms.length > 1 && !['/admin', '/today'].includes(route.path)"
      class="text-right mb-2"
    >
      <select
        class="btn"
        aria-label="选择学期"
        :value="s.termId"
        @change="change(s.code, Number(($event.target as HTMLSelectElement).value))"
      >
        <option v-for="t in s.terms" :value="t.id" :key="t.id">
          {{ t.name }}{{ t.isCurrent ? ' · 当前' : ' · 只读' }}
        </option>
      </select>
    </div>
    <section v-if="main && route.path === '/session'" class="panel space-y-3">
      <h1 class="font-bold">已同步其他标签页的登录身份 · {{ s.user?.displayName }}</h1>
      <p>原页面已关闭，请从顶部导航选择要进入的页面。</p>
      <RouterLink class="primary" to="/reports">进入总报表</RouterLink>
    </section>
    <RouterView
      v-if="main || route.path === '/login' || route.path === '/change-password'"
      v-slot="{ Component }"
      ><component
        :is="Component"
        :key="route.path === '/admin' ? 'admin' : route.fullPath + '|' + s.code + '|' + s.termId"
    /></RouterView>
  </main>
  <nav
    v-if="main && s.personal"
    aria-label="学员导航"
    class="learner-nav md:hidden fixed bottom-0 inset-x-0 z-30 grid grid-cols-4 bg-white border-t shadow-lg"
  >
    <RouterLink
      v-for="l in personalLinks"
      :key="l.path"
      :to="{ path: l.path, query: { termId: s.termId, moduleCode: s.code } }"
      :aria-label="l.label"
      class="grid place-items-center py-2 text-xs font-semibold"
      :class="route.path === l.path ? 'text-indigo-700 bg-indigo-50' : 'text-slate-600'"
      ><span aria-hidden="true" class="text-xl">{{ l.icon }}</span
      >{{ l.label }}</RouterLink
    >
  </nav>
  <ReviewModal v-if="main && review" :context="review" @close="review = undefined" />
  <Teleport to="body"
    ><div
      class="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-[min(24rem,90vw)] pointer-events-none"
      role="status"
    >
      <div
        v-for="m in messages"
        :key="m.id"
        class="px-4 py-2.5 rounded-xl shadow-lg border text-white text-xs font-medium leading-relaxed fade-in"
        :class="m.color"
      >
        {{ m.text }}
      </div>
    </div></Teleport
  >
</template>
