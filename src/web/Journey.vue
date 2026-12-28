<script setup lang="ts">
import type { CultureContext } from '../shared/types'
defineProps<{ info: CultureContext; name?: string }>()
</script>
<template>
  <section class="hero">
    <div class="actions justify-between">
      <span class="text-xs tracking-wider text-indigo-200">{{ info.brand.subtitle }}</span
      ><slot />
    </div>
    <h1 class="font-bold text-lg">{{ info.brand.title }}</h1>
    <p class="text-sm text-indigo-100">{{ info.brand.slogan }}</p>
    <template v-if="info.journey && info.culture">
      <div class="border-t border-white/20 pt-3 actions">
        <b>{{ [info.culture.termCode, name, info.culture.teamNickname].filter(Boolean).join(' · ') }}</b>
        <strong class="text-amber-200">{{
          info.journey.status === 'ACTIVE'
            ? '旅程第 ' + info.journey.currentDay + ' / ' + info.journey.totalDays + ' 天'
            : info.journey.status === 'ENDED'
              ? '旅程已结束'
              : '待开学'
        }}</strong>
      </div>
      <div class="bg-white/15 rounded-full h-1.5">
        <div
          class="rounded-full h-full bg-teal-400"
          :style="{ width: (100 * info.journey.currentDay) / info.journey.totalDays + '%' }"
        />
      </div>
      <p class="text-xs text-indigo-200">按北京时间自然日计算，考核仅看个人应做日</p>
      <p v-if="info.culture.teamManifesto" class="whitespace-pre-wrap text-amber-100">
        {{ info.culture.teamManifesto }}
      </p></template
    >
    <p v-else>暂无活跃学期，请联系管理员确认排期。</p>
  </section>
</template>
