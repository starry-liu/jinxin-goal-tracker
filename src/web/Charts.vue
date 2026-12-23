<script setup lang="ts">
import { onMounted, onBeforeUnmount, ref } from 'vue'
import Chart from 'chart.js/auto'
import type { ReportPanoramaDTO } from '../shared/types'
import { month } from './session'
const props = defineProps<{ charts: ReportPanoramaDTO['charts'] }>()
const bar = ref<HTMLCanvasElement>(),
  line = ref<HTMLCanvasElement>()
let first: Chart<'bar'>, second: Chart<'line'>
onMounted(() => {
  const { monthly, weekly } = props.charts
  const mLabels = monthly.map((m) => month(m.yearMonth)),
    mOfficialData = monthly.map((m) => m.progress),
    mActiveData = monthly.map((m) => m.activeAvg)
  const wLabels = weekly.map((w) => w.weekLabel.replace('第', 'W').replace(/周$/, '')),
    wAvgProg = weekly.map((w) => (w.isFuture ? null : w.avgWeekProgress)),
    wOnTime = weekly.map((w) => (w.isFuture ? null : w.onTimeRate))
  first = new Chart(bar.value!, {
    type: 'bar',
    data: {
      labels: mLabels,
      datasets: [
        {
          label: '月累计完成度 (含未开启周分母)',
          data: mOfficialData,
          backgroundColor: 'rgba(79, 70, 229, 0.82)',
          borderRadius: 6,
          barPercentage: 0.55,
        },
        {
          label: '当月已开展周平均完成率',
          data: mActiveData,
          backgroundColor: 'rgba(16, 185, 129, 0.78)',
          borderRadius: 6,
          barPercentage: 0.55,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } },
      },
      scales: {
        y: { beginAtZero: true, max: 100, ticks: { callback: (v) => v + '%', font: { size: 11 } } },
        x: { ticks: { font: { size: 11 } } },
      },
    },
  })
  second = new Chart(line.value!, {
    type: 'line',
    data: {
      labels: wLabels,
      datasets: [
        {
          label: '周平均任务完成率',
          data: wAvgProg,
          borderColor: '#4f46e5',
          backgroundColor: 'rgba(79, 70, 229, 0.12)',
          fill: true,
          tension: 0.28,
          pointRadius: 4,
        },
        {
          label: '计划按时提交率',
          data: wOnTime,
          borderColor: '#10b981',
          borderDash: [4, 4],
          fill: false,
          tension: 0.25,
          pointRadius: 3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      spanGaps: false,
      plugins: {
        legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } },
      },
      scales: {
        y: { beginAtZero: true, max: 100, ticks: { callback: (v) => v + '%', font: { size: 11 } } },
        x: { ticks: { font: { size: 11 } } },
      },
    },
  })
})
onBeforeUnmount(() => {
  first?.destroy()
  second?.destroy()
})
</script>
<template>
  <div class="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
    <div class="lg:col-span-5 bg-white rounded-xl border border-slate-200 p-4 shadow-sm min-w-0">
      <div class="flex items-center justify-between mb-2">
        <div>
          <h3 class="text-xs font-bold text-slate-800">每月任务完成度与已开展周对比</h3>
          <p class="text-[11px] text-slate-500">
            蓝色为月度累计口径(含未来周分母)，绿色为当月已开展周实际完成率
          </p>
        </div>
      </div>
      <div class="relative h-48"><canvas ref="bar" /></div>
    </div>
    <div class="lg:col-span-7 bg-white rounded-xl border border-slate-200 p-4 shadow-sm min-w-0">
      <div class="flex items-center justify-between mb-2">
        <div>
          <h3 class="text-xs font-bold text-slate-800">
            各月每周趋势（共 {{ charts.weekly.length }} 周）
          </h3>
          <p class="text-[11px] text-slate-500">已封周采用快照定稿值，本周实时更新，未开启周不绘制</p>
        </div>
      </div>
      <div class="relative h-48"><canvas ref="line" /></div>
    </div>
  </div>
</template>
