<script setup lang="ts">
import { ref } from 'vue'
import Accounts from './Accounts.vue'
import { lifecycle } from './classes'
import { useRoute, useRouter } from 'vue-router'
import type { AdminHealthDTO } from '../shared/types'
import { useSession, request, warn, dateTime } from './session'
import Members from './Members.vue'
import Rules from './Rules.vue'
import Terms from './Terms.vue'
import Wecom from './Wecom.vue'
import CultureAdmin from './CultureAdmin.vue'
import Backups from './Backups.vue'
const tabs = [
  { key: 'users', label: '👥 成员与角色' },
  { key: 'modules', label: '⏱️ 模块时间规则与周中延期' },
  { key: 'terms', label: '📅 班级管理' },
  { key: 'wecom', label: '🤖 企微双通道与分片日志' },
  { key: 'backups', label: '💾 SQLite 在线热备与审计' },
  { key: 'culture', label: '🌱 团队文化与成长设置' },
  { key: 'accounts', label: '人员账号库' },
]
const views = [Members, Rules, Terms, Wecom]
const router = useRouter()
function choose(termId: number) {
  router.replace({ path: '/admin', query: { termId, tab: tabs[tab.value].key } })
}
const route = useRoute(),
  s = useSession(),
  tab = ref(
    Math.max(
      0,
      tabs.findIndex((t) => t.key === route.query.tab),
    ),
  )
const h = ref<AdminHealthDTO>()
let seq = 0
async function health() {
  const id = ++seq
  try {
    const result = await request<AdminHealthDTO>('/admin/health')
    if (id === seq) h.value = result
  } catch (e) {
    warn(e)
  }
}
void health()
</script>
<template>
  <div class="space-y-4 fade-in">
    <div
      class="bg-white rounded-xl border border-slate-200 px-5 py-3.5 shadow-sm flex flex-wrap items-center justify-between gap-3"
    >
      <div>
        <h1 class="text-base font-bold text-slate-900">系统管理与参数设定后台</h1>
        <p class="text-xs text-slate-500 mt-0.5">
          涵盖成员与模块总监授权、每周执行日与四大时间节点设定、学期起止周期自动对齐、企微双群推送与在线热备
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-lg">
        <button
          v-for="(t, i) in tabs"
          :key="t.key"
          class="px-3 py-1.5 rounded-md text-xs font-semibold transition"
          :class="
            i === tab ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          "
          @click="tab = i"
        >
          {{ t.label }}
        </button>
      </div>
    </div>
    <section
      class="panel flex flex-wrap gap-2 items-center text-xs p-3"
      aria-label="系统运行健康摘要"
    >
      <strong>系统运行健康摘要</strong>
      <template v-if="h"
        ><span>{{ h.dbStatus === 'ok' ? '🟢 SQLite 正常' : '🔴 异常' }}</span>
        <button class="btn" @click="tab = 4">
          最近已验证热备 ·
          {{ h.latestVerifiedBackupAt ? dateTime(h.latestVerifiedBackupAt) : '⚠️ 尚未验证' }}
        </button>
        <button
          class="btn"
          :class="{ 'bg-amber-50 text-amber-800': h.pendingSealWeeksCount }"
          @click="tab = 2"
        >
          待补封历史周 {{ h.pendingSealWeeksCount }} 周
        </button>
        <button
          class="btn"
          :class="{
            'bg-amber-50 text-amber-800': h.failedNotificationsCount + h.reviewNotificationsCount,
          }"
          @click="tab = 3"
        >
          企微失败 {{ h.failedNotificationsCount }} 条 · 待核对 {{ h.reviewNotificationsCount }} 条
        </button>
        <button
          class="btn"
          :class="{ 'bg-amber-50 text-amber-800': h.missingDirectorModules.length }"
          @click="tab = 0"
        >
          缺任总监 ·
          {{ h.missingDirectorModules.map((m) => m.moduleName).join('、') || '全部已指派' }}
        </button></template
      >
      <button class="btn ml-auto" @click="health">↻ 刷新状态</button>
    </section>
    <section class="panel actions text-xs" v-if="![4, 6].includes(tab)">
      <label
        >目标班级
        <select
          class="btn max-w-full"
          aria-label="目标班级"
          :value="s.termId"
          @change="choose(Number(($event.target as HTMLSelectElement).value))"
        >
          <option v-for="t in s.terms" :value="t.id">{{ t.name }} · {{ lifecycle(t) }}</option>
        </select></label
      >
      <b v-if="s.term">当前正在编辑：【{{ s.term.name }}（{{ lifecycle(s.term) }}）】</b>
      <p class="text-amber-800" v-if="s.term?.isArchived">已归档只读（仅可调整退班成员历史授权）</p>
    </section>
    <Accounts v-if="tab === 6" /><Backups v-else-if="tab === 4" @health="health" />
    <Terms v-else-if="tab === 2" @culture="tab = 5" @select="choose" />
    <template v-else-if="s.term"
      ><Members :key="s.termId" v-if="tab === 0" />
      <fieldset
        v-else
        class="min-w-0 disabled:opacity-75"
        :disabled="s.term.isArchived"
        :key="s.termId + '-' + s.code"
      >
        <CultureAdmin v-if="tab === 5" /><component v-else :is="views[tab]" /></fieldset
    ></template>
  </div>
</template>
