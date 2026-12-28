<script setup lang="ts">
import { useRoute } from 'vue-router'
import { computed, ref, onMounted } from 'vue'
import { futureStatus } from './planFeedback'

import CopyWeekModal from './CopyWeekModal.vue'
import { useReview, statuses } from './reviews'
import PlanModal from './PlanModal.vue'
import OutcomeButton from './OutcomeButton.vue'
import GoalListModal from './GoalListModal.vue'
import DailyPlanModal from './DailyPlanModal.vue'
import LockPanel from './LockPanel.vue'
import HistoryEditor from './HistoryEditor.vue'
import LayerState from './LayerState.vue'
import Light from './Light.vue'
import { request, toast, warn, useSession, weekday, due, pct, dateTime, range } from './session'
import type { WorkbenchWeekDTO as Week, UpperGoalsDTO } from '../shared/types'
const props = defineProps<{
  historyOnly?: boolean
  invalid?: boolean
  w: Week
  target: import('../shared/types').MemberDTO
  self: boolean
  days: number[]
  pending: boolean
  month: UpperGoalsDTO
}>()
const emit = defineEmits<{ refresh: []; upper: [ym: string | undefined, correct: boolean] }>()
const copy = ref(false)
const show = useReview(() => emit('refresh'))
function review() {
  const id = props.target.id,
    participating = props.w.participating,
    week = props.w.weekStart
  show(
    props.target,
    { ...props.w, historyOnly: props.historyOnly },
    () =>
      !props.invalid &&
      props.target.id === id &&
      props.w.weekStart === week &&
      props.w.participating === participating &&
      !props.w.isFuture,
  )
}
const highlight = defineModel<number>('highlight')
const s = useSession(),
  path = '/workbench/' + s.code,
  termId = s.termId
type Action = Week['dailyTasks'][number]
const mode = ref(''),
  busy = ref(false),
  control = ref(false),
  history = ref(false),
  correct = ref(false)
const id = ref<number>(),
  day = ref(''),
  baseWeek = ref<Week>()
function edit(kind: string, t?: Action, date?: string, goalId?: number) {
  preset.value = undefined
  id.value = t?.id ?? goalId
  day.value = t?.taskDate || date || ''
  baseWeek.value = JSON.parse(JSON.stringify(props.w))
  mode.value = kind
}
const invalidEditor = computed(
  () => props.invalid || props.w.weekStart !== baseWeek.value?.weekStart || !props.w.participating,
)
const goalEdit = computed(() =>
  correct.value ? props.w.locks.L3.canCorrect : props.w.locks.L3.canEdit,
)
const taskEdit = computed(() =>
  correct.value ? props.w.locks.L4.canCorrect : props.w.locks.L4.canEdit,
)
const editable = computed(() => goalEdit.value || taskEdit.value)
const allowed = computed(() => props.w.participation.editableDates)
const goals = computed(() => props.w.weekGoals.map((g, i) => ({ ...g, num: i + 1 })))
const route = useRoute(),
  preset = ref<number>()
function arrange(goal: number) {
  if (
    !props.self ||
    !taskEdit.value ||
    !goals.value.some((g) => g.id === goal && g.canArrangeAction)
  )
    return
  edit('task')
  preset.value = goal
}
onMounted(() => {
  if (route.query.weekStart === props.w.weekStart && route.query.arrange)
    arrange(Number(route.query.arrange))
})
const columns = computed(() =>
  props.days.map((n) => {
    const date = props.w.rule.dates.find((d) => (new Date(d).getUTCDay() || 7) === n) || ''
    const items = props.w.dailyTasks.filter((t) => t.taskDate === date)
    const tasks = items.filter(
      (t) =>
        (!props.pending || !t.isCompleted) &&
        (!highlight.value || t.weekGoalId === highlight.value),
    )
    const due = Date.parse(date + 'T' + props.w.rule.dailyCutoffTime + ':00+08:00')
    return {
      n,
      date,
      items,
      tasks,
      done: items.filter((t) => t.isCompleted).length,
      today: date === s.today,
      overdue: s.now >= due,
    }
  }),
)
function onToggle(event: Event, t: Action) {
  ;(event.target as HTMLInputElement).checked = t.isCompleted
  void check(t)
}
async function check(t: Action) {
  if (!props.self || busy.value) return
  if (!props.w.submitted) return toast('请先正式提交本周计划', 'warn')
  if (!t.canCheck)
    return toast(t.taskDate > s.today ? '禁止提前勾选未来执行日的任务' : '该任务已锁定', 'warn')
  const previous = t.isCompleted
  busy.value = true
  t.isCompleted = !previous
  try {
    const r = await request<{ revision: number; completedAt: number | null }>(
      path + '/daily-tasks/' + t.id + '/toggle',
      'PATCH',
      { termId, revision: props.w.revision, completed: !previous },
    )
    t.completedAt = r.completedAt
    props.w.revision = r.revision
    emit('refresh')
    toast(previous ? '已撤销完成勾选' : '打卡成功')
  } catch (e) {
    t.isCompleted = previous
    warn(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <tr v-if="!w.participating" :id="'week-' + w.weekStart" class="bg-slate-50/40 text-slate-400">
    <td class="p-3 border-r border-slate-200 align-top">
      <div class="flex items-center justify-between">
        <span class="font-bold text-slate-500"
          >第 {{ w.monthWeekNo }} 周 ({{ range(w.weekStart) }})</span
        ><span
          class="px-2 py-0.5 rounded-full bg-slate-200/70 text-slate-500 text-[10px] font-semibold"
          >未参与</span
        >
      </div>
      <div class="text-[11px] mt-1.5">
        该周未参与，免考核且不计入个人分母。
        <button
          v-if="!w.isFuture && (w.hasReflection || w.followupCount)"
          class="badge mt-2"
          @click="review"
        >
          📝 查看历史复盘与评语 · 💬 {{ w.followupCount }}
        </button>
        <details v-if="w.dailyTasks.length">
          <summary>查看原计划</summary>
          <p v-for="g in w.weekGoals" :key="g.id">{{ g.content }}</p>
          <p v-for="t in w.dailyTasks" :key="t.id">{{ t.taskDate }} · {{ t.content }}</p>
        </details>
      </div>
    </td>
    <td :colspan="days.length" class="p-3 text-center align-middle text-[11px] text-slate-400">
      — 未参与周次，无每日任务要求 —
    </td>
  </tr>
  <tr
    v-else
    :id="'week-' + w.weekStart"
    class="align-top hover:bg-slate-50/40 transition"
    :class="w.isCurrent ? 'bg-indigo-50/20' : 'bg-white'"
  >
    <td
      class="p-3 border-r border-slate-200"
      :class="w.isCurrent ? 'bg-indigo-50/35' : 'bg-slate-50/30'"
    >
      <div class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-1">
          <div class="flex items-center gap-1.5">
            <span class="font-bold text-slate-900 text-xs">W{{ w.monthWeekNo }}</span
            ><span class="text-[11px] text-slate-500 tabular-nums">{{ range(w.weekStart) }}</span
            ><span
              v-if="w.isCurrent"
              class="px-1.5 py-0.2 rounded bg-indigo-600 text-white text-[10px] font-bold"
              >本周</span
            >
          </div>
          <span
            class="text-xs font-bold tabular-nums"
            :class="
              w.isFuture
                ? 'text-slate-400'
                : (w.weekProgress || 0) >= 85
                  ? 'text-emerald-700'
                  : w.weekProgress
                    ? 'text-indigo-700'
                    : 'text-rose-600'
            "
            >{{ pct(w.weekProgress)
            }}{{ w.submitted ? ' (' + w.done + '/' + w.total + ')' : '' }}</span
          >
        </div>
        <div class="w-full bg-slate-200/80 h-1.5 rounded-full overflow-hidden">
          <div
            class="h-full rounded-full"
            :class="
              (w.weekProgress || 0) >= 85
                ? 'bg-emerald-500'
                : w.weekProgress
                  ? 'bg-indigo-500'
                  : 'bg-rose-400'
            "
            :style="{ width: (w.weekProgress || 0) + '%' }"
          ></div>
        </div>
        <p class="text-[11px] text-slate-500">{{ due(w) }}</p>
        <button
          class="btn"
          v-if="
            !w.isFuture && (s.features?.reflectionsEnabled || w.hasReflection || w.followupCount)
          "
          @click="review"
        >
          📝 {{ w.hasReflection ? '已复盘' : '本周心得复盘' }} · 💬 {{ w.followupCount }}条评语
          <span
            class="badge"
            v-if="w.latestFollowupStatus"
            :class="{
              'bg-amber-50 text-amber-700': w.latestFollowupStatus === 'FOLLOWING',
              'bg-emerald-50 text-emerald-700': w.latestFollowupStatus === 'RESOLVED',
            }"
            >{{ statuses[w.latestFollowupStatus] }}</span
          >
        </button>
        <div class="flex flex-wrap items-center gap-1">
          <Light :light="w.light" :label="w.label" /><span
            v-if="w.isSealed"
            class="text-[10px] px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-600 font-medium"
            >{{
              w.submission.submissionFinalStatus === 'ON_TIME'
                ? '按时封存'
                : w.submission.submissionFinalStatus === 'LATE_MAKEUP'
                  ? '补交封存'
                  : '未交封存'
            }}</span
          >
          <span v-else-if="w.submitted" class="text-[10px] text-slate-500">{{
            editable ? '已交可微调' : '已定稿'
          }}</span><span
            v-else-if="w.submission.status === 'UNLOCKED'"
            class="text-amber-700 text-[10px]"
            >{{ w.submission.unlockKind === 'ONBOARDING' ? '入学宽限' : '临时补交' }}至
            {{ dateTime(w.submission.unlockExpiresAt) }}</span
          >
        </div>
        <div class="text-[11px] text-slate-500">
          <span v-if="w.isFuture" class="badge">待执行 · {{ futureStatus(w) }}</span>
          <span v-if="w.revisionNo" class="badge">已修订 v{{ w.revisionNo }}</span>
          <p>
            个人截止 {{ dateTime(w.submission.deadlineAt) }} · 封周
            {{ dateTime(w.rule.weekLockAt) }}
          </p>
          <LayerState level="L3" :lock="w.locks.L3" /><LayerState level="L4" :lock="w.locks.L4" />
          <p v-if="w.permissions.blockedLevels.length && !w.isSealed" class="text-rose-700">
            缺项已锁 {{ w.permissions.blockedLevels.join('、') }}，请联系板块总监
          </p>
          <div class="flex flex-wrap gap-1 mt-1" v-if="s.director && s.term?.isCurrent">
            <button v-if="!w.isSealed" class="btn" @click="control = true">锁定与开放</button>
            <button
              v-if="w.locks.L3.canCorrect || w.locks.L4.canCorrect"
              class="btn"
              @click="correct = !correct"
            >
              {{ correct ? '结束总监修改' : '总监修改 / 补录' }}
            </button>
            <button v-if="w.permissions.canSubmitForUser" class="btn" @click="edit('behalf')">
              确认代为提交
            </button>
            <button
              v-if="w.permissions.canRevise && w.snapshotId"
              class="btn"
              @click="history = true"
            >
              历史修订
            </button>
            <p v-if="correct" class="hint">
              {{ target.displayName }} · {{ s.mod?.moduleName }} ·
              总监仅修改已锁层级，保存内容不代交
            </p>
          </div>
        </div>
        <details v-if="w.isSealed && w.snapshotId" class="text-xs">
          <summary class="cursor-pointer text-indigo-700">封存周的本期与本月承诺</summary>
          <template v-for="level in ['L1', 'L2'] as const" :key="level">
            <div
              v-for="g in level === 'L1' ? w.termGoals : w.monthGoals"
              :key="g.id"
              class="inset-card"
            >
              {{ level }} · {{ g.content }}
              <OutcomeButton
                :level="level"
                :period="level === 'L1' ? '' : w.yearMonth"
                :goal="g"
                :user-id="target.id"
                :invalid="invalid"
                @refresh="emit('refresh')"
              />
            </div>
          </template>
        </details>
        <div class="space-y-1.5 pt-1">
          <div
            v-for="g in goals"
            :key="g.id"
            class="p-2 rounded-lg border transition"
            :class="
              highlight === g.id
                ? 'border-indigo-600 bg-indigo-50 ring-1 ring-indigo-600'
                : 'border-slate-200/90 bg-white hover:border-indigo-300'
            "
          >
            <div class="flex items-start justify-between gap-1">
              <button
                class="text-left text-[11px] leading-snug text-slate-800 flex-1"
                @click="highlight = highlight === g.id ? undefined : g.id"
              >
                <span class="font-bold text-emerald-700 mr-1">本周承诺 #{{ g.num }}</span>
                <span class="font-medium">{{ g.content }}</span>
              </button>
              <template v-if="goalEdit"
                ><button
                  class="text-slate-400"
                  aria-label="编辑周目标"
                  @click="edit('goal', undefined, undefined, g.id)"
                >
                  ✎
                </button></template
              >
            </div>
            <OutcomeButton
              level="L3"
              :period="w.weekStart"
              :goal="g"
              :user-id="target.id"
              :invalid="invalid"
              @refresh="emit('refresh')"
            />
            <div
              class="mt-1 flex items-center justify-between text-[10px] text-slate-500 tabular-nums"
            >
              <button
                v-if="g.needsActionPlan && g.canArrangeAction && self"
                class="btn text-indigo-700"
                @click="arrange(g.id)"
              >
                尚未安排有效行动 · 去补排</button
              ><span v-else>{{ g.actionLinkLabel }}</span
              ><span v-if="g.nextStepNote">下一步 · {{ g.nextStepNote }}</span>
            </div>
          </div>
          <div
            v-if="!goals.length"
            class="p-2 rounded-lg border border-dashed border-slate-300 text-[11px] text-slate-400"
          >
            {{ !w.participating ? '未参与' : w.isFuture ? '可提前编排' : '暂未设定周目标' }}
          </div>
        </div>
        <div class="flex flex-wrap gap-1" v-if="!w.submitted && !w.isSealed">
          <button
            v-for="level in ['L1', 'L2'] as const"
            :key="level"
            class="badge"
            :disabled="!w.locks[level].canEdit && !w.locks[level].canCorrect"
            @click="
              emit('upper', level === 'L2' ? w.yearMonth : undefined, w.locks[level].canCorrect)
            "
          >
            {{ level === 'L1' ? '总目标' : Number(w.yearMonth.slice(5)) + '月目标' }}
            {{ (level === 'L1' ? month.termGoals : month.monthGoals).length ? '✓' : '待填' }}
          </button>
          <button class="badge" :disabled="!goalEdit" @click="edit('goal')">
            周目标 {{ goals.length ? '✓' : '待填' }}
          </button>
          <button class="badge" :disabled="!taskEdit" @click="edit('task')">
            每日行动
            {{ allowed.filter((d) => w.dailyTasks.some((t) => t.taskDate === d)).length }}/{{
              allowed.length
            }}天
          </button>
        </div>
        <div
          class="pt-1 flex flex-wrap items-center gap-1.5"
          v-if="editable || w.permissions.canSubmitWeek"
        >
          <button
            class="px-2 py-1 rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-semibold"
            v-if="goalEdit"
            @click="edit('goal')"
          >
            {{ goals.length ? '✎ 编辑本周目标' : '+ 添加本周目标' }}</button><button
            class="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold"
            v-if="taskEdit"
            @click="edit('task')"
          >
            ✎ 批量编排每日行动
          </button>
          <button
            class="btn"
            v-if="
              self &&
              !w.submitted &&
              !w.isSealed &&
              !correct &&
              goalEdit &&
              taskEdit &&
              w.weekNo > 1
            "
            @click="copy = true"
          >
            📋 复制上周计划
          </button>
          <template v-if="!correct && !w.submitted"
            ><button
              class="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold shadow-sm"
              v-if="w.permissions.canSubmitWeek"
              @click="edit('submit')"
            >
              确认本周承诺（正式提交）
            </button></template
          >
        </div>
        <div
          v-else-if="w.submission.status === 'LATE_LOCKED'"
          class="text-[11px] text-rose-600 font-semibold pt-0.5"
        >
          🔒 错过截止已锁，需板块总监授权补交
        </div>
      </div>
    </td>
    <template v-for="c in columns" :key="c.n"
      ><td
        v-if="!c.date || !w.participation.requiredDates.includes(c.date)"
        class="p-2 border-r border-slate-100 last:border-r-0 bg-slate-50/60 align-middle text-center"
      >
        <div class="text-[10px] text-slate-400 tabular-nums mb-1">{{ c.date.slice(5) }}</div>
        <span class="inline-block px-2 py-0.5 rounded bg-slate-200/60 text-slate-500 text-[10px]">{{
          !c.date ? '非执行日' : w.participating ? '免做日' : '未参与'
        }}</span>
        <p v-for="t in c.items" :key="t.id" class="text-xs text-slate-400">
          {{ t.content }} · 免做
        </p>
      </td>
      <td
        v-else
        class="p-2 border-r border-slate-100 last:border-r-0"
        :class="c.today ? 'bg-indigo-50/40 ring-1 ring-inset ring-indigo-300' : ''"
      >
        <div class="flex flex-col justify-between h-full space-y-1.5">
          <div class="space-y-1.5">
            <div
              class="flex items-center justify-between text-[10px] pb-1 border-b border-slate-100"
            >
              <span
                class="font-semibold tabular-nums"
                :class="c.today ? 'text-indigo-700 font-bold' : 'text-slate-500'"
                >{{ weekday(c.date) }} {{ c.date.slice(5) }} {{ c.today ? '今日' : '' }}</span
              ><span
                class="tabular-nums font-semibold"
                :class="
                  c.items.length && c.done === c.items.length
                    ? 'text-emerald-600'
                    : c.overdue
                      ? 'text-rose-600'
                      : 'text-slate-400'
                "
                >{{ c.done }}/{{ c.items.length }}</span
              >
            </div>
          </div>
          <div
            v-for="t in c.tasks"
            :key="t.id"
            class="p-2 rounded-lg border text-[11px] leading-snug space-y-1 shadow-sm"
            :class="
              t.isCompleted
                ? 'bg-emerald-50/35 border-emerald-200/90'
                : c.overdue
                  ? 'bg-rose-50/50 border-rose-300'
                  : 'bg-white border-slate-200'
            "
          >
            <div class="flex items-start gap-1.5">
              <input
                v-if="self"
                type="checkbox"
                class="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                :class="self ? 'cursor-pointer' : 'opacity-70'"
                :aria-label="'打卡任务 ' + t.content"
                :checked="t.isCompleted"
                :disabled="
                  t.lockReason === 'EXEMPT' ||
                  !self ||
                  busy ||
                  w.isSealed ||
                  !w.permissions.canCheckDaily
                "
                :aria-disabled="!t.canCheck"
                @change="onToggle($event, t)"
              /><span
                class="min-w-0 flex-1 [overflow-wrap:anywhere]"
                :class="
                  t.isCompleted ? 'line-through text-slate-500' : 'text-slate-800 font-medium'
                "
                >{{ t.content }}</span
              >
            </div>
            <div class="flex flex-wrap items-center justify-between gap-1 text-[10px] pt-0.5">
              <span
                v-if="t.weekGoalId"
                class="px-1 py-0.1 rounded bg-slate-100 text-slate-600 font-medium"
                >#目标{{ goals.find((g) => g.id === t.weekGoalId)?.num }}</span
              ><span v-else class="text-slate-300">—</span>
              <div class="flex items-center gap-1">
                <span v-if="t.isCompleted" class="text-emerald-700 font-semibold tabular-nums"
                  >✓{{ dateTime(t.completedAt).slice(-5) }}</span
                >
                <span
                  v-else-if="c.overdue || w.isSealed"
                  class="px-1 rounded bg-rose-100 text-rose-700 font-bold"
                  >{{ w.isSealed ? '未完成' : '逾期' }}</span><span
                  v-else-if="c.today"
                  class="text-amber-700 font-semibold"
                  >今日待办</span
                ><span v-else class="text-slate-400">待执行</span>
                <template v-if="taskEdit && allowed.includes(c.date)"
                  ><button
                    class="text-indigo-600 hover:underline ml-0.5"
                    :aria-label="'编辑行动 ' + t.content"
                    @click="edit('task', t)"
                  >
                    ✎
                  </button></template
                >
              </div>
            </div>
          </div>
          <div class="text-[11px] text-slate-300 text-center py-2" v-if="!c.tasks.length">
            {{ c.items.length ? '无匹配任务' : '暂无行动项' }}
          </div>
          <button
            v-if="taskEdit && allowed.includes(c.date)"
            class="w-full py-1 rounded border border-dashed border-slate-200 hover:border-indigo-400 hover:text-indigo-600 text-[10px] text-slate-400 transition"
            @click="edit('task', undefined, c.date)"
          >
            + 编排{{ weekday(c.date) }}行动
          </button>
        </div>
      </td></template
    >
  </tr>
  <CopyWeekModal
    v-if="copy"
    :w="w"
    :user-id="target.id"
    :invalid="invalid"
    @close="copy = false"
    @saved="emit('refresh')"
  />
  <LockPanel
    :invalid="invalid"
    v-if="control"
    :week="w.rule"
    :users="[target]"
    @close="control = false"
    @saved="emit('refresh')"
  />
  <HistoryEditor
    :invalid="invalid"
    v-if="history"
    :week="w"
    :target="target"
    @close="history = false"
    @saved="emit('refresh')"
  />
  <template v-if="mode && baseWeek">
    <GoalListModal
      v-if="mode === 'goal'"
      level="L3"
      :target="target"
      :invalid="invalidEditor"
      :correct="correct"
      :lock="w.locks.L3"
      :week="baseWeek"
      :task-edit="taskEdit"
      :items="baseWeek.weekGoals"
      :reference="month.monthGoals"
      :focus-id="id"
      :version="baseWeek.revision"
      @close="mode = ''"
      @saved="
        () => {
          highlight = undefined
          emit('refresh')
        }
      "
    />
    <DailyPlanModal
      v-else-if="mode === 'task'"
      :week="baseWeek"
      :target="target"
      :correct="correct"
      :disabled="!taskEdit"
      :invalid="invalidEditor"
      :preset="preset"
      :day="day"
      :focus-id="id"
      @close="mode = ''"
      @saved="emit('refresh')"
    />
    <PlanModal
      v-else
      submit
      :correct="mode === 'behalf'"
      :target="target"
      :invalid="invalidEditor"
      :disabled="mode === 'behalf' ? !w.permissions.canSubmitForUser : !w.permissions.canSubmitWeek"
      :title="mode === 'behalf' ? '确认代为提交' : '正式提交本周计划'"
      :ok="mode === 'behalf' ? '确认代为提交' : '确认正式提交'"
      :endpoint="'/week/' + baseWeek.weekStart + '/submit'"
      :payload="{
        revision: baseWeek.revision,
        ...(mode === 'behalf' ? { confirmSubmit: true } : {}),
      }"
      @close="mode = ''"
      @saved="emit('refresh')"
    >
      <p>{{ target.displayName }} · {{ baseWeek.weekLabel }} · 将提交已保存的四级计划。</p>
      <p v-for="g in baseWeek.weekGoals" :key="g.id">{{ g.content }}</p>
      <p v-for="t in baseWeek.dailyTasks" :key="t.id">{{ t.taskDate }} · {{ t.content }}</p>
    </PlanModal></template
  >
</template>
