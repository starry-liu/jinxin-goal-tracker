<script setup lang="ts">
import { ref } from 'vue'
import { request, dateTime, toast, useSession } from './session'
import Modal from './Modal.vue'
const props = defineProps<{
  user: { id: number; displayName: string }
  weekStart: string
  termId: number
  invalid?: boolean
}>()
const emit = defineEmits<{ close: []; saved: [] }>()
const hours = ref(12),
  reason = ref(''),
  s = useSession(),
  open = ref(false)
type Result = {
  success: boolean
  deadlineAt: number
  expiresAt: number
  conflicts: string[]
  missing: string[]
}
const preview = ref<Result>()
const { termId, weekStart } = props
const user = { ...props.user },
  moduleCode = s.code
const url = '/locks/' + s.code + '/unlock'
async function save() {
  const body = {
    termId,
    weekStart,
    userIds: [user.id],
    durationHours: hours.value,
    reason: reason.value.trim(),
    openLockedLevels: open.value,
  }
  const [result] = await request<Result[]>(url + (preview.value ? '' : '/preview'), 'POST', body)
  if (!result.success) throw Error('该学员当前不可补交，请刷新核对')
  if (!preview.value) {
    preview.value = result
    return false
  }
  toast('已开放临时补交窗口，至 ' + dateTime(result.expiresAt))
  emit('saved')
}
</script>
<template>
  <Modal
    :invalid="
      invalid ||
      props.user.id !== user.id ||
      moduleCode !== s.code ||
      props.termId !== termId ||
      props.weekStart !== weekStart ||
      !s.director
    "
    :title="'临时解锁逾期补交 · ' + user.displayName"
    :save="save"
    :ok="preview ? '确认授权补交' : '预览授权'"
    :disabled="!reason.trim() || (!!preview?.conflicts.length && !open)"
    @close="emit('close')"
    ><p class="hint">保留原个人截止与逾期事实，补交后计入按时率分母，不进分子。</p>
    <label class="block"
      >授权有效时长 (不超过本周封周时间)<select class="field" v-model="hours" :disabled="!!preview">
        <option v-for="v in [12, 24]" :key="v" :value="v">{{ v }} 小时</option>
      </select></label
    ><label class="block"
      >解锁备注原因 (记入审计表)<input class="field" v-model="reason" required :disabled="!!preview"
    /></label>
    <div v-if="preview" class="hint">
      {{ s.mod?.moduleName }} · {{ weekStart }}
      <p>个人原截止 {{ dateTime(preview.deadlineAt) }} · 实际到期 {{ dateTime(preview.expiresAt) }}</p>
      <p v-if="preview.missing.length">待补齐 {{ preview.missing.join('、') }}</p>
      <label v-if="preview.conflicts.length" class="block text-rose-700"
        ><input type="checkbox" v-model="open" /> 同步开放手动锁冲突层级
        {{ preview.conflicts.join('、') }}，提交后结束</label
      >
      <button
        type="button"
        class="btn mt-2"
        @click="
          () => {
            preview = undefined
            open = false
          }
        "
      >
        重新选择
      </button>
    </div></Modal
  >
</template>
