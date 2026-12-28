<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { request, toast, warn, useSession, weekday, dateTime, pct, due, short } from './session'
import type { TodayDTO, TodayModuleDTO, TodayTaskDTO } from '../shared/types'
const completed = ref<string[]>([])
const exempt = ref<string[]>([])
const ordered = computed(() =>
  [...(data.value?.modules || [])].sort((a, b) => priority(a) - priority(b)),
)
function priority(m: TodayModuleDTO) {
  return m.todayTasks.some((x) => !x.isCompleted)
    ? 0
    : !m.submitted
      ? 1
      : m.overdueTasks.length
        ? 2
        : 3
}
function groups(m: TodayModuleDTO) {
  return [
    m.todayTasks.filter((x) => !x.isCompleted),
    m.overdueTasks,
    completed.value.includes(m.moduleCode) ? m.todayTasks.filter((x) => x.isCompleted) : [],
  ]
}
import Vision from './Vision.vue'
import SupportModal from './SupportModal.vue'
import { responses, results } from './growth'
const support = ref('')
import Empty from './Empty.vue'
import { useReview } from './reviews'
const s = useSession(),
  data = ref<TodayDTO>(),
  loading = ref(false),
  busy = ref<string[]>([]),
  failed = ref(false)
const levels = { L1: 'L1 总目标', L2: 'L2 月目标', L3: 'L3 周目标', L4: 'L4 每日行动' }
const nodes = {
  SUBMIT: '计划提交截止',
  MAKEUP: '补交窗口',
  ONBOARDING: '入学宽限',
  DAILY: '日检核截止',
  WEEK_LOCK: '周末封存',
}
function countdown(at: number) {
  const minutes = Math.ceil((at - s.now) / 60000)
  return minutes > 0
    ? '剩余 ' + Math.floor(minutes / 60) + '小时 ' + (minutes % 60) + '分钟'
    : '已逾期锁定'
}
const total = computed(() =>
  data.value?.modules.reduce(
    (a, m) => ({ done: a.done + m.todayStats.doneCount, count: a.count + m.todayStats.totalCount }),
    { done: 0, count: 0 },
  ),
)
let seq = 0
async function load() {
  const id = ++seq
  loading.value = true
  try {
    const termId = s.termId
    const r = await request<TodayDTO>('/today', 'GET', { termId })
    if (r.term?.id !== termId) {
      data.value = undefined
      failed.value = true
      return
    }
    const empty = await Promise.all(
      r.modules
        .filter((m) => m.nextDeadline?.type === 'ONBOARDING')
        .map(async (m) => {
          if (m.weekCommitments.length)
            return m.weekCommitments.every((g) => g.actionLinkState === 'INACTIVE')
              ? m.moduleCode
              : ''
          const w = await request<{ participation: { editableDates: string[] } }>(
            '/workbench/' + m.moduleCode,
            'GET',
            { termId, weekStart: m.weekStart },
          )
          return w.participation.editableDates.length ? '' : m.moduleCode
        }),
    )
    if (id === seq) exempt.value = empty
    if (id === seq) {
      data.value = r
      failed.value = false
    }
  } catch (e) {
    if (id === seq) {
      failed.value = true
      warn(e)
    }
  } finally {
    if (id === seq) loading.value = false
  }
}
void load()
watch([() => s.syncKey, () => s.today], () => load())
watch(
  () => s.now,
  (n, old) => {
    if (
      data.value?.modules.some(
        (m) => m.nextDeadline && m.nextDeadline.at > old && m.nextDeadline.at <= n,
      )
    )
      void load()
  },
)
const show = useReview(load)
function review(m: TodayModuleDTO) {
  show(
    s.user!,
    m,
    () =>
      !!data.value?.modules.some(
        (x) => x.moduleCode === m.moduleCode && x.weekStart === m.weekStart,
      ),
    m.moduleCode,
    data.value!.term!.id,
  )
}
const link = (m: TodayModuleDTO) => ({
  path: '/workbench',
  query: { moduleCode: m.moduleCode, termId: data.value?.term?.id, weekStart: m.weekStart },
})
async function toggle(e: Event, m: TodayModuleDTO, t: TodayTaskDTO) {
  const input = e.target as HTMLInputElement
  input.checked = t.isCompleted
  if (!t.canCheck || busy.value.includes(m.moduleCode) || !data.value?.term) return
  busy.value.push(m.moduleCode)
  try {
    await request('/workbench/' + m.moduleCode + '/daily-tasks/' + t.id + '/toggle', 'PATCH', {
      termId: data.value.term.id,
      revision: m.revision,
      completed: !t.isCompleted,
    })
    toast(t.isCompleted ? '已撤销完成勾选' : '打卡成功')
  } catch (e) {
    warn(e)
  } finally {
    await load()
    busy.value = busy.value.filter((x) => x !== m.moduleCode)
  }
}
</script>
<template>
  <div class="space-y-3 text-xs [overflow-wrap:anywhere]">
    <section
      class="rounded-xl p-4 bg-indigo-950 text-white flex flex-wrap items-center justify-between gap-2"
    >
      <div>
        <h1 class="font-bold text-base">
          ⚡ 今日有效行动 · 已完成 / 计划
          <span v-if="total" class="ml-2 tabular-nums">{{ total.done }} / {{ total.count }}</span>
        </h1>
        <p v-if="data" class="text-indigo-200 mt-1">
          北京时间 {{ data.today }} {{ weekday(data.today) }} ·
          {{ data.term?.name || '暂无活跃学期' }}
        </p>
      </div>
      <button class="btn" :disabled="loading" @click="load">↻ 刷新</button>
    </section>
    <Empty v-if="failed" text="今日行动读取失败，请刷新重试" />
    <Empty
      v-else-if="data && !data.modules.length"
      :text="data.term ? '本周暂无参与板块' : '当前尚无活跃学期，请联系管理员确认排期'"
    />
    <div v-else-if="data" class="grid md:grid-cols-2 items-start gap-3">
      <section
        v-for="m in ordered"
        :key="m.moduleCode"
        :data-module="m.moduleCode"
        class="panel min-w-0 p-3 space-y-3"
      >
        <div class="flex flex-wrap items-center justify-between gap-1">
          <RouterLink :to="link(m)" class="text-sm font-bold"
            >{{ m.moduleName }} · {{ m.weekLabel }}</RouterLink
          >
          <RouterLink :to="link(m)" class="text-indigo-700">进入工作台 →</RouterLink>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <b class="text-indigo-700">本周 {{ pct(m.weekProgress) }}</b
          ><span class="text-slate-500">{{ due(m) }}</span>
        </div>
        <div
          v-if="m.nextDeadline"
          class="rounded-lg p-2 space-y-1"
          :class="m.submitted ? 'bg-slate-50' : 'bg-amber-50 text-amber-900'"
        >
          <strong v-if="exempt.includes(m.moduleCode)">本周已无剩余执行日，确认后免考</strong
          ><strong v-else-if="!m.submitted">本周计划尚未正式提交</strong>
          <p>
            {{ nodes[m.nextDeadline.type] }} · {{ dateTime(m.nextDeadline.at).slice(5) }} ·
            {{ countdown(m.nextDeadline.at) }}
          </p>
          <p v-if="!exempt.includes(m.moduleCode) && m.nextDeadline.missingLevels.length">
            缺少 {{ m.nextDeadline.missingLevels.map((l) => levels[l]).join('、') }}
          </p>
          <p v-if="!exempt.includes(m.moduleCode) && m.nextDeadline.missingDates.length">
            缺失日期 {{ m.nextDeadline.missingDates.map(short).join('、') }}
          </p>
          <RouterLink v-if="!m.submitted" class="primary inline-block" :to="link(m)">{{
            exempt.includes(m.moduleCode) ? '去工作台确认免考' : '去工作台补齐并提交'
          }}</RouterLink>
        </div>
        <p v-else>本周已封存 · {{ m.submitted ? '只读' : '未提交' }}</p>
        <p v-if="exempt.includes(m.moduleCode)">确认前保留草稿</p>
        <p v-else-if="m.todayStats.status === 'EXEMPT'">今日免做</p>
        <p v-else-if="m.todayStats.status === 'NO_TASKS'">今日无排期行动</p>
        <p v-else-if="m.todayStats.status === 'MISSING'">待提交本周计划后开启打卡</p>
        <template v-for="(group, i) in groups(m)" :key="i">
          <template v-if="i === 2 && m.todayStats.doneCount">
            <p
              class="text-teal-800 font-bold"
              v-if="m.todayStats.doneCount === m.todayStats.totalCount"
            >
              今日行动全部完成
            </p>
            <button
              class="btn"
              :aria-expanded="completed.includes(m.moduleCode)"
              @click="
                completed = completed.includes(m.moduleCode)
                  ? completed.filter((x) => x !== m.moduleCode)
                  : [...completed, m.moduleCode]
              "
            >
              已完成 {{ m.todayStats.doneCount }} 项
              {{ completed.includes(m.moduleCode) ? '▴' : '▾' }}
            </button></template
          >
          <div v-if="group.length" class="space-y-2">
            <strong v-if="group === m.overdueTasks" class="text-rose-700"
              >往日未完成欠项（{{ group.length }} 项）</strong
            >
            <label
              v-for="t in group"
              :key="t.id"
              class="flex items-center gap-3 min-h-14 border rounded-lg p-3"
              :class="t.isCompleted ? 'bg-emerald-50 border-emerald-200' : 'bg-white'"
            >
              <input
                type="checkbox"
                class="size-6 shrink-0"
                :aria-label="'打卡 ' + t.content"
                :disabled="!t.canCheck || loading || busy.includes(m.moduleCode)"
                :checked="t.isCompleted"
                @change="toggle($event, m, t)"
              />
              <span class="min-w-0 space-y-1"
                ><span
                  class="block text-sm"
                  :class="{ 'line-through text-slate-500': t.isCompleted }"
                  >{{ t.content }}</span
                >
                <span v-if="t.weekGoalTitle" class="badge mr-1">{{ t.weekGoalTitle }}</span>
                <span class="font-normal text-slate-500">{{
                  t.isCompleted
                    ? '✓ ' + dateTime(t.completedAt).slice(-5)
                    : t.taskDate < data.today
                      ? short(t.taskDate) + ' ' + weekday(t.taskDate) + ' · 逾期未完'
                      : '待完成'
                }}</span></span
              >
            </label>
          </div></template
        >
      </section>
    </div>
    <template v-if="data?.term">
      <section class="panel space-y-3">
        <h2 class="font-bold text-base">本周承诺 · 行动进度与真实成果</h2>
        <div v-for="m in data.modules" :key="m.moduleCode" class="inset-card">
          <RouterLink :to="link(m)" class="actions justify-between"
            ><b>{{ m.moduleName }} · {{ short(m.weekStart) }} – {{ short(m.weekEnd) }}</b
            ><span
              >{{
                m.submitted
                  ? '已正式提交'
                  : exempt.includes(m.moduleCode)
                    ? '去确认免考 →'
                    : '去确认本周承诺 →'
              }}
              · {{ pct(m.weekProgress) }}</span
            ></RouterLink
          >
          <div class="rounded-full bg-slate-200 h-1.5">
            <div
              class="rounded-full bg-teal-500 h-full"
              :style="{ width: (m.weekProgress ?? 0) + '%' }"
            />
          </div>
          {{
            m.isSealed
              ? '已封存'
              : !m.todayStats.isRequired
                ? '今日免做'
                : m.todayStats.totalCount
                  ? '今日完成 ' + m.todayStats.doneCount + ' / ' + m.todayStats.totalCount
                  : '今日暂无行动'
          }}
          · {{ due(m) }}
          <article v-for="g in m.weekCommitments" :key="g.id" class="border-t py-2 space-y-1">
            <strong class="text-sm">{{ g.content }}</strong>
            <div class="actions">
              <RouterLink
                class="btn text-indigo-700"
                v-if="g.needsActionPlan && g.canArrangeAction"
                :to="{ path: '/workbench', query: { ...link(m).query, arrange: g.id } }"
                >尚未安排有效行动 · 去补排</RouterLink
              ><span v-else>{{ g.actionLinkLabel }}</span>
              <span class="badge">成果 · {{ results[g.outcomeStatus || 'UNRECORDED'] }}</span>
            </div>
            <p v-if="g.actualOutcome">{{ g.actualOutcome }}</p>
            <p v-if="g.nextStepNote">下一步 · {{ g.nextStepNote }}</p>
          </article>
        </div>
      </section>
      <details class="panel space-y-3">
        <summary class="cursor-pointer font-bold text-sm">本期承诺与个人愿景 ▾</summary>
        <RouterLink
          v-for="g in data.commitments"
          :key="g.id"
          class="block inset-card text-sm"
          :to="{ path: '/workbench', query: { moduleCode: g.moduleCode, termId: data.term.id } }"
          >{{ s.modules.find((m) => m.moduleCode === g.moduleCode)?.moduleName }} · {{ g.content }}
          <span class="badge">{{
            results[g.currentOutcome?.outcomeStatus ?? 'UNRECORDED']
          }}</span></RouterLink
        >
        <RouterLink v-if="!data.commitments.length" class="btn inline-block" to="/workbench"
          >去我的承诺设定本期目标 →</RouterLink
        >
        <Vision :term-id="data.term.id" />
      </details>
      <section class="panel space-y-2">
        <h2 class="font-bold text-base">我的成长 · 支持与回应</h2>
        <p v-if="data.supportSummary">
          待我回应 {{ data.supportSummary.pendingIncoming }} · 等待回复
          {{ data.supportSummary.pendingOutgoing }} ·
          {{
            data.supportSummary.latestPartnerResponse
              ? '最新回应 ' + responses[data.supportSummary.latestPartnerResponse]
              : '暂无伙伴回应'
          }}
        </p>
        <div class="actions">
          <button class="primary" v-if="s.features?.supportEnabled" @click="support = 'create'">
            申请支持</button
          ><button class="btn" @click="support = 'list'">查看详情 · 处理在途支持</button
          ><RouterLink v-if="s.features?.partnersEnabled" to="/team" class="btn">{{
            s.partnerLabel
          }}</RouterLink>
        </div>
      </section>
      <section class="panel space-y-2">
        <h2 class="text-base font-bold">本周成长复盘</h2>
        <button
          v-for="m in data.modules.filter(
            (x) =>
              s.features?.reflectionsEnabled ||
              x.reflectionSummary.hasReflection ||
              x.reflectionSummary.followupCount,
          )"
          :key="m.moduleCode"
          class="btn mr-2"
          @click="review(m)"
        >
          {{ m.moduleName }} ·
          {{
            m.reflectionSummary.hasReflection
              ? '已复盘'
              : s.features?.reflectionsEnabled
                ? '写复盘'
                : '查看反馈'
          }}
          · {{ m.reflectionSummary.followupCount }} 条反馈
        </button>
        <RouterLink class="block text-indigo-700" to="/reviews">进入成长复盘 →</RouterLink>
      </section>
      <section class="panel space-y-3" v-if="s.features?.momentsEnabled">
        <div class="actions justify-between">
          <h2 class="font-bold text-base">团队动态</h2>
          <RouterLink to="/team" class="btn">进入团队页 →</RouterLink>
        </div>
        <p v-if="!data.recentMoments?.length">还没有公开分享</p>
        <p v-for="x in data.recentMoments" :key="x.id">
          <b>{{ x.displayName }}</b> · {{ x.kind === 'MOMENT' ? '成长瞬间' : '团队贡献' }} ·
          {{ x.outcomeSummary }}
        </p>
      </section>
      <SupportModal
        v-if="support && s.current"
        :create="support === 'create'"
        @close="support = ''"
        @refresh="load"
      />
    </template>
  </div>
</template>
