<script setup lang="ts">
import { dots } from './session'
defineProps<{ light: string | null; label?: string }>()
const colors: Record<string, string> = {
  GREEN: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  YELLOW: 'bg-amber-50 text-amber-800 border-amber-200',
  ORANGE: 'bg-orange-50 text-orange-800 border-orange-200',
  RED: 'bg-rose-50 text-rose-700 border-rose-200',
}
</script>
<template>
  <span
    v-if="light && dots[light]"
    class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap"
    :class="colors[light]"
    ><span class="w-1.5 h-1.5 rounded-full" :class="dots[light]"></span>{{ label }}</span
  ><span
    v-else
    class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-100 text-slate-500 border border-slate-200"
    >{{ light === 'FUTURE' ? '⏳ 待开启' : '⚪ 未参与' }}</span
  >
</template>
