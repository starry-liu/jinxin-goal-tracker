<script setup lang="ts">
import { ref } from 'vue'
import type { GoalInput } from '../shared/types'
defineProps<{ goal: GoalInput }>()
const open = ref(false)
</script>
<template>
  <button type="button" class="my-1 text-xs text-indigo-700" @click="open = !open">
    {{ open ? '收起' : '＋' }} 达成标准与量化目标（选填）
  </button>
  <div v-if="open" class="inset-card">
    <label
      >预期成果 / 达成标准<textarea maxlength="5000" class="field" v-model="goal.successCriteria" />
    </label>
    <div class="grid grid-cols-2 gap-2">
      <label
        >量化目标数值<input
          type="number"
          step="any"
          class="field"
          :value="goal.targetValue"
          @input="
            goal.targetValue =
              ($event.target as HTMLInputElement).value === ''
                ? null
                : ($event.target as HTMLInputElement).valueAsNumber
          " /></label
      ><label>目标单位<input class="field" v-model="goal.targetUnit" maxlength="50" /></label>
    </div>
  </div>
</template>
