import type { Server, ServerWebSocket, WebSocketHandler } from "bun"
import { config } from "./config"
import { all, get, run } from "./db"
import { isStaff, userFromAccessToken, type User } from "./auth"
import { roomClose, roomMessage, roomOpen } from "./gameRooms"
import {
  canAccessTask,
  challengeBrief,
  codeAsMarkdown,
  getOrCreateActiveConversation,
  guidanceContext,
  insertMessage,
} from "./services/prompt"
import {
  extractCode,
  parseGuidanceResponse,
  streamChat,
  streamGuidance,
  userFacingError,
  type ChatMessage,
} from "./services/llm"
import { classifyMessage, inBackground } from "./services/classifier"
import { linkUsageToMessage, messageCosts, type RecordedUsage } from "./services/usage"

// room：游戏联机的房间（gameRooms.ts），不和 AI 打交道
type Kind = "prompt" | "guidance" | "room"

export interface WsData {
  kind: Kind
  user: User
  taskId: number
  conversationId: string
  // 正在等待 AI 回复的用户消息；对话中断时删掉，避免留下没有回复的提问
  pendingUserMessageId: number | null
  abort: AbortController
  closed: boolean
  // 正在处理一条消息（等 AI 回复）；期间再发来的直接拒绝，不排队，免得一次塞几百条刷模型费用
  busy: boolean
  // 引导对话只在本次连接内保留上下文
  guidanceHistory: ChatMessage[]
  // 联机：所在的房间，和这一秒发了几条（限速）
  roomId: string | null
  rate: { second: number; count: number }
  // 最近一次收到这个连接的消息（含心跳）的时间，Date.now()；联机用它找出已经断了的连接
  lastSeen: number
}

type WS = ServerWebSocket<WsData>

const PATH_RE = /^\/ws\/(prompt|guidance|game)\/(\d+)\/?$/

// 处理 WebSocket 升级请求；返回 undefined 表示已升级，返回 Response 表示拒绝或不是 ws 路径
// 浏览器建 WebSocket 时不能加请求头，access token 放在 ?token= 里
export async function upgrade(
  req: Request,
  server: Server<WsData>,
): Promise<Response | undefined | null> {
  const url = new URL(req.url)
  const match = PATH_RE.exec(url.pathname)
  if (!match) return null
  const user = await userFromAccessToken(url.searchParams.get("token"))
  if (!user) return new Response("Unauthorized", { status: 401 })
  const taskId = Number(match[2])
  const kind: Kind = match[1] === "game" ? "room" : (match[1] as Kind)
  if (kind === "room") {
    // 联机：和游戏页一样，大厅里的游戏谁都能进，草稿和下架的只有作者和老师
    const g = get<{ status: string; owner_id: number }>(
      `SELECT g.status, t.owner_id FROM games g JOIN tasks t ON t.id = g.task_id WHERE g.task_id = $id`,
      { id: taskId },
    )
    if (!g || (g.status !== "listed" && g.owner_id !== user.id && !isStaff(user))) {
      return new Response("Not Found", { status: 404 })
    }
  } else {
    if (!get(`SELECT 1 FROM tasks WHERE id = $id`, { id: taskId })) {
      return new Response("Not Found", { status: 404 })
    }
    if (!canAccessTask(user, taskId)) return new Response("Forbidden", { status: 403 })
  }

  const ok = server.upgrade(req, {
    data: {
      kind,
      user,
      taskId,
      conversationId: "",
      pendingUserMessageId: null,
      abort: new AbortController(),
      closed: false,
      busy: false,
      guidanceHistory: [],
      roomId: null,
      rate: { second: 0, count: 0 },
      lastSeen: Date.now(),
    },
  })
  return ok ? undefined : new Response("Upgrade failed", { status: 400 })
}

// estimated：开始记账以前的回复，花费是按聊天记录估的
const costOut = (amount: number, estimated = false) => ({
  amount: Math.round(amount * 10000) / 10000,
  currency: config.llmCurrency,
  estimated,
})

function send(ws: WS, data: unknown) {
  if (!ws.data.closed) ws.send(JSON.stringify(data))
}

function dropPendingUserMessage(ws: WS) {
  if (ws.data.pendingUserMessageId !== null) {
    run(`DELETE FROM messages WHERE id = $id`, { id: ws.data.pendingUserMessageId })
    ws.data.pendingUserMessageId = null
  }
}

function conversationHistory(conversationId: string) {
  return all<{
    id: number
    role: string
    source: string
    content: string
    code_html: string | null
    code_css: string | null
    code_js: string | null
    submission_id: string | null
    created: string
  }>(
    // 除了 AI 对话，还有学生手改（edit）和粘贴外部 AI 代码（manual）的版本；引导对话（guidance）不算
    `SELECT id, role, source, content, code_html, code_css, code_js, submission_id, created
     FROM messages WHERE conversation_id = $id AND source IN ('conversation', 'edit', 'manual')
     ORDER BY created, id`,
    { id: conversationId },
  )
}

async function streamToClient(ws: WS, chunks: AsyncIterable<string>) {
  let full = ""
  for await (const chunk of chunks) {
    full += chunk
    send(ws, { type: "stream", content: chunk })
  }
  return full
}

async function handlePrompt(ws: WS, data: any) {
  if ((data.type ?? "message") === "new_conversation") return
  const prompt = String(data.content ?? "").trim()
  if (!prompt) return

  const userMessageId = insertMessage({
    conversation_id: ws.data.conversationId,
    role: "user",
    content: prompt,
  })
  ws.data.pendingUserMessageId = userMessageId
  try {
    const history: ChatMessage[] = conversationHistory(ws.data.conversationId).map((m) => ({
      role: m.role as ChatMessage["role"],
      // 以前“手动提交”存的 AI 回复正文是空的，代码只在 code_* 里
      content: m.role === "assistant" && !m.content ? codeAsMarkdown(m) : m.content,
    }))
    let full: string
    // 回调里赋值，写成 as 免得 TS 认定它一直是 null
    let usage = null as RecordedUsage | null
    try {
      const brief = challengeBrief(ws.data.taskId)
      const game = get<{ task_type: string }>(`SELECT task_type FROM tasks WHERE id = $id`, {
        id: ws.data.taskId,
      })?.task_type === "game"
      full = await streamToClient(ws, streamChat(history, {
          usage: { userId: ws.data.user.id, taskId: ws.data.taskId },
          onUsage: (u) => (usage = u),
          signal: ws.data.abort.signal,
          brief,
          game,
        }))
    } catch (e) {
      // 客户端自己断开导致的中止不算出错
      if (!ws.data.closed) send(ws, { type: "error", content: userFacingError(e) })
      return
    }
    if (ws.data.closed) return

    const code = extractCode(full)
    const messageId = insertMessage({
      conversation_id: ws.data.conversationId,
      role: "assistant",
      content: full,
      code_html: code.html,
      code_css: code.css,
      code_js: code.js,
    })
    if (usage) linkUsageToMessage(usage.id, messageId)
    // 有了回复，这条提问才留下来；在后台打 L1–L6 层级
    inBackground(classifyMessage(userMessageId))
    ws.data.pendingUserMessageId = null
    // 只回答问题、没给代码的回复不是新版本；发 null，免得工作台把网页清空
    const hasCode = !!(code.html || code.css || code.js)
    send(ws, {
      type: "complete",
      code: hasCode ? code : null,
      message_id: messageId,
      // 这次花了多少钱；收不到用量时是 null
      cost: usage ? costOut(usage.cost) : null,
    })
  } finally {
    dropPendingUserMessage(ws)
  }
}

async function handleGuidance(ws: WS, data: any) {
  const prompt = String(data.content ?? "").trim()
  if (!prompt) return

  const userMessageId = insertMessage({
    conversation_id: ws.data.conversationId,
    role: "user",
    content: prompt,
    source: "guidance",
  })
  ws.data.pendingUserMessageId = userMessageId
  ws.data.guidanceHistory.push({ role: "user", content: prompt })
  try {
    let full: string
    try {
      const context = guidanceContext(ws.data.conversationId, ws.data.taskId)
      full = await streamToClient(
        ws,
        streamGuidance(
          ws.data.guidanceHistory,
          context,
          { userId: ws.data.user.id, taskId: ws.data.taskId },
          ws.data.abort.signal,
        ),
      )
    } catch (e) {
      // 这条提问没有回复，留在上下文里会出现连续两条用户消息
      ws.data.guidanceHistory.pop()
      // 客户端自己断开导致的中止不算出错
      if (!ws.data.closed) send(ws, { type: "error", content: userFacingError(e) })
      return
    }
    if (ws.data.closed) return

    const [clean, isReady] = parseGuidanceResponse(full)
    ws.data.guidanceHistory.push({ role: "assistant", content: clean })
    const messageId = insertMessage({
      conversation_id: ws.data.conversationId,
      role: "assistant",
      content: clean,
      source: "guidance",
    })
    inBackground(classifyMessage(userMessageId))
    ws.data.pendingUserMessageId = null
    send(ws, { type: "complete", message_id: messageId, is_ready: isReady })
  } finally {
    dropPendingUserMessage(ws)
  }
}

export const websocket: WebSocketHandler<WsData> = {
  // AI 生成可能要一两分钟，期间没有客户端消息
  idleTimeout: 960,
  sendPings: true,
  // 提示词不会这么长；Bun 默认 16MB
  maxPayloadLength: 64 * 1024,

  open(ws) {
    const d = ws.data
    if (d.kind === "room") {
      roomOpen(ws)
      return
    }
    try {
      d.conversationId = getOrCreateActiveConversation(d.user.id, d.taskId)
    } catch (e) {
      // 比如任务刚被删掉；不关掉的话客户端会一直等 init
      console.error("websocket open failed:", e)
      ws.close(1011, "conversation unavailable")
      return
    }
    if (d.kind === "guidance") {
      send(ws, { type: "init", messages: [] })
      return
    }
    const history = conversationHistory(d.conversationId)
    const costs = messageCosts(history.filter((m) => m.role === "assistant").map((m) => m.id))
    send(ws, {
      type: "init",
      conversation_id: d.conversationId,
      messages: history.map((m) => ({
        id: m.id,
        role: m.role,
        source: m.source,
        content: m.content,
        code:
          m.role === "assistant" ? { html: m.code_html, css: m.code_css, js: m.code_js } : null,
        submitted: m.role === "assistant" ? m.submission_id !== null : null,
        cost: costs.has(m.id) ? costOut(costs.get(m.id)!.cost, costs.get(m.id)!.estimated) : null,
        created: m.created,
      })),
    })
  },

  message(ws, raw) {
    let data: any
    try {
      data = JSON.parse(String(raw))
    } catch {
      return
    }
    ws.data.lastSeen = Date.now()
    // 客户端心跳（utils/socket.ts）：中间的网络设备不会掐掉安静太久的连接，客户端也能发现连接断了。
    // 不算联机限速，AI 回复中也照回
    if (data?.type === "ping") {
      send(ws, { type: "pong" })
      return
    }
    if (ws.data.kind === "room") {
      roomMessage(ws, data)
      return
    }
    if (ws.data.busy) {
      send(ws, { type: "error", content: "上一条消息还在处理，请等 AI 回复完再发" })
      return
    }
    const handler = ws.data.kind === "prompt" ? handlePrompt : handleGuidance
    ws.data.busy = true
    handler(ws, data)
      .catch((e) => {
        console.error("websocket handler failed:", e)
        send(ws, { type: "error", content: "服务器出错，请刷新页面重试" })
      })
      .finally(() => {
        ws.data.busy = false
      })
  },

  close(ws) {
    ws.data.closed = true
    if (ws.data.kind === "room") {
      roomClose(ws)
      return
    }
    // 客户端断开时停止向模型请求，未完成的提问会在 finally 中删除
    ws.data.abort.abort()
    dropPendingUserMessage(ws)
  },
}
