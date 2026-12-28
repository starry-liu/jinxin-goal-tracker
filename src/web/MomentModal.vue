<script setup lang="ts">
import { ref, watch } from 'vue'
import type { MomentDTO, GoalOutcomeDTO, GoalLocator } from '../shared/types'
import { useSession, request, warn } from './session'
import Modal from './Modal.vue'
const { initial: x } = defineProps<{ initial: Partial<MomentDTO> }>()
const emit = defineEmits<{ close: []; saved: [] }>()
const s = useSession(),
  base = '/terms/' + s.termId + '/moments'
const kind = ref(x.kind || 'MOMENT'),
  outcomeSummary = ref(x.outcomeSummary || ''),
  help = ref(x.helpToOthers || ''),
  mod = ref(x.moduleCode || ''),
  goals = ref<GoalOutcomeDTO[]>([]),
  selected = ref(''),
  loading = ref(false)
const key = (g: GoalLocator) => [g.goalLevel, g.periodKey, g.goalId].join('/')
let seq = 0
watch(
  mod,
  async (m) => {
    const i = ++seq
    selected.value = ''
    goals.value = []
    loading.value = !!m
    if (!m) return
    try {
      const list = await request<GoalOutcomeDTO[]>('/workbench/' + m + '/outcomes', 'GET', {
        termId: s.termId,
      })
      if (i === seq) {
        goals.value = list
        if (i === 1 && x.goal) selected.value = key(x.goal)
      }
    } catch (e) {
      warn(e)
    } finally {
      if (i === seq) loading.value = false
    }
  },
  { immediate: true },
)
async function save() {
  const goal = goals.value.find((g) => key(g) === selected.value)
  if (selected.value && !goal) throw Error('原关联目标已不可用，请重新选择')
  await request(base + (x.id ? '/' + x.id : ''), x.id ? 'PATCH' : 'POST', {
    revision: x.revision,
    kind: kind.value,
    outcomeSummary: outcomeSummary.value,
    helpToOthers: help.value,
    moduleCode: mod.value || null,
    goal: goal ? { goalLevel: goal.goalLevel, periodKey: goal.periodKey, goalId: goal.goalId } : null,
  })
  emit('saved')
}
</script>
<template>
  <Modal
    title="分享给本班"
    :save="save"
    ok="确认公开"
    :disabled="loading || !outcomeSummary.trim()"
    @close="emit('close')"
  >
    <label
      >分享类型<select class="field" v-model="kind">
        <option value="MOMENT">成长瞬间</option>
        <option value="CONTRIBUTION">我的贡献</option>
      </select></label
    >
    <label class="block"
      >成果说明<textarea required class="field" maxlength="1000" v-model="outcomeSummary" />
    </label>
    <label class="block"
      >对他人的实际帮助<textarea class="field" maxlength="1000" v-model="help" />
    </label>
    <label class="block"
      >关联板块<select class="field" v-model="mod">
        <option value="">无</option>
        <option
          v-for="m in s.modules.filter((x) => x.isEnabled)"
          :value="m.moduleCode"
          :key="m.moduleCode"
        >
          {{ m.moduleName }}
        </option>
      </select></label
    >
    <label class="block" v-if="mod"
      >关联本人目标<select class="field" v-model="selected">
        <option value="">无</option>
        <option v-for="g in goals" :key="key(g)" :value="key(g)">
          {{ g.goalLevel }} {{ g.periodKey }} · {{ g.content }}
        </option>
      </select></label
    >
    <p class="hint" v-if="selected">所选目标标题将对本班可见，请确认不含隐私。</p></Modal
  >
</template>
