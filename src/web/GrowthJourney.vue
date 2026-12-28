<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useSession, request, warn, dateTime, pct } from './session'
import { results, states, responses } from './growth'
const p = defineProps<{ userId: number }>(),
  s = useSession()
const modes = {
  VISION: '成长愿景',
  COMMITMENT: '承诺',
  OUTCOME: '成果记录',
  REFLECTION: '周复盘',
  FOLLOWUP: '教练反馈',
  SUPPORT: '支持互助',
  MOMENT: '团队分享',
}
const restricted = p.userId !== s.user!.id && !s.user?.isAdmin && !s.user?.isCoach
const modules = s.modules.filter(
  (x) => !restricted || s.user?.enabledDirectorModules?.includes(x.moduleCode),
)
const summary = ref(false),
  mod = ref(''),
  ym = ref(''),
  week = ref(''),
  type = ref(''),
  stage = ref(''),
  loading = ref(false),
  cursor = ref('')
type Item = {
  sortKey: string
  type: keyof typeof modes
  summary: string
  moduleCode: string
  recordedAt: number
  periodKey: string
  goalLevel: string
  goalTitle: string
  revision: number
  sealPhase: string
  occurredDate: string
  outcomeStatus: keyof typeof results
  status: keyof typeof states
  responseKind: keyof typeof responses
  [k: string]: string | number | undefined
}
type Summary = {
  vision?: { content: string }
  actionSummary: {
    modules: {
      moduleCode: string
      participatingWeeks: number
      total: number
      done: number
      onTimeWeeks: number
      termProgress: number | null
    }[]
  }
  outcomeSummary: {
    goalLevel: string
    totalGoals: number
    counts: Record<keyof typeof results, number>
    postSealCount: number
    sealTimeCount: number
  }[]
  reflectionSummary: { reflectionWeeks: number; followupCount: number; recent: Item[] }
  contributionSummary: Item[]
}
const rows = ref<Item[]>([]),
  report = ref<Summary>(),
  label = (code: string) => modules.find((x) => x.moduleCode === code)?.moduleName
const stageName = computed(
  () =>
    s.culture?.milestones.find((x) => x.id === Number(stage.value))?.title || '全班期 / 结业总结',
)
let seq = 0
async function load(more = false) {
  const id = ++seq
  if (!more) {
    rows.value = []
    report.value = undefined
    cursor.value = ''
  }
  loading.value = true
  const url = '/terms/' + s.termId + '/growth-',
    args = { userId: p.userId, moduleCode: mod.value || undefined }
  try {
    if (summary.value) {
      const x = await request<Summary>(url + 'summary', 'GET', {
        ...args,
        milestoneId: stage.value || undefined,
      })
      if (id === seq) report.value = x
    } else {
      const x = await request<{ items: Item[]; nextCursor: string }>(url + 'timeline', 'GET', {
        ...args,
        cursor: cursor.value || undefined,
        yearMonth: ym.value || undefined,
        weekStart: week.value || undefined,
        type: type.value || undefined,
      })
      if (id === seq) {
        rows.value.push(...x.items)
        cursor.value = x.nextCursor
      }
    }
  } catch (e) {
    if (id === seq) warn(e)
  } finally {
    if (id === seq) loading.value = false
  }
}
watch(ym, () => (week.value = ''))
watch([mod, summary, ym, week, type, stage, () => s.syncKey], () => load(), { immediate: true })
function print() {
  window.print()
}
</script>
<template>
  <div class="growth">
    <section class="panel">
      <h2>
        {{ s.term?.name }} · {{ userId === s.user?.id ? s.user.displayName : '学员 #' + userId }} ·
        {{ summary ? stageName : '成长时间线' }} {{ label(mod) }}
      </h2>
      <div class="actions print:hidden">
        <button :class="!summary ? 'primary' : 'btn'" @click="summary = false">成长时间线</button
        ><button :class="summary ? 'primary' : 'btn'" @click="summary = true">
          阶段检核与结业总结
        </button>
        <select class="btn" v-model="mod" aria-label="历程板块">
          <option value="">全部授权板块</option>
          <option v-for="m in modules" :value="m.moduleCode">{{ m.moduleName }}</option>
        </select>
        <template v-if="!summary"
          ><select class="btn" v-model="ym" aria-label="历程月份">
            <option value="">全部月份</option>
            <option v-for="x in s.term?.months">{{ x }}</option>
          </select>
          <select class="btn" v-model="week" aria-label="历程周次">
            <option value="">全部周次</option>
            <option
              v-for="w in s.term?.weeks.filter((x) => !ym || x.yearMonth === ym)"
              :value="w.weekStart"
            >
              {{ w.weekLabel }} · {{ w.weekStart }}
            </option>
          </select>
          <select class="btn" v-model="type" aria-label="历程类型">
            <option value="">全部类型</option>
            <option v-for="(v, k) in modes" :value="k">{{ v }}</option>
          </select></template
        >
        <template v-else
          ><select class="btn" v-model="stage" aria-label="总结阶段">
            <option value="">全班期 / 结业总结</option>
            <option v-for="x in s.culture?.milestones" :value="x.id">{{ x.title }}</option>
          </select>
          <button class="btn" :disabled="!report" @click="print">
            🖨️ 打印 / 导出总结预览
          </button></template
        >
      </div>
    </section>
    <div v-if="report" class="grid md:grid-cols-2 gap-3">
      <section class="panel">
        <p v-if="report.vision">成长愿景 · {{ report.vision.content }}</p>
        <h2>行动执行事实</h2>
        <p v-if="!report.actionSummary.modules.length">暂无参与记录</p>
        <div class="inset-card" v-for="m in report.actionSummary.modules">
          <b>{{ label(m.moduleCode) }}</b> · 参训 {{ m.participatingWeeks }} 周 · 行动
          {{ m.done }}/{{ m.total }} · 按时 {{ m.onTimeWeeks }} 周 · 全期进度
          {{ pct(m.termProgress) }}
        </div>
      </section>
      <section class="panel">
        <h2>最新有效成果进展</h2>
        <div class="inset-card" v-for="x in report.outcomeSummary">
          <b>{{ x.goalLevel }} · {{ x.totalGoals }} 条</b>
          <div class="actions">
            <span v-for="(n, k) in x.counts">{{ results[k] }} {{ n }}</span>
          </div>
          封存时已记录 {{ x.sealTimeCount }} · 封存后补充 {{ x.postSealCount }}
        </div>
      </section>
      <section class="panel md:col-span-2">
        <h2>
          复盘 {{ report.reflectionSummary.reflectionWeeks }} 周 · 反馈
          {{ report.reflectionSummary.followupCount }} 条
        </h2>
        <p v-for="x in report.reflectionSummary.recent">
          {{ x.weekStart }} · {{ x.summary }} {{ x.discoveries }} {{ x.nextAdjustments }}
        </p>
        <h2>公开分享与贡献</h2>
        <p v-if="!report.contributionSummary.length">未记录</p>
        <p v-for="x in report.contributionSummary">{{ x.summary }} {{ x.helpToOthers }}</p>
      </section>
    </div>
    <template v-if="!summary"
      ><article class="panel border-l-4 border-l-teal-600" v-for="x in rows" :key="x.sortKey">
        <div class="actions">
          <b>{{ modes[x.type] }} · {{ label(x.moduleCode) }} {{ x.goalLevel }} {{ x.periodKey }}</b
          ><small>记录于 {{ dateTime(x.recordedAt) }}</small>
        </div>
        <div v-if="x.type === 'OUTCOME'" class="actions">
          <strong>{{ x.goalTitle }}</strong><span class="badge"
            >{{ results[x.outcomeStatus] }} · v{{ x.revision }}</span
          >{{ x.sealPhase === 'POST_SEAL' ? '封存后补充' : '封存时已记录' }}
          <span v-if="x.occurredDate">发生日期 {{ x.occurredDate }}</span> {{ x.actualValue ?? ''
          }}{{ x.actualUnit }}
        </div>
        <p v-if="x.type === 'SUPPORT'">
          {{ states[x.status] }} {{ responses[x.responseKind] }} {{ x.responseText }}
        </p>
        <p class="whitespace-pre-wrap">{{ x.summary }}</p>
        <p class="text-teal-800">
          {{ x.actionLinkLabel }} {{ x.successCriteria }} {{ x.nextStepNote }}
        </p>
        <p
          v-for="key in [
            'blockers',
            'discoveries',
            'nextAdjustments',
            'observation',
            'appreciation',
            'question',
            'suggestedNextStep',
            'helpToOthers',
          ]"
          :key="key"
        >
          {{ x[key] }}
        </p>
      </article>
      <p v-if="!rows.length && !loading" class="panel">
        此范围暂无记录，可调整筛选或查看已有承诺。
      </p>
      <button v-if="cursor" class="btn" :disabled="loading" @click="load(true)">
        加载更多
      </button></template
    >
    <p v-if="loading">正在读取…</p>
  </div>
</template>
<style>
@media print {
  header {
    display: none !important;
  }
  .learner-nav {
    display: none !important;
  }
  .culture-bar {
    display: none !important;
  }
  nav,
  [role='status'],
  [class~='print:hidden'] {
    display: none !important;
  }
  body,
  main {
    background: white !important;
    padding: 0 !important;
  }
  .panel {
    box-shadow: none !important;
    break-inside: avoid;
  }
}
</style>
