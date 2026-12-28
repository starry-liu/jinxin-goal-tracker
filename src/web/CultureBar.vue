<script setup lang="ts">
import { ref, computed } from 'vue'
import { useSession } from './session'
const s = useSession(),
  open = ref(false)
const next = computed(
  () =>
    s.culture?.milestones
      .filter((x) => x.endDate >= s.today)
      .map((x) => ({
        title: x.title,
        upcoming: x.startDate > s.today,
        days:
          (Date.parse(x.startDate > s.today ? x.startDate : x.endDate) - Date.parse(s.today)) /
          86400000,
      }))
      .sort((a, b) => a.days - b.days)[0],
)
</script>
<template>
  <section
    class="culture-bar mb-3 text-xs px-3 py-2 rounded-xl border"
    :class="
      s.features?.themeKey === 'TEAL'
        ? 'bg-teal-50 border-teal-200 text-teal-900'
        : s.features?.themeKey === 'AMBER'
          ? 'bg-amber-50 border-amber-200 text-amber-950'
          : 'bg-indigo-50 border-indigo-100 text-indigo-950'
    "
  >
    <div class="flex gap-2 items-center">
      <div class="flex-1 min-w-0">
        <div class="flex gap-2 items-center">
          <strong class="truncate">{{
            [s.culture?.termCode, s.term?.name, s.culture?.teamNickname].filter(Boolean).join(' · ')
          }}</strong>
          <span class="shrink-0" v-if="s.journey">{{
            s.journey.status === 'ACTIVE'
              ? '旅程第 ' + s.journey.currentDay + '/' + s.journey.totalDays + ' 天'
              : s.journey.status === 'ENDED'
                ? '已结束'
                : '待开班'
          }}</span>
        </div>
        <div class="flex gap-2 mt-0.5">
          <b v-if="!s.term?.isCurrent || s.archiveOnly" class="shrink-0">历史班级 · 只读</b
          ><span class="truncate" v-if="next"
            >{{ next.title }} · {{ next.days }}天后{{ next.upcoming ? '开始' : '结束' }}</span
          ><span class="truncate">{{ s.culture?.teamManifesto }}</span>
        </div>
      </div>
      <button class="font-bold py-2 shrink-0" :aria-expanded="open" @click="open = !open">
        {{ open ? '收起 ↑' : '展开文化 ↓' }}
      </button>
    </div>
    <div v-if="open" class="space-y-2 mt-3 border-t pt-2 whitespace-pre-wrap break-words">
      <p v-if="s.brand"><b>{{ s.brand.title }}</b> · {{ s.brand.subtitle }}</p>
      <p v-if="s.brand">{{ s.brand.slogan }}</p>
      <p v-if="s.culture?.teamManifesto">{{ s.culture.teamManifesto }}</p>
      <p v-if="s.culture?.sharedVision">共同愿景 · {{ s.culture.sharedVision }}</p>
      <p v-for="x in s.culture?.milestones" :key="x.id">
        <b>{{ x.title }}</b> · {{ x.startDate }} — {{ x.endDate }} {{ x.description }}
      </p>
      <p>旅程天数按北京时间自然日计算，考核仅看个人应做日</p>
    </div>
  </section>
</template>
