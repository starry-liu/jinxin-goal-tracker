<script setup lang="ts">
import { ref } from 'vue'
import { useSession, request } from './session'
import { results, useRead } from './growth'
import { statuses, useReview } from './reviews'
import type { WeeklyReviewDTO } from '../shared/types'
import SupportModal from './SupportModal.vue'
import Feedback from './Feedback.vue'
const s = useSession(),
  support = ref('')
const { data, load, loading } = useRead(async () =>
  s.termId && s.code
    ? (
        await request<WeeklyReviewDTO[]>('/workbench/' + s.code + '/reviews', 'GET', {
          termId: s.termId,
        })
      ).reverse()
    : [],
)
const show = useReview(load)
</script>
<template>
  <div class="growth">
    <section class="hero">
      <h1 class="font-bold text-lg">成长复盘 · {{ s.mod?.moduleName }}</h1>
      <p>检视承诺和行动，选择下一步。复盘仅本人及授权督导可见。</p>
      <div v-if="s.term?.isCurrent" class="actions">
        <button class="btn" @click="support = 'create'">申请支持</button
        ><button class="btn" @click="support = 'list'">收发列表</button>
      </div>
    </section>
    <div v-if="!loading && !data?.length" class="panel">暂无已开始的参与周</div>
    <section class="panel" v-for="w in data" :key="w.weekStart">
      <div class="actions justify-between">
        <h2>{{ w.weekLabel }} · {{ w.weekStart }}</h2>
        <button
          class="primary"
          @click="show(s.user!, w, () => !!data?.some((x) => x.weekStart === w.weekStart))"
        >
          {{ s.term?.isCurrent ? (w.reflection ? '编辑复盘' : '撰写复盘') : '查看复盘' }}
        </button>
      </div>
      <div class="inset-card" v-for="g in w.outcomes" :key="g.goalLevel + g.periodKey + g.goalId">
        {{ g.goalLevel }} · {{ g.content }} <span class="badge">{{ results[g.outcomeStatus] }}</span>
        {{ g.actualOutcome }} {{ g.actualValue ?? '' }}{{ g.actualUnit }}
      </div>
      <div class="space-y-1 whitespace-pre-wrap" v-if="w.reflection">
        <p>本周成果 · {{ w.reflection.summary }}</p>
        <p v-if="w.reflection.blockers">差距 · {{ w.reflection.blockers }}</p>
        <p v-if="w.reflection.discoveries">发现 · {{ w.reflection.discoveries }}</p>
        <p v-if="w.reflection.nextAdjustments">下一步 · {{ w.reflection.nextAdjustments }}</p>
      </div>
      <div v-for="f in w.followups" :key="f.id" class="border-l-2 border-teal-500 pl-3">
        <b>{{ f.authorName }} · {{ statuses[f.followupStatus] }}</b
        ><Feedback :item="f" />
      </div>
    </section>
    <SupportModal v-if="support && s.current" :create="support === 'create'" @close="support = ''" />
  </div>
</template>
