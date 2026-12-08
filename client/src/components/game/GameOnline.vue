<template>
  <div class="online">
    <div class="bar">
      <template v-if="phase === 'playing' && seat">
        <Icon icon="lucide:swords" :width="15" />
        <span>
          <b>{{ seat.players[seat.me] }}</b>（你，{{ seat.me === 0 ? "先手" : "后手" }}）对
          <b>{{ seat.players[1 - seat.me] }}</b>
        </span>
        <span v-if="notice" class="notice">{{ notice }}</span>
        <span class="spacer"></span>
        <n-button v-if="!ended" size="small" @click="socket.send({ type: 'restart' })">再来一局</n-button>
        <n-button size="small" :type="ended ? 'primary' : 'default'" @click="backToLobby">
          {{ ended ? "回到房间列表" : "离开房间" }}
        </n-button>
      </template>
      <template v-else-if="phase === 'solo'">
        <Icon icon="lucide:users" :width="15" />
        <span>一个人试玩两边：左右轮流操作</span>
        <span class="spacer"></span>
        <n-button size="small" @click="pair?.restart()">重新开始</n-button>
        <n-button size="small" @click="phase = 'lobby'">回到房间列表</n-button>
      </template>
      <template v-else>
        <Icon icon="lucide:globe" :width="15" />
        <span>联机游戏：两个人各用一台电脑玩</span>
      </template>
    </div>

    <div :class="['stage', { wide: phase === 'solo' }]">
      <GameFrame
        v-if="phase === 'playing' && seat"
        ref="frame"
        :key="seatKey"
        :code="code"
        :online="seat"
        fill
        @message="onFrameMessage"
      />
      <GamePair v-else-if="phase === 'solo'" ref="pair" :code="code" @message="(m) => emit('message', m)" />
      <div v-else class="lobby">
        <template v-if="phase === 'connecting'">
          <n-spin size="small" />
          <span class="muted">正在连接…</span>
        </template>
        <template v-else-if="phase === 'offline'">
          <span class="muted">连不上服务器，刷新页面再试试</span>
        </template>
        <template v-else-if="phase === 'waiting'">
          <n-spin size="small" />
          <b>等同学加入</b>
          <span class="muted">打开这个游戏页的同学会看到“{{ me }} 在等人”</span>
          <n-button size="small" @click="cancelWaiting">不等了</n-button>
        </template>
        <template v-else>
          <div class="rooms">
            <div v-if="!rooms.length" class="muted empty">还没有人开房间。开一个，喊同学来加入</div>
            <div v-for="r in rooms" :key="r.id" class="room">
              <span class="host"><UserName :name="r.host" :user-style="r.host_style" /> 在等人</span>
              <n-button v-if="r.host !== me" size="small" type="primary" @click="join(r.id)">加入</n-button>
              <span v-else class="muted">（你自己）</span>
            </div>
          </div>
          <n-flex justify="center">
            <n-button type="primary" @click="create">
              <template #icon><Icon icon="lucide:plus" /></template>
              开房间
            </n-button>
            <n-button @click="phase = 'solo'">
              <template #icon><Icon icon="lucide:users" /></template>
              一个人试玩两边
            </n-button>
          </n-flex>
        </template>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useTemplateRef, watch } from "vue"
import { useMessage } from "naive-ui"
import { Icon } from "../../icons"
import { ReconnectingSocket } from "../../utils/socket"
import { user } from "../../store/user"
import type { OnlineSeat } from "../../utils/previewDocument"
import type { GameCode, UserStyle } from "../../utils/type"
import UserName from "./UserName.vue"
import GameFrame, { type GameMessage } from "./GameFrame.vue"
import GamePair from "./GamePair.vue"

// 游戏页上的联机：连 /ws/game/<task_id>（后端 gameRooms.ts），房间列表、开房间、加入，
// 凑齐两个人后才显示游戏；游戏里 online.send 的数据经服务器转给对手
const props = defineProps<{ taskId: number; code: GameCode | null }>()
const emit = defineEmits<{ message: [msg: GameMessage] }>()
const message = useMessage()

type Phase = "connecting" | "offline" | "lobby" | "waiting" | "playing" | "solo"
interface WaitingRoom {
  id: string
  host: string
  host_style: UserStyle | null
  created: string
}

const phase = ref<Phase>("connecting")
const rooms = ref<WaitingRoom[]>([])
const seat = ref<OnlineSeat | null>(null)
// 每开一局换一个新的 iframe
const seatKey = ref(0)
// 对手走了或者断线了：游戏画面留着（游戏自己会显示“对手离开了”），等学生点“回到房间列表”
const ended = ref(false)
const notice = ref("")

const me = computed(() => user.username)

type FrameApi = { restart: () => void; post: (type: string, extra?: object) => void }
const frame = useTemplateRef<FrameApi>("frame")
const pair = useTemplateRef<{ restart: () => void }>("pair")

// 刚收到 start 时游戏画面还没挂上，这期间对手发来的先存着
let toFrame: [string, object][] = []
function postFrame(type: string, extra: object = {}) {
  if (frame.value) frame.value.post(type, extra)
  else toFrame.push([type, extra])
}
watch(frame, (f) => {
  if (f) for (const [type, extra] of toFrame.splice(0)) f.post(type, extra)
})

function endGame(text: string) {
  if (phase.value !== "playing" || ended.value) return
  ended.value = true
  notice.value = text
  postFrame("online-leave")
}

const socket = new ReconnectingSocket({
  onMessage(m) {
    switch (m.type) {
      case "rooms":
        rooms.value = m.rooms
        if (phase.value === "connecting") phase.value = "lobby"
        break
      case "waiting":
        phase.value = "waiting"
        break
      case "start":
        toFrame = []
        seat.value = { me: m.me, players: m.players }
        seatKey.value++
        ended.value = false
        notice.value = ""
        phase.value = "playing"
        break
      case "message":
        postFrame("online-message", { data: m.data })
        break
      case "restart":
        toFrame = []
        frame.value?.restart()
        notice.value = m.by === me.value ? "" : `${m.by} 开了新的一局`
        break
      case "left":
        endGame(`${m.name} 离开了，房间散了`)
        break
      case "error":
        message.warning(m.content)
        break
    }
  },
  onDrop() {
    // 服务器那边房间已经散了
    if (phase.value === "playing") endGame("网络断了，房间散了")
    else if (phase.value !== "solo") phase.value = "connecting"
  },
  onGiveUp() {
    if (phase.value !== "playing" && phase.value !== "solo") phase.value = "offline"
  },
})

function onFrameMessage(m: GameMessage) {
  if (m.type === "online-send") {
    if (!ended.value) socket.send({ type: "send", data: m.data })
    return
  }
  if (m.type !== "ready") emit("message", m)
}

function create() {
  socket.send({ type: "create" })
}

function join(room: string) {
  socket.send({ type: "join", room })
}

function cancelWaiting() {
  socket.send({ type: "leave" })
  phase.value = "lobby"
}

function backToLobby() {
  if (!ended.value) socket.send({ type: "leave" })
  seat.value = null
  ended.value = false
  notice.value = ""
  phase.value = "lobby"
}

onMounted(() => socket.connect(`/ws/game/${props.taskId}`))
onUnmounted(() => socket.close())
</script>

<style scoped>
.bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-height: 34px;
  margin-bottom: 8px;
  font-size: 13px;
}

.spacer {
  flex: 1;
}

.notice {
  color: var(--wp-warn);
}

.stage {
  width: 100%;
  aspect-ratio: 4 / 3;
  border-radius: 8px;
  overflow: hidden;
  background: #000;
}

/* 两个 4:3 的画面并排，加上名字那一行 */
.stage.wide {
  aspect-ratio: 8 / 3.3;
  padding: 6px;
  box-sizing: border-box;
  background: var(--wp-paper);
  border: 1px solid var(--wp-line);
}

.lobby {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px;
  box-sizing: border-box;
  background: var(--wp-paper);
  border: 1px solid var(--wp-line);
  border-radius: 8px;
}

.rooms {
  width: min(360px, 100%);
  max-height: 60%;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.room {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  border: 1px solid var(--wp-line);
  border-radius: 8px;
  background: var(--wp-surface);
}

.host {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.empty {
  text-align: center;
}

.muted {
  color: var(--wp-muted);
  font-size: 13px;
}
</style>
