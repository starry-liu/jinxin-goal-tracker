<script setup lang="ts">
import { ref } from 'vue'
import { results } from './growth'
import type { GoalDTO, GoalLocator } from '../shared/types'
import OutcomeModal from './OutcomeModal.vue'
defineProps<{
  goal: GoalDTO
  level: GoalLocator['goalLevel']
  period?: string
  userId: number
  invalid?: boolean
}>()
defineEmits<{ refresh: [] }>()
const open = ref(false)
</script>
<template>
  <span class="actions text-xs" @click.stop>
    <span v-if="goal.successCriteria || goal.targetValue != null" class="text-slate-600"
      >{{ goal.successCriteria }} {{ goal.targetValue ?? '' }}{{ goal.targetUnit }}</span
    >
    <button
      class="badge py-1"
      :class="goal.currentOutcome?.outcomeStatus === 'ACHIEVED' ? 'bg-emerald-100 text-emerald-800' : ''"
      @click="open = true"
    >
      {{ results[goal.currentOutcome?.outcomeStatus ?? 'UNRECORDED'] }} ·
      {{ goal.currentOutcome?.revision ? '查看成果' : '记录成果'
      }}{{
        goal.currentOutcome?.timing === 'POST_SEAL'
          ? ' · 封存后补充'
          : goal.sealCutoffAt && goal.currentOutcome?.revision
            ? ' · 封存时已记录'
            : ''
      }}
    </button>
    <OutcomeModal
      v-if="open"
      :goal="goal"
      :level="level"
      :period="period || ''"
      :user-id="userId"
      :invalid="invalid"
      @close="open = false"
      @refresh="$emit('refresh')"
  /></span>
</template>
