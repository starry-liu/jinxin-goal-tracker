<script setup lang="ts">
import type { FollowupDTO } from '../shared/types'
import { feedbackLabels, additional } from './reviews'
defineProps<{ item: FollowupDTO }>()
</script>
<template>
  <div class="space-y-1 whitespace-pre-wrap">
    <template v-for="(label, k) in feedbackLabels" :key="k"
      ><p v-if="item[k]">
        <b class="text-teal-800">{{ label }}</b> · {{ item[k] }}
      </p></template
    >
    <p v-if="additional(item)">{{ item.content }}</p>
    <p v-if="item.nextCheckinDate">后续沟通日期 · {{ item.nextCheckinDate }}</p>
  </div>
</template>
