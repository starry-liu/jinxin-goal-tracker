<script setup lang="ts">
import { ref } from 'vue'
defineProps<{ label: string; fresh?: boolean }>()
const value = defineModel<string>({ required: true }),
  visible = ref(false)
</script>
<template>
  <div>
    <label :for="label">{{ label }}</label>
    <div class="relative">
      <input
        :id="label"
        class="field !pr-20"
        v-model="value"
        :type="visible ? 'text' : 'password'"
        :autocomplete="fresh ? 'new-password' : 'current-password'"
        :placeholder="label === '新密码' ? '至少 8 位，不能与原密码相同' : ''"
        :minlength="fresh ? 8 : undefined"
        autocapitalize="none"
        autocorrect="off"
        spellcheck="false"
        required
      />
      <button
        type="button"
        class="absolute right-2 inset-y-0 text-xs text-indigo-700"
        :aria-label="(visible ? '隐藏' : '显示') + label"
        @click="visible = !visible"
      >
        👁 {{ visible ? '隐藏' : '显示' }}
      </button>
    </div>
    <p v-if="/^\s|\s$/.test(value)" class="text-xs text-amber-700">
      检测到密码首尾包含空格，若从微信复制请确认是否多带空格
    </p>
  </div>
</template>
