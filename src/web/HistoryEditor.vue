<script setup lang="ts">
import { computed, ref } from 'vue'
import { request, useSession, warn, toast, dateTime, pct } from './session'
import type {
  RevisionHistoryDTO,
  RevisionPreviewDTO,
  WorkbenchWeekDTO,
  MemberDTO,
  GoalInput,
  SnapshotRevisionRequest,
} from '../shared/types'
import Criteria from './Criteria.vue'
import OutcomeImpact from './OutcomeImpact.vue'
import Modal from './Modal.vue'
const props = defineProps<{ week: WorkbenchWeekDTO; target: MemberDTO; invalid?: boolean }>()
const emit = defineEmits<{ saved: []; close: [] }>()
const week = { ...props.week },
  target = { ...props.target }
const s = useSession(),
  moduleCode = s.code,
  url = '/reports/' + s.code + '/snapshots/' + week.snapshotId + '/revisions'
const data = ref<RevisionHistoryDTO>(),
  tab = ref('current'),
  preview = ref<RevisionPreviewDTO>(),
  busy = ref(false)
const titles = { termGoals: '学期目标', monthGoals: '月目标', weekGoals: '周目标' }
const goals = ref<Record<keyof typeof titles, GoalInput[]>>({
  termGoals: [],
  monthGoals: [],
  weekGoals: [],
})
const tasks = ref<{ id?: number; content: string; taskDate: string; link: number | string | null }[]>([])
const reason = ref(''),
  dates = computed(() => data.value?.current.participation.requiredDates || [])
const original = computed(() => (tab.value === 'original' ? data.value?.original : data.value?.current))
let serial = 0,
  body: SnapshotRevisionRequest
async function load() {
  try {
    const d = await request<RevisionHistoryDTO>(url)
    data.value = d
    for (const k of Object.keys(titles) as (keyof typeof titles)[])
      goals.value[k] = d.current[k].map(({ id, content, successCriteria, targetValue, targetUnit }) => ({
        id,
        content,
        successCriteria,
        targetValue,
        targetUnit,
      }))
    tasks.value = d.current.dailyTasks
      .filter((t) => dates.value.includes(t.taskDate))
      .map((t) => ({ id: t.id, content: t.content, taskDate: t.taskDate, link: t.weekGoalId }))
  } catch (e) {
    warn(e)
    emit('close')
  }
}
void load()
function remove(k: keyof typeof titles, i: number) {
  const [g] = goals.value[k].splice(i, 1)
  if (k === 'weekGoals') for (const t of tasks.value) if (t.link === (g.id ?? g.clientId)) t.link = null
}
const status: Record<string, string> = { MISSING: '未交', ON_TIME: '按时', LATE_MAKEUP: '补交' }
async function save() {
  if (tab.value !== 'edit') return
  busy.value = true
  try {
    if (!preview.value) {
      body = {
        snapshotId: week.snapshotId!,
        prevRevisionNo: data.value!.revisionNo,
        ...goals.value,
        reason: reason.value.trim(),
        dailyTasks: tasks.value.map(({ link, ...t }) => ({
          ...t,
          ...(typeof link === 'string' ? { weekGoalClientId: link } : { weekGoalId: link }),
        })),
      }
      preview.value = await request(url + '/preview', 'POST', body)
      return false
    }
    await request(url, 'POST', {
      ...body,
      previewVersion: preview.value.previewVersion,
      confirmedGoalIds: preview.value.outcomeConfirmation?.goalIds,
      outcomeConfirmationVersion: preview.value.outcomeConfirmation?.outcomeConfirmationVersion,
      confirmedTaskIds: preview.value.resets.map((t) => t.id),
    })
    toast('已追加历史修订，原件保留')
    emit('saved')
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Modal
    :invalid="
      invalid ||
      moduleCode !== s.code ||
      target.id !== props.target.id ||
      week.snapshotId !== props.week.snapshotId ||
      !props.week.permissions.canRevise
    "
    title="历史修订"
    :save="save"
    :ok="tab !== 'edit' ? '关闭' : preview ? '确认追加版本' : '试算成绩影响'"
    :disabled="tab === 'edit' && !reason.trim()"
    @close="emit('close')"
  >
    <div class="hint">
      {{ target.displayName }} · {{ s.mod?.moduleName }} · {{ week.weekLabel }} · {{ week.weekStart }}
    </div>
    <template v-if="data">
      <div class="flex flex-wrap gap-1">
        <button
          v-for="(label, k) in {
            original: '原始封周快照',
            current: '当前有效版 v' + data.revisionNo,
            records: '历次修订',
            edit: '编辑修订',
          }"
          :key="k"
          type="button"
          :disabled="busy"
          :class="tab === k ? 'primary' : 'btn'"
          @click="tab = k"
        >
          {{ label }}
        </button>
      </div>
      <template v-if="tab === 'records'"
        ><p v-if="!data.versions.length">暂无修订</p>
        <details v-for="v in data.versions" :key="v.revisionNo" class="text-xs">
          <summary>
            v{{ v.revisionNo }} · {{ dateTime(v.revisedAt) }} · 操作者 #{{ v.operatorId }} ·
            {{ v.reason }}
          </summary>
          <div v-for="(d, i) in [v.before, v.after]" :key="i" class="mt-2 rounded bg-slate-50 p-2">
            <b>{{ i ? '修订后' : '修订前' }} · {{ status[d.submission.submissionFinalStatus || ''] }}</b>
            <p v-for="(label, k) in titles" :key="k">
              {{ label }} ·
              {{
                d[k]
                  .map((g) =>
                    [g.content, g.successCriteria, g.targetValue, g.targetUnit]
                      .filter((v) => v != null && v !== '')
                      .join(' '),
                  )
                  .join('、')
              }}
            </p>
            <p v-for="t in d.dailyTasks" :key="t.id">
              {{ t.taskDate }} {{ t.content }} {{ t.isCompleted ? '✓' : '未完成' }}
            </p>
          </div>
        </details></template
      >
      <template v-else-if="tab === 'edit'">
        <div v-if="preview" class="space-y-2 text-xs">
          <p class="hint">
            修订原因 · {{ reason }}<br />将清除 {{ preview.resets.length }} 条打卡，原始封周记录保留。
          </p>
          <OutcomeImpact v-if="preview.outcomeConfirmation" :impact="preview.outcomeConfirmation" />
          <p v-for="t in preview.resets" :key="t.id" class="text-rose-700">
            {{ t.taskDate }} · {{ t.content }} · {{ dateTime(t.completedAt) }}
          </p>
          <p v-for="x in preview.impacts" :key="x.snapshotId" class="border-b pb-2">
            <b>{{ x.weekStart }} · {{ status[x.submissionFinalStatus] }}</b
            ><br />周 {{ pct(x.oldWeekProgress) }} → {{ pct(x.weekProgress) }} · 月
            {{ pct(x.oldMonthProgress) }} → {{ pct(x.monthProgress) }} · 学期
            {{ pct(x.oldTermProgress) }} → {{ pct(x.termProgress) }}
          </p>
          <button class="btn" type="button" @click="preview = undefined">返回修改</button>
        </div>
        <fieldset v-else :disabled="busy" class="space-y-2 min-w-0">
          <p v-if="data.current.submission.submissionFinalStatus === 'MISSING'" class="hint">
            未交周补录按补交处理，不能补勾。
          </p>
          <div v-for="(label, k) in titles" :key="k">
            <b>{{ label }}</b>
            <div class="space-y-1" v-for="(g, i) in goals[k]" :key="g.id || g.clientId">
              <div class="flex gap-1">
                <input
                  class="field"
                  :aria-label="label + (i + 1)"
                  v-model.trim="g.content"
                  required
                /><button type="button" class="btn" @click="remove(k, i)">✕</button>
              </div>
              <Criteria :goal="g" />
            </div>
            <button
              type="button"
              class="btn mt-1"
              @click="goals[k].push({ clientId: 'g' + ++serial, content: '' })"
            >
              + {{ label }}
            </button>
          </div>
          <div v-for="(t, i) in tasks" :key="t.id || 'new' + i" class="bg-slate-50 rounded-lg p-2">
            <select v-model="t.taskDate" class="field" aria-label="修订执行日">
              <option v-for="d in dates" :key="d">{{ d }}</option>
            </select>
            <select v-model="t.link" class="field" aria-label="修订关联目标">
              <option :value="null">不关联</option>
              <option v-for="g in goals.weekGoals" :key="g.id || g.clientId" :value="g.id ?? g.clientId">
                {{ g.content }}
              </option>
            </select>
            <div class="flex gap-1">
              <input
                required
                class="field"
                :aria-label="'修订行动' + (i + 1)"
                v-model.trim="t.content"
              /><button type="button" class="btn" @click="tasks.splice(i, 1)">✕</button>
            </div>
          </div>
          <button
            type="button"
            class="btn"
            @click="tasks.push({ taskDate: dates[0], link: null, content: '' })"
          >
            + 行动
          </button>
          <label class="block">修订原因<input required class="field" v-model.trim="reason" /></label>
        </fieldset>
      </template>
      <div v-else-if="original" class="text-xs space-y-2">
        <strong
          >{{ original.user.displayName }} ·
          {{ status[original.submission.submissionFinalStatus || ''] }}</strong
        >
        <p v-for="(label, k) in titles" :key="k">
          {{ label }} ·
          {{
            original[k]
              .map((g) =>
                [g.content, g.successCriteria, g.targetValue, g.targetUnit]
                  .filter((v) => v != null && v !== '')
                  .join(' '),
              )
              .join('、') || '—'
          }}
        </p>
        <p v-for="t in original.dailyTasks" :key="t.id">
          {{ t.taskDate }} · {{ t.content }} ·
          {{ t.isCompleted ? '✓ ' + dateTime(t.completedAt) : '未完成' }}
        </p>
      </div></template
    >
  </Modal>
</template>
