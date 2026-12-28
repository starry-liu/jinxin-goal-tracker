<script setup lang="ts">
import { ref, watch } from 'vue'
import { request, toast, warn, dateTime, useSession } from './session'
import type { NotificationLogDTO as Log } from '../shared/types'
import Modal from './Modal.vue'
const s = useSession(),
  code = ref(s.code || 'career'),
  logs = ref<Log[]>([])
const hooks = ref({ studentWebhookUrl: '', directorWebhookUrl: '' })
const alerts = {
  enableRemindNotify: '计划催填',
  enableDeadlineNotify: '截止通报',
  enableDailyNotify: '每日检核',
  enableWeeklyNotify: '封周战报',
}
const filters = ref({ moduleCode: '', channel: '', status: '' })
let logSeq = 0
const info = ref<
  Record<keyof typeof alerts, boolean> & {
    revision: number
    studentWebhookMasked: string | null
    directorWebhookMasked: string | null
  }
>()
const url = () => '/admin/terms/' + s.termId + '/modules/' + code.value
const review = ref<Log>(),
  conclusion = ref(''),
  channel = ref('')
let seq = 0
async function load() {
  const id = ++seq
  info.value = undefined
  hooks.value = { studentWebhookUrl: '', directorWebhookUrl: '' }
  try {
    const cfg = await request<NonNullable<typeof info.value>>(url())
    if (id === seq) info.value = cfg
  } catch (e) {
    warn(e)
  }
}
async function refresh() {
  try {
    const n = ++logSeq
    const rows = await request<Log[]>('/admin/notifications', 'GET', {
      termId: s.termId,
      ...filters.value,
    })
    if (n === logSeq) logs.value = rows
  } catch (e) {
    warn(e)
  }
}
watch(code, load, { immediate: true })
watch(filters, refresh, { deep: true, immediate: true })
async function save() {
  if (!info.value) return
  const body = {
    ...Object.fromEntries(Object.entries(hooks.value).filter(([, v]) => v)),
    ...Object.fromEntries(
      (Object.keys(alerts) as (keyof typeof alerts)[]).map((k) => [k, info.value![k]]),
    ),
  }
  const path = url()
  try {
    const p = await request<{ previewVersion: string }>(path + '/preview', 'POST', body)
    if (path !== url()) return
    await request(path, 'PUT', {
      ...body,
      revision: info.value?.revision,
      previewVersion: p.previewVersion,
    })
    toast('企微配置已保存')
    await load()
  } catch (e) {
    warn(e)
  }
}
async function test() {
  await request(url() + '/test-webhook', 'POST', {
    channel: channel.value,
    webhookUrl:
      channel.value === 'STUDENT_GROUP'
        ? hooks.value.studentWebhookUrl
        : hooks.value.directorWebhookUrl,
  })
  toast('测试卡片已入队')
  await refresh()
}
async function retry() {
  const r = await request<{ status: string }>(
    '/admin/notifications/' + review.value!.id + '/retry',
    'POST',
    { conclusion: conclusion.value || undefined },
  )
  toast(r.status === 'PENDING' ? '该分片已重新入队' : '已记录核对结论')
  await refresh()
}
</script>
<template>
  <section class="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 class="text-sm font-bold text-slate-900">企业微信双群机器人 Webhook 配置与限频日志</h2>
        <p class="text-xs text-slate-500">
          学员大群公示 + 总监督导群 · 同一机器人滚动 60 秒最多 20 次，未知结果须人工核对。
        </p>
      </div>
      <div class="flex items-center gap-2 flex-wrap">
        <select class="btn" v-model="code" aria-label="企微模块">
          <option v-for="m in s.modules" :key="m.moduleCode" :value="m.moduleCode">
            {{ m.moduleName }}
          </option></select
        ><button
          class="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
          @click="channel = 'STUDENT_GROUP'"
        >
          发送学员大群测试卡片</button
        ><button
          class="px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold"
          @click="channel = 'DIRECTOR_GROUP'"
        >
          发送总监督导群测试
        </button>
      </div>
    </div>
    <form @submit.prevent="save">
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
        <div class="p-3 rounded-lg bg-slate-50 border border-slate-200">
          <label class="font-bold text-slate-700"
            >学员大群 Webhook<input
              type="password"
              autocomplete="off"
              v-model.trim="hooks.studentWebhookUrl"
              class="field"
              placeholder="留空不覆盖旧值"
          /></label>
          <div class="text-slate-500 font-mono mt-1 break-all">
            {{ info?.studentWebhookMasked || '未配置' }}
          </div>
        </div>
        <div class="p-3 rounded-lg bg-slate-50 border border-slate-200">
          <label class="font-bold text-slate-700"
            >总监督导群 Webhook<input
              type="password"
              autocomplete="off"
              class="field"
              v-model.trim="hooks.directorWebhookUrl"
              placeholder="留空不覆盖旧值"
          /></label>
          <div class="text-slate-500 font-mono mt-1 break-all">
            {{ info?.directorWebhookMasked || '未配置' }}
          </div>
        </div>
      </div>
      <div class="actions mt-3" v-if="info">
        <label v-for="(name, k) in alerts"
          ><input type="checkbox" v-model="info[k]" /> {{ name }}</label
        >
      </div>
      <div class="flex justify-between pt-3">
        <button class="primary" :disabled="!info">保存双群配置</button
        ><button class="btn" type="button" @click="refresh">刷新投递日志</button>
      </div>
    </form>
    <div class="actions">
      投递日志 · {{ s.term?.name
      }}<select class="btn" v-model="filters.moduleCode">
        <option value="">全部板块</option>
        <option v-for="m in s.modules" :value="m.moduleCode">{{ m.moduleName }}</option></select
      ><select class="btn" v-model="filters.channel">
        <option value="">全部渠道</option>
        <option value="STUDENT_GROUP">学员群</option>
        <option value="DIRECTOR_GROUP">督导群</option></select
      ><select class="btn" v-model="filters.status">
        <option value="">全部状态</option>
        <option
          v-for="x in ['PENDING', 'SENDING', 'SUCCESS', 'FAILED', 'UNKNOWN', 'REVIEW', 'SKIPPED']"
        >
          {{ x }}
        </option>
      </select>
    </div>
    <div class="overflow-x-auto">
      <table class="w-full text-left border-collapse text-xs min-w-[950px]">
        <thead>
          <tr class="bg-slate-50 border-b border-slate-200 text-slate-600">
            <th class="py-2.5 px-3 font-semibold">投递时间</th>
            <th class="py-2.5 px-3 font-semibold">模块 & 类型</th>
            <th class="py-2.5 px-3 font-semibold">目标通道</th>
            <th class="py-2.5 px-3 font-semibold">分片</th>
            <th class="py-2.5 px-3 font-semibold">状态</th>
            <th class="py-2.5 px-3 font-semibold">推送摘要</th>
            <th class="py-2.5 px-3 font-semibold">操作</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-200">
          <tr v-for="r in logs" :key="r.id">
            <td class="py-2.5 px-3 tabular-nums text-slate-500">
              {{ dateTime(r.attempts.at(-1) || r.createdAt) }}
            </td>
            <td class="py-2.5 px-3 font-semibold">
              {{ s.modules.find((m) => m.moduleCode === r.moduleCode)?.moduleName }} ·
              {{ r.notifyType }}
            </td>
            <td class="py-2.5 px-3">
              {{ r.channel === 'STUDENT_GROUP' ? '学员大群' : '总监督导群' }}
            </td>
            <td class="py-2.5 px-3 tabular-nums">
              {{ r.messageKind === 'MENTION' ? '提醒' : r.partNo + '/' + r.partTotal }}
            </td>
            <td class="py-2.5 px-3">
              <span
                class="rounded px-2 py-0.5 font-semibold"
                :class="
                  r.status === 'SUCCESS'
                    ? 'bg-emerald-50 text-emerald-700'
                    : 'bg-amber-50 text-amber-800'
                "
                >{{ r.status }}</span
              >
              <p v-if="r.invalidatedAt">事件已失效</p>
              <p>{{ r.reviewConclusion }}</p>
            </td>
            <td class="py-2.5 px-3 text-slate-600">
              {{ r.detail }}
              <div class="text-rose-600">{{ r.errorMsg }}</div>
            </td>
            <td class="py-2.5 px-3 text-slate-600">
              <button
                v-if="
                  r.status === 'FAILED' && !r.invalidatedAt && (!r.expiresAt || r.expiresAt > s.now)
                "
                class="btn"
                @click="
                  () => {
                    review = r
                    conclusion = ''
                  }
                "
              >
                重试</button
              ><button
                v-if="
                  ['UNKNOWN', 'REVIEW'].includes(r.status) &&
                  !r.reviewConclusion &&
                  !r.errorMsg?.includes('不可补发')
                "
                class="btn"
                @click="
                  () => {
                    review = r
                    conclusion = ''
                  }
                "
              >
                人工核对
              </button>
            </td>
          </tr>
          <tr v-if="!logs.length">
            <td colspan="7" class="p-6 text-center text-slate-400">暂无投递记录</td>
          </tr>
        </tbody>
      </table>
    </div>
    <Modal v-if="channel" title="确认发送测试卡片" :save="test" ok="确认发送" @close="channel = ''"
      >将真实发送至 {{ s.term?.name }} ·
      {{
        channel === 'STUDENT_GROUP' ? '学员大群' : '总监督导群'
      }}。优先使用当前填写的地址，留空则使用已保存地址。</Modal
    >
    <Modal
      v-if="review"
      :title="review.status === 'FAILED' ? '确认重试单个分片' : '登记人工核对结论'"
      :save="retry"
      @close="review = undefined"
    >
      <p>{{ review.detail }}</p>
      <template v-if="review.status !== 'FAILED'"
        ><label class="block"
          ><input required type="radio" v-model="conclusion" value="DELIVERED" /> 已送达
          DELIVERED</label
        >
        <label
          v-if="review.invalidatedAt || !review.expiresAt || review.expiresAt > s.now"
          class="block"
          ><input type="radio" required v-model="conclusion" value="NOT_DELIVERED" />
          {{ review.invalidatedAt ? '未送达，仅登记' : '未送达补发' }} NOT_DELIVERED</label
        >
        <p class="hint">已失效事件不会重发，缺少原时点数据的日报不能补发。</p></template
      ></Modal
    >
  </section>
</template>
