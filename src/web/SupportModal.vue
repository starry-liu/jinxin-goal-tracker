<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import type {
  CommunityMember,
  SupportListItem,
  SupportRequestDTO,
  ResponseKind,
} from '../shared/types'
import { request, useSession, dateTime, warn, toast, problem } from './session'
import { states, responses } from './growth'
import Modal from './Modal.vue'
const p = defineProps<{ create?: boolean; recipient?: number; record?: number }>()
const emit = defineEmits<{ close: []; refresh: [] }>()
const s = useSession(),
  uid = s.user!.id,
  termId = s.current!.id,
  url = '/support-requests'
const rows = ref<SupportListItem[]>([]),
  detail = ref<SupportRequestDTO>(),
  people = ref<(CommunityMember & { roleLabel: string })[]>([])
const creating = ref(!!p.create),
  mod = ref(''),
  recipient = ref(p.recipient),
  need = ref(''),
  time = ref(''),
  reply = ref(''),
  kind = ref<ResponseKind>('ASSIST'),
  busy = ref(false),
  error = ref('')
const valid = computed(() => s.current?.id === termId && s.user?.id === uid)
let serial = 0
watch(
  [mod, creating],
  async () => {
    const i = ++serial
    if (!creating.value) return
    people.value = []
    try {
      const r = await request<typeof people.value>(url + '/candidates', 'GET', {
        termId,
        moduleCode: mod.value || undefined,
      })
      if (i === serial) {
        people.value = r
        if (!r.some((x) => x.id === recipient.value)) recipient.value = undefined
      }
    } catch (e) {
      warn(e)
    }
  },
  { immediate: true },
)
async function open(id?: number) {
  busy.value = true
  error.value = ''
  try {
    detail.value = undefined
    creating.value = false
    if (id) {
      const x = await request<SupportRequestDTO>(url + '/' + id, 'GET', { termId })
      detail.value = x
      reply.value = x.responseText
      kind.value = x.responseKind || 'ASSIST'
    } else rows.value = await request(url, 'GET', { termId })
  } catch (e) {
    error.value = problem(e)
  } finally {
    busy.value = false
  }
}
if (!p.create) void open(p.record)
async function send(action: string) {
  if (!valid.value || busy.value) return
  busy.value = true
  try {
    if (creating.value)
      await request(url, 'POST', {
        termId,
        moduleCode: mod.value || null,
        supporterId: recipient.value,
        needText: need.value,
        preferredTime: time.value,
      })
    else
      await request(url + '/' + detail.value!.id, 'PATCH', {
        termId,
        revision: detail.value!.revision,
        action,
        ...(action === 'RESPOND' ? { responseKind: kind.value, responseText: reply.value } : {}),
      })
    toast('支持请求已更新')
    emit('refresh')
    emit('close')
  } catch (e) {
    error.value = problem(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Modal title="支持请求" :invalid="!valid" @close="emit('close')"
    ><fieldset class="space-y-3 min-w-0" :disabled="busy || !valid">
      <p class="hint">仅双方可见，不计入考核。对方查看后无法保证外部撤回。</p>
      <p v-if="error" role="alert" class="text-rose-700">{{ error }}</p>
      <button v-if="creating || detail || error" type="button" class="btn" @click="open()">
        ← 收发列表
      </button>
      <template v-if="creating">
        <label class="block"
          >关联板块<select class="field" v-model="mod">
            <option value="">不限板块</option>
            <option
              v-for="m in s.modules.filter((m) => m.isEnabled)"
              :value="m.moduleCode"
              :key="m.moduleCode"
            >
              {{ m.moduleName }}
            </option>
          </select></label
        >
        <label class="block"
          >受邀支持者<select class="field" v-model="recipient">
            <option :value="undefined">请选择</option>
            <option v-for="u in people" :key="u.id" :value="u.id">
              {{ u.displayName }} · {{ u.roleLabel === '成长伙伴' ? s.partnerLabel : u.roleLabel }}
            </option>
          </select></label
        >
        <label class="block"
          >需要的支持<textarea class="field" rows="4" maxlength="1000" v-model="need" /></label
        ><label class="block"
          >期望沟通时间<input class="field" maxlength="200" v-model="time"
        /></label>
        <button
          type="button"
          class="primary"
          :disabled="!recipient || !need.trim()"
          @click="send('CREATE')"
        >
          发送支持请求
        </button>
      </template>
      <template v-else-if="detail">
        <h3>
          请求 #{{ detail.id }} · {{ states[detail.status] }} ·
          {{ detail.viewedAt ? '已查看 ' + dateTime(detail.viewedAt) : '未查看' }}
        </h3>
        <p class="inset-card whitespace-pre-wrap">{{ detail.needText }}</p>
        <p>{{ detail.preferredTime }}</p>
        <p v-if="detail.responseKind">
          {{ responses[detail.responseKind] }} · {{ detail.responseText }}
        </p>
        <template v-if="['PENDING', 'RESPONDED'].includes(detail.status)">
          <template v-if="detail.supporterId === uid">
            <label
              >回应方式<select class="field" v-model="kind">
                <option v-for="(v, k) in responses" :value="k" :key="k">{{ v }}</option>
              </select></label
            >
            <label class="block"
              >回应内容<textarea class="field" maxlength="1000" v-model="reply" />
            </label>
            <button
              type="button"
              class="primary"
              :disabled="kind === 'REPLY' && !reply.trim()"
              @click="send('RESPOND')"
            >
              提交回应
            </button>
          </template>
          <div v-else class="actions">
            <button
              type="button"
              v-if="detail.status === 'PENDING'"
              class="btn"
              @click="send('WITHDRAW')"
            >
              撤回请求</button
            ><button type="button" class="btn" @click="send('CLOSE')">结束请求</button>
          </div></template
        >
      </template>
      <template v-else>
        <button
          v-if="s.features?.supportEnabled && s.user?.isStudent"
          type="button"
          class="primary"
          @click="creating = true"
        >
          申请支持
        </button>
        <p v-if="!rows.length && !busy">暂无支持请求</p>
        <button
          v-for="x in rows"
          type="button"
          class="inset-card w-full text-left block"
          :key="x.id"
          @click="open(x.id)"
        >
          <b
            >{{ x.requesterId === uid ? '发给 ' + x.supporterName : '来自 ' + x.requesterName }} ·
            {{ states[x.status] }}</b
          >
          <p class="text-xs">
            {{ dateTime(x.createdAt) }} · {{ x.viewedAt ? '已查看' : '未查看' }}
            {{ x.responseKind ? responses[x.responseKind] : '' }}
          </p>
        </button>
      </template>
    </fieldset></Modal
  >
</template>
