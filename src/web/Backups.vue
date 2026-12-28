<script setup lang="ts">
import { ref } from 'vue'
import { request, download, toast, warn, dateTime, useSession } from './session'
import type { AuditLogDTO, BackupDTO } from '../shared/types'
import Modal from './Modal.vue'
const emit = defineEmits<{ health: [] }>()
const backups = ref<BackupDTO[]>([]),
  logs = ref<AuditLogDTO[]>([]),
  busy = ref(false),
  selected = ref(''),
  pass = ref('')
const s = useSession(),
  filters = ref({ termId: '', action: '', operatorId: '', from: '', to: '' })
let serial = 0
async function audit() {
  const id = ++serial
  try {
    const rows = await request<AuditLogDTO[]>(
      '/admin/audit-logs',
      'GET',
      Object.fromEntries(Object.entries(filters.value).filter(([, v]) => v)),
    )
    if (id === serial) logs.value = rows
  } catch (e) {
    warn(e)
  }
}
async function load() {
  try {
    backups.value = await request('/admin/backups')
    await audit()
  } catch (e) {
    warn(e)
  }
}
void load()
async function create() {
  busy.value = true
  try {
    await request('/admin/backups', 'POST')
    emit('health')
    toast('在线热备已创建')
    await load()
  } catch (e) {
    warn(e)
  } finally {
    busy.value = false
  }
}
async function save() {
  try {
    await download(
      '/admin/backups/' + encodeURIComponent(selected.value) + '/download',
      selected.value,
      {},
      pass.value,
    )
  } catch (e) {
    if (e instanceof Error && e.message === '管理员密码校验未通过') throw e
    throw Error('下载失败，请核对管理员密码与备份状态')
  }
  await load()
}
</script>
<template>
  <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
    <section class="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-3 min-w-0">
      <div class="flex items-center justify-between flex-wrap">
        <div>
          <h2 class="text-sm font-bold text-slate-900">SQLite 在线热备列表</h2>
          <p class="text-xs text-slate-500">每日 03:00 自动执行 · 保留 14 天</p>
        </div>
        <button
          class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
          :disabled="busy"
          @click="create"
        >
          + 立即创建在线热备
        </button>
      </div>
      <div class="divide-y divide-slate-200 text-xs">
        <div
          v-for="b in backups"
          :key="b.filename"
          class="py-2.5 flex items-center justify-between flex-wrap"
        >
          <div class="min-w-0 break-all">
            <div class="font-mono font-semibold text-slate-800">{{ b.filename }}</div>
            <div class="text-[11px] text-slate-500">
              {{ dateTime(b.createdAt) }} ·
              {{
                b.type === 'MANUAL'
                  ? '管理员手动热备'
                  : b.type === 'SCHEDULED'
                    ? '定时热备'
                    : '历史备份'
              }}
              · {{ (b.size / 1024).toFixed(1) }} KB
            </div>
          </div>
          <span
            v-if="b.verified"
            class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[11px] font-semibold"
            :title="dateTime(b.verifiedAt)"
            >完整性校验通过</span
          ><span v-else>待校验</span
          ><button class="btn" @click="selected = b.filename">下载 .db</button>
        </div>
        <p v-if="!backups.length" class="text-xs text-slate-500">暂无热备文件</p>
      </div>
    </section>
    <section class="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-3">
      <h2 class="font-bold">按班审计日志</h2>
      <form class="grid gap-2 grid-cols-2 text-xs" @submit.prevent="audit">
        <select class="field" v-model="filters.termId">
          <option value="">全部班级</option>
          <option value="global">全局或未绑定</option>
          <option v-for="t in s.terms" :value="t.id">{{ t.name }}</option></select
        ><input class="field" placeholder="动作类型" v-model.trim="filters.action" /><input
          type="number"
          min="1"
          class="field"
          placeholder="操作人 ID"
          v-model="filters.operatorId"
        /><button class="primary">筛选日志</button
        ><label>起日<input type="date" class="field" v-model="filters.from" /></label
        ><label>止日<input type="date" class="field" v-model="filters.to" /></label>
      </form>
      <div class="divide-y divide-slate-200 text-xs max-h-72 overflow-y-auto">
        <div v-for="l in logs" :key="l.id" class="py-2.5 space-y-0.5">
          <span class="badge">{{ l.termName || '全局或未绑定' }}</span>
          <div class="flex items-center justify-between">
            <span class="font-bold text-slate-800">{{ l.action }} · {{ l.actor || '系统' }}</span
            ><span class="text-[11px] text-slate-400 tabular-nums">{{
              dateTime(l.createdAt)
            }}</span>
          </div>
          <div class="text-slate-600">{{ l.detail }}</div>
        </div>
      </div>
    </section>
    <Modal
      v-if="selected"
      title="下载热备 · 二次验证"
      :save="save"
      ok="验证并下载"
      @close="
        () => {
          selected = ''
          pass = ''
        }
      "
      ><p class="hint">备份包含敏感业务数据，请妥善保管。</p>
      <label class="block"
        >管理员当前密码<input
          class="field"
          type="password"
          v-model="pass"
          required
          autocomplete="current-password" /></label
    ></Modal>
  </div>
</template>
