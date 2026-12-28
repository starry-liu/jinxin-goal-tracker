<script setup lang="ts">
import { ref } from 'vue'
import type { GoalLocator, OutcomeDTO } from '../shared/types'
import { results } from './growth'
import { useSession, request, dateTime, warn } from './session'
import Modal from './Modal.vue'
const { userId } = defineProps<{ userId: number }>()
const { termId, code } = useSession()
const path = '/workbench/' + code + '/outcomes/history'
type Archive = GoalLocator & { goalContentSnapshot: string; goalDeletedAt: number }
const rows = ref<Archive[]>(),
  selected = ref<Archive>(),
  versions = ref<OutcomeDTO[]>([]),
  busy = ref(false)
async function read(item?: Archive) {
  busy.value = true
  try {
    if (item) {
      const { goalLevel, periodKey, goalId } = item
      const history = await request<{ versions: OutcomeDTO[] }>(path, 'GET', {
        userId,
        termId,
        goalLevel,
        periodKey,
        goalId,
      })
      versions.value = history.versions.reverse()
      selected.value = item
    } else rows.value = await request(path, 'GET', { userId, termId, archived: 1 })
  } catch (e) {
    warn(e)
  } finally {
    busy.value = false
  }
}
function close() {
  rows.value = undefined
  selected.value = undefined
  versions.value = []
}
</script>
<template>
  <button class="btn" :disabled="busy" @click="read()">已归档成果</button>
  <Modal
    v-if="rows"
    title="已归档成果"
    @close="close"
  >
    <p v-if="!rows.length">当前学期与板块还没有已归档的成果。</p>
    <template v-if="selected">
      <button class="btn" type="button" @click="selected = undefined">返回列表</button>
      <b class="block"
        >{{ selected.goalContentSnapshot }} · {{ dateTime(selected.goalDeletedAt) }} 归档</b
      >
      <div v-for="v in versions" :key="v.revision" class="inset-card">
        <b>第 {{ v.revision }} 版 · {{ results[v.outcomeStatus] }} · {{ dateTime(v.recordedAt) }}</b>
        <p>
          {{ v.goalContentSnapshot }} · {{ v.actualOutcome }} {{ v.actualValue ?? '' }}{{ v.actualUnit }}
          {{ v.timing === 'POST_SEAL' ? '封存后补充' : '' }}
        </p>
        <p v-if="v.occurredDate">发生日期 · {{ v.occurredDate }}</p>
        <p v-if="v.evidenceNote">证据说明 · {{ v.evidenceNote }}</p>
        <p v-if="v.nextStepNote">下一步 · {{ v.nextStepNote }}</p>
      </div>
    </template>
    <template v-else>
      <button
        type="button"
        class="btn w-full text-left whitespace-normal"
        v-for="x in rows"
        :key="x.goalLevel + x.periodKey + x.goalId"
        :disabled="busy"
        @click="read(x)"
      >
        {{ x.goalLevel }} {{ x.periodKey }} · {{ x.goalContentSnapshot }}
      </button>
    </template>
  </Modal>
</template>
