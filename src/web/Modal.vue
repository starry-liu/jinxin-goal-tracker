<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted } from 'vue'
import { problem } from './session'
const props = defineProps<{
  title: string
  ok?: string
  save?: () => unknown
  disabled?: boolean
  invalid?: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const busy = ref(false),
  err = ref(''),
  el = ref<HTMLElement>()
// 失效后即使学员重新启用，也必须重新打开、重新预览。
const invalidated = ref(false)
watch(
  () => props.invalid,
  (v) => {
    if (v) invalidated.value = true
  },
  { immediate: true, flush: 'sync' },
)
function esc(e: KeyboardEvent) {
  if (
    e.key === 'Escape' &&
    !busy.value &&
    Array.from(document.querySelectorAll('[role=dialog]')).at(-1) === el.value
  )
    emit('close')
}
onMounted(() => {
  document.addEventListener('keydown', esc)
  el.value?.querySelector<HTMLElement>('input:not(:disabled),textarea')?.focus()
})
onUnmounted(() => document.removeEventListener('keydown', esc))
async function confirm() {
  if (!props.save || busy.value || props.disabled || invalidated.value) return
  busy.value = true
  err.value = ''
  try {
    if ((await props.save()) !== false) emit('close')
  } catch (e) {
    err.value = problem(e)
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Teleport to="body"
    ><div
      @click.self="!busy && emit('close')"
      class="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
    >
      <form
        ref="el"
        role="dialog"
        :aria-label="title"
        aria-modal="true"
        class="bg-white rounded-xl shadow-xl border border-slate-200 max-w-lg w-full overflow-hidden fade-in flex flex-col max-h-[94dvh]"
        @submit.prevent="confirm"
      >
        <div class="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
          <h3 class="text-sm font-bold text-slate-900">{{ title }}</h3>
          <button
            type="button"
            class="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
            :disabled="busy"
            @click="emit('close')"
          >
            ✕
          </button>
        </div>
        <div :inert="busy" class="p-5 text-sm text-slate-700 max-h-[75vh] overflow-y-auto space-y-3">
          <slot />
        </div>
        <p v-if="invalidated" role="alert" class="px-5 pb-3 text-xs text-rose-600">
          原学员已不可操作，请重新选择
        </p>
        <p v-else-if="err" role="alert" class="px-5 pb-3 text-xs text-rose-600">{{ err }}</p>
        <div class="px-5 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-2">
          <button type="button" class="btn" :disabled="busy" @click="emit('close')">
            {{ save ? '取消' : '关闭' }}</button><button
            v-if="save"
            class="primary"
            :disabled="busy || disabled || invalidated"
          >
            {{ ok || '确认' }}
          </button>
        </div>
      </form>
    </div></Teleport
  >
</template>
