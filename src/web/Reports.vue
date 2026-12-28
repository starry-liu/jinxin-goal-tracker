<script setup lang="ts">
import { watch, ref, computed, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { ReportPanoramaDTO as Report, MemberDTO, ReportWeekDTO } from '../shared/types'
import {
  request,
  download,
  toast,
  warn,
  useSession,
  pct,
  due,
  range,
  month,
  yearMonth,
  weekday,
  dateTime,
  tone,
} from './session'
import GrowthReport from './GrowthReport.vue'
const view = ref('action')
import { useReview, statuses } from './reviews'
import type { QueueCardDTO } from '../shared/types'
import Empty from './Empty.vue'
import Light from './Light.vue'
import Unlock from './Unlock.vue'
import Roster from './Roster.vue'
import LockPanel from './LockPanel.vue'
import Charts from './Charts.vue'
const s = useSession(),
  route = useRoute(),
  router = useRouter(),
  path = '/reports/' + s.code
const data = ref<Report>(),
  k = computed(() => data.value?.kpi),
  focus = computed(() => data.value?.focusWeek)
const charts = ref(true),
  single = ref(!!route.query.focusWeek),
  search = ref(''),
  light = ref(''),
  reason = ref(''),
  loading = ref(false),
  error = ref('')
const expanded = ref<string[]>([]),
  unlock = ref<MemberDTO>(),
  span = computed(() => (expanded.value.length ? 2 : 1))
type Group = keyof Report['execution']['groups']
const groups: Record<Group, string> = {
  submitted: '已交',
  overdue: '逾期未交',
  onboarding: '宽限待填',
  makeup: '已授权待补交',
  pending: '普通待交',
  excluded: '未参与',
}
const panel = ref(false),
  control = ref(false),
  group = ref<Group>()
const people = computed(() => data.value?.rows.map((r) => r.user) || [])
function choose(g: Group) {
  const clear = group.value === g
  filter()
  search.value = ''
  if (!clear) group.value = g
}
const rows = computed(
  () =>
    data.value?.rows.filter(
      (r) =>
        (!group.value || data.value?.execution.groups[group.value].includes(r.user.id)) &&
        (!light.value || light.value === r.focusWeek.light) &&
        (!reason.value || reason.value === r.focusWeek.reasonCode) &&
        [r.user.displayName, r.user.title].some((t) =>
          t.toLowerCase().includes(search.value.trim().toLowerCase()),
        ),
    ) || [],
)
const reasons = {
  PLAN_MISSING: '未交已锁',
  MAKEUP_WAIT: '待补交',
  PAST_OVERDUE: '往日逾期',
  TODAY_OVERDUE: '今日超时',
}
const badges = computed(() => [
  [
    'RED',
    focus.value?.sealedAt ? '🔴 未交' : '🔴 红灯异常',
    'border-rose-100 bg-rose-50/50 hover:bg-rose-50 text-rose-700',
  ],
  focus.value?.sealedAt
    ? ['ORANGE', '🟠 未全完成', 'border-orange-100 bg-orange-50/50 text-orange-700']
    : ['YELLOW', '🟡 黄灯待办', 'border-amber-100 bg-amber-50/50 text-amber-700'],
  [
    'GREEN',
    focus.value?.sealedAt ? '🟢 全部完成' : '🟢 绿灯达标',
    'border-emerald-100 bg-emerald-50/50 text-emerald-700',
  ],
])
function bar(p: number | null) {
  return !p
    ? 'bg-slate-300'
    : p >= 85
      ? 'bg-emerald-500'
      : p >= 50
        ? 'bg-indigo-500'
        : 'bg-amber-500'
}
function all() {
  expanded.value = k.value?.monthly.map((x) => x.yearMonth) || []
}
function toggle(m: string) {
  expanded.value = expanded.value.includes(m)
    ? expanded.value.filter((x) => x !== m)
    : [...expanded.value, m]
}
function filter(l = '', r = '') {
  group.value = undefined
  light.value = l
  reason.value = r
}
const scope = ref('history')
watch(scope, () => {
  const week = focus.value?.weekStart
  data.value = undefined
  void load(week)
})
const revision = ref(0)
let seq = 0
onBeforeUnmount(() => seq++)
async function load(week?: string) {
  if (!s.term || !s.code) return
  const id = ++seq
  loading.value = true
  error.value = ''
  try {
    const d = await request<Report>(path + '/panorama', 'GET', {
      termId: s.termId,
      scope: scope.value,
      focusWeek: week,
    })
    if (id !== seq) return
    if (!data.value) expanded.value = [d.focusWeek.yearMonth]
    revision.value++
    if (data.value?.focusWeek.weekStart !== d.focusWeek.weekStart) filter()
    data.value = d
  } catch (e) {
    if (id === seq) {
      error.value = '当前学期暂无该模块周历，或报表读取失败。'
      warn(e)
    }
  } finally {
    if (id === seq) loading.value = false
  }
}
watch(
  () => s.syncKey,
  () => load(focus.value?.weekStart),
)
// 零点后当天欠项转为往日欠项，包括次日为非执行日的情况。
const transitions = computed(() => {
  const times = new Set<number>()
  for (const w of data.value?.weekRules ?? []) {
    if (w.sealedAt) continue
    const monday = Date.parse(w.weekStart + 'T00:00+08:00')
    times.add(w.deadlineAt).add(w.weekLockAt)
    for (let i = 0; i < 7; i++) times.add(monday + i * 86400000)
    for (const d of w.dates) {
      const cutoff = Date.parse(d + 'T' + w.dailyCutoffTime + '+08:00')
      times.add(cutoff).add(cutoff - w.dailyWarnLeadMinutes * 60000)
    }
  }
  for (const r of data.value?.rows ?? []) {
    const end = r.focusWeek.unlockExpiresAt
    if (end != null) times.add(end).add(end - 4 * 3600000)
  }
  return [...times]
})
watch(
  () => s.now,
  (now, old) => {
    if (transitions.value.some((t) => t > old && t <= now)) void load(focus.value?.weekStart)
  },
)
void load(String(route.query.focusWeek || route.query.weekStart || '') || undefined)
function open(row: Report['rows'][number], w: ReportWeekDTO) {
  if (!row.canViewDetail) return toast('仅可查看本人或所辖学员明细', 'warn')
  router.push({
    path: '/workbench',
    query: { termId: s.termId, moduleCode: s.code, userId: row.user.id, weekStart: w.weekStart },
  })
}
async function csv() {
  const snapshot = single.value && focus.value?.sealedAt
  try {
    await download(
      path + (snapshot ? '/snapshots' : '/export.csv'),
      s.mod?.moduleName +
        (snapshot
          ? '_' + focus.value?.weekLabel + '_' + focus.value?.weekStart + '快照'
          : '_月度与周次完成度总表') +
        '.csv',
      {
        termId: s.termId,
        scope: scope.value,
        ...(snapshot
          ? { format: 'csv', weekStart: focus.value?.weekStart }
          : {
              keyword: search.value.trim(),
              focusWeek: focus.value?.weekStart,
              light: light.value,
              reason: reason.value,
            }),
      },
    )
    toast(snapshot ? '已导出该周封存快照' : '已导出全学期矩阵')
  } catch (e) {
    warn(e)
  }
}
function waiting(w: ReportWeekDTO, detail = false) {
  if (w.status !== 'UNLOCKED') return detail && w.status === 'LATE_LOCKED' ? '未交已锁定' : '未交'
  if (w.unlockKind === 'ONBOARDING') return detail ? '入学宽限待填' : '宽限待填'
  return detail ? '已解锁待补交' : '待补交'
}
function switchMode(value: boolean) {
  if (single.value && !value && focus.value?.weekStart !== s.term?.currentWeek?.weekStart)
    void load()
  single.value = value
}
const tabs = ['🗓️ 月度 + 每周全景矩阵', '📋 单周每日打卡督导明细']
const showReview = useReview(() => load(focus.value?.weekStart))
type Row = Report['rows'][number]
function history(w: ReportWeekDTO) {
  return (
    w.canViewDetail && !w.isFuture && !w.participating && (w.hasReflection || w.followupCount > 0)
  )
}
function review(r: Row, w = r.focusWeek) {
  const id = r.user.id
  showReview(
    r.user,
    {
      ...w,
      historyOnly:
        r.user.accountStatus !== 'ACTIVE' || r.user.memberStatus !== 'ACTIVE' || !r.user.isStudent,
    },
    () =>
      !!data.value?.rows.some(
        (x) =>
          x.user.id === id &&
          x.canViewDetail &&
          x.weeks.some(
            (cell) =>
              cell.weekStart === w.weekStart &&
              !cell.isFuture &&
              cell.participating === w.participating,
          ),
      ),
  )
}
const queue = computed(() => {
  const byId = new Map(data.value?.rows.map((r) => [r.user.id, r]))
  return data.value?.followupsQueue?.flatMap((q) => {
    const r = byId.get(q.userId)
    return r && r.canViewDetail ? [{ q, r }] : []
  })
})
function labels(q: QueueCardDTO, w: ReportWeekDTO) {
  const minutes = (ms: number) => Math.max(0, Math.ceil(ms / 60000))
  const daily = Date.parse(s.today + 'T' + focus.value!.dailyCutoffTime + '+08:00')
  const reasons = {
    OVERDUE_UNSUBMITTED: '逾期未交 ' + minutes(s.now - w.deadlineAt) + ' 分钟',
    MAKEUP_EXPIRING: '补交临期 · 剩 ' + minutes((w.unlockExpiresAt ?? s.now) - s.now) + ' 分钟',
    CONSECUTIVE_OVERDUE: '连续欠项 ' + q.consecutiveDays + ' 天',
    PAST_TASK_OVERDUE: '往日欠项 ' + q.overdueCount + ' 项',
    TODAY_CUTOFF_SOON: '今日临期 · 剩 ' + minutes(daily - s.now) + ' 分钟',
  }
  return q.reasons.map((k) => reasons[k])
}
</script>
<template>
  <div class="space-y-4 fade-in">
    <div class="actions">
      <button
        v-for="(name, key) in {
          action: '📊 行动执行（原全景报表）',
          outcomes: '🏆 成果进展',
          support: '🤝 待支持',
        }"
        v-show="key !== 'support' || s.inspect"
        :key="key"
        :class="view === key ? 'primary' : 'btn'"
        @click="view = key"
      >
        {{ name }}
      </button>
    </div>
    <div v-if="view !== 'support'" class="actions text-xs">
      <label
        >统计名单范围
        <select class="btn" v-model="scope">
          <option value="history">完整历史参训名单</option>
          <option value="active">仅当前在班学员</option>
        </select></label
      ><span v-if="data">截至 {{ data.asOfDate }} · {{ data.notice }}</span>
    </div>
    <GrowthReport
      :scope="scope"
      v-if="data && focus && view !== 'action' && (view !== 'support' || s.inspect)"
      :view="view"
      :key="view"
      :people="people"
      :week="focus.weekStart"
      :version="revision"
      @review="(id) => review(data!.rows.find((r) => r.user.id === id)!)"
    />
    <template v-else>
      <div
        class="flex flex-wrap items-center justify-between gap-3 bg-white px-5 py-3.5 rounded-xl border border-slate-200 shadow-sm"
      >
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <h1 class="text-base font-bold text-slate-900">
              {{ s.mod?.moduleName }} · 全员目标任务总报表
            </h1>
            <span class="text-xs px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium"
              >按当前可见启用学员汇总 ({{ k?.totalActiveStudents || 0 }}人)</span
            >
            <span
              v-if="focus?.extended"
              class="text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 font-medium"
              >本周已统一延期至 {{ dateTime(focus.deadlineAt) }}</span
            >
          </div>
          <p class="text-xs text-slate-500 mt-0.5">
            清晰总览各月任务完成度与每周执行明细；中途加入按个人实际可参与周数计分母，跨月周按周一归属。{{
              s.inspect
                ? '点击任意学员或周次单元格可直接进入该学员维护与复盘页面。'
                : '普通学员仅可点击本人进入工作台。'
            }}
          </p>
        </div>
        <div class="flex items-center gap-2 flex-wrap">
          <Roster @saved="load(focus?.weekStart)" />
          <button
            class="btn"
            v-if="s.user?.isAdmin || s.director"
            :disabled="!data"
            :title="!data ? '暂无执行周' : undefined"
            @click="panel = !panel"
          >
            🔒 锁定与特殊处理（本周执行管理）
          </button>
          <button
            class="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700"
            @click="charts = !charts"
          >
            {{ charts ? '收起趋势图表' : '展开月/周趋势图' }}</button><button
            class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-sm flex items-center gap-1.5"
            :disabled="!data || loading"
            @click="csv"
          >
            {{
              single && focus?.sealedAt
                ? '⬇ 导出历史单周快照 CSV'
                : group
                  ? '⬇ 导出全学期 CSV'
                  : '⬇ 导出当前范围 CSV'
            }}
          </button>
        </div>
      </div>
      <template v-if="data && k && focus">
        <section v-if="panel" class="panel space-y-3 text-xs">
          <div class="flex flex-wrap gap-2 items-center">
            <strong class="text-sm text-indigo-950"
              >{{ focus.weekLabel }} · {{ range(focus.weekStart) }}</strong
            >
            <span
              >正常计划截止
              {{
                data.execution.normalDeadlineAt == null
                  ? '原截止未知'
                  : dateTime(data.execution.normalDeadlineAt)
              }}</span
            >
            <span class="badge" v-if="data.execution.extendedDeadlineAt"
              >统一延期至 {{ dateTime(data.execution.extendedDeadlineAt) }}</span
            >
            <span>封周 {{ dateTime(data.execution.weekLockAt) }}</span>
          </div>
          <div class="grid grid-cols-2 md:grid-cols-6 gap-2">
            <button
              v-for="(label, g) in groups"
              :key="g"
              :class="group === g ? 'primary' : 'btn'"
              @click="choose(g)"
            >
              {{ label }} {{ data.execution.groups[g].length }} 人
            </button>
          </div>
          <div class="flex flex-wrap gap-2 items-center">
            <RouterLink
              class="btn"
              v-if="s.user?.isAdmin"
              :to="{ path: '/admin', query: { moduleCode: s.code, tab: 'modules' } }"
              >模块时间规则与本周统一延期 →</RouterLink
            >
            <RouterLink
              v-if="s.user?.isAdmin && data.execution.missingDirector"
              class="text-amber-700"
              to="/admin"
              >请先指派本板块总监 →</RouterLink
            >
            <span v-if="!data.term.isCurrent">非当前学期，只读</span
            ><span v-else-if="focus.sealedAt">本周已封存，请在工作台查看历史</span>
            <template v-else-if="s.director && people.length">
              <button class="primary" @click="control = true">
                手动锁定 / 开放学员修改 / 恢复默认
              </button>
              <template v-if="data.rows.some((r) => r.focusWeek.canUnlock)">
                <select
                  class="field !w-auto max-w-full"
                  aria-label="授权补交学员"
                  @change="
                    unlock = people.find(
                      (u) => u.id === Number(($event.target as HTMLSelectElement).value),
                    )
                    ;($event.target as HTMLSelectElement).value = ''
                  "
                >
                  <option value="">授权补交（12/24h）</option>
                  <option
                    v-for="r in data.rows.filter((x) => x.focusWeek.canUnlock)"
                    :key="r.user.id"
                    :value="r.user.id"
                  >
                    {{ r.user.displayName }}
                  </option>
                </select></template
              >
              <span v-else>暂无逾期未交学员</span></template
            ><span v-else>{{
              people.length ? '手动锁控与补交由对应板块总监操作' : '暂无启用学员'
            }}</span>
          </div>
          <LockPanel
            v-if="control"
            :week="focus"
            :users="people"
            @close="control = false"
            @saved="load(focus.weekStart)"
          />
        </section>
        <section class="panel p-3 text-xs" v-if="queue" aria-label="待跟进异常名单">
          <details v-if="queue.length" open>
            <summary class="font-bold text-rose-800 cursor-pointer">
              🚨 待跟进异常名单（按人聚合 · 共 {{ queue.length }} 人）
            </summary>
            <div class="grid sm:grid-cols-2 xl:grid-cols-3 gap-2 mt-3">
              <article
                v-for="{ q, r } in queue"
                :key="q.userId"
                class="rounded-lg border border-rose-100 p-3 space-y-2"
              >
                <div class="flex flex-wrap gap-1 items-center">
                  <b>{{ q.displayName }}</b><span
                    class="badge bg-rose-50 text-rose-800"
                    v-for="reason in labels(q, r.focusWeek)"
                    :key="reason"
                    >{{ reason }}</span
                  >
                </div>
                <p>{{ q.suggestedAction }}</p>
                <p class="text-slate-500">
                  {{ q.followupStatus ? statuses[q.followupStatus] : '未写评语' }} · 共
                  {{ q.followupCount }} 条
                </p>
                <div class="flex flex-wrap gap-1">
                  <button class="btn" @click="review(r)">
                    {{
                      s.director || s.user?.isCoach ? '💬 写评语 / 查看复盘' : '💬 查看评语 / 复盘'
                    }}
                  </button>
                  <button class="btn" @click="open(r, r.focusWeek)">进入工作台 →</button>
                  <button
                    class="btn text-rose-700"
                    v-if="s.director && r.focusWeek.canUnlock"
                    @click="unlock = r.user"
                  >
                    🔓 授权补交
                  </button>
                </div>
              </article>
            </div>
          </details>
          <p v-else>✅ 当前暂无待跟进异常学员</p>
        </section>
        <button v-if="group" class="badge" @click="filter()">
          清除筛选 · {{ groups[group] }} ✕
        </button>
        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3.5">
          <div
            class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm flex flex-col justify-between"
          >
            <div class="flex items-center justify-between">
              <h2 class="text-xs font-semibold text-slate-500">学期整体累计完成度</h2>
              <span
                class="text-[11px] px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold"
                >共{{ data.weekRules.length }}周 (已封{{
                  data.weekRules.filter((w) => w.sealedAt).length
                }}周)</span
              >
            </div>
            <div class="mt-2 flex items-baseline justify-between">
              <div class="text-2xl font-bold text-slate-900 tabular-nums">
                {{ pct(k.avgTermProgress) }}
              </div>
              <span class="text-xs text-slate-500"
                >启用学员 <strong>{{ k.totalActiveStudents }}</strong> 人</span
              >
            </div>
            <div class="mt-2.5 w-full bg-slate-100 h-2 rounded-full overflow-hidden">
              <div
                class="bg-indigo-600 h-full rounded-full transition-all"
                :style="{ width: (k.avgTermProgress || 0) + '%' }"
              ></div>
            </div>
            <div class="mt-2 text-[11px] text-slate-500 flex justify-between">
              <span>未到来周保留在分母中</span><span>纯总监不入表</span>
            </div>
          </div>
          <div
            class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm flex flex-col justify-between"
          >
            <div class="flex items-center justify-between">
              <h2 class="text-xs font-semibold text-slate-500">各月及月内周进度 (点击展开该月)</h2>
              <button
                class="text-[11px] font-semibold"
                @click="
                  () => {
                    switchMode(false)
                    all()
                  }
                "
              >
                全月展开
              </button>
            </div>
            <div class="mt-2 grid grid-cols-4 gap-1.5">
              <button
                v-for="m in k.monthly"
                :key="m.yearMonth"
                class="text-left p-1.5 rounded-lg border transition"
                :class="
                  expanded.includes(m.yearMonth)
                    ? 'border-indigo-500 bg-indigo-50/70 ring-1 ring-indigo-500'
                    : 'border-slate-200 hover:border-slate-300 bg-slate-50/60'
                "
                @click="
                  () => {
                    switchMode(false)
                    expanded = [m.yearMonth]
                  }
                "
              >
                <div
                  class="text-[11px] font-semibold text-slate-600 flex items-center justify-between"
                >
                  <span>{{ month(m.yearMonth) }}</span><span class="text-[10px] text-slate-400"
                    >{{ m.weeks.length }}周</span
                  >
                </div>
                <div class="text-xs font-bold text-slate-900 tabular-nums mt-0.5">
                  {{ m.weeks.every((w) => w.isFuture) ? '待开' : pct(m.progress) }}
                </div>
                <div class="mt-1 flex items-center gap-0.5">
                  <span
                    v-for="w in m.weeks"
                    :key="w.weekStart"
                    class="flex-1 h-2.5 rounded-sm bg-slate-200 overflow-hidden flex items-end"
                    :title="w.weekLabel + ' ' + pct(w.avgWeekProgress)"
                    ><span
                      v-if="!w.isFuture"
                      class="w-full"
                      :class="bar(w.avgWeekProgress)"
                      :style="{ height: Math.max(20, w.avgWeekProgress || 0) + '%' }"
                    ></span
                  ></span>
                </div>
              </button>
            </div>
          </div>
          <div
            class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm flex flex-col justify-between"
          >
            <div class="flex items-center justify-between">
              <h2 class="text-xs font-semibold text-slate-500">
                {{ focus.weekLabel }} ({{ range(focus.weekStart) }}) 概况
              </h2>
              <span
                class="text-[11px] px-2 py-0.5 rounded font-semibold"
                :class="
                  focus.sealedAt ? 'bg-slate-100 text-slate-700' : 'bg-emerald-50 text-emerald-700'
                "
                >{{ focus.sealedAt ? '历史快照' : k.isFuture ? '待开启' : '实时执行中' }}</span
              >
            </div>
            <div class="mt-2 grid grid-cols-2 gap-3">
              <div>
                <div class="text-[11px] text-slate-500">周平均行动完成度</div>
                <div class="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {{ pct(k.avgWeekProgress) }}
                </div>
              </div>
              <div class="border-l border-slate-100 pl-3">
                <div class="text-[11px] text-slate-500">
                  按时提交率 ({{ k.onTime }}/{{ k.due }})
                </div>
                <div class="text-xl font-bold text-indigo-600 tabular-nums mt-0.5">
                  {{ pct(k.onTimeRate) }}
                </div>
              </div>
            </div>
            <div class="mt-2 text-[11px] text-slate-500 flex flex-wrap gap-x-3">
              <span
                >应参与 <b>{{ k.participatingCount }}</b> 人</span
              ><span
                >未参与 <b>{{ k.nonParticipatingCount }}</b></span
              ><span v-if="k.lateMakeup" class="text-amber-700">补交 {{ k.lateMakeup }}</span
              ><span v-if="k.onboardingGrace" class="text-indigo-600"
                >宽限未到期 {{ k.onboardingGrace }} (暂不入分母)</span
              >
            </div>
          </div>
          <div
            class="bg-white rounded-xl border border-slate-200 p-4 shadow-sm flex flex-col justify-between"
          >
            <div class="flex items-center justify-between">
              <h2 class="text-xs font-semibold text-slate-500">
                {{ focus.weekLabel }} 状态灯分布 (点击筛选)
              </h2>
              <button
                class="text-[11px] text-indigo-600 font-semibold hover:underline"
                v-if="light"
                @click="filter()"
              >
                清除筛选</button
              ><span v-else class="text-[11px] text-slate-400">一人多异常仅计1次</span>
            </div>
            <div class="mt-2 grid grid-cols-3 gap-2">
              <button
                v-for="[l, name, color] in badges"
                :key="l"
                class="p-2 rounded-lg border text-left transition"
                :class="[color, light === l ? 'ring-1 ring-current' : '']"
                @click="filter(light === l ? '' : l)"
              >
                <div class="text-[11px] font-semibold">{{ name }}</div>
                <div class="text-lg leading-tight font-bold tabular-nums">
                  {{ k.lights[l] }} <span class="text-xs font-normal">人</span>
                </div>
              </button>
            </div>
            <div
              class="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]"
              v-if="!focus.sealedAt"
            >
              <span class="text-slate-400">红灯细分:</span
              ><button
                v-for="(n, r) in reasons"
                :key="r"
                class="px-1.5 py-0.5 rounded border"
                :class="
                  reason === r
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-white text-slate-600 border-slate-200 hover:border-rose-300'
                "
                @click="reason === r ? filter() : filter('RED', r)"
              >
                {{ n }}({{ k.reasonBreakdown[r] }})
              </button>
            </div>
            <div v-else class="mt-2 text-[11px] text-slate-500">
              封周快照固定为：未交(红) / 未全部完成(橙) / 全部完成(绿)
            </div>
          </div>
        </div>
        <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div
            class="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/60"
          >
            <div class="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
              <div class="inline-flex bg-slate-200/70 p-0.5 rounded-lg">
                <button
                  v-for="(tab, i) in tabs"
                  :key="tab"
                  class="px-3 py-1.5 rounded-md text-xs font-semibold transition"
                  :class="
                    single === !!i
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  "
                  @click="switchMode(!!i)"
                >
                  {{ tab }}
                </button>
              </div>
              <div
                v-if="!single"
                class="flex flex-wrap items-center gap-1 bg-white border border-slate-200 rounded-lg p-0.5"
              >
                <span class="text-[11px] text-slate-400 px-2">月内展开周列:</span
                ><button
                  v-for="m in k.monthly"
                  :key="m.yearMonth"
                  class="px-2.5 py-1 rounded text-xs font-medium"
                  :class="
                    expanded.includes(m.yearMonth)
                      ? 'bg-indigo-50 text-indigo-700'
                      : 'text-slate-600 hover:bg-slate-50'
                  "
                  @click="expanded = [m.yearMonth]"
                >
                  展开{{ month(m.yearMonth)
                  }}{{
                    m.yearMonth === s.term?.currentWeek?.yearMonth
                      ? '(当前)'
                      : m.weeks.every((w) => w.isFuture)
                        ? '(未到)'
                        : ''
                  }}</button
                ><button class="px-2.5 py-1 rounded text-xs font-medium" @click="all">
                  全部月份展开子周
                </button>
              </div>
              <label v-else class="flex items-center gap-1.5 flex-wrap"
                ><span class="text-xs text-slate-500 font-medium">选择检视周次:</span
                ><select
                  class="text-xs font-semibold border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white text-slate-800"
                  aria-label="选择单周督导周次"
                  :value="focus.weekStart"
                  @change="load(($event.target as HTMLSelectElement).value)"
                >
                  <option
                    v-for="w in data.weekRules.filter(
                      (w) => w.weekStart <= s.today || w.weekStart === focus?.weekStart,
                    )"
                    :key="w.weekStart"
                    :value="w.weekStart"
                  >
                    {{ w.weekLabel }} ({{ range(w.weekStart) }})
                    {{ w.sealedAt ? '历史快照' : '实时' }}
                  </option>
                </select></label
              >
            </div>
            <div class="flex items-center gap-2">
              <input
                class="text-xs px-3 py-1.5 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 w-48"
                v-model="search"
                type="search"
                placeholder="搜索学员姓名或岗位..."
                aria-label="搜索学员姓名或岗位"
              /><span class="text-xs text-slate-500"
                >显示 <strong>{{ rows.length }}</strong> / {{ k.totalActiveStudents }} 人</span
              >
            </div>
          </div>
          <Empty v-if="!data.rows.length" />
          <div v-else-if="!rows.length" class="p-10 text-center text-sm text-slate-500">
            当前筛选条件下暂无匹配学员
            <button
              class="text-indigo-600"
              @click="
                () => {
                  filter()
                  search = ''
                }
              "
            >
              点击重置筛选
            </button>
          </div>
          <div v-else-if="!single" class="overflow-x-auto">
            <table class="w-full text-left border-collapse text-xs">
              <thead>
                <tr class="bg-slate-50 border-b border-slate-200 text-slate-700">
                  <th
                    class="matrix-sticky-col py-3 px-4 font-semibold min-w-[184px] border-r border-slate-200 bg-slate-50 align-middle"
                    :rowspan="span"
                  >
                    学员 & 当前预警
                  </th>
                  <th
                    class="py-3 px-3 font-semibold text-center min-w-[98px] bg-slate-50/95 align-middle"
                    :rowspan="span"
                  >
                    学期总完成度
                    <div class="text-[10px] font-normal text-slate-400 mt-0.5">个人参与周分母</div>
                  </th>
                  <template v-for="m in k.monthly" :key="m.yearMonth">
                    <th
                      v-if="expanded.includes(m.yearMonth)"
                      class="py-2 px-3 border-l-2 border-r-2 border-t-2 border-indigo-200 border-t-indigo-500 bg-indigo-50/80 text-indigo-950"
                      :colspan="m.weeks.length + 1"
                    >
                      <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-1.5">
                          <span class="font-bold text-xs">📅 {{ yearMonth(m.yearMonth) }}</span
                          ><span class="text-[11px] font-medium text-indigo-700"
                            >(第{{ m.weeks[0].monthWeekNo }}~{{ m.weeks.at(-1)?.monthWeekNo }}周 ·
                            共{{ m.weeks.length }}周)</span
                          >
                        </div>
                        <button
                          class="px-2 py-0.5 rounded bg-white/90 hover:bg-white text-[11px] font-semibold text-indigo-700 border border-indigo-200 shadow-sm"
                          @click="toggle(m.yearMonth)"
                        >
                          收起为月内紧凑卡 ◀
                        </button>
                      </div>
                    </th>
                    <th
                      v-else
                      class="py-2.5 px-3 border-l border-slate-200 bg-slate-50/90 hover:bg-slate-100/80 transition align-middle min-w-[180px]"
                      :rowspan="span"
                    >
                      <div class="flex items-center justify-between gap-1.5">
                        <div class="text-left">
                          <div class="font-bold text-slate-800">
                            {{ yearMonth(m.yearMonth) }}
                            <span class="text-[10px] text-slate-500 font-normal"
                              >(第{{ m.weeks[0].monthWeekNo }}~{{
                                m.weeks.at(-1)?.monthWeekNo
                              }}周)</span
                            >
                          </div>
                          <div class="text-[10px] font-normal text-slate-400">
                            月完成度 + 月内各周进度
                          </div>
                        </div>
                        <button
                          class="px-1.5 py-0.5 rounded bg-white hover:bg-indigo-50 text-[10px] font-semibold text-indigo-600 border border-slate-200 shrink-0"
                          @click="toggle(m.yearMonth)"
                        >
                          展开 ▶
                        </button>
                      </div>
                    </th></template
                  >
                  <th
                    class="py-3 px-3 font-semibold text-right min-w-[112px] border-l border-slate-200 bg-slate-50 align-middle"
                    :rowspan="span"
                  >
                    操作
                  </th>
                </tr>
                <tr class="bg-slate-50 border-b border-slate-200 text-slate-600" v-if="span === 2">
                  <template
                    v-for="m in k.monthly.filter((m) => expanded.includes(m.yearMonth))"
                    :key="m.yearMonth"
                    ><th
                      class="py-2 px-2.5 font-bold text-center min-w-[88px] border-l-2 border-indigo-200 bg-indigo-50/50 text-indigo-950"
                    >
                      {{ month(m.yearMonth) }}总进度
                      <div class="text-[10px] font-normal text-indigo-600/80">
                        {{ m.weeks.length }}周
                      </div>
                    </th>
                    <th
                      v-for="w in m.weeks"
                      :key="w.weekStart"
                      class="py-2 px-2 font-semibold text-center min-w-[96px] border-l border-indigo-100"
                      :class="
                        w.weekStart === s.term?.currentWeek?.weekStart
                          ? 'bg-indigo-100/70 text-indigo-900'
                          : 'bg-indigo-50/25'
                      "
                    >
                      <div class="flex items-center justify-center gap-1">
                        W{{ w.monthWeekNo
                        }}<span
                          v-if="w.weekStart === s.term?.currentWeek?.weekStart"
                          class="px-1 py-0.2 rounded bg-indigo-600 text-white text-[10px]"
                          >本周</span
                        >
                      </div>
                      <div class="text-[10px] font-normal text-slate-500 mt-0.5">
                        {{ range(w.weekStart) }}
                      </div>
                    </th></template
                  >
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200 bg-white">
                <tr
                  v-for="r in rows"
                  :key="r.user.id"
                  class="hover:bg-slate-50/90 transition group"
                >
                  <td class="matrix-sticky-col py-3 px-4 border-r border-slate-200">
                    <div class="flex items-start gap-2.5">
                      <div
                        class="w-8 h-8 rounded-full text-white font-bold text-xs flex items-center justify-center shrink-0 mt-0.5 portrait"
                        :class="r.user.avatarBg"
                      >
                        {{ r.user.displayName[0] }}
                      </div>
                      <div class="min-w-0">
                        <div class="flex items-center gap-1.5 flex-wrap">
                          <button class="font-bold text-slate-900" @click="open(r, r.focusWeek)">
                            {{ r.user.displayName }}</button><span
                            class="text-[10px] px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-700 font-semibold"
                            v-if="s.user?.id === r.user.id"
                            >我</span
                          ><span
                            class="text-[10px] px-1.5 py-0.2 rounded bg-amber-100 text-amber-800 font-medium"
                            v-if="r.user.isDirector"
                            >总监兼学员</span
                          >
                        </div>
                        <div class="text-[11px] text-slate-500 truncate">
                          {{ r.user.title }}
                          <span
                            v-if="
                              r.user.memberStatus !== 'ACTIVE' ||
                              r.user.accountStatus === 'DISABLED'
                            "
                            class="badge"
                            >{{
                              r.user.memberStatus === 'EXITED'
                                ? '已退班'
                                : r.user.memberStatus === 'GRADUATED'
                                  ? '已毕业'
                                  : ''
                            }}
                            {{ r.user.accountStatus === 'DISABLED' ? '已停用' : '' }}</span
                          >
                        </div>
                        <div class="mt-1">
                          <Light :light="r.focusWeek.light" :label="r.focusWeek.label" />
                        </div>
                      </div>
                    </div>
                  </td>
                  <td class="py-3 px-3 text-center tabular-nums">
                    <div class="text-sm font-bold text-slate-900">{{ pct(r.termProgress) }}</div>
                    <div class="text-[10px] text-slate-500 mt-0.5">
                      参与 {{ r.termWeekCount }}/{{ data.weekRules.length }} 周
                    </div>
                  </td>
                  <template v-for="m in r.months" :key="m.yearMonth"
                    ><template v-if="expanded.includes(m.yearMonth)">
                      <td
                        class="py-3 px-2.5 text-center tabular-nums border-l-2 border-indigo-200/80 bg-indigo-50/25"
                      >
                        <div class="font-bold text-indigo-950 text-xs">
                          {{ !m.totalWeeks ? '未加入' : m.isFuture ? '待开(0%)' : pct(m.progress) }}
                        </div>
                        <div
                          class="w-14 mx-auto bg-white h-1.5 rounded-full overflow-hidden mt-1 border border-indigo-100"
                        >
                          <div
                            class="h-full rounded-full"
                            :class="bar(m.progress)"
                            :style="{ width: (m.progress || 0) + '%' }"
                          ></div>
                        </div>
                        <div class="text-[10px] text-indigo-700/80 mt-0.5">
                          {{
                            m.activeAvg != null && !m.isSealed
                              ? '已开' + pct(m.activeAvg)
                              : m.totalWeeks + '周分母'
                          }}
                        </div>
                      </td>
                      <td
                        v-for="w in r.weeks.filter((w) => w.yearMonth === m.yearMonth)"
                        :key="w.weekStart"
                        class="py-2.5 px-1.5 text-center border-l border-indigo-100/70"
                        :class="
                          w.weekStart === focus.weekStart ? 'bg-indigo-50/30' : 'bg-indigo-50/5'
                        "
                      >
                        <button
                          class="w-full py-1 px-1.5 rounded-lg border transition"
                          :aria-label="r.user.displayName + ' ' + w.weekLabel"
                          :class="[
                            r.canViewDetail ? 'hover:ring-2 hover:ring-indigo-400' : 'opacity-90',
                            !w.participating || w.isFuture
                              ? 'bg-white text-slate-400 border-dashed'
                              : tone(w.weekProgress),
                          ]"
                          @click="open(r, w)"
                        >
                          <span class="badge" v-if="w.revisionNo">已修订 v{{ w.revisionNo }}</span>
                          <div class="font-bold tabular-nums text-xs">
                            {{ pct(w.weekProgress) }}
                          </div>
                          <div class="mt-0.5 tabular-nums text-[10px]">
                            {{
                              !w.participating
                                ? '未参与'
                                : w.isFuture
                                  ? '待开启'
                                  : w.submitted
                                    ? w.done + '/' + w.total + '项' + (w.isLate ? ' · 补交' : '')
                                    : waiting(w)
                            }}
                          </div>
                        </button>
                        <button
                          v-if="history(w)"
                          class="badge mt-1 whitespace-normal"
                          @click="review(r, w)"
                        >
                          📝 查看历史复盘与评语 · 💬 {{ w.followupCount }}
                        </button>
                      </td></template
                    >
                    <td
                      v-else-if="!m.totalWeeks"
                      class="py-3 px-2.5 text-center border-l border-slate-200 text-slate-400"
                    >
                      — (未加入)
                      <div class="text-[10px] mt-0.5">
                        {{
                          r.weeks
                            .filter((x) => x.yearMonth === m.yearMonth)
                            .map((n) => 'W' + n.monthWeekNo + ':—')
                            .join(' · ')
                        }}
                      </div>
                    </td>
                    <td v-else class="py-2 px-2.5 border-l border-slate-200 align-middle">
                      <div
                        class="rounded-lg border border-slate-200/90 bg-slate-50/50 p-1.5 space-y-1.5"
                      >
                        <div class="flex items-center justify-between gap-2 px-0.5">
                          <span class="text-[11px] font-bold text-slate-800 tabular-nums"
                            >{{ month(m.yearMonth) }}总计
                            {{ m.isFuture ? '待开' : pct(m.progress) }}</span
                          >
                          <div
                            class="w-12 bg-slate-200/80 h-1.5 rounded-full overflow-hidden shrink-0"
                          >
                            <div
                              class="h-full rounded-full"
                              :class="bar(m.progress)"
                              :style="{ width: (m.progress || 0) + '%' }"
                            ></div>
                          </div>
                        </div>
                        <div
                          class="grid gap-1 whitespace-nowrap"
                          :style="{ gridTemplateColumns: 'repeat(' + m.weeks.length + ',1fr)' }"
                        >
                          <button
                            v-for="w in r.weeks.filter((w) => w.yearMonth === m.yearMonth)"
                            :key="w.weekStart"
                            class="py-0.5 px-1 rounded border text-center text-[10px] tabular-nums transition"
                            :aria-label="r.user.displayName + ' ' + w.weekLabel"
                            :class="
                              w.isFuture || !w.participating
                                ? 'bg-white border-dashed text-slate-400'
                                : tone(w.weekProgress)
                            "
                            @click="open(r, w)"
                          >
                            <span class="badge" v-if="w.revisionNo"
                              >已修订 v{{ w.revisionNo }}</span
                            >
                            <div class="font-semibold opacity-80">W{{ w.monthWeekNo }}</div>
                            <div class="font-bold">
                              {{
                                !w.participating
                                  ? '—'
                                  : w.isFuture
                                    ? '待开'
                                    : Math.round(w.weekProgress || 0) + '%'
                              }}
                            </div>
                          </button>
                        </div>
                      </div>
                    </td></template
                  >
                  <td class="py-3 px-3 text-right border-l border-slate-200 whitespace-nowrap">
                    <div class="flex flex-col items-end gap-1">
                      <button
                        v-for="w in r.weeks.filter(
                          (w) => history(w) && !expanded.includes(w.yearMonth),
                        )"
                        :key="w.weekStart"
                        class="badge"
                        @click="review(r, w)"
                      >
                        {{ w.weekLabel }} · 📝 查看历史复盘与评语 · 💬 {{ w.followupCount }}
                      </button>
                      <button
                        class="badge mr-1"
                        v-if="r.canViewDetail && r.focusWeek.participating && !r.focusWeek.isFuture"
                        @click="review(r)"
                      >
                        📝 {{ r.focusWeek.hasReflection ? '已复盘' : '心得' }} · 💬
                        {{ r.focusWeek.followupCount }}</button
                      ><button
                        v-if="r.canViewDetail"
                        class="px-2.5 py-1 rounded-md text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200 transition"
                        @click="open(r, r.focusWeek)"
                      >
                        {{
                          s.user?.id === r.user.id ? '进入我的工作台' : '查看维护/复盘 →'
                        }}</button
                      ><span v-else class="text-[11px] text-slate-400">明细受限</span
                      ><button
                        v-if="s.director && r.focusWeek.canUnlock"
                        class="px-2 py-0.5 rounded text-[11px] font-semibold bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200"
                        @click="unlock = r.user"
                      >
                        🔓 授权解锁补交
                      </button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="overflow-x-auto">
            <table class="w-full text-left border-collapse text-xs min-w-[1050px]">
              <thead>
                <tr class="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th
                    class="py-3 px-4 font-semibold max-sm:sticky max-sm:left-0 max-sm:z-10 max-sm:bg-slate-50 max-sm:min-w-[110px]"
                  >
                    学员
                  </th>
                  <th class="py-3 px-3 font-semibold">{{ focus.weekLabel }}状态灯</th>
                  <th class="py-3 px-3 font-semibold">计划提交结论</th>
                  <th
                    v-for="d in focus.dates"
                    :key="d"
                    class="py-3 px-2.5 font-semibold text-center border-l border-slate-200"
                  >
                    {{ weekday(d) }}
                    <div class="text-[10px] font-normal text-slate-400">{{ d.slice(5) }}</div>
                  </th>
                  <th class="py-3 px-3 font-semibold text-center border-l border-slate-200">
                    本周进度
                  </th>
                  <th class="py-3 px-3 font-semibold text-center">
                    {{ month(focus.yearMonth) }}进度
                  </th>
                  <th class="py-3 px-3 font-semibold text-center">学期累计</th>
                  <th class="py-3 px-4 font-semibold text-right">操作</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-200 bg-white">
                <tr v-for="r in rows" :key="r.user.id" class="hover:bg-slate-50 transition">
                  <td
                    class="py-3 px-4 font-bold text-slate-900 max-sm:sticky max-sm:left-0 max-sm:z-10 max-sm:bg-white max-sm:max-w-[120px] max-sm:shadow-sm"
                  >
                    {{ r.user.displayName }}
                    <div class="text-[11px] font-normal text-slate-500">
                      {{ r.user.title }}
                      <span
                        v-if="
                          r.user.memberStatus !== 'ACTIVE' || r.user.accountStatus === 'DISABLED'
                        "
                        class="badge"
                        >{{
                          r.user.memberStatus === 'EXITED'
                            ? '已退班'
                            : r.user.memberStatus === 'GRADUATED'
                              ? '已毕业'
                              : ''
                        }}
                        {{ r.user.accountStatus === 'DISABLED' ? '已停用' : '' }}</span
                      >
                    </div>
                  </td>
                  <td class="py-3 px-3">
                    <Light :light="r.focusWeek.light" :label="r.focusWeek.label" />
                  </td>
                  <td
                    class="py-3 px-3 tabular-nums"
                    :class="
                      !r.focusWeek.participating
                        ? 'text-slate-400'
                        : !r.focusWeek.submitted
                          ? 'text-rose-600'
                          : r.focusWeek.isLate
                            ? 'text-amber-700'
                            : 'text-emerald-700'
                    "
                  >
                    <template v-if="!r.focusWeek.participating">未参与该周</template>
                    <template v-else-if="r.focusWeek.submitted"
                      ><span v-if="r.focusWeek.revisionNo" class="badge"
                        >已修订 v{{ r.focusWeek.revisionNo }}</span
                      >
                      {{ r.focusWeek.isLate ? '逾期补交' : '按时已交' }}
                      <div class="text-[10px] text-slate-400">
                        {{ dateTime(r.focusWeek.submittedAt) }}
                      </div>
                    </template>
                    <template v-else-if="focus.sealedAt">封周未交</template>
                    <template v-else>
                      <span class="font-semibold">{{ waiting(r.focusWeek, true) }}</span>
                      <div class="text-[10px] text-slate-400">
                        截止
                        {{
                          dateTime(
                            r.focusWeek.status === 'UNLOCKED'
                              ? (r.focusWeek.unlockExpiresAt ?? r.focusWeek.deadlineAt)
                              : r.focusWeek.deadlineAt,
                          )
                        }}
                      </div>
                    </template>
                  </td>
                  <td
                    v-for="d in r.focusWeek.daily"
                    :key="d.taskDate"
                    class="py-2.5 px-2 text-center border-l border-slate-100"
                  >
                    <span
                      class="inline-block px-2 py-0.5 rounded text-[11px] tabular-nums"
                      :class="
                        d.status === 'DONE'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold'
                          : d.overdue || (r.focusWeek.isSealed && d.status === 'PENDING')
                            ? tone(0)
                            : d.status === 'PENDING'
                              ? tone(10)
                              : 'text-slate-400'
                      "
                      >{{
                        !r.focusWeek.participating
                          ? '—'
                          : d.exempt
                            ? '免做日'
                            : d.status === 'MISSING'
                              ? '未提交'
                              : !d.total
                                ? '0项'
                                : d.done +
                                  '/' +
                                  d.total +
                                  (d.status === 'DONE'
                                    ? ' ✓'
                                    : d.overdue || r.focusWeek.isSealed
                                      ? ' 逾期'
                                      : '')
                      }}</span
                    >
                  </td>
                  <td
                    class="py-3 px-3 text-center font-bold tabular-nums border-l border-slate-200"
                  >
                    {{ pct(r.focusWeek.weekProgress) }}
                    <p class="text-[11px] font-normal text-slate-500">{{ due(r.focusWeek) }}</p>
                  </td>
                  <td class="py-3 px-3 text-center font-semibold tabular-nums text-slate-700">
                    {{ pct(r.focusWeek.progress.monthProgress) }}
                  </td>
                  <td class="py-3 px-3 text-center font-semibold tabular-nums text-slate-700">
                    {{ pct(r.focusWeek.progress.termProgress) }}
                  </td>
                  <td class="py-3 px-4 text-right whitespace-nowrap">
                    <button v-if="history(r.focusWeek)" class="badge" @click="review(r)">
                      📝 查看历史复盘与评语 · 💬 {{ r.focusWeek.followupCount }}
                    </button>
                    <button
                      class="badge mr-1"
                      v-if="r.canViewDetail && r.focusWeek.participating && !r.focusWeek.isFuture"
                      @click="review(r)"
                    >
                      📝 {{ r.focusWeek.hasReflection ? '已复盘' : '心得' }} · 💬
                      {{ r.focusWeek.followupCount }}</button
                    ><button
                      v-if="r.canViewDetail"
                      class="px-2.5 py-1 rounded-md text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-200"
                      @click="open(r, r.focusWeek)"
                    >
                      查看维护/复盘 →</button
                    ><span v-else class="text-slate-400 text-[11px]">无权限</span>
                    <button
                      v-if="s.director && r.focusWeek.canUnlock"
                      class="btn block mt-1 text-rose-700"
                      @click="unlock = r.user"
                    >
                      🔓 授权解锁补交
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
        <Charts v-if="charts" :key="revision" :charts="data.charts" />
        <Unlock
          v-if="unlock"
          :user="unlock"
          :invalid="!data.rows.some((r) => r.user.id === unlock?.id && r.focusWeek.canUnlock)"
          :term-id="data.term.id"
          :week-start="focus.weekStart"
          @close="unlock = undefined"
          @saved="load(focus.weekStart)"
        />
      </template>
      <div class="panel" v-else-if="loading">正在读取报表…</div>
      <Empty v-else :text="error"
    /></template>
  </div>
</template>
