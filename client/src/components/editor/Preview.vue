<template>
  <n-flex align="center" justify="space-between" class="title">
    <div>
      <slot name="title"><n-text class="titleText">预览</n-text></slot>
    </div>
    <n-flex>
      <slot name="actions" />
      <n-tooltip v-if="!game">
        <template #trigger>
          <n-button quaternary @click="cycleLayout">
            <template #icon>
              <Icon :icon="layoutIcon" />
            </template>
          </n-button>
        </template>
        {{ layoutLabel }}
      </n-tooltip>
      <n-button v-if="!game" quaternary @click="download" :disabled="!showDL">下载</n-button>
      <n-button v-if="!onlineMode" quaternary @click="open">全屏</n-button>
    </n-flex>
  </n-flex>
  <div :class="['iframe-wrapper', { pair: onlineMode }]" :style="iframeWrapperStyle">
    <!-- 联机游戏：左右两个预览各当一方，一个人就能测 -->
    <GamePair
      v-if="onlineMode"
      ref="pair"
      :key="frameKey"
      :code="pairCode"
      @message="(m) => emit('game-message', m)"
    />
    <iframe
      v-else
      ref="frame"
      class="iframe"
      :sandbox="PREVIEW_SANDBOX"
      :key="frameKey"
      :srcdoc="previewContent"
    ></iframe>
  </div>
</template>
<script lang="ts" setup>
import { watchDebounced } from "@vueuse/core"
import { computed, onMounted, onUnmounted, ref, useTemplateRef } from "vue"
import { Icon } from "../../icons"
import {
  buildPreviewDocument,
  PREVIEW_SANDBOX,
} from "../../utils/previewDocument"
import {
  listenPreviewStorage,
  loadPreviewStorage,
} from "../../utils/previewStorage"
import { user } from "../../store/user"
import { usesOnline } from "../../utils/gameOnline"
import { gameRuntimeReady, loadGameRuntime } from "../../utils/gameRuntime"
import type { GameCode } from "../../utils/type"
import GamePair from "../game/GamePair.vue"

interface Props {
  html: string
  css: string
  js: string
  assetBaseUrl?: string
  // 自己的编辑器传当前任务 id：代码里的 localStorage 按“用户 + 任务”存下来，刷新后还在
  storageTaskId?: number
  // 游戏：注入 Phaser 和辅助代码（public/game/runtime.js），它发来的消息转成 game-message 事件
  game?: boolean
}

const props = defineProps<Props>()
const emit = defineEmits<{
  // runtime.js 发来的：started / cover / snapshot / error / warning
  "game-message": [msg: { type: string; message?: string; dataUrl?: string }]
  // 换了新的 iframe（代码改了），之前的报错作废
  reloaded: []
}>()

type Layout = "desktop" | "mobile" | "tablet"
const layouts: Layout[] = ["desktop", "mobile", "tablet"]
const layoutConfig: Record<
  Layout,
  { icon: string; label: string; width: string }
> = {
  desktop: {
    icon: "material-symbols:desktop-windows-outline",
    label: "桌面",
    width: "100%",
  },
  mobile: {
    icon: "material-symbols:smartphone-outline",
    label: "移动端 (375px)",
    width: "375px",
  },
  tablet: {
    icon: "material-symbols:tablet-outline",
    label: "平板 (768px)",
    width: "768px",
  },
}
const layoutIndex = ref(0)
const layoutIcon = computed(
  () => layoutConfig[layouts[layoutIndex.value]!].icon,
)
const layoutLabel = computed(
  () => layoutConfig[layouts[layoutIndex.value]!].label,
)
const iframeWrapperStyle = computed(() => ({
  maxWidth: layoutConfig[layouts[layoutIndex.value]!].width,
}))
function cycleLayout() {
  layoutIndex.value = (layoutIndex.value + 1) % layouts.length
}

const showDL = computed(() => props.html || props.css || props.js)
const previewContent = ref("")

const frame = useTemplateRef<HTMLIFrameElement>("frame")
const storageScope = () =>
  props.storageTaskId ? `${user.username}:${props.storageTaskId}` : ""

function getContent(forDownload = false) {
  const scope = storageScope()
  return buildPreviewDocument({
    html: props.html,
    css: props.css,
    js: props.js,
    assetBaseUrl: props.assetBaseUrl,
    storage: forDownload ? false : scope ? loadPreviewStorage(scope) : undefined,
    game: props.game,
  })
}

// 联机游戏（代码里用了 online）显示成两个预览；跟着防抖后的内容变
const onlineMode = ref(false)
const pairCode = ref<GameCode | null>(null)
const pair = useTemplateRef<{ post: (type: string) => void }>("pair")

// 每次内容变了换一个新的 iframe：在同一个 iframe 里改 srcdoc 会进浏览器历史，
// 按“后退”就成了在预览里倒退，而不是离开页面
const frameKey = ref(0)
function preview() {
  // 游戏要等 Phaser 等脚本加载完（见 utils/gameRuntime.ts），加载完再来一次
  if (props.game && !gameRuntimeReady.value) {
    loadGameRuntime().then(preview)
    return
  }
  onlineMode.value = !!props.game && usesOnline({ html: props.html, js: props.js })
  pairCode.value = { html: props.html, css: props.css, js: props.js }
  previewContent.value = onlineMode.value ? "" : getContent()
  frameKey.value++
  emit("reloaded")
}

// 只认自己这个 iframe 发来的消息（页面上可能还有别的预览）
function onMessage(e: MessageEvent) {
  if (!props.game || !frame.value || e.source !== frame.value.contentWindow) return
  const d = e.data
  if (d && d.source === "wp-game" && typeof d.type === "string") emit("game-message", d)
}

// 给游戏发消息：snapshot（要一张当前画面，回 snapshot 消息）
function postToGame(type: string) {
  if (onlineMode.value) return pair.value?.post(type)
  frame.value?.contentWindow?.postMessage({ source: "wp-parent", type }, "*")
}

defineExpose({ postToGame })

function download() {
  const content = getContent(true)
  const blob = new Blob([content], { type: "text/html" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = "index.html"
  a.click()
  URL.revokeObjectURL(url)
}

function open() {
  const newTab = window.open("about:blank", "_blank")
  if (!newTab) return
  // 新标签页和本站同源，代码要放进带 sandbox 的 iframe 里跑
  const doc = newTab.document
  doc.open()
  doc.write(
    `<!DOCTYPE html><title>预览</title><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}</style><iframe sandbox="${PREVIEW_SANDBOX}"></iframe>`,
  )
  doc.close()
  const tabFrame = doc.querySelector("iframe")!
  // 全屏页里的写入也存到同一个地方
  listenPreviewStorage(newTab, () => tabFrame, storageScope)
  tabFrame.srcdoc = getContent()
}


watchDebounced(
  () => [props.html, props.css, props.js, props.assetBaseUrl, props.game],
  preview,
  {
    debounce: 500,
    maxWait: 1000,
  },
)
onMounted(preview)
onMounted(() => window.addEventListener("message", onMessage))
onUnmounted(() => window.removeEventListener("message", onMessage))
onUnmounted(listenPreviewStorage(window, () => frame.value, storageScope))
</script>
<style scoped>
.title {
  height: 43px;
  padding: 0 12px 0 16px;
  border-bottom: 1px solid var(--wp-line);
  background: var(--wp-surface);
  box-sizing: border-box;
  flex-wrap: nowrap !important;
}

.titleText {
  font-size: 16px;
}

.iframe-wrapper {
  width: 100%;
  /* 减去上面标题栏的高度，否则底部 43px 会被裁掉 */
  height: calc(100% - 43px);
  margin: 0 auto;
  transition: max-width 0.3s ease;
  overflow: hidden;
}

.iframe-wrapper.pair {
  padding: 8px;
  box-sizing: border-box;
}

.iframe {
  width: 100%;
  height: 100%;
  border: none;
  outline: none;
}
</style>
