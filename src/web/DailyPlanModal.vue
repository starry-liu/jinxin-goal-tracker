<script setup lang="ts">
import { computed, ref, nextTick, onMounted } from 'vue'
import type { MemberDTO, WorkbenchWeekDTO as Week, TaskInput } from '../shared/types'
import { weekday, toast } from './session'
import PlanModal from './PlanModal.vue'
const p = defineProps<{
  week: Week
  target: MemberDTO
  invalid?: boolean
  correct?: boolean
  disabled?: boolean
  preset?: number
  day?: string
  focusId?: number
}>()
const emit = defineEmits<{ close: []; saved: [] }>()
const w = p.week,
  dates = w.participation.editableDates
const rows = ref<Record<string, TaskInput[]>>({})
function blank(
  taskDate: string,
  content = '',
  weekGoalId: number | null = p.preset ?? w.weekGoals[0]?.id ?? null,
) {
  return { taskDate, content, weekGoalId }
}
for (const d of dates)
  rows.value[d] = w.dailyTasks
    .filter((t) => t.taskDate === d)
    .map(({ id, taskDate, content, weekGoalId }) => ({ id, taskDate, content, weekGoalId }))
const payload = computed(() => ({
  revision: w.revision,
  dailyTasks: dates.flatMap((d) => rows.value[d].filter((x) => x.content.trim())),
}))
const root = ref<HTMLElement>()
async function focus(d: string, i: number) {
  await nextTick()
  const el = root.value?.querySelectorAll<HTMLInputElement>('[data-day="' + d + '"] input')[i]
  el?.focus()
  el?.scrollIntoView({ block: 'center' })
}
function add(d: string, i = rows.value[d].length) {
  rows.value[d].splice(i, 0, blank(d))
  focus(d, i)
}
const start = p.day || dates[0]
const index = start ? rows.value[start]?.findIndex((t) => t.id === p.focusId) : -1
if (
  start &&
  rows.value[start] &&
  (p.preset || !rows.value[start].length || (p.day && index < 0 && !p.focusId))
)
  rows.value[start].push(blank(start))
onMounted(() => {
  if (start && rows.value[start])
    focus(start, index >= 0 ? index : p.day || p.preset ? rows.value[start].length - 1 : 0)
})
function paste(e: ClipboardEvent, d: string, i: number) {
  const text = e.clipboardData?.getData('text') || ''
  if (!/[\r\n]/.test(text)) return
  e.preventDefault()
  const lines = text
    .split(/[\r\n]+/)
    .map((t) => t.trim())
    .filter(Boolean)
  if (!lines.length) return
  const row = rows.value[d][i]
  row.content = lines.shift()!
  rows.value[d].splice(i + 1, 0, ...lines.map((t) => blank(d, t, row.weekGoalId)))
  focus(d, i + lines.length)
}
function spread(t: TaskInput) {
  let n = 0
  for (const d of dates) {
    if (t.taskDate === d || rows.value[d].some((x) => x.content.trim() === t.content.trim()))
      continue
    rows.value[d].push(blank(d, t.content.trim(), t.weekGoalId))
    n++
  }
  toast('已同步到其余 ' + n + ' 个执行日')
}
</script>
<template>
  <PlanModal
    :target="target"
    :invalid="invalid"
    :disabled="disabled"
    :correct="correct"
    :title="w.weekLabel + ' · 批量编排每日行动'"
    :endpoint="'/week/' + w.weekStart + '/tasks'"
    :payload="payload"
    ok="保存本周每日行动"
    @close="emit('close')"
    @saved="emit('saved')"
  >
    <div class="hint">
      <b>本周目标参考</b>
      <p v-for="(g, i) in w.weekGoals" :key="g.id">#{{ i + 1 }} {{ g.content }}</p>
    </div>
    <div ref="root" class="space-y-3">
      <section
        v-for="d in w.rule.dates"
        :key="d"
        :data-day="d"
        class="rounded-lg border p-3 space-y-2"
        :class="!rows[d] ? 'bg-slate-50 text-slate-400' : 'border-indigo-100'"
      >
        <b>{{ weekday(d) }} · {{ d.slice(5) }}</b>
        <p v-if="!rows[d]">免做日，无需排期</p>
        <template v-else
          ><div v-for="(t, i) in rows[d]" :key="i" class="space-y-1">
            <input
              class="field"
              aria-label="具体行动内容"
              placeholder="输入行动，回车继续添加"
              v-model="t.content"
              enterkeyhint="next"
              @keydown.enter.prevent="!$event.isComposing && add(d, i + 1)"
              @paste="paste($event, d, i)"
            />
            <div class="flex gap-1 items-center">
              <select
                aria-label="关联周目标"
                class="field flex-1 min-w-0 truncate"
                v-model="t.weekGoalId"
              >
                <option :value="null">不关联</option>
                <option v-for="(g, j) in w.weekGoals" :key="g.id" :value="g.id">
                  #{{ j + 1 }} {{ g.content }}
                </option>
              </select>
              <button
                type="button"
                class="btn shrink-0"
                :disabled="!t.content.trim()"
                @click="spread(t)"
              >
                ⇄ 铺满其余天</button
              ><button
                type="button"
                class="btn"
                aria-label="删除行动"
                @click="rows[d].splice(i, 1)"
              >
                ✕
              </button>
            </div>
          </div>
          <button type="button" class="btn" @click="add(d)">
            + 添加{{ weekday(d) }}行动
          </button></template
        >
      </section>
    </div>
  </PlanModal>
</template>
