import type { ServerWebSocket } from "bun"
import type { WsData } from "./ws"
import { styleOf } from "./services/coins"

// 游戏联机的房间：/ws/game/<task_id>/ 上的连接。服务器只转发，不跑游戏逻辑；房间只在内存里，重启就没了。
// 每个连接最多在一个房间里；一个房间两个人，凑齐就开始，有人离开房间就散了（剩下的人回到房间列表）。
// 学生的游戏代码碰不到这里：预览 iframe 通过 postMessage 交给外层页面，由页面发过来。
// 设计见 docs/plans/2026-11-26-game-section-design.md 的“联机”一节

type WS = ServerWebSocket<WsData>

const ROOM_SIZE = 2
// 一条转发的消息最多这么大（JSON 之后的字符数）；轮流类游戏一步棋只有几十个字
export const MAX_DATA_CHARS = 4 * 1024
// 每个连接每秒最多发这么多条，超出的丢掉并提示一次
export const MAX_PER_SECOND = 20
// 客户端每 20 秒发一次心跳；这么久什么都没收到就当它断了（中途被网络掐断时 TCP 不会告诉我们），
// 关掉它，房间散掉，对手能马上知道。留得宽一些：后台标签页的定时器可能被浏览器拖到一分钟一次
export const SILENT_MS = 90 * 1000

interface Room {
  id: string
  taskId: number
  players: WS[]
  created: string
}

// 每个游戏：打开着游戏页的连接、还有房间
const lobbies = new Map<number, Set<WS>>()
const rooms = new Map<string, Room>()

function send(ws: WS, data: unknown) {
  if (!ws.data.closed) ws.send(JSON.stringify(data))
}

function roomOf(ws: WS) {
  return ws.data.roomId ? rooms.get(ws.data.roomId) : undefined
}

// 等人的房间（还差人的），给同一个游戏页上的所有人看
function waitingRooms(taskId: number) {
  return [...rooms.values()]
    .filter((r) => r.taskId === taskId && r.players.length < ROOM_SIZE)
    .map((r) => {
      const host = r.players[0]!.data.user
      return { id: r.id, host: host.username, host_id: host.id, host_style: styleOf(host.id), created: r.created }
    })
}

function broadcastRooms(taskId: number) {
  const list = waitingRooms(taskId)
  for (const ws of lobbies.get(taskId) ?? []) send(ws, { type: "rooms", rooms: list })
}

// 离开房间：房间散掉，另一个人收到 left 回到列表
function leaveRoom(ws: WS) {
  const room = roomOf(ws)
  ws.data.roomId = null
  if (!room) return
  rooms.delete(room.id)
  for (const other of room.players) {
    if (other === ws) continue
    other.data.roomId = null
    send(other, { type: "left", name: ws.data.user.username })
  }
  broadcastRooms(room.taskId)
}

export function roomOpen(ws: WS) {
  const { taskId } = ws.data
  let lobby = lobbies.get(taskId)
  if (!lobby) lobbies.set(taskId, (lobby = new Set()))
  lobby.add(ws)
  send(ws, { type: "rooms", rooms: waitingRooms(taskId) })
}

export function roomClose(ws: WS) {
  leaveRoom(ws)
  const lobby = lobbies.get(ws.data.taskId)
  lobby?.delete(ws)
  if (lobby && !lobby.size) lobbies.delete(ws.data.taskId)
}

// 每秒计数；超了丢掉，同一秒里只提示一次
function overRate(ws: WS) {
  const sec = Math.floor(Date.now() / 1000)
  const r = ws.data.rate
  if (r.second !== sec) {
    r.second = sec
    r.count = 0
  }
  r.count++
  if (r.count === MAX_PER_SECOND + 1) send(ws, { type: "error", content: "消息发得太快了，有一些没发出去" })
  return r.count > MAX_PER_SECOND
}

export function roomMessage(ws: WS, msg: any) {
  if (overRate(ws)) return
  const { taskId, user } = ws.data
  switch (msg?.type) {
    case "create": {
      leaveRoom(ws)
      const id = crypto.randomUUID().slice(0, 8)
      const room: Room = { id, taskId, players: [ws], created: new Date().toISOString() }
      rooms.set(room.id, room)
      ws.data.roomId = room.id
      send(ws, { type: "waiting", room: room.id })
      broadcastRooms(taskId)
      return
    }
    case "join": {
      const room = rooms.get(String(msg.room ?? ""))
      if (!room || room.taskId !== taskId || room.players.length >= ROOM_SIZE) {
        send(ws, { type: "error", content: "这个房间已经满了或者散了，换一个吧" })
        send(ws, { type: "rooms", rooms: waitingRooms(taskId) })
        return
      }
      if (room.players.some((p) => p.data.user.id === user.id)) {
        send(ws, { type: "error", content: "不能和自己玩；想一个人试两边，用“一个人试玩两边”" })
        return
      }
      leaveRoom(ws)
      room.players.push(ws)
      ws.data.roomId = room.id
      const players = room.players.map((p) => p.data.user.username)
      // 开房间的人是 0 号（先手）
      room.players.forEach((p, me) => send(p, { type: "start", room: room.id, me, players }))
      broadcastRooms(taskId)
      return
    }
    case "leave":
      leaveRoom(ws)
      return
    case "send": {
      const room = roomOf(ws)
      if (!room || room.players.length < ROOM_SIZE) return
      const data = JSON.stringify(msg.data ?? null)
      if (data.length > MAX_DATA_CHARS) {
        send(ws, { type: "error", content: "一条消息太大了，没发出去" })
        return
      }
      for (const other of room.players) {
        if (other !== ws && !other.data.closed) other.send(`{"type":"message","data":${data}}`)
      }
      return
    }
    case "restart": {
      // 再来一局：两边一起重开
      const room = roomOf(ws)
      if (!room || room.players.length < ROOM_SIZE) return
      for (const p of room.players) send(p, { type: "restart", by: user.username })
      return
    }
  }
}

// 关掉太久没消息的联机连接（index.ts 定时调用）；close 回调里照常离开房间
export function dropSilent(now = Date.now()) {
  for (const lobby of lobbies.values()) {
    for (const ws of lobby) {
      if (now - ws.data.lastSeen > SILENT_MS) ws.terminate()
    }
  }
}

// 测试用
export function resetRooms() {
  lobbies.clear()
  rooms.clear()
}
