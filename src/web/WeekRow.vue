<script setup lang="ts">
import { computed, ref } from 'vue'
import axios from 'axios'
import Modal from './Modal.vue'
import Light from './Light.vue'
import { request, toast, warn, useSession, weekday, pct, dateTime, range } from './session'
import type { WorkbenchWeekDTO as Week, UpperGoalsDTO } from '../shared/types'
const props = defineProps<{
  w: Week
  self: boolean
  days: number[]
  pending: boolean
  month: UpperGoalsDTO
}>()
const emit = defineEmits<{ refresh: [] }>()
const highlight = defineModel<number>('highlight')
const s = useSession(),
  path = '/workbench/' + s.code,
  termId = s.termId
type Action = Week['dailyTasks'][number]
const mode = ref(''),
  busy = ref(false),
  id = ref<number>(),
  content = ref(''),
  day = ref(''),
  goal = ref<number | null>(null)
const confirmIds = ref<number[]>([]),
  message = ref('')
const editable = computed(() => props.self && props.w.permissions.canEditWeekStructure)
const allowed = computed(() => props.w.participation.editableDates)
const goals = computed(() =>
  props.w.weekGoals.map((g, i) => {
    const tasks = props.w.dailyTasks.filter((t) => t.weekGoalId === g.id)
    return { ...g, num: i + 1, count: tasks.length, done: tasks.filter((t) => t.isCompleted).length }
  }),
)
const columns = computed(() =>
  props.days.map((n) => {
    const date = props.w.rule.dates.find((d) => (new Date(d).getUTCDay() || 7) === n) || ''
    const items = props.w.dailyTasks.filter((t) => t.taskDate === date)
    const tasks = items.filter(
      (t) =>
        (!props.pending || !t.isCompleted) && (!highlight.value || t.weekGoalId === highlight.value),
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
function edit(kind: string, task?: Action, date?: string, goalId?: number) {
  id.value = task?.id ?? goalId
  content.value = task?.content ?? props.w.weekGoals.find((x) => x.id === goalId)?.content ?? ''
  day.value = date || task?.taskDate || allowed.value[0]
  goal.value = task ? task.weekGoalId : (props.w.weekGoals[0]?.id ?? null)
  mode.value = kind
  confirmIds.value = []
  message.value = ''
}
const title = computed(
  () =>
    (
      ({
        goal: id.value ? '编辑周目标' : '新增第 ' + props.w.weekNo + ' 周核心目标',
        task: id.value ? '编辑每日行动项' : '新增每日行动计划 (第 ' + props.w.weekNo + ' 周)',
        removeGoal: '删除周目标',
        removeTask: '删除每日行动项',
        submit: '正式提交本周计划',
        draft: '保存草稿',
      }) as Record<string, string>
    )[mode.value],
)
const ok = computed(
  () =>
    (
      ({
        goal: id.value ? '保存修改' : '确认添加',
        task: id.value ? '保存修改' : '添加行动项',
        removeGoal: '确认删除',
        removeTask: '确认删除',
        submit: '确认正式提交',
        draft: '保存草稿',
      }) as Record<string, string>
    )[mode.value],
)
async function save() {
  const w = props.w,
    m = props.month
  const text = content.value.trim()
  if (['goal', 'task'].includes(mode.value) && !text) throw Error('请输入内容')
  const weekGoals: { id?: number; content: string }[] = w.weekGoals
    .filter((g) => mode.value !== 'removeGoal' || g.id !== id.value)
    .map((g) => ({ id: g.id, content: mode.value === 'goal' && g.id === id.value ? text : g.content }))
  if (mode.value === 'goal' && !id.value) weekGoals.push({ content: text })
  if (weekGoals.length > 10) throw Error('单周目标上限为 10 条')
  const tasks: { id?: number; content: string; weekGoalId: number | null; taskDate: string }[] =
    w.dailyTasks
      .filter(
        (t) => allowed.value.includes(t.taskDate) && (mode.value !== 'removeTask' || t.id !== id.value),
      )
      .map((t) =>
        mode.value === 'task' && t.id === id.value
          ? { id: t.id, content: text, weekGoalId: goal.value, taskDate: day.value }
          : {
              id: t.id,
              content: t.content,
              taskDate: t.taskDate,
              weekGoalId: mode.value === 'removeGoal' && t.weekGoalId === id.value ? null : t.weekGoalId,
            },
      )
  if (mode.value === 'task' && !id.value)
    tasks.push({ content: text, weekGoalId: goal.value, taskDate: day.value })
  const submit = mode.value === 'submit'
  if (submit || w.submitted) {
    const missing = [
      !m.termGoals.length && '学期总目标',
      !m.monthGoals.length && '月目标',
      !weekGoals.length && '周目标',
      !tasks.length && '每日行动',
      ...(w.rule.requireDailyEachDay
        ? allowed.value.filter((d) => !tasks.some((t) => t.taskDate === d))
        : []),
    ].filter(Boolean)
    if (missing.length) throw Error('PLAN_INCOMPLETE · 请补全 ' + missing.join('、'))
  }
  try {
    await request(path + '/week/' + w.weekStart + (submit ? '/submit' : ''), submit ? 'POST' : 'PUT', {
      termId,
      revision: w.revision,
      weekGoals,
      dailyTasks: tasks,
      termGoals: m.termGoals,
      monthGoals: m.monthGoals,
      termGoalsVersion: m.termGoalsVersion,
      monthGoalsVersion: m.monthGoalsVersion,
      confirmedTaskIds: confirmIds.value,
    })
    if (mode.value === 'removeGoal') highlight.value = undefined
    emit('refresh')
    toast(submit ? '正式提交成功，可以开始每日行动打卡' : w.submitted ? '计划已更新' : '草稿已保存')
  } catch (e) {
    const err = axios.isAxiosError(e) ? e.response?.data : null
    if (err?.code !== 'TASK_CHANGE_CONFIRMATION_REQUIRED') throw e
    confirmIds.value = [...new Set<number>([...confirmIds.value, ...err.data.taskIds])]
    message.value = err.data.requiredDates
      ? '宽限期内已过截止的行动将移除，请确认。'
      : '将清除已完成任务的勾选和完成时间，并写入审计日志。'
    return false
  }
}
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
  <tr v-if="!w.participating" :id="'week-' + w.weekNo" class="bg-slate-50/40 text-slate-400">
    <td class="p-3 border-r border-slate-200 align-top">
      <div class="flex items-center justify-between">
        <span class="font-bold text-slate-500">第 {{ w.weekNo }} 周 ({{ range(w.weekStart) }})</span
        ><span class="px-2 py-0.5 rounded-full bg-slate-200/70 text-slate-500 text-[10px] font-semibold"
          >未参与</span
        >
      </div>
      <div class="text-[11px] mt-1.5">该周未参与，免考核且不计入个人分母。</div>
    </td>
    <td :colspan="days.length" class="p-3 text-center align-middle text-[11px] text-slate-400">
      — 未参与周次，无每日任务要求 —
    </td>
  </tr>
  <tr
    v-else
    :id="'week-' + w.weekNo"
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
            <span class="font-bold text-slate-900 text-xs">W{{ w.weekNo }}</span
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
            >{{ pct(w.weekProgress) }}{{ w.submitted ? ' (' + w.done + '/' + w.total + ')' : '' }}</span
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
                <span class="font-bold text-emerald-700 mr-1">周目标#{{ g.num }}</span>
                <span class="font-medium">{{ g.content }}</span>
              </button>
              <template v-if="editable"
                ><button
                  class="text-slate-400"
                  aria-label="编辑周目标"
                  @click="edit('goal', undefined, undefined, g.id)"
                >
                  ✎</button
                ><button
                  class="text-[10px] text-slate-400 hover:text-rose-600 px-0.5"
                  aria-label="删除周目标"
                  @click="edit('removeGoal', undefined, undefined, g.id)"
                >
                  ✕
                </button></template
              >
            </div>
            <div class="mt-1 flex items-center justify-between text-[10px] text-slate-500 tabular-nums">
              <span>关联行动</span><span class="font-semibold">{{ g.done }}/{{ g.count }} 项完成</span>
            </div>
          </div>
          <div
            v-if="!goals.length"
            class="p-2 rounded-lg border border-dashed border-slate-300 text-[11px] text-slate-400"
          >
            {{ !w.participating ? '未参与' : w.isFuture ? '尚未开启周计划' : '暂未设定周目标' }}
          </div>
        </div>
        <div class="pt-1 flex flex-wrap items-center gap-1.5" v-if="editable">
          <button
            class="px-2 py-1 rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-[11px] font-semibold"
            @click="edit('goal')"
          >
            + 周目标</button
          ><button
            class="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold"
            @click="edit('task')"
          >
            + 行动
          </button>
          <template v-if="w.permissions.canSubmitWeek"
            ><button
              class="px-2 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold"
              @click="edit('draft')"
            >
              保存草稿</button
            ><button
              class="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold shadow-sm"
              @click="edit('submit')"
            >
              ✓ 正式提交
            </button></template
          >
        </div>
        <div
          v-else-if="w.submission.status === 'LATE_LOCKED'"
          class="text-[11px] text-rose-600 font-semibold pt-0.5"
        >
          🔒 错过截止已锁，需管理员解锁补交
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
          !c.date ? '非执行日' : w.participating ? '入场前免做' : '未参与'
        }}</span>
      </td>
      <td
        v-else
        class="p-2 border-r border-slate-100 last:border-r-0"
        :class="c.today ? 'bg-indigo-50/40 ring-1 ring-inset ring-indigo-300' : ''"
      >
        <div class="flex flex-col justify-between h-full space-y-1.5">
          <div class="space-y-1.5">
            <div class="flex items-center justify-between text-[10px] pb-1 border-b border-slate-100">
              <span
                class="font-semibold tabular-nums"
                :class="c.today ? 'text-indigo-700 font-bold' : 'text-slate-500'"
                >{{ c.date.slice(5) }} {{ c.today ? '今日' : '' }}</span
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
                type="checkbox"
                class="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
                :class="self ? 'cursor-pointer' : 'opacity-70'"
                :aria-label="'打卡任务 ' + t.content"
                :checked="t.isCompleted"
                :disabled="!self || busy || w.isSealed || !w.permissions.canCheckDaily"
                :aria-disabled="!t.canCheck"
                @change="onToggle($event, t)"
              /><span
                class="flex-1 break-words"
                :class="t.isCompleted ? 'line-through text-slate-500' : 'text-slate-800 font-medium'"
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
                <template v-if="editable"
                  ><button
                    class="text-indigo-600 hover:underline ml-0.5"
                    :aria-label="'编辑行动 ' + t.content"
                    @click="edit('task', t)"
                  >
                    ✎</button
                  ><button
                    class="text-rose-500 hover:underline"
                    :aria-label="'删除行动 ' + t.content"
                    @click="edit('removeTask', t)"
                  >
                    ✕
                  </button></template
                >
              </div>
            </div>
          </div>
          <div class="text-[11px] text-slate-300 text-center py-2" v-if="!c.tasks.length">
            {{ c.items.length ? '无匹配任务' : '暂无行动项' }}
          </div>
          <button
            v-if="editable && allowed.includes(c.date)"
            class="w-full py-1 rounded border border-dashed border-slate-200 hover:border-indigo-400 hover:text-indigo-600 text-[10px] text-slate-400 transition"
            @click="edit('task', undefined, c.date)"
          >
            + 添{{ weekday(c.date) }}任务
          </button>
        </div>
      </td></template
    >
  </tr>
  <Modal
    v-if="mode"
    :title="message ? '确认清除完成状态' : title"
    :ok="message ? '确认清除并保存' : ok"
    :save="save"
    @close="mode = ''"
  >
    <div v-if="message" class="p-3 rounded-lg bg-rose-50 text-rose-700">
      {{ message }}
      <p v-for="t in w.dailyTasks.filter((t) => confirmIds.includes(t.id))" :key="t.id">
        {{ t.taskDate }} · {{ t.content }}
      </p>
    </div>
    <template v-else-if="mode === 'task'"
      ><p v-if="w.dailyTasks.find((t) => t.id === id)?.isCompleted" class="hint">
        已完成的行动修改后将清除勾选，需再次确认。
      </p>
      <label class="block"
        >执行日期 (仅限本人本周应做日期)<select
          class="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
          v-model="day"
          required
        >
          <option v-for="d in allowed" :key="d" :value="d">{{ weekday(d) }} {{ d }}</option>
        </select></label
      >
      <label class="block"
        >关联本周目标<select
          class="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
          v-model="goal"
        >
          <option :value="null">-- 不绑定特定周目标 --</option>
          <option v-for="g in goals" :key="g.id" :value="g.id">
            周目标 #{{ g.num }}：{{ g.content }}
          </option>
        </select></label
      >
      <label class="block"
        >具体行动内容<input
          class="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
          required
          v-model="content"
          placeholder="填写可量化、可检核的当日行动项..." /></label
    ></template>
    <label v-else-if="mode === 'goal'" class="block"
      >周目标内容 (单周最多 10 条)<input
        class="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
        v-model="content"
        required
        placeholder="例如：完成重点客户合同终审与首付款推进..."
    /></label>
    <p v-else-if="mode === 'submit'">
      提交第 {{ w.weekNo }} 周计划？{{
        w.submission.status === 'UNLOCKED'
          ? '宽限或补交期间首次提交将立即定稿。'
          : '计划截止前仍可微调，提交后即可打卡。'
      }}
    </p>
    <p v-else-if="mode === 'draft'">保留本周目标与行动，草稿允许暂不完整。</p>
    <p v-else>确认删除「{{ content }}」？{{ mode === 'removeGoal' ? '关联行动将解除绑定。' : '' }}</p>
  </Modal>
</template>
