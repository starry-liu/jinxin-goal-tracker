<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { request, toast, warn, useSession, weekday, dateTime, pct, due, short } from './session'
import type { TodayDTO, TodayModuleDTO, TodayTaskDTO } from '../shared/types'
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
    const r = await request<TodayDTO>('/today')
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
      !!data.value?.modules.some((x) => x.moduleCode === m.moduleCode && x.weekStart === m.weekStart),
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
          ⚡ 今日行动
          <span v-if="total" class="ml-2 tabular-nums">{{ total.done }} / {{ total.count }}</span>
        </h1>
        <p v-if="data" class="text-indigo-200 mt-1">
          北京时间 {{ data.today }} {{ weekday(data.today) }} · {{ data.term?.name || '暂无活跃学期' }}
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
        v-for="m in data.modules"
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
          <strong v-if="!m.submitted">本周计划尚未正式提交</strong>
          <p>
            {{ nodes[m.nextDeadline.type] }} · {{ dateTime(m.nextDeadline.at).slice(5) }} ·
            {{ countdown(m.nextDeadline.at) }}
          </p>
          <p v-if="m.nextDeadline.missingLevels.length">
            缺少 {{ m.nextDeadline.missingLevels.map((l) => levels[l]).join('、') }}
          </p>
          <p v-if="m.nextDeadline.missingDates.length">
            缺失日期 {{ m.nextDeadline.missingDates.map(short).join('、') }}
          </p>
          <RouterLink v-if="!m.submitted" class="primary inline-block" :to="link(m)"
            >去工作台补齐并提交</RouterLink
          >
        </div>
        <p v-else>本周已封存 · {{ m.submitted ? '只读' : '未提交' }}</p>
        <p v-if="m.todayStats.status === 'EXEMPT'">今日免做</p>
        <p v-else-if="m.todayStats.status === 'NO_TASKS'">今日无排期行动</p>
        <p v-else-if="m.todayStats.status === 'MISSING'">待提交本周计划后开启打卡</p>
        <template
          v-for="group in [m.todayTasks, m.overdueTasks]"
          :key="group === m.todayTasks ? 'today' : 'past'"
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
                ><span class="block text-sm" :class="{ 'line-through text-slate-500': t.isCompleted }">{{
                  t.content
                }}</span>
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
        <button class="btn" @click="review(m)">
          📝 周心得 / 评语 · {{ m.reflectionSummary.hasReflection ? '已复盘' : '未复盘' }} · 💬
          {{ m.reflectionSummary.followupCount }}
        </button>
      </section>
    </div>
  </div>
</template>
