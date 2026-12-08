<template>
  <div class="pair">
    <div v-for="(name, i) in names" :key="i" class="side">
      <div class="label">
        <b>{{ name }}</b>
        <span>{{ i === 0 ? "先手" : "后手" }}</span>
      </div>
      <GameFrame
        :ref="(el) => (frames[i] = el as FrameApi | null)"
        class="frame"
        :code="code"
        :online="{ me: i, players: names }"
        :empty-text="emptyText"
        fill
        @message="(m) => onMessage(i, m)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import GameFrame, { type GameMessage } from "./GameFrame.vue"
import { PAIR_NAMES } from "../../utils/gameOnline"
import type { GameCode } from "../../utils/type"

// 联机游戏的“一个人试玩两边”：左右两个预览各当一方，消息在页面里直接转给另一边，不经过服务器。
// 工作台、游戏页、成长回放都用它
withDefaults(defineProps<{ code: GameCode | null; emptyText?: string; names?: string[] }>(), {
  names: () => PAIR_NAMES,
})
// 两边的 runtime 消息都往外发（报错、开始），封面和截图只要左边的
const emit = defineEmits<{ message: [msg: GameMessage, side: number] }>()

type FrameApi = { restart: () => void; post: (type: string, extra?: object) => void }
const frames: (FrameApi | null)[] = [null, null]

function onMessage(side: number, msg: GameMessage) {
  if (msg.type === "online-send") {
    frames[1 - side]?.post("online-message", { data: msg.data })
    return
  }
  if (msg.type === "ready") return
  if ((msg.type === "cover" || msg.type === "snapshot") && side !== 0) return
  emit("message", msg, side)
}

defineExpose({
  restart() {
    frames.forEach((f) => f?.restart())
  },
  post(type: string) {
    frames[0]?.post(type)
  },
})
</script>

<style scoped>
.pair {
  display: flex;
  gap: 8px;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.side {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.label {
  display: flex;
  gap: 8px;
  align-items: baseline;
  font-size: 12px;
  color: var(--wp-muted);
}

.label b {
  color: var(--wp-ink);
}

.frame {
  flex: 1;
  min-height: 0;
}
</style>
