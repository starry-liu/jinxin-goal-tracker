<script setup lang="ts">
import { ref } from 'vue'
import axios from 'axios'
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
async function save() {
  if (!confirm.value)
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
      confirmedTaskIds: confirm.value?.taskIds,
      confirmationVersion: confirm.value?.confirmationVersion,
    })
    toast(p.submit ? submitMessage(result) : correct ? '总监修改已保存' : '已保存')
    emit('saved')
  } catch (e) {
    const r = axios.isAxiosError(e) ? e.response?.data : null
    if (r?.code === 'TASK_CHANGE_CONFIRMATION_REQUIRED' && r.data.revision === frozen.revision) {
      confirm.value = r.data
      return false
    }
    if (['VERSION_CONFLICT', 'TASK_CHANGE_CONFIRMATION_REQUIRED'].includes(r?.code)) {
      conflict.value = true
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
    :title="confirm ? '确认清除完成状态' : title"
    :ok="confirm ? '确认清除并保存' : ok"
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
    <div v-if="confirm" class="rounded-lg bg-rose-50 p-3 text-rose-800 break-all">
      <strong>以下行动将清除完成记录或因宽限跨日移除，请逐项核对。</strong>
      <p v-for="t in confirm.details" :key="t.id">
        {{ t.taskDate }} · {{ t.content }} · {{ t.completedAt ? dateTime(t.completedAt) : '未完成' }}
      </p>
    </div>
    <div v-show="!confirm" class="space-y-3 [overflow-wrap:anywhere]">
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
