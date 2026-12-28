<script setup lang="ts">
import { computed, ref, nextTick, onMounted } from 'vue'
import type { GoalInput, MemberDTO, LayerLocks, WorkbenchWeekDTO as Week } from '../shared/types'
import Criteria from './Criteria.vue'
import type { ModulePromptDTO } from '../shared/types'
import { month, toast, request, useSession, warn } from './session'
import LayerState from './LayerState.vue'
import PlanModal from './PlanModal.vue'
const prompts = ref<ModulePromptDTO>()
request<ModulePromptDTO>('/modules/' + useSession().code + '/prompts', 'GET', {
  termId: useSession().termId,
})
  .then((x) => (prompts.value = x))
  .catch(warn)
const p = defineProps<{
  level: 'L1' | 'L2' | 'L3'
  items: GoalInput[]
  reference?: GoalInput[]
  lock: LayerLocks['L1']
  version: string | number
  ym?: string
  week?: Week
  taskEdit?: boolean
  target: MemberDTO
  correct?: boolean
  invalid?: boolean
  focusId?: number
}>()
const emit = defineEmits<{ close: []; saved: [] }>()
const { level, ym, version, correct } = p,
  limit = level === 'L3' ? 10 : 5
const name =
  level === 'L1'
    ? '第一级：本学期总目标'
    : level === 'L2'
      ? ym!.slice(0, 4) + '年' + month(ym!) + ' 月度目标'
      : '周目标内容'
const rows = ref<GoalInput[]>(
  p.items.length
    ? p.items.map(({ id, content, successCriteria, targetValue, targetUnit, noActionNeeded }) => ({
        ...(level === 'L3' ? { noActionNeeded: !!noActionNeeded } : {}),
        id,
        content,
        successCriteria,
        targetValue,
        targetUnit,
      }))
    : [{ content: '' }],
)
const clean = computed(() => rows.value.filter((x) => x.content.trim()))
const endpoint =
  level === 'L1'
    ? '/term-goals'
    : level === 'L2'
      ? '/months/' + ym + '/goals'
      : '/week/' + p.week!.weekStart + '/goals'
const payload = computed(() =>
  level === 'L1'
    ? { termGoalsVersion: version, termGoals: clean.value }
    : level === 'L2'
      ? { monthGoalsVersion: version, monthGoals: clean.value }
      : { revision: version, weekGoals: clean.value },
)
const root = ref<HTMLElement>()
async function focus(i: number) {
  await nextTick()
  root.value?.querySelectorAll<HTMLInputElement>('input[enterkeyhint]')[i]?.focus()
}
onMounted(() =>
  focus(
    Math.max(
      0,
      rows.value.findIndex((x) => x.id === p.focusId),
    ),
  ),
)
function add(i: number) {
  if (rows.value.length >= limit) return toast('最多 ' + limit + ' 条目标', 'warn')
  rows.value.splice(i + 1, 0, { content: '' })
  focus(i + 1)
}
function paste(e: ClipboardEvent, i: number) {
  const t = e.clipboardData?.getData('text') || ''
  if (!/[\r\n]/.test(t)) return
  e.preventDefault()
  const lines = t
    .split(/[\r\n]+/)
    .map((x) => x.trim())
    .filter(Boolean)
  if (!lines.length) return
  rows.value[i].content = lines.shift()!
  if (lines.length > limit - rows.value.length)
    toast('最多 ' + limit + ' 条目标，超出部分未粘贴', 'warn')
  const extra = lines.slice(0, limit - rows.value.length)
  rows.value.splice(i + 1, 0, ...extra.map((content) => ({ content })))
  focus(i + extra.length)
}
function protectedRow(id?: number) {
  return !!id && !p.taskEdit && p.week?.dailyTasks.some((t) => t.weekGoalId === id)
}
</script>
<template>
  <PlanModal
    :target="target"
    :invalid="invalid"
    :disabled="!(correct ? lock?.canCorrect : lock?.canEdit)"
    :incomplete="!clean.length || rows.some((x) => protectedRow(x.id) && !x.content.trim())"
    :correct="correct"
    :title="(correct ? '总监修订 ' : '编辑 ') + name + ' (1~' + limit + ' 条)'"
    :endpoint="endpoint"
    :payload="payload"
    :ok="'保存（共 ' + clean.length + ' 条）'"
    @close="emit('close')"
    @saved="emit('saved')"
  >
    <details v-if="prompts?.promptsEnabled" class="hint">
      <summary>板块目标提示与示例</summary>
      <p>{{ prompts.goalPrompt }}</p>
      <p>{{ prompts.criteriaPrompt }}</p>
      <p>示例 · {{ prompts.example }}</p>
    </details>
    <LayerState v-if="lock" :level="level" :lock="lock" />
    <div v-if="level !== 'L1'" class="hint">
      <b>{{ level === 'L2' ? '本学期总目标参考' : '当月目标参考' }}</b>
      <p v-for="(g, i) in reference" :key="i">#{{ i + 1 }} {{ g.content }}</p>
    </div>
    <div ref="root" class="space-y-2">
      <div v-for="(g, i) in rows" :key="i">
        <div class="flex items-center gap-2">
          <b class="text-indigo-600 text-xs">#{{ i + 1 }}</b
          ><input
            class="field min-w-0 flex-1"
            :aria-label="(level === 'L2' ? '月目标' : name) + (i ? ' ' + (i + 1) : '')"
            placeholder="输入目标，回车添加下一条"
            enterkeyhint="next"
            v-model="g.content"
            @keydown.enter.prevent="!$event.isComposing && add(i)"
            @paste="paste($event, i)"
          />
          <button
            type="button"
            class="btn"
            :disabled="protectedRow(g.id)"
            :aria-label="'删除第' + (i + 1) + '条'"
            @click="rows.splice(i, 1)"
          >
            ✕
          </button>
        </div>
        <label v-if="level === 'L3'" class="flex gap-2 items-center text-xs text-slate-600"
          ><input v-model="g.noActionNeeded" type="checkbox" />成果型承诺（无需拆每日行动）</label
        ><Criteria :goal="g" />
        <p v-if="protectedRow(g.id)" class="text-xs text-amber-700">已关联每日行动且 L4 已锁</p>
      </div>
    </div>
    <button
      type="button"
      class="btn"
      :disabled="rows.length >= limit"
      @click="add(rows.length - 1)"
    >
      + 再加一条
    </button>
    <span class="text-xs text-slate-500">支持粘贴多行，最多 {{ limit }} 条</span>
  </PlanModal>
</template>
