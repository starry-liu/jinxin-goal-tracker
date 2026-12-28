<script setup lang="ts">
import type { OutcomeImpactDTO } from '../shared/types'
import { results } from './growth'
defineProps<{ impact: OutcomeImpactDTO }>()
</script>
<template>
  <div class="inset-card text-rose-800">
    <b>以下承诺关联了成果，删除后将保留历史流水。请核对后确认。</b>
    <p v-for="(d, i) in impact.details" :key="i">
      {{ d.goalLevel }} · {{ d.content }} · {{ results[d.outcomeStatus] }} {{ d.actualOutcome }}
      {{ d.actualValue ?? '' }}{{ d.actualUnit }}
    </p>
  </div>
</template>
