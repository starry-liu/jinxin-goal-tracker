<script setup lang="ts">
import { ref } from 'vue'
import type { GrowthVisionDTO } from '../shared/types'
import Modal from './Modal.vue'
import { request, useSession, toast } from './session'
import { useRead } from './growth'
const p = defineProps<{ termId: number }>(),
  s = useSession()
const path = '/growth-vision'
const { data, load } = useRead(() => request<GrowthVisionDTO>(path, 'GET', { termId: p.termId }))
const edit = ref<GrowthVisionDTO>()
async function save() {
  const d = edit.value!
  data.value = await request(path, 'PUT', {
    termId: p.termId,
    revision: d.revision,
    content: d.content,
  })
  toast('愿景已保存')
}
async function share() {
  const d = data.value!
  try {
    data.value = await request(path, 'PUT', {
      termId: p.termId,
      shareRevision: d.shareRevision,
      sharedWithPartner: !d.sharedWithPartner,
    })
    toast('愿景授权已更新')
  } catch (e) {
    await load()
    throw e
  }
}
const sharing = ref(false)
</script>
<template>
  <div v-if="data" class="inset-card text-xs">
    <b>个人成长愿景（BE）· 我想成为怎样的领袖</b>
    <p v-if="data.content" class="whitespace-pre-wrap text-sm">{{ data.content }}</p>
    <p class="text-slate-500">
      默认仅本人可见，不计入考核 ·
      {{ data.sharedWithPartner ? '已共享给' + s.partnerLabel : '仅本人可见' }}
    </p>
    <div v-if="!s.isReadOnly && termId === s.current?.id" class="actions">
      <button class="btn" @click="edit = { ...data }">编辑成长愿景</button
      ><button
        v-if="(s.features?.partnersEnabled && data.content) || data.sharedWithPartner"
        class="btn"
        @click="sharing = true"
      >
        {{ data.sharedWithPartner ? '关闭愿景共享' : '共享愿景给' + s.partnerLabel }}
      </button>
    </div>
    <Modal v-if="edit" title="个人成长愿景" ok="保存愿景" :save="save" @close="edit = undefined"
      ><label
        >我想成为怎样的领袖<textarea
          class="field"
          rows="5"
          maxlength="5000"
          v-model="edit.content"
        />
      </label>
      <p class="hint">{{ data.sharedWithPartner ? '保存后当前伙伴可见' : '仅本人可见' }}</p></Modal
    >
    <Modal v-if="sharing" title="愿景共享授权" :save="share" @close="sharing = false">{{
      data.sharedWithPartner ? '停止共享愿景？' : '将愿景共享给当前有效的' + s.partnerLabel + '？'
    }}</Modal>
  </div>
</template>
