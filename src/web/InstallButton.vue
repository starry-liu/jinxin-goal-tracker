<script setup lang="ts">
import { ref } from 'vue'
import { installed, installPrompt } from './pwa'
import Modal from './Modal.vue'

const guide = ref(false)
const ua = navigator.userAgent
const wechat = /MicroMessenger|wxwork/i.test(ua)
const ios =
  /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const secure = window.isSecureContext

async function install() {
  const event = installPrompt.value
  if (event && secure && !wechat) {
    installPrompt.value = undefined
    try {
      await event.prompt()
      await event.userChoice
      return
    } catch {
      // Some browsers revoke an earlier prompt when the active document changes.
    }
  }
  guide.value = true
}
</script>
<template>
  <button type="button" class="btn" v-if="!installed" @click="install">安装应用</button>
  <Modal
    v-if="guide && !installed"
    title="安装尽心致胜"
    ok="知道了"
    :save="() => true"
    @close="guide = false"
  >
    <p v-if="wechat">
      在微信或企业微信中，请先点右上角「···」，选择「在默认浏览器中打开」，再添加到主屏幕。
    </p>
    <ol v-else-if="ios" class="list-decimal pl-5 space-y-2">
      <li>用 Safari 打开本页，点工具栏的「分享」按钮。</li>
      <li>向下滚动，选择「添加到主屏幕」。</li>
      <li>点右上角「添加」，以后从主屏幕打开即可独立运行。</li>
    </ol>
    <p v-else>
      打开浏览器右上角的菜单「⋮」，选择「添加到主屏幕」或「安装应用」。桌面版 Chrome 或 Edge
      也可点击地址栏中的安装图标。
    </p>
    <p class="hint" v-if="!secure">
      当前使用 HTTP，可通过浏览器菜单创建桌面入口。配置 HTTPS
      后，支持的浏览器可启用原生一键安装和离线应用外壳加速。
    </p>
    <p v-else class="hint">从主屏幕打开后可快速加载界面。查看数据、提交计划和打卡仍需联网。</p>
  </Modal>
</template>
