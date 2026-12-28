<script setup lang="ts">
import { ref } from 'vue'
import { request, useSession, toast, warn } from './session'
import type { RosterDTO } from '../shared/types'
import Modal from './Modal.vue'
const s = useSession(),
  roster = ref<RosterDTO>(),
  emit = defineEmits<{ saved: [] }>()
let from = -1
async function open() {
  try {
    roster.value = await request('/roster', 'GET', { termId: s.termId })
  } catch (e) {
    warn(e)
  }
}
function move(i: number, j: number) {
  const list = roster.value!.students
  if (i < 0 || !Number.isInteger(j)) return
  list.splice(Math.max(0, Math.min(list.length - 1, j)), 0, ...list.splice(i, 1))
}
async function save() {
  const r = roster.value!
  await request('/roster/order', 'PUT', {
    termId: s.termId,
    rosterVersion: r.rosterVersion,
    userIds: r.students.map((x) => x.id),
  })
  toast('已更新本班学员顺序')
  emit('saved')
}
</script>
<template>
  <button v-if="s.canSort && !s.term?.isArchived" class="btn" @click="open">⇅ 学员排序</button>
  <Modal v-if="roster" title="本班学员排序" ok="保存顺序" :save="save" @close="roster = undefined">
    <p class="hint">本次调整影响全部板块。可拖动学员或输入序号后移出输入框。</p>
    <div
      v-for="(u, i) in roster.students"
      :key="u.id"
      draggable="true"
      @dragstart="from = i"
      @dragend="from = -1"
      @dragover.prevent
      @drop.prevent="move(from, i)"
      class="flex items-center gap-1 cursor-grab border-b pb-2"
    >
      <span class="text-slate-400">⠿</span
      ><input
        class="border rounded w-12 p-1"
        type="number"
        :aria-label="u.displayName + '序号'"
        :value="i + 1"
        @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
        @change="
          move(i, Number(($event.target as HTMLInputElement).value) - 1)
          ;($event.target as HTMLInputElement).value = String(roster.students.indexOf(u) + 1)
        "
      />
      <strong class="flex-1 break-all">{{ u.displayName }}</strong>
      <button type="button" class="btn" :disabled="!i" @click="move(i, 0)">⇈</button>
      <button type="button" class="btn" :disabled="!i" @click="move(i, i - 1)">↑</button>
      <button
        type="button"
        class="btn"
        :disabled="i === roster.students.length - 1"
        @click="move(i, i + 1)"
      >
        ↓
      </button>
    </div>
  </Modal>
</template>
