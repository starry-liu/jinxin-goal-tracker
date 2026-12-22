<script setup lang="ts">
import { ref } from 'vue'
import { request, toast, useSession } from './session'
import Modal from './Modal.vue'
const props = defineProps<{
  user: { id: number; displayName: string }
  weekStart: string
  termId: number
}>()
const emit = defineEmits<{ close: []; saved: [] }>()
const hours = ref(12),
  reason = ref(''),
  s = useSession()
async function save() {
  const result = await request<{ success: boolean }[]>('/admin/submissions/unlock', 'POST', {
    userId: props.user.id,
    termId: props.termId,
    weekStart: props.weekStart,
    moduleCode: s.code,
    durationHours: hours.value,
    reason: reason.value.trim() || '管理员授权补交',
  })
  if (!result[0]?.success) throw Error('该学员当前不可解锁，请刷新确认')
  toast('已开放临时补交窗口')
  emit('saved')
}
</script>
<template>
  <Modal
    :title="'临时解锁逾期补交 · ' + user.displayName"
    :save="save"
    ok="确认解锁开放补交"
    @close="emit('close')"
    ><p class="hint">保留原个人截止与逾期事实，补交后计入按时率分母，不进分子。</p>
    <label class="block"
      >授权有效时长 (不超过本周封周时间)<select class="field" v-model="hours">
        <option v-for="v in [12, 24]" :key="v" :value="v">{{ v }} 小时</option>
      </select></label
    ><label class="block">解锁备注原因 (记入审计表)<input class="field" v-model="reason" /></label
  ></Modal>
</template>
