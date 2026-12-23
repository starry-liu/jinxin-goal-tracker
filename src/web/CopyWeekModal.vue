<script setup lang="ts">
import { ref, computed } from 'vue'
import axios from 'axios'
import type { CopyPreviewDTO, CopyApplyRequest, WorkbenchWeekDTO } from '../shared/types'
import { request, useSession, toast, problem, weekday } from './session'
import Modal from './Modal.vue'
const props = defineProps<{ w: WorkbenchWeekDTO; userId: number; invalid?: boolean }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const s = useSession(),
  termId = s.termId,
  moduleCode = s.code,
  userId = props.userId,
  weekStart = props.w.weekStart
const base = '/workbench/' + moduleCode,
  path = base + '/week/' + weekStart
const invalid = computed(
  () =>
    props.invalid ||
    s.termId !== termId ||
    s.code !== moduleCode ||
    props.userId !== userId ||
    s.user?.id !== userId ||
    props.w.weekStart !== weekStart ||
    !props.w.participating ||
    props.w.submitted ||
    props.w.isSealed ||
    !props.w.locks.L3.canEdit ||
    !props.w.locks.L4.canEdit,
)
const p = ref<CopyPreviewDTO>(),
  goals = ref<string[]>([]),
  tasks = ref<string[]>([]),
  skip = ref(true),
  existing = ref(0),
  error = ref(''),
  busy = ref(false)
function reset() {
  p.value = undefined
  goals.value = []
  tasks.value = []
}
async function preview() {
  reset()
  error.value = ''
  busy.value = true
  try {
    const result = await request<CopyPreviewDTO>(path + '/copy-preview', 'GET', { termId })
    const target =
      props.w.revision === result.revision
        ? props.w
        : await request<WorkbenchWeekDTO>(base, 'GET', { termId, weekStart })
    if (target.revision !== result.revision || result.weekStart !== weekStart)
      throw Error('草稿已更新，请重新预览')
    existing.value = target.weekGoals.length
    p.value = result
    goals.value = result.goalsToAdd.map((g) => g.sourceKey)
    tasks.value = result.tasksToAdd.map((t) => t.sourceKey)
  } catch (e) {
    error.value =
      axios.isAxiosError(e) && e.response?.data.code === 'NO_SOURCE_PLAN'
        ? '紧邻上周暂无可复制的周目标或每日行动'
        : problem(e)
  } finally {
    busy.value = false
  }
}
void preview()
async function save() {
  const r = p.value
  if (!r || invalid.value) return false
  const body: CopyApplyRequest = {
    termId,
    sourceWeekStart: r.sourceWeekStart,
    revision: r.revision,
    previewVersion: r.previewVersion,
    goalIds: goals.value,
    taskIds: tasks.value,
    skipDuplicates: skip.value,
  }
  try {
    await request(path + '/copy-apply', 'POST', body)
    toast('已将上周计划合并至草稿（未自动提交，请核对后正式提交）')
    emit('saved')
  } catch (e) {
    if (!axios.isAxiosError(e) || e.response?.status !== 409) throw e
    reset()
    error.value = '来源或本周草稿已变化，已清空旧选择，请重新获取最新预览。'
    return false
  }
}
</script>
<template>
  <Modal
    title="📋 复制上周计划"
    :invalid="invalid"
    :save="save"
    :disabled="!p || busy || goals.length + existing > 10 || !(goals.length + tasks.length)"
    ok="确认合并到本周草稿"
    @close="emit('close')"
  >
    <p v-if="busy">正在读取上周计划…</p>
    <template v-if="error"
      ><p role="alert" class="hint">{{ error }}</p>
      <button type="button" class="btn" :disabled="invalid" @click="preview">
        重新获取最新预览
      </button></template
    >
    <template v-if="p">
      <p class="hint">
        {{ s.mod?.moduleName }} · {{ p.sourceWeekStart }} → {{ p.weekStart
        }}<br />仅追加到草稿，不复制打卡状态。未选关联目标时，行动将不绑定目标。
      </p>
      <p v-if="p.goalOverflow" class="text-rose-700 text-xs">
        全选将超出单周 10 条周目标上限，请取消部分周目标后再合并
      </p>
      <div class="flex flex-wrap justify-between">
        <b>周目标 · 已选 {{ goals.length }} + 原有 {{ existing }} / 10</b>
        <button
          class="btn"
          type="button"
          @click="
            goals = goals.length === p.goalsToAdd.length ? [] : p.goalsToAdd.map((g) => g.sourceKey)
          "
        >
          {{ goals.length === p.goalsToAdd.length ? '取消全选' : '全选' }}
        </button>
      </div>
      <label v-for="g in p.goalsToAdd" :key="g.sourceKey" class="block break-all"
        ><input type="checkbox" v-model="goals" :value="g.sourceKey" /> {{ g.content }}</label
      >
      <h4 class="font-bold">每日行动 · 已选 {{ tasks.length }}</h4>
      <label v-for="t in p.tasksToAdd" :key="t.sourceKey" class="block break-all"
        ><input type="checkbox" v-model="tasks" :value="t.sourceKey" /> {{ t.taskDate }}
        {{ weekday(t.taskDate) }} · {{ t.content }}
        <span v-if="t.sourceGoalKey" class="badge">{{
          p.goalsToAdd.find((g) => g.sourceKey === t.sourceGoalKey)?.content
        }}</span>
        <span class="text-amber-700" v-if="t.duplicate">与现有草稿同日同文</span></label
      >
      <div v-if="p.skippedTasks.length" class="text-xs bg-slate-50 p-2 text-slate-500">
        自动跳过
        <p v-for="t in p.skippedTasks" :key="t.sourceKey">
          {{ t.taskDate }} · {{ t.reason === 'EXEMPT' ? '免做日' : '非执行日' }} · {{ t.content }}
        </p>
      </div>
      <label class="block hint"
        ><input type="checkbox" v-model="skip" /> 自动跳过与现有草稿重复的行动项</label
      >
    </template></Modal
  >
</template>
