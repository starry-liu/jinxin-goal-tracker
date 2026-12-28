<script setup lang="ts">
import { ref, watch } from 'vue'
import axios from 'axios'
import OutcomeImpact from './OutcomeImpact.vue'
import type { OutcomeImpactDTO } from '../shared/types'
const impact = ref<OutcomeImpactDTO>()
import Modal from './Modal.vue'
import { request, toast, dateTime, useSession } from './session'
import { submitMessage } from './planFeedback'
import type { WorkbenchWeekDTO as Week, MemberDTO } from '../shared/types'
const p = defineProps<{
  target: MemberDTO
  invalid?: boolean
  disabled?: boolean
  incomplete?: boolean
  correct?: boolean
  title: string
  ok: string
  endpoint: string
  payload: object
  submit?: boolean
}>()
const emit = defineEmits<{ close: []; saved: [] }>()
const s = useSession(),
  { code, termId } = s,
  owner = { ...p.target },
  endpoint = p.endpoint,
  correct = p.correct
const reason = ref(''),
  conflict = ref(false),
  invalidated = ref(false)
const confirm = ref<{
  details: Week['dailyTasks']
  taskIds: number[]
  confirmationVersion: string
  revision: number
}>()
let frozen: Record<string, unknown>
watch(
  () => p.invalid,
  (v) => {
    if (v) invalidated.value = true
  },
  { immediate: true, flush: 'sync' },
)
function draftText() {
  const rows = (frozen.dailyTasks ??
    frozen.weekGoals ??
    frozen.termGoals ??
    frozen.monthGoals ??
    []) as {
    taskDate?: string
    content: string
    weekGoalId?: number
  }[]
  return rows
    .map((t) =>
      [t.taskDate, t.content, t.weekGoalId ? '关联目标 #' + t.weekGoalId : '']
        .filter(Boolean)
        .join(' · '),
    )
    .join('\n')
}
async function save() {
  if (!confirm.value && !impact.value)
    frozen = JSON.parse(
      JSON.stringify({
        termId,
        ...p.payload,
        ...(correct ? { targetUserId: owner.id, reason: reason.value.trim() } : {}),
      }),
    )
  try {
    const result = await request<Week>('/workbench/' + code + endpoint, p.submit ? 'POST' : 'PUT', {
      ...frozen,
      confirmedGoalIds: impact.value?.goalIds,
      outcomeConfirmationVersion: impact.value?.outcomeConfirmationVersion,
      confirmedTaskIds: confirm.value?.taskIds,
      confirmationVersion: confirm.value?.confirmationVersion,
    })
    toast(p.submit ? submitMessage(result) : correct ? '总监修改已保存' : '已保存')
    emit('saved')
  } catch (e) {
    const r = axios.isAxiosError(e) ? e.response?.data : null
    if (r?.code === 'OUTCOME_CHANGE_CONFIRMATION_REQUIRED') {
      impact.value = r.data
      return false
    }
    if (r?.code === 'TASK_CHANGE_CONFIRMATION_REQUIRED' && r.data.revision === frozen.revision) {
      confirm.value = r.data
      return false
    }
    if (['VERSION_CONFLICT', 'TASK_CHANGE_CONFIRMATION_REQUIRED'].includes(r?.code)) {
      conflict.value = true
      impact.value = undefined
      confirm.value = undefined
      emit('saved')
      throw Error(
        'VERSION_CONFLICT · 数据已更新，输入已保留，请复制后关闭弹窗，核对最新内容并重新编辑。',
      )
    }
    if (
      ['NOT_FOUND', 'ACCOUNT_DISABLED', 'TERM_READ_ONLY', 'NOT_PARTICIPATING', 'FORBIDDEN'].includes(
        r?.code,
      )
    )
      invalidated.value = true
    throw e
  }
}
</script>
<template>
  <Modal
    :title="impact ? '确认关联成果影响' : confirm ? '确认清除完成状态' : title"
    :ok="impact ? '确认影响并保存' : confirm ? '确认清除并保存' : ok"
    :save="save"
    :disabled="disabled || incomplete || conflict || (correct && !reason.trim())"
    :invalid="
      invalid ||
      invalidated ||
      code !== s.code ||
      termId !== s.termId ||
      owner.id !== target.id ||
      endpoint !== p.endpoint ||
      (correct && !s.director)
    "
    @close="emit('close')"
  >
    <div v-if="(confirm || impact) && invalidated" class="space-y-2">
      <label
        >未保存草稿（只读，可复制）<textarea
          readonly
          class="field"
          rows="7"
          :value="draftText()"
        /></label
      ><label v-if="correct">操作原因<input class="field" readonly :value="reason" /></label>
    </div>
    <div v-else-if="confirm" class="rounded-lg bg-rose-50 p-3 text-rose-800 break-all">
      <strong>以下行动将清除完成记录或因宽限跨日移除，请逐项核对。</strong>
      <p v-for="t in confirm.details" :key="t.id">
        {{ t.taskDate }} · {{ t.content }} · {{ t.completedAt ? dateTime(t.completedAt) : '未完成' }}
      </p>
    </div>
    <OutcomeImpact v-if="impact && !invalidated" :impact="impact" />
    <div v-show="!confirm && !impact" class="space-y-3 [overflow-wrap:anywhere]">
      <p v-if="disabled" class="hint">权限已变化，已保留输入，请核对当前锁状态。</p>
      <slot />
      <label v-if="correct" class="block hint"
        >{{ owner.displayName }} · {{ s.mod?.moduleName }} · 修改原因 / 操作原因<input
          v-model="reason"
          :disabled="!!confirm"
          class="field"
          required
      /></label></div
  ></Modal>
</template>
