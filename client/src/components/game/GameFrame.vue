<template>
  <div :class="['frame-box', { fill }]">
    <iframe
      v-if="doc"
      ref="frame"
      :key="frameKey"
      class="frame"
      :sandbox="PREVIEW_SANDBOX"
      :srcdoc="doc"
      title="游戏"
    ></iframe>
    <div v-else class="empty">{{ hasCode ? "游戏加载中…" : emptyText }}</div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from "vue"
import { PREVIEW_SANDBOX, buildPreviewDocument, type OnlineSeat } from "../../utils/previewDocument"
import { gameRuntimeReady, loadGameRuntime } from "../../utils/gameRuntime"
import type { GameCode } from "../../utils/type"

export type GameMessage = { type: string; message?: string; dataUrl?: string; data?: unknown }

// 只用来玩的游戏画面（游戏页、成长回放、联机）：没有编辑器，固定 4:3（fill 时铺满外框）。
// runtime.js 发来的消息（started / error / online-send …）转成 message 事件
const props = defineProps<{
  code: GameCode | null
  emptyText?: string
  // 联机游戏里的这一方；不传是单机
  online?: OnlineSeat | null
  fill?: boolean
}>()
const emit = defineEmits<{ message: [msg: GameMessage] }>()

const frame = useTemplateRef<HTMLIFrameElement>("frame")
const frameKey = ref(0)

const hasCode = computed(() => {
  const c = props.code
  return !!c && !!(c.html || c.css || c.js)
})

// Phaser 等脚本加载完才生成文档（见 utils/gameRuntime.ts）
loadGameRuntime()

const doc = computed(() => {
  const c = props.code
  if (!c || !hasCode.value || !gameRuntimeReady.value) return ""
  return buildPreviewDocument({
    html: c.html ?? "",
    css: c.css ?? "",
    js: c.js ?? "",
    game: true,
    online: props.online,
  })
})

// 新的 iframe 加载完（runtime.js 发 ready）之前要发给它的消息先存着，免得丢掉对手的第一步
let ready = false
let outbox: object[] = []

function newFrame() {
  ready = false
  outbox = []
  frameKey.value++
}

// 代码变了换一个新的 iframe（同一个 iframe 改 srcdoc 会进浏览器历史）
watch(doc, newFrame)

function onMessage(e: MessageEvent) {
  if (!frame.value || e.source !== frame.value.contentWindow) return
  const d = e.data
  if (!d || d.source !== "wp-game" || typeof d.type !== "string") return
  if (d.type === "ready") {
    ready = true
    for (const msg of outbox.splice(0)) frame.value.contentWindow?.postMessage(msg, "*")
  }
  emit("message", d)
}

onMounted(() => window.addEventListener("message", onMessage))
onUnmounted(() => window.removeEventListener("message", onMessage))

defineExpose({
  // 重新开始：换一个新的 iframe
  restart: newFrame,
  // 发给游戏：snapshot、online-message、online-leave
  post(type: string, extra: object = {}) {
    const msg = { source: "wp-parent", type, ...extra }
    if (ready && frame.value?.contentWindow) frame.value.contentWindow.postMessage(msg, "*")
    else outbox.push(msg)
  },
})
</script>

<style scoped>
.frame-box {
  position: relative;
  width: 100%;
  aspect-ratio: 4 / 3;
  /* 游戏画面，深浅主题都用深底 */
  background: #000;
  border-radius: 8px;
  overflow: hidden;
}

.frame-box.fill {
  aspect-ratio: auto;
  height: 100%;
}

.frame {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}

.empty {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #8a93a6;
  font-size: 14px;
}
</style>
