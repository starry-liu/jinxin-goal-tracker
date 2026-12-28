<script setup lang="ts">
import { watch, computed, ref, nextTick, onMounted, onBeforeUnmount } from 'vue'
import axios from 'axios'
import { useRoute } from 'vue-router'
import {
  useSession,
  request,
  due,
  pct,
  month,
  yearMonth,
  tone,
  dots,
  toast,
  warn,
  problem,
} from './session'
import type { WorkbenchPanoramaDTO as Board, GoalDTO } from '../shared/types'
import ArchivedOutcomes from './ArchivedOutcomes.vue'
import Vision from './Vision.vue'
import OutcomeButton from './OutcomeButton.vue'
import Roster from './Roster.vue'
import LayerState from './LayerState.vue'
import LockPanel from './LockPanel.vue'
import WeekRow from './WeekRow.vue'
import Empty from './Empty.vue'
import GoalListModal from './GoalListModal.vue'
import Light from './Light.vue'
import Unlock from './Unlock.vue'
const route = useRoute(),
  s = useSession(),
  base = '/workbench/' + s.code,
  termId = s.termId
const unavailable = ref(false)
const board = ref<Board>(),
  loading = ref(false),
  error = ref(''),
  filter = ref(''),
  search = ref(''),
  unlock = ref(false)
const target = computed(() => board.value?.targetUser),
  self = computed(() => s.user?.id === target.value?.id)
const historyOnly = computed(() =>
  self.value
    ? !s.user?.isStudent ||
      s.isReadOnly ||
      s.termAccess?.memberStatus !== 'ACTIVE' ||
      !board.value?.term.isCurrent
    : !board.value?.switcher?.some((x) => x.id === target.value?.id),
)
const focus = computed(
  () =>
    board.value?.weeks.find((w) => w.isCurrent) ??
    board.value?.weeks.filter((w) => !w.isFuture).at(-1) ??
    board.value?.weeks[0],
)
const current = computed(() => focus.value?.yearMonth || '')
const expanded = ref<string[]>([]),
  first = ref(true),
  pending = ref(false),
  highlight = ref<number>()
const months = computed(() =>
  (board.value?.months || [])
    .map((m) => {
      const weeks = board.value!.weeks.filter((w) => w.yearMonth === m.yearMonth)
      const days = [
        ...new Set(weeks.flatMap((w) => w.rule.dates.map((d) => new Date(d).getUTCDay() || 7))),
      ].sort()
      return { ...m, weeks, days }
    })
    .sort((a, b) =>
      first.value
        ? Number(b.yearMonth === current.value) - Number(a.yearMonth === current.value)
        : 0,
    ),
)
const all = computed(() => months.value.every((m) => expanded.value.includes(m.yearMonth)))
const active = computed(
  () => board.value?.weeks.filter((w) => w.participating && !w.isSealed) || [],
)
const termLock = computed(() => active.value[0]?.locks.L1 || focus.value?.locks.L1)
function monthLock(key: string) {
  return (
    active.value.find((w) => w.yearMonth === key) ??
    board.value?.weeks.find((w) => w.yearMonth === key)
  )?.locks.L2
}
const editable = computed(
  () =>
    board.value?.months.filter(
      (m) =>
        active.value.some((w) => w.yearMonth === m.yearMonth) &&
        (termLock.value?.canEdit ||
          termLock.value?.canCorrect ||
          monthLock(m.yearMonth)?.canEdit ||
          monthLock(m.yearMonth)?.canCorrect),
    ) || [],
)
const warning = ref(false),
  records = ref(false),
  correction = ref(false)
const future = computed(() =>
  editable.value.find((m) => m.canEdit && m.isFuture && m.yearMonth !== current.value),
)
const lights = { ALL: '全部', RED: '🔴 异常', YELLOW: '🟡 待办', GREEN: '🟢 正常' }
const rank: Record<string, number> = { RED: 0, YELLOW: 1, ORANGE: 1, GREEN: 2 }
const list = computed(() =>
  !warning.value
    ? board.value?.switcher || []
    : [...(board.value?.switcher || [])].sort(
        (a, b) =>
          Number(b.id === s.user?.id) - Number(a.id === s.user?.id) ||
          (rank[a.light || ''] ?? 3) - (rank[b.light || ''] ?? 3),
      ),
)
const visible = computed(() =>
  list.value.filter(
    (u) =>
      (!filter.value || u.light === filter.value) &&
      u.displayName.toLowerCase().includes(search.value.trim().toLowerCase()),
  ),
)
const initialUserId = s.inspect && route.query.userId ? Number(route.query.userId) : undefined
watch(
  () => s.syncKey,
  () => {
    void load(target.value?.id ?? initialUserId)
  },
)
watch(
  () => s.now,
  (now, old) => {
    const crossed = (n?: number | null) => n != null && n > old && n <= now
    if (
      board.value?.weeks.some((w) =>
        [
          w.rule.weekLockAt,
          w.submission.deadlineAt,
          w.submission.unlockExpiresAt,
          Date.parse(w.weekStart + 'T00:00+08:00'),
          ...Object.values(w.locks).map((l) => l.nextChangeAt),
          ...w.rule.dates.flatMap((d) => [
            Date.parse(d + 'T00:00+08:00'),
            Date.parse(d + 'T' + w.rule.dailyCutoffTime + ':00+08:00'),
          ]),
        ].some(crossed),
      )
    )
      void s.calibrate()
  },
)
let seq = 0
async function load(userId?: number) {
  if (!s.term || !s.code || unavailable.value) return
  const id = ++seq
  loading.value = true
  error.value = ''
  try {
    if (userId && userId !== s.user?.id && !s.inspect) {
      unavailable.value = true
      return
    }
    const data = await request<Board>(base + '/panorama', 'GET', { termId, userId })
    if (id !== seq) return
    if (
      (userId != null && data.targetUser.id !== userId) ||
      (target.value && target.value.id !== userId && document.querySelector('[role=dialog]'))
    ) {
      unavailable.value = true
      return
    }
    const init = !board.value
    if (target.value?.id !== userId) highlight.value = undefined
    board.value = data
    const w = data.weeks.find(
      (w) => w.weekStart === (route.query.weekStart || route.query.focusWeek),
    )
    if (init) expanded.value = [w?.yearMonth || current.value]
    await nextTick()
    if (init && w) locate(w.weekStart)
    const pill = document.getElementById('student-' + data.targetUser.id)
    if (pill?.parentElement)
      pill.parentElement.scrollLeft = pill.offsetLeft - pill.parentElement.offsetLeft - 16
  } catch (e) {
    if (id === seq) {
      if (userId == null && !board.value && axios.isAxiosError(e) && e.response?.status === 404)
        return
      if (axios.isAxiosError(e) && [403, 404].includes(e.response?.status ?? 0))
        unavailable.value = true
      error.value = problem(e)
      warn(e)
    }
  } finally {
    if (id === seq) loading.value = false
  }
}
void load(initialUserId)
function change(id: number) {
  if (document.querySelector('[role=dialog]')) return
  if (id !== target.value?.id || loading.value) void load(id)
}
function step(delta: number) {
  const a = visible.value,
    i = a.findIndex((x) => x.id === target.value?.id)
  if (a.length)
    change(a[i < 0 ? (delta === 1 ? 0 : a.length - 1) : (i + delta + a.length) % a.length].id)
}
function key(e: KeyboardEvent) {
  if (
    !s.inspect ||
    s.personal ||
    e.altKey ||
    e.metaKey ||
    e.ctrlKey ||
    document.querySelector('[role=dialog]') ||
    (e.target as Element)?.closest('input,textarea,select,[contenteditable]')
  )
    return
  if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault()
    step(e.key === 'ArrowLeft' ? -1 : 1)
  }
}
onMounted(() => window.addEventListener('keydown', key))
onBeforeUnmount(() => {
  seq++
  window.removeEventListener('keydown', key)
})
function toggle(m: string) {
  expanded.value = expanded.value.includes(m)
    ? expanded.value.filter((x) => x !== m)
    : [...expanded.value, m]
}
function locate(n: string) {
  const row = document.getElementById('week-' + n)
  const top = document.querySelector('header')?.getBoundingClientRect().height || 0
  if (row) window.scrollBy({ top: row.getBoundingClientRect().top - top - 12, behavior: 'smooth' })
}
async function show(m: string, n: string) {
  if (!expanded.value.includes(m)) toggle(m)
  await nextTick()
  locate(n)
}
const owner = ref<Board['targetUser']>()
const moduleCode = s.code
const upper = ref<{ ym?: string; goals: GoalDTO[]; reference: GoalDTO[]; version: string }>()
function edit(ym?: string, correct = false) {
  const m = board.value?.months.find((x) =>
    ym ? x.yearMonth === ym : active.value.some((w) => w.yearMonth === x.yearMonth),
  )
  if (!target.value || !m) return
  owner.value = { ...target.value }
  correction.value = correct
  upper.value = {
    ym,
    goals: ym ? m.monthGoals : m.termGoals,
    reference: m.termGoals,
    version: ym ? m.monthGoalsVersion : m.termGoalsVersion,
  }
}
const upperLock = computed(() => (upper.value?.ym ? monthLock(upper.value.ym) : termLock.value))
</script>
<template>
  <div v-if="unavailable" class="panel">
    原学员已不可操作，请重新选择 <RouterLink class="btn" to="/reports">返回总报表</RouterLink>
  </div>
  <div
    v-show="!unavailable"
    class="space-y-3 fade-in [overflow-wrap:anywhere]"
    v-if="board && target && focus"
  >
    <div
      class="bg-white rounded-xl border border-indigo-200/90 shadow-sm px-3.5 py-2.5 space-y-2"
      v-if="s.inspect && !s.personal"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-xs font-bold text-indigo-950 flex items-center gap-1.5"
            ><span class="w-2 h-2 rounded-full bg-indigo-600"></span>督导视角 · 学员维护页快速切换
            ({{ visible.length }}人)</span
          >
          <Roster @saved="load(target.id)" /><button class="btn" @click="warning = !warning">
            排序：{{ warning ? '预警优先' : '自定义序' }} ⇅
          </button>
          <div class="flex items-center gap-1">
            <button
              class="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 disabled:opacity-40"
              @click="step(-1)"
            >
              ◀ 上一位</button
            ><button
              class="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 disabled:opacity-40"
              @click="step(1)"
            >
              下一位 ▶
            </button>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-1.5 flex-wrap">
          <button
            v-for="(name, l) in lights"
            :key="l"
            class="px-2 py-0.5 rounded text-[11px] font-semibold"
            :class="
              (filter || 'ALL') === l
                ? 'bg-slate-800 text-white'
                : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
            "
            @click="filter = l === 'ALL' ? '' : l"
          >
            {{ name }}({{ l === 'ALL' ? list.length : list.filter((x) => x.light === l).length }})
          </button>
          <input
            class="text-xs px-2.5 py-1 rounded-md border border-slate-200 w-28 focus:outline-none focus:ring-1 focus:ring-indigo-500 ml-1"
            type="search"
            placeholder="快搜姓名..."
            aria-label="快搜姓名"
            v-model="search"
          />
        </div>
      </div>
      <div class="flex items-center gap-2 overflow-x-auto pb-1 relative">
        <button
          v-for="u in visible"
          :id="'student-' + u.id"
          :key="u.id"
          class="shrink-0 px-2.5 py-1.5 rounded-lg border text-left transition flex items-center gap-2.5"
          :class="
            target.id === u.id
              ? 'border-indigo-600 bg-indigo-50/90 ring-1 ring-indigo-600 shadow-sm'
              : 'border-slate-200 bg-white hover:border-indigo-300 hover:bg-slate-50'
          "
          @click="change(u.id)"
        >
          <div class="relative">
            <div
              class="w-7 h-7 rounded-full text-white text-xs font-bold flex items-center justify-center"
              :class="u.avatarBg"
            >
              {{ u.displayName[0] }}
            </div>
            <span
              class="w-2.5 h-2.5 rounded-full ring-2 ring-white absolute -bottom-0.5 -right-0.5"
              :class="dots[u.light || ''] || 'bg-slate-300'"
            ></span>
          </div>
          <div>
            <div class="text-xs font-bold text-slate-900 flex items-center gap-1">
              {{ u.displayName }} {{ u.id === s.user?.id ? '★ (我)' : '' }}
            </div>
            <div class="text-[10px] text-slate-500 tabular-nums">
              本周 <strong>{{ pct(u.weekProgress) }}</strong> · {{ month(current) }}
              {{ pct(u.monthProgress) }} {{ u.hasReflection ? '📝' : '' }}
              {{ u.followupCount ? '💬' + u.followupCount : '' }}
            </div>
          </div>
        </button>
        <div v-if="!visible.length" class="text-xs text-slate-400 py-1">无匹配学员</div>
      </div>
    </div>
    <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      <div
        class="px-4 py-2.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2"
        :class="self ? 'bg-slate-50/80' : 'bg-indigo-950 text-white'"
      >
        <div class="flex flex-wrap items-center gap-2.5">
          <div
            class="w-9 h-9 rounded-lg text-white font-bold text-sm flex items-center justify-center shadow-sm shrink-0"
            :class="target.avatarBg"
          >
            {{ target.displayName[0] }}
          </div>
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <h1 class="text-sm sm:text-base font-bold">
                {{ target.displayName }} · 个人目标与每日任务全景工作台
              </h1>
              <span
                v-if="!self"
                class="px-2 py-0.5 rounded bg-indigo-500/30 border border-indigo-400/40 text-[11px] font-semibold text-indigo-100"
                >👁️
                {{
                  s.user?.isCoach
                    ? '教练巡检 · 目标只读，可写跟进评语'
                    : s.director
                      ? '总监巡检 · 仅修订已锁内容，禁止代勾'
                      : '管理员只读巡检'
                }}</span
              ><span
                v-else
                class="px-2 py-0.5 rounded bg-indigo-100 text-indigo-700 text-[11px] font-semibold"
                >{{
                  historyOnly ? '本人历史档案 · 只读' : '★ 我的工作台 (支持原位打卡与维护)'
                }}</span
              >
              <Light :light="focus.light" :label="focus.label" />
            </div>
            <div class="text-[11px] mt-0.5" :class="self ? 'text-slate-500' : 'text-indigo-200'">
              {{ target.title }} · {{ s.mod?.moduleName }} · {{ target.joinNote }}
            </div>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div class="flex items-center gap-1.5 text-xs tabular-nums flex-wrap">
            <span
              class="px-2.5 py-1 rounded-lg"
              :class="
                self ? 'bg-white border border-slate-200 text-slate-700' : 'bg-white/10 text-white'
              "
              >学期总进度 <b class="text-sm">{{ pct(board.termStat.progress) }}</b> ({{
                board.termStat.totalWeeks
              }}周)</span
            >
            <span
              class="px-2.5 py-1 rounded-lg"
              :class="
                self
                  ? 'bg-indigo-50 border border-indigo-200 text-indigo-900'
                  : 'bg-white/10 text-white'
              "
              >{{ month(current) }}
              <b>{{ pct(board.months.find((m) => m.yearMonth === current)?.progress) }}</b></span
            >
            <span
              class="px-2.5 py-1 rounded-lg"
              :class="
                self
                  ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                  : 'bg-white/10 text-white'
              "
              >{{ focus.weekLabel }} <b class="text-sm">{{ pct(focus.weekProgress) }}</b>
              <small>{{ due(focus) }}</small></span
            >
          </div>
          <button
            v-if="s.director && focus.permissions.canUnlock"
            class="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-600 text-white text-xs font-semibold shadow-sm"
            @click="unlock = true"
          >
            🔓 授权补交</button
          ><button
            v-if="!self && s.user?.isStudent"
            class="px-2.5 py-1 rounded-lg bg-white text-indigo-950 hover:bg-indigo-50 text-xs font-semibold"
            @click="change(s.user.id)"
          >
            ★ 切回我的工作台
          </button>
        </div>
      </div>
      <div class="px-4 py-2.5 bg-white flex flex-wrap items-center justify-between gap-2.5">
        <ArchivedOutcomes :key="target.id" :user-id="target.id" />
        <RouterLink
          v-if="s.features?.journeyEnabled"
          class="btn inline-block"
          :to="{
            path: '/reviews',
            query: { termId, moduleCode: s.code, userId: target.id, view: 'journey' },
          }"
          >查看{{ self ? '我的' : target.displayName + '的' }}成长历程 →</RouterLink
        ><Vision v-if="self && s.personal" :term-id="termId" />
        <div class="flex-1 min-w-[260px]">
          <div class="flex items-center gap-2 mb-1.5">
            <span class="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900"
              ><span
                class="w-5 h-5 rounded bg-slate-900 text-white text-[11px] flex items-center justify-center"
                >总</span
              >本期成果承诺 (第一级 · {{ board.termGoals.length }}/5 条)</span
            >
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
            <div
              class="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200/80 text-xs text-slate-800 flex items-start gap-1.5"
              v-for="(g, i) in board.termGoals"
              :key="g.id"
            >
              <span
                class="px-1.5 py-0.2 rounded bg-slate-800 text-white font-bold text-[10px] shrink-0 mt-0.5"
                >总目标 {{ i + 1 }}</span
              >
              <div class="min-w-0">
                <span class="font-medium leading-relaxed">{{ g.content }}</span><OutcomeButton
                  level="L1"
                  :goal="g"
                  :user-id="target.id"
                  :invalid="unavailable"
                  @refresh="load(target.id)"
                />
              </div>
            </div>
            <div v-if="!board.termGoals.length" class="text-xs text-rose-600 py-1">
              暂未设定本学期总目标（正式提交前必填）
            </div>
          </div>
        </div>
        <div>
          <LayerState v-if="termLock" level="L1" :lock="termLock" />
          <p class="text-[11px] text-slate-500">
            锁定后请联系本板块总监 ·
            {{ board.directors.map((d) => d.displayName).join('、') || '暂未指派，请联系管理员' }}
            <button
              v-if="!s.user?.isCoach && (s.director || self)"
              class="badge"
              @click="records = true"
            >
              查看授权记录
            </button>
          </p>
          <button class="btn" v-if="termLock?.canCorrect" @click="edit(undefined, true)">
            总监修改 / 补录学期目标
          </button>
        </div>
        <div
          class="flex flex-wrap items-center gap-2"
          v-if="self && (termLock?.canEdit || board.months.some((x) => x.canEdit))"
        >
          <button
            class="px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold"
            v-if="termLock?.canEdit"
            @click="edit()"
          >
            ✎ 编辑学期总目标</button
          ><button
            v-if="future"
            class="px-3 py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold"
            @click="edit(future.yearMonth)"
          >
            📅 提前设未到月目标
          </button>
        </div>
      </div>
    </div>
    <div
      class="flex flex-wrap items-center justify-between gap-2 bg-white px-3.5 py-1.5 rounded-xl border border-slate-200 shadow-sm text-xs"
    >
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="font-bold text-slate-700 mr-0.5">月模块：</span
        ><button
          v-for="m in board.months"
          :key="m.yearMonth"
          class="px-2 py-0.5 rounded-md border font-semibold transition flex items-center gap-1"
          :class="
            expanded.includes(m.yearMonth)
              ? 'bg-indigo-600 text-white border-indigo-600'
              : 'bg-white text-slate-600 border-slate-200'
          "
          @click="toggle(m.yearMonth)"
        >
          {{ month(m.yearMonth)
          }}{{ m.yearMonth === current ? '(当月)' : m.isFuture ? '(未到)' : '' }}
          <span class="text-[10px]">{{ expanded.includes(m.yearMonth) ? '▼' : '▶' }}</span>
        </button>
        <button
          class="px-2 py-0.5 rounded-md border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-semibold"
          @click="expanded = all ? [current] : months.map((x) => x.yearMonth)"
        >
          {{ all ? '仅展开当月' : '全部月份展开' }}</button><button
          class="px-2 py-0.5 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 font-medium"
          @click="first = !first"
        >
          排序：{{ first ? '当月置顶' : '时间序' }} ⇅
        </button>
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <button
          v-if="highlight"
          class="text-indigo-600 font-semibold underline"
          @click="highlight = undefined"
        >
          清除周目标高亮筛选</button
        ><label
          class="inline-flex items-center gap-1.5 text-slate-700 font-medium cursor-pointer select-none"
          ><input
            class="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            type="checkbox"
            v-model="pending"
          />仅看未完成 / 逾期任务</label
        >
      </div>
    </div>
    <div class="space-y-3">
      <section
        v-for="m in months"
        :key="m.yearMonth"
        class="bg-white rounded-xl border shadow-sm overflow-hidden"
        :class="
          m.yearMonth === current
            ? 'border-indigo-300 ring-1 ring-indigo-200/70'
            : m.isFuture
              ? 'border-dashed border-amber-300'
              : 'border-slate-200'
        "
      >
        <div
          class="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3"
          :class="
            m.yearMonth === current
              ? 'bg-indigo-50/70 border-b border-indigo-200/80'
              : m.isFuture
                ? 'bg-amber-50/40 border-b border-amber-200/70'
                : 'bg-slate-50/90 border-b border-slate-200/80'
          "
        >
          <div class="flex flex-wrap items-center gap-3 flex-1 min-w-[280px]">
            <div class="flex items-center gap-2 sm:shrink-0 flex-wrap">
              <button
                class="inline-flex items-center gap-1.5 text-sm font-bold text-slate-900 hover:text-indigo-700"
                @click="toggle(m.yearMonth)"
              >
                <span class="text-xs text-slate-500">{{
                  expanded.includes(m.yearMonth) ? '▼' : '▶'
                }}</span>
                📅 {{ yearMonth(m.yearMonth) }}
              </button>
              <span
                v-if="m.isSealed"
                class="px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-600 text-[10px] font-semibold"
                >已封存</span
              ><span
                v-else-if="m.isFuture"
                class="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 border border-amber-200 text-[10px] font-bold"
                >未到月</span
              ><span
                v-else-if="m.yearMonth === current"
                class="px-1.5 py-0.5 rounded bg-indigo-600 text-white text-[10px] font-bold"
                >当月执行中</span
              >
              <span
                class="px-2 py-0.5 rounded-md bg-white border border-slate-200/90 text-xs font-bold tabular-nums"
                >月完成度 {{ pct(m.progress) }}
                <span class="text-[10px] font-normal text-slate-500 ml-1"
                  >(已开周 {{ pct(m.activeAvg) }})</span
                ></span
              >
            </div>
            <LayerState
              v-if="monthLock(m.yearMonth)"
              level="L2"
              :lock="monthLock(m.yearMonth)!"
            /><button
              v-if="monthLock(m.yearMonth)?.canCorrect"
              class="btn"
              @click="edit(m.yearMonth, true)"
            >
              总监修改 / 补录 {{ month(m.yearMonth) }}目标
            </button>
            <div class="flex flex-wrap items-center gap-1.5 flex-1">
              <span class="text-[11px] font-bold text-slate-600 shrink-0">本月成果承诺</span
              ><span
                v-for="(g, i) in m.monthGoals"
                :key="g.id"
                class="inline-flex flex-wrap max-w-full items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-indigo-100 text-xs text-slate-800 shadow-sm"
                ><strong class="text-indigo-700">M{{ i + 1 }}.</strong>{{ g.content
                }}<OutcomeButton
                  level="L2"
                  :period="m.yearMonth"
                  :goal="g"
                  :user-id="target.id"
                  :invalid="unavailable"
                  @refresh="load(target.id)"
              /></span>
              <span class="text-xs text-slate-400 italic" v-if="!m.monthGoals.length"
                >暂未设定 {{ month(m.yearMonth) }}目标</span
              ><button
                v-if="monthLock(m.yearMonth)?.canEdit"
                class="px-2 py-0.5 rounded border border-indigo-200 bg-white hover:bg-indigo-50 text-[11px] font-semibold text-indigo-700"
                @click="edit(m.yearMonth)"
              >
                ✎ {{ (m.isFuture ? '提前设 ' : '编辑 ') + month(m.yearMonth) + '目标' }}
              </button>
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0 flex-wrap max-w-full">
            <div
              class="hidden sm:flex items-center gap-1 flex-wrap"
              v-if="!expanded.includes(m.yearMonth)"
            >
              <button
                v-for="w in m.weeks"
                :key="w.weekStart"
                class="px-1.5 py-0.5 rounded border text-[10px] font-semibold tabular-nums"
                :class="tone(w.isFuture ? null : w.weekProgress)"
                @click="show(m.yearMonth, w.weekStart)"
              >
                W{{ w.monthWeekNo }}
                {{ !w.participating ? '—' : w.isFuture ? '待开' : pct(w.weekProgress) }}
              </button>
            </div>
            <button
              class="px-2.5 py-1 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-[11px] font-semibold text-slate-700 shadow-sm"
              @click="toggle(m.yearMonth)"
            >
              {{ expanded.includes(m.yearMonth) ? '收起本月 ▲' : '展开月份 ▼' }}
            </button>
          </div>
        </div>
        <div v-if="expanded.includes(m.yearMonth)" class="overflow-x-auto">
          <table
            class="week-grid w-full text-left border-collapse text-xs table-fixed min-w-[1060px]"
            :style="{ minWidth: Math.max(1060, 260 + m.days.length * 150) + 'px' }"
          >
            <thead>
              <tr class="bg-slate-50/70 border-b border-slate-200 text-slate-600">
                <th class="py-2 px-3.5 font-bold w-[24%] border-r border-slate-200">
                  本周目标 (第三级) · 周完成进度与状态
                </th>
                <th
                  class="py-2 px-2.5 font-semibold text-center border-r border-slate-100 last:border-r-0"
                  v-for="d in m.days"
                  :key="d"
                >
                  周{{ '一二三四五六日'[d - 1] }} · 每日任务与打卡
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-200">
              <WeekRow
                v-for="w in m.weeks"
                :key="target.id + '-' + w.weekStart"
                :w="w"
                :target="target"
                :history-only="historyOnly"
                :invalid="unavailable"
                :days="m.days"
                :self="self"
                :month="m"
                @upper="edit"
                :pending="pending"
                v-model:highlight="highlight"
                @refresh="load(target.id)"
              />
            </tbody>
          </table>
        </div>
      </section>
    </div>
    <LockPanel
      v-if="records"
      :week="focus.rule"
      :users="[target]"
      read-only
      @close="records = false"
    />
    <GoalListModal
      v-if="upper && owner"
      :target="owner"
      :level="upper.ym ? 'L2' : 'L1'"
      :ym="upper.ym"
      :lock="upperLock!"
      :items="upper.goals"
      :reference="upper.reference"
      :version="upper.version"
      :correct="correction"
      :invalid="
        unavailable ||
        owner.id !== target.id ||
        moduleCode !== s.code ||
        termId !== s.termId ||
        !upperLock
      "
      @close="upper = undefined"
      @saved="load(target.id)"
    />
    <Unlock
      v-if="unlock"
      :invalid="unavailable || !focus.permissions.canUnlock"
      :user="target"
      :week-start="focus.weekStart"
      :term-id="termId"
      @close="unlock = false"
      @saved="load(target.id)"
    />
  </div>
  <div v-else-if="loading" class="panel">正在读取工作台…</div>
  <Empty v-else-if="!unavailable" :text="error" />
</template>
<style>
@media (max-width: 767px) {
  .week-grid,
  .week-grid tbody,
  .week-grid tr,
  .week-grid td {
    display: block;
    width: 100%;
    min-width: 0 !important;
    overflow-wrap: anywhere;
  }
  .week-grid thead {
    display: none;
  }
  .week-grid tbody {
    padding: 0.5rem;
    background: #f1f5f9;
  }
  .week-grid tr {
    border: 1px solid #cbd5e1;
    border-radius: 0.75rem;
    margin-bottom: 0.75rem;
    overflow: hidden;
  }
  .week-grid td {
    border-right: 0;
    border-top: 1px solid #e2e8f0;
    padding: 0.8rem;
  }
  .week-grid button {
    white-space: normal;
    max-width: 100%;
  }
  .week-grid input[type='checkbox'] {
    width: 1.25rem;
    height: 1.25rem;
  }
  .week-grid [class*='text-[1'] {
    font-size: 0.8rem;
  }
}
</style>
