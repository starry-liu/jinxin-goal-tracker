<script setup lang="ts">
import { ref, computed } from 'vue'
import { useSession, toast, request, warn, local, dateTime, type Mod } from './session'
import type { Week, LayerLocks } from '../shared/types'
import Modal from './Modal.vue'
type Rules = Mod &
  import('../shared/types').RuleLockFields & {
    periodLocks: { termId: number; periodKey: string; lockAt: number; isTransition: boolean }[]
    missingDirector: boolean
    revision: number
    activeWeekdays: number[]
    requireDailyEachDay: boolean
    planRemindDay: number
    planRemindTime: string
    planDeadlineDay: number
    planDeadlineTime: string
    dailyCutoffTime: string
    dailyWarnLeadMinutes: number
    weekLockDay: number
    weekLockTime: string
    enableRemindNotify: boolean
    enableDeadlineNotify: boolean
    enableDailyNotify: boolean
    enableWeeklyNotify: boolean
  }
type Preview = {
  before?: Preview['people']
  syncedWeeks: string[]
  periodChanges: {
    periodKey: string
    termId: number
    before: number
    after: number
    pinned: boolean
    clearedTransition?: boolean
  }[]
  retained: {
    termId: number
    weekStart: string
    weekLabel: string
    affectedCount: number
    reason: 'SEALED' | 'WINDOW_OPEN' | 'HAS_PLAN' | 'LOCK_PAST'
  }[]
  old: Rules
  currentWeek?: Week
  previewVersion: string
  deadlineAt: number | null
  counts: { missing: number; submitted: number; unlocked: number }
  people: {
    isLate: boolean
    locks: LayerLocks
    blockedLevels: string[]
    personalDeadlineAt: number
    userId: number
    deadlineAt: number
    unlockExpiresAt: number | null
    displayName: string
    submitted: boolean
    status: string
  }[]
  affected: { weekLabel: string; weekStart: string; termId: number }[]
  next: Rules
}
const s = useSession(),
  cfg = ref<Rules & { currentWeek: Week | null }>(),
  preview = ref<Preview & { payload: object }>(),
  until = ref(''),
  code = ref(''),
  busy = ref(false)
const exact = ref<Record<string, string>>({}),
  initial = ref<Record<string, string>>({})
const periods = computed(() => (s.term ? ['', ...s.term.months] : []))
const upper = [
  { label: 'L1 学期总目标', key: 'term' },
  { label: 'L2 月目标', key: 'month' },
] as const
const clearTransitionLocks = ref(false),
  syncUnsealedWeeks = ref(false)
const retainedReasons = {
  LOCK_PAST: '新封周时间已到',
  SEALED: '已封存',
  WINDOW_OPEN: '已进入预填窗口',
  HAS_PLAN: '已有提前计划',
}
const alerts = {
  enableRemindNotify: '计划催填通知',
  enableDeadlineNotify: '截止锁定通报',
  enableDailyNotify: '每日检核日报',
  enableWeeklyNotify: '周末封周战报',
}
const days = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const url = '/admin/terms/' + s.termId + '/modules/'
function describe(r: Rules): Record<string, string> {
  const yes = (on: boolean) => (on ? '开启' : '关闭')
  return {
    模块状态: yes(r.isEnabled),
    未开顶栏: r.disabledTabDisplay === 'GRAY' ? '置灰' : '隐藏',
    执行日: r.activeWeekdays.map((n) => days[n - 1]).join('、'),
    填报要求: r.requireDailyEachDay ? '每日必填' : '全周至少一条',
    计划催填: days[r.planRemindDay - 1] + ' ' + r.planRemindTime,
    'L1 学期总目标':
      '排期第' + r.termLockWeekNo + '周 ' + days[r.termLockDay - 1] + ' ' + r.termLockTime,
    'L2 月目标':
      '排期第' + r.monthLockWeekNo + '周 ' + days[r.monthLockDay - 1] + ' ' + r.monthLockTime,
    'L3 周目标': days[r.weekGoalLockDay - 1] + ' ' + r.weekGoalLockTime,
    计划截止: days[r.planDeadlineDay - 1] + ' ' + r.planDeadlineTime,
    每日检核: r.dailyCutoffTime,
    黄灯提前量: r.dailyWarnLeadMinutes + ' 分钟',
    封周: days[r.weekLockDay - 1] + ' ' + r.weekLockTime,
    计划催填通知: yes(r.enableRemindNotify),
    截止锁定通报: yes(r.enableDeadlineNotify),
    每日检核日报: yes(r.enableDailyNotify),
    周末封周战报: yes(r.enableWeeklyNotify),
  }
}
const comparison = computed(() => {
  const p = preview.value
  if (!p) return []
  if (p.deadlineAt)
    return [
      {
        label: '本周截止',
        before: dateTime(p.currentWeek?.deadlineAt),
        after: dateTime(p.deadlineAt),
      },
    ]
  const before = describe(p.old)
  return Object.entries(describe(p.next)).map(([label, after]) => ({
    label,
    before: before[label],
    after,
  }))
})
let seq = 0
async function load(m: string) {
  const id = ++seq
  code.value = m
  try {
    const d = await request<NonNullable<typeof cfg.value>>(url + m)
    if (id !== seq) return
    clearTransitionLocks.value = syncUnsealedWeeks.value = false
    cfg.value = d
    initial.value = Object.fromEntries(
      periods.value.map((k) => {
        const x = d.periodLocks.find((p) => p.termId === s.term?.id && p.periodKey === k)
        return [k, x ? local(x.lockAt) : '']
      }),
    )
    exact.value = { ...initial.value }
    const w = d.currentWeek
    until.value = w
      ? local(Math.min(w.weekLockAt - 60000, Math.max(w.deadlineAt, s.now) + 86400000))
      : ''
  } catch (e) {
    warn(e)
  }
}
void load(s.code || 'career')
type Person = Preview['people'][number]
function grade(p: Person) {
  if (p.submitted) return p.isLate ? '补交' : '按时提交'
  return p.status === 'LATE_LOCKED' ? '逾期锁定' : p.status === 'UNLOCKED' ? '已解锁待填' : '待提交'
}
const impacts = computed(() => {
  const before = preview.value?.before
  if (!before) return []
  const old = new Map(before.map((p) => [p.userId, p]))
  const after = new Map(preview.value!.people.map((p) => [p.userId, p]))
  return Array.from(new Set([...old.keys(), ...after.keys()]), (id) => {
    const a = old.get(id),
      b = after.get(id)
    const from = a ? grade(a) : '未参与',
      to = b ? grade(b) : '未参与'
    const warning =
      from === to
        ? ''
        : to === '补交'
          ? '⚠️ 按时率下降'
          : to === '逾期锁定'
            ? '⚠️ 立即锁定'
            : from === '补交' && to === '按时提交'
              ? '✓ 按时率恢复'
              : from === '逾期锁定' && to === '待提交'
                ? '✓ 恢复按时填报'
                : ''
    const locks = (['L1', 'L2', 'L3', 'L4'] as const).map((k) => {
      const state = (p?: Person) => (!p ? '—' : p.locks[k].locked ? '锁定' : '开放')
      return k + ' ' + state(a) + (state(a) === state(b) ? '' : ' → ' + state(b))
    })
    return {
      id,
      name: (a ?? b)!.displayName,
      warning,
      locks,
      change: from === to ? to + '（保持不变）' : from + ' → ' + to,
    }
  })
})
async function trial(extension = false) {
  const d = cfg.value
  if (!d || busy.value || preview.value || code.value !== d.moduleCode) return
  if (
    !extension &&
    (!d.activeWeekdays.length ||
      (!d.isEnabled && !s.modules.some((m) => m.isEnabled && m.moduleCode !== d.moduleCode)))
  )
    return toast('至少保留一个开启模块和一个有效执行日', 'warn')
  const id = seq
  busy.value = true
  if (
    !extension &&
    (d.weekGoalLockDay > d.planDeadlineDay ||
      (d.weekGoalLockDay === d.planDeadlineDay && d.weekGoalLockTime > d.planDeadlineTime))
  ) {
    busy.value = false
    return toast('L3 周目标锁定时间不能晚于 L4 计划截止', 'warn')
  }
  const { currentWeek, periodLocks, missingDirector, ...rules } = d
  const changes = Object.fromEntries(
    periods.value
      .filter((k) => exact.value[k] !== initial.value[k])
      .map((k) => [k, exact.value[k] ? Date.parse(exact.value[k] + ':00+08:00') : null]),
  )
  const { ['']: termLockAt, ...monthLockOverrides } = changes
  const payload = extension
    ? {
        revision: d.revision,
        applyToCurrentWeek: true,
        deadlineAt: Date.parse(until.value + ':00+08:00'),
      }
    : {
        ...rules,
        clearTransitionLocks: clearTransitionLocks.value,
        syncUnsealedWeeks: syncUnsealedWeeks.value,
        termId: s.term?.id,
        termLockAt,
        monthLockOverrides,
        activeWeekdays: [...rules.activeWeekdays],
      }
  try {
    const path = url + d.moduleCode + '/preview'
    const [data, baseline] = await Promise.all([
      request<Preview>(path, 'POST', payload),
      !extension && syncUnsealedWeeks.value
        ? request<Preview>(path, 'POST', { ...payload, syncUnsealedWeeks: false })
        : undefined,
    ])
    if (id === seq) preview.value = { ...data, payload, before: baseline?.people }
  } catch (e) {
    warn(e)
  } finally {
    busy.value = false
  }
}
async function save() {
  const { next, payload, previewVersion } = preview.value!
  const m = next.moduleCode
  await request(url + m, 'PUT', { ...payload, previewVersion })
  toast(preview.value?.deadlineAt ? '周中延期已生效' : '时间规则已保存并热更新调度')
  await s.refresh()
  await load(m)
}
</script>
<template>
  <fieldset
    v-if="cfg"
    :disabled="busy || !!preview"
    class="min-w-0 grid grid-cols-1 lg:grid-cols-12 gap-4"
  >
    <form
      class="lg:col-span-8 bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4"
      @submit.prevent="trial()"
    >
      <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
        <div>
          <h2 class="text-sm font-bold text-slate-900">四模块独立时间周期、执行日与打卡规则设定</h2>
          <p class="text-xs text-slate-500 mt-0.5">
            每个模块拥有独立的有效执行日、催填/截止/日检核/封周时间与通知开关（配置版本 v{{
              cfg.revision
            }}）。
          </p>
        </div>
        <div class="flex items-center gap-1 bg-slate-100 p-1 rounded-lg flex-wrap">
          <button
            v-for="m in s.modules"
            :key="m.moduleCode"
            type="button"
            class="px-2.5 py-1 rounded-md text-xs font-semibold transition flex items-center gap-1"
            :class="
              code === m.moduleCode
                ? 'bg-white text-indigo-700 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            "
            @click="load(m.moduleCode)"
          >
            <span
              class="w-1.5 h-1.5 rounded-full"
              :class="m.isEnabled ? 'bg-emerald-500' : 'bg-slate-400'"
            ></span
            >{{ m.moduleName }}
          </button>
        </div>
      </div>
      <div
        class="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 text-xs"
      >
        <div class="flex items-center justify-between gap-1 flex-wrap">
          <div>
            <div class="font-bold text-slate-800">{{ cfg.moduleName }} 启用状态</div>
            <div class="text-[11px] text-slate-500">开启后学员可填报打卡并启动调度</div>
          </div>
          <button
            type="button"
            class="px-3 py-1.5 rounded-lg font-semibold"
            :class="
              cfg.isEnabled
                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                : 'bg-slate-800 text-white hover:bg-slate-900'
            "
            @click="cfg.isEnabled = !cfg.isEnabled"
          >
            {{ cfg.isEnabled ? '✓ 已启用 (点击关闭)' : '未启用 (点击开启)' }}
          </button>
        </div>
        <div
          class="flex items-center justify-between sm:border-l sm:border-slate-200 sm:pl-3 flex-wrap"
        >
          <div>
            <div class="font-bold text-slate-800">未启用时顶栏显示</div>
            <div class="text-[11px] text-slate-500">控制工作台与报表页顶栏 Tab</div>
          </div>
          <select
            class="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white font-medium"
            aria-label="未启用时顶栏显示策略"
            v-model="cfg.disabledTabDisplay"
          >
            <option value="GRAY">GRAY 置灰提示未开放</option>
            <option value="HIDDEN">HIDDEN 彻底隐藏</option>
          </select>
        </div>
      </div>
      <div class="space-y-3 text-xs">
        <div>
          <div class="block font-bold text-slate-800 mb-1.5">1. 每周有效执行日设定 (至少 1 天)</div>
          <div class="flex flex-wrap gap-2">
            <label
              v-for="(name, i) in days"
              :key="i"
              class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border cursor-pointer select-none transition"
              :class="
                cfg.activeWeekdays.includes(i + 1)
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-800 font-semibold'
                  : 'border-slate-200 bg-white text-slate-600'
              "
              ><input
                class="cfg-weekday-cb rounded text-indigo-600"
                type="checkbox"
                :value="i + 1"
                v-model="cfg.activeWeekdays"
              />{{ name }}</label
            >
          </div>
        </div>
        <div class="pt-1">
          <label class="block font-bold text-slate-800 mb-1.5" for="strategy"
            >2. 每日行动必填策略</label
          ><select
            id="strategy"
            class="w-full sm:w-96 border border-slate-300 rounded-lg px-3 py-2 bg-white font-medium"
            v-model="cfg.requireDailyEachDay"
          >
            <option :value="true">严格模式：每个有效执行日至少填报 1 条每日行动</option>
            <option :value="false">宽松模式：全周有效执行日内合计至少填报 1 条行动</option>
          </select>
        </div>
        <section class="space-y-3 border-t pt-4">
          <p
            class="hint"
            v-if="
              cfg.isEnabled &&
              !s.modules.find((m) => m.moduleCode === code && m.isEnabled && !m.isMissingDirector)
            "
          >
            请在成员页先指派有效总监，锁控与补交由板块总监负责。
          </p>
          <strong class="text-sm">四级自动锁定 · 北京时间</strong>
          <div
            v-if="cfg.periodLocks.some((p) => p.isTransition && p.termId === s.term?.id)"
            class="p-3 rounded-lg text-xs bg-amber-50 text-amber-900"
          >
            <p>发现旧版过渡锁，修改上方 L1/L2 默认时间也会自动清除对应过渡锁。</p>
            <label
              ><input type="checkbox" v-model="clearTransitionLocks" />
              一键清除全部过渡锁（按上方设定自动锁定）</label
            >
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <div v-for="item in upper" :key="item.key" class="bg-slate-50 rounded-lg p-3 text-xs">
              <b>{{ item.label }}</b>
              <div class="flex gap-1 items-center flex-wrap mt-2">
                排期第
                <input
                  type="number"
                  min="1"
                  class="field !w-16"
                  :aria-label="item.label + '排期周'"
                  v-model.number="cfg[`${item.key}LockWeekNo` as const]"
                />周
                <select
                  class="field !w-auto"
                  :aria-label="item.label + '星期'"
                  v-model="cfg[`${item.key}LockDay` as const]"
                >
                  <option v-for="(d, i) in days" :key="d" :value="i + 1">{{ d }}</option>
                </select>
                <input
                  type="time"
                  class="field !w-auto"
                  :aria-label="item.label + '时间'"
                  v-model="cfg[`${item.key}LockTime` as const]"
                />
              </div>
            </div>
            <label class="bg-slate-50 rounded-lg p-3"
              >L3 周目标
              <div class="flex flex-wrap gap-1">
                <select class="field !w-auto" aria-label="L3 星期" v-model="cfg.weekGoalLockDay">
                  <option v-for="(d, i) in days" :key="d" :value="i + 1">{{ d }}</option></select
                ><input
                  class="field !w-auto"
                  type="time"
                  aria-label="L3 时间"
                  v-model="cfg.weekGoalLockTime"
                /></div
            ></label>
            <div class="bg-slate-50 rounded-lg p-3 text-xs">
              <b>L4 每日行动</b>
              <p class="mt-3">
                跟随计划截止 · {{ days[cfg.planDeadlineDay - 1] }} {{ cfg.planDeadlineTime }}
              </p>
            </div>
          </div>
          <details v-if="s.term">
            <summary class="text-xs cursor-pointer font-semibold text-indigo-700">
              {{ s.term.name }} · 精确覆盖（清空恢复默认）
            </summary>
            <label v-for="k in periods" :key="k" class="flex items-center gap-2 flex-wrap mt-2"
              >{{ k || '本学期' }}
              <span
                v-if="
                  cfg.periodLocks.some(
                    (p) => p.periodKey === k && p.termId === s.term?.id && p.isTransition,
                  )
                "
                class="badge"
                >过渡锁</span
              >
              <input
                class="field sm:!w-auto min-w-0"
                type="datetime-local"
                v-model="exact[k]"
                :aria-label="(k || '学期') + '精确锁定'"
              /><button type="button" class="btn" @click="exact[k] = ''">清除</button></label
            >
          </details>
        </section>
        <div class="pt-2">
          <div class="block font-bold text-slate-800 mb-2">3. 每周四个核心时间周期</div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/50 space-y-1.5">
              <div class="font-bold text-slate-800">🔔 周计划催填时间 (plan_remind)</div>
              <div class="flex items-center gap-2">
                <select
                  class="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
                  aria-label="计划催填星期"
                  v-model="cfg.planRemindDay"
                >
                  <option v-for="(d, i) in days" :key="d" :value="i + 1">{{ d }}</option></select
                ><input
                  class="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white tabular-nums"
                  aria-label="计划催填时刻"
                  type="time"
                  required
                  v-model="cfg.planRemindTime"
                />
              </div>
              <div class="text-[11px] text-slate-400">
                仅提醒本周应交未交人员，宽限期内按个人截止计算。
              </div>
            </div>
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/50 space-y-1.5">
              <div class="font-bold text-slate-800">⏰ 周计划填报截止 (plan_deadline)</div>
              <div class="flex items-center gap-2">
                <select
                  class="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
                  aria-label="计划截止星期"
                  v-model="cfg.planDeadlineDay"
                >
                  <option v-for="(d, i) in days" :key="d" :value="i + 1">{{ d }}</option></select
                ><input
                  class="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white tabular-nums"
                  aria-label="计划截止时刻"
                  type="time"
                  required
                  v-model="cfg.planDeadlineTime"
                />
              </div>
              <div class="text-[11px] text-slate-400">
                到期未交自动置为 LATE_LOCKED，已提交计划结构定稿。
              </div>
            </div>
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/50 space-y-1.5">
              <div class="font-bold text-slate-800">🌙 每日打卡检核 & 黄灯提前预警</div>
              <div class="flex flex-wrap items-center gap-2 flex-wrap">
                <input
                  class="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white tabular-nums"
                  type="time"
                  aria-label="每日打卡检核截止"
                  required
                  v-model="cfg.dailyCutoffTime"
                /><span class="text-slate-500">提前</span
                ><input
                  class="w-16 border border-slate-300 rounded-lg px-2 py-1.5 bg-white tabular-nums"
                  aria-label="黄灯预警提前分钟数"
                  type="number"
                  min="0"
                  max="360"
                  required
                  v-model.number="cfg.dailyWarnLeadMinutes"
                /><span class="text-slate-500">分钟亮黄灯</span>
              </div>
              <div class="text-[11px] text-slate-400">
                过日截止亮红灯并生成日报，封周前仍可补勾。
              </div>
            </div>
            <div class="p-3 rounded-xl border border-slate-200 bg-slate-50/50 space-y-1.5">
              <div class="font-bold text-slate-800">🔒 周末终态封周快照时间</div>
              <div class="flex items-center gap-2 flex-wrap">
                <select
                  class="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white"
                  aria-label="周末封周星期"
                  v-model="cfg.weekLockDay"
                >
                  <option v-for="(d, i) in days" :key="d" :value="i + 1">{{ d }}</option>
                </select>
                <input
                  class="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white tabular-nums w-32"
                  list="locks"
                  aria-label="周末封周时刻"
                  v-model="cfg.weekLockTime"
                  required
                  pattern="([01][0-9]|2[0-3]):[0-5][0-9]|24:00"
                /><datalist id="locks">
                  <option value="24:00">次日00:00</option>
                  <option value="22:00" />
                  <option value="23:00" />
                </datalist>
              </div>
              <div class="text-[11px] text-slate-400">
                固化 weekly_snapshots，封周后不可修改或补勾。
              </div>
            </div>
          </div>
        </div>
        <div class="pt-2">
          <div class="block font-bold text-slate-800 mb-1.5">4. 企微自动化推送事件开关</div>
          <div class="flex flex-wrap gap-3">
            <label
              v-for="(label, key) in alerts"
              :key="key"
              class="inline-flex items-center gap-1.5"
              ><input type="checkbox" v-model="cfg[key]" />{{ label }}</label
            >
          </div>
        </div>
      </div>
      <div class="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
        <label class="text-xs text-indigo-800"
          ><input type="checkbox" v-model="syncUnsealedWeeks" />
          同步应用至当前未封存周及已有草稿周的时间节点（保留学员已填目标与任务）</label
        ><button
          class="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-sm"
          :disabled="busy || code !== cfg.moduleCode"
        >
          🔍 试算影响并保存 {{ cfg.moduleName }} 时间规则
        </button>
      </div>
    </form>
    <form
      class="lg:col-span-4 bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4 flex flex-col justify-between"
      @submit.prevent="trial(true)"
    >
      <div class="space-y-3">
        <div>
          <span
            class="text-[11px] px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold"
            >当周应急特例 (§2.5)</span
          >
          <h2 class="text-sm font-bold text-slate-900 mt-1.5">
            {{ cfg.moduleName }} · 本周统一延期
          </h2>
          <p class="text-xs text-slate-500 mt-1 leading-relaxed">
            仅开放未交者。已提交者的原截止、定稿时间、打卡与按时/补交结论保持不变。
          </p>
        </div>
        <div
          class="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-2"
          v-if="cfg.currentWeek"
        >
          <div class="flex justify-between">
            <span class="text-slate-500">{{ cfg.currentWeek.weekLabel }}有效截止：</span
            ><strong class="text-slate-900">{{ dateTime(cfg.currentWeek.deadlineAt) }}</strong>
          </div>
          <div class="flex justify-between">
            <span class="text-slate-500">周末终态封周边界：</span
            ><strong class="text-slate-900">{{ dateTime(cfg.currentWeek.weekLockAt) }}</strong>
          </div>
        </div>
        <p class="hint" v-else>暂无当前执行周</p>
        <p class="text-xs text-amber-800" v-if="cfg.currentWeek?.sealedAt">
          本周已封存，无法延期。
        </p>
        <label v-if="cfg.currentWeek" class="block"
          >推迟后的截止时间 (北京时间)<input
            type="datetime-local"
            class="field"
            required
            v-model="until"
            :max="local(cfg.currentWeek.weekLockAt - 60000)"
            :min="local(Math.max(cfg.currentWeek.deadlineAt, s.now) + 60000)"
        /></label>
      </div>
      <button
        class="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white text-xs font-bold shadow-sm transition"
        :disabled="
          busy ||
          !cfg.isEnabled ||
          !cfg.currentWeek ||
          !!cfg.currentWeek.sealedAt ||
          code !== cfg.moduleCode
        "
      >
        🔍 预览并执行本周统一延期
      </button>
    </form>
    <Modal
      v-if="preview"
      :title="
        preview.deadlineAt
          ? '周中延期影响试算预览'
          : '时间规则变更试算预览 · ' + preview.next.moduleName
      "
      :ok="preview.deadlineAt ? '确认应用周中延期并热更新调度' : '确认保存并热更新定时调度'"
      :save="save"
      @close="preview = undefined"
    >
      <div class="hint">
        {{ preview.next.moduleName }} · 规则 v{{ preview.old.revision }} → v{{
          preview.next.revision
        }}
        <p v-if="preview.deadlineAt">
          仅延期{{ preview.currentWeek?.weekLabel }}（周一
          {{ preview.currentWeek?.weekStart }}），保留入学豁免与更长的宽限。
        </p>
        <p v-else-if="preview.syncedWeeks.length" class="text-amber-800">
          同步将重算下列周的个人截止、锁定状态及按时成绩，保留已填目标与行动。
        </p>
        <p v-else>常规规则不改写已开放周的截止时间。</p>
      </div>
      <table class="w-full text-xs text-left tabular-nums">
        <thead class="bg-slate-50 text-slate-500">
          <tr>
            <th class="p-2">项目</th>
            <th class="p-2">变更前</th>
            <th class="p-2">变更后</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in comparison"
            :key="row.label"
            class="border-b border-slate-100"
            :class="row.before !== row.after ? 'bg-indigo-50 text-indigo-800 font-semibold' : ''"
          >
            <th scope="row" class="p-2">{{ row.label }}</th>
            <td class="p-2">{{ row.before }}</td>
            <td class="p-2">{{ row.after }}</td>
          </tr>
        </tbody>
      </table>
      <div class="text-xs space-y-1.5">
        <p class="font-bold">
          {{ preview.deadlineAt ? '沿用常规规则的周次（不延期）' : '新规则适用周次' }} · 共
          {{ preview.affected.length }} 周
        </p>
        <div class="flex flex-wrap gap-1">
          <span
            class="bg-slate-100 rounded px-1.5 py-1 tabular-nums"
            v-for="w in preview.affected"
            :key="w.termId + '-' + w.weekStart"
            >学期 #{{ w.termId }} · {{ w.weekLabel }} · {{ w.weekStart }}</span
          >
          <span v-if="!preview.affected.length">无适用周次</span>
        </div>
      </div>
      <section class="text-xs space-y-2">
        <template v-if="!preview.deadlineAt">
          <h4 class="font-bold">学期与月锁 · 原值 → 新值</h4>
          <p v-if="preview.syncedWeeks.length" class="hint">
            同步已有周（周一） {{ preview.syncedWeeks.join('、') }}
          </p>
          <p v-for="p in preview.periodChanges" :key="p.termId + p.periodKey">
            #{{ p.termId }} · {{ p.periodKey || '学期' }} {{ dateTime(p.before) }} →
            {{ dateTime(p.after) }}
            <b v-if="p.clearedTransition" class="text-amber-700"
              >将清除旧版过渡锁{{ p.pinned ? '' : '并启用新自动锁时间' }}</b
            >
            {{ p.pinned ? '已锁，保留' : '' }}
          </p>
          <h4 class="font-bold">保留原规则 {{ preview.retained.length }} 周</h4>
          <p v-for="w in preview.retained" :key="w.termId + w.weekStart">
            #{{ w.termId }} · {{ w.weekLabel }} {{ w.weekStart }} ·
            {{
              w.reason === 'HAS_PLAN' && preview.syncedWeeks.length
                ? '已有计划与新规则不兼容'
                : retainedReasons[w.reason]
            }}
            · {{ w.affectedCount }} 人
          </p></template
        >
        <section v-if="preview.before" class="space-y-2">
          <h4 class="font-bold">本周学员状态与成绩影响明细</h4>
          <p v-if="!impacts.length">本周暂无参与学员</p>
          <div
            v-for="u in impacts"
            :key="u.id"
            class="rounded-lg border p-2 break-words"
            :class="u.warning.startsWith('⚠') ? 'bg-amber-50 border-amber-300' : 'bg-slate-50'"
          >
            <b>{{ u.name }}</b> · {{ u.change }}
            <strong
              v-if="u.warning"
              :class="u.warning.startsWith('⚠') ? 'text-rose-700' : 'text-emerald-700'"
              >{{ u.warning }}</strong
            >
            <p class="text-xs text-slate-600 mt-1">{{ u.locks.join(' · ') }}</p>
          </div>
        </section>
        <h4 class="font-bold">本周名单 · 其中已解锁 {{ preview.counts.unlocked }} 人</h4>
        <p class="font-semibold text-amber-800">
          {{ preview.deadlineAt ? '受影响未交' : '未交' }} {{ preview.counts.missing }} 人
        </p>
        <div v-for="u in preview.people.filter((u) => !u.submitted)" :key="u.userId">
          {{ u.displayName }} ·
          {{
            u.status === 'UNLOCKED' ? '已解锁' : u.status === 'LATE_LOCKED' ? '逾期锁定' : '待提交'
          }}
          · 截止 {{ dateTime(u.unlockExpiresAt ?? u.deadlineAt) }}
          <template v-if="preview.deadlineAt">
            → {{ dateTime(u.personalDeadlineAt) }}
            <span v-if="u.blockedLevels.length" class="text-rose-700"
              >仍阻断 {{ u.blockedLevels.join('、') }}，请联系总监</span
            ></template
          >
        </div>
        <p class="font-semibold text-emerald-700">
          {{ preview.deadlineAt ? '不受影响已交' : '已交' }} {{ preview.counts.submitted }} 人
        </p>
        <p>
          {{
            preview.people
              .filter((u) => u.submitted)
              .map((u) => u.displayName)
              .join('、') || '无'
          }}
        </p>
      </section>
    </Modal>
  </fieldset>
</template>
