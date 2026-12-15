import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Server } from "bun"
import { app } from "../src/app"
import { config } from "../src/config"
import { all, run } from "../src/db"
import { upgrade, websocket, type WsData } from "../src/ws"
import { MAX_DATA_CHARS, MAX_PER_SECOND, SILENT_MS, dropSilent, resetRooms } from "../src/gameRooms"
import { isPeak } from "../src/services/usage"
import { client, freshDb, makeTask, makeUser } from "./helpers"

// 假的模型接口：每段之间停一下，方便测试中途断开
const DEFAULT_PIECES = ["好的", "```html\n<p>hi</p>\n```"]
let PIECES = DEFAULT_PIECES
// 最近一次发给模型的请求；分类（非流式）单独记，固定回“3”
let lastRequest: any = null
let lastClassify: any = null
// 最近一次生成用的 key；这两个 key 在假接口里分别是“能用”和“没钱了”
let lastAuth = ""
const GOOD_KEY = "sk-good-0123456789abcdef"
const BROKE_KEY = "sk-broke-0123456789abcdef"
const llm = Bun.serve({
  port: 0,
  async fetch(req) {
    const auth = req.headers.get("authorization") ?? ""
    if (new URL(req.url).pathname === "/user/balance") {
      if (auth !== `Bearer ${GOOD_KEY}` && auth !== `Bearer ${BROKE_KEY}` && auth !== "Bearer k") {
        return new Response("unauthorized", { status: 401 })
      }
      return Response.json({
        is_available: auth !== `Bearer ${BROKE_KEY}`,
        balance_infos: [{ currency: "CNY", total_balance: auth === `Bearer ${BROKE_KEY}` ? "0.00" : "12.30" }],
      })
    }
    if (auth === `Bearer ${BROKE_KEY}`) return new Response("Insufficient Balance", { status: 402 })
    const body: any = await req.json()
    if (!body.stream) {
      lastClassify = body
      return Response.json({
        choices: [{ message: { content: "3" } }],
        usage: { prompt_tokens: 300, prompt_cache_hit_tokens: 100, prompt_cache_miss_tokens: 200, completion_tokens: 1 },
      })
    }
    lastRequest = body
    lastAuth = auth
    const enc = new TextEncoder()
    const stream = new ReadableStream({
      async start(ctrl) {
        for (const piece of PIECES) {
          ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`))
          await Bun.sleep(150)
        }
        // 最后一块带用量，和 DeepSeek 一样
        const usage = {
          prompt_tokens: 1000,
          prompt_cache_hit_tokens: 600,
          prompt_cache_miss_tokens: 400,
          completion_tokens: 2000,
          completion_tokens_details: { reasoning_tokens: 1500 },
        }
        ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "" }, finish_reason: "stop" }], usage })}\n\n`))
        ctrl.enqueue(enc.encode("data: [DONE]\n\n"))
        ctrl.close()
      },
    })
    return new Response(stream, { headers: { "content-type": "text/event-stream" } })
  },
})

let server: Server<WsData>
const saved = { ...config }

beforeAll(() => {
  Object.assign(config, { llmApiKey: "k", llmBaseUrl: `http://localhost:${llm.port}`, userKeySecret: "test-secret" })
  server = Bun.serve<WsData>({
    port: 0,
    async fetch(req, srv) {
      const res = await upgrade(req, srv)
      return res !== null ? res : app.fetch(req)
    },
    websocket,
  })
})

afterAll(() => {
  Object.assign(config, saved)
  server.stop(true)
  llm.stop(true)
})

beforeEach(() => {
  freshDb()
  PIECES = DEFAULT_PIECES
})

interface Conn {
  ws: WebSocket
  msgs: any[]
  next: (type: string) => Promise<any>
}

// 握手失败时返回 null
function connect(path: string): Promise<Conn | null> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://localhost:${server.port}${path}`)
    const msgs: any[] = []
    const waiters: { type: string; resolve: (m: any) => void }[] = []
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data))
      msgs.push(m)
      const i = waiters.findIndex((w) => w.type === m.type)
      if (i >= 0) waiters.splice(i, 1)[0]!.resolve(m)
    }
    const next = (type: string) =>
      new Promise<any>((res) => {
        const seen = msgs.find((m) => m.type === type && !m._taken)
        if (seen) {
          seen._taken = true
          res(seen)
        } else {
          waiters.push({ type, resolve: (m) => ((m._taken = true), res(m)) })
        }
      })
    ws.onopen = () => resolve({ ws, msgs, next })
    ws.onerror = () => resolve(null)
  })
}

async function setup() {
  makeUser("stu")
  const task = makeTask("挑战")
  const stu = await client("stu")
  return { task, token: stu.tokens.access_token }
}

describe("WebSocket 代码生成", () => {
  test("正常生成：流式返回并保存一问一答", async () => {
    const { task, token } = await setup()
    const c = (await connect(`/ws/prompt/${task}?token=${token}`))!
    expect((await c.next("init")).messages).toEqual([])
    c.ws.send(JSON.stringify({ type: "message", content: "做个页面" }))
    const done = await c.next("complete")
    expect(done.code.html).toBe("<p>hi</p>")
    const streamed = c.msgs.filter((m) => m.type === "stream").map((m) => m.content).join("")
    expect(streamed).toBe(PIECES.join(""))
    expect(all(`SELECT role FROM messages ORDER BY id`).map((m) => m.role)).toEqual(["user", "assistant"])
    expect(lastRequest.stream_options).toEqual({ include_usage: true })
    // 600 × 0.04 + 400 × 2 + 2000 × 8 = 16824 元 / 百万 token；空闲时段半价
    const expected = Math.round((isPeak(new Date()) ? 0.016824 : 0.008412) * 10000) / 10000
    expect(done.cost).toEqual({ amount: expected, currency: "¥", estimated: false })
    expect(all(`SELECT purpose, task_id, cache_hit, cache_miss, output, reasoning FROM llm_usage WHERE purpose = 'chat'`)).toEqual([
      { purpose: "chat", task_id: task, cache_hit: 600, cache_miss: 400, output: 2000, reasoning: 1500 },
    ])
    c.ws.close()
    // 重新打开，之前的回复也带着花费
    const again = (await connect(`/ws/prompt/${task}?token=${token}`))!
    const init = await again.next("init")
    expect(init.messages.map((m: any) => m.cost)).toEqual([null, { amount: expected, currency: "¥", estimated: false }])
    again.ws.close()
  })

  test("回复完后在后台给提问打层级", async () => {
    const { task, token } = await setup()
    const c = (await connect(`/ws/prompt/${task}?token=${token}`))!
    await c.next("init")
    c.ws.send(JSON.stringify({ type: "message", content: "做个页面" }))
    await c.next("complete")
    const level = () => all(`SELECT prompt_level FROM messages WHERE role = 'user'`)[0]?.prompt_level
    for (let i = 0; i < 50 && level() == null; i++) await Bun.sleep(20)
    expect(level()).toBe(3)
    expect(lastClassify.thinking).toEqual({ type: "disabled" })
    // 上一个测试在后台的分类可能晚到，多记一行
    expect(all(`SELECT task_id, cache_hit, cache_miss, output FROM llm_usage WHERE purpose = 'classify'`)).toContainEqual(
      { task_id: task, cache_hit: 100, cache_miss: 200, output: 1 },
    )
    c.ws.close()
  })

  test("AI 回复中再发消息会被拒绝", async () => {
    const { task, token } = await setup()
    const c = (await connect(`/ws/prompt/${task}?token=${token}`))!
    await c.next("init")
    c.ws.send(JSON.stringify({ type: "message", content: "第一条" }))
    c.ws.send(JSON.stringify({ type: "message", content: "第二条" }))
    expect((await c.next("error")).content).toContain("上一条消息还在处理")
    await c.next("complete")
    expect(all(`SELECT content FROM messages WHERE role = 'user'`)).toEqual([{ content: "第一条" }])
    c.ws.close()
  })

  test("中途断开：删掉没有回复的提问", async () => {
    const { task, token } = await setup()
    const c = (await connect(`/ws/prompt/${task}?token=${token}`))!
    await c.next("init")
    c.ws.send(JSON.stringify({ type: "message", content: "做个页面" }))
    await c.next("stream")
    c.ws.close()
    await Bun.sleep(400)
    expect(all(`SELECT * FROM messages`)).toEqual([])
  })

  test("手改的版本进入对话，AI 下一轮在它上面改", async () => {
    makeUser("stu")
    const task = makeTask("挑战")
    const stu = await client("stu")
    const c = (await connect(`/ws/prompt/${task}?token=${stu.tokens.access_token}`))!
    await c.next("init")
    c.ws.send(JSON.stringify({ type: "message", content: "做个页面" }))
    await c.next("complete")

    const saved = await stu("POST", "/api/prompt/versions", {
      task_id: task,
      html: "<p>我改过的</p>",
      css: "p { color: red }",
      js: "",
    })
    expect(saved.json.source).toBe("edit")

    c.ws.send(JSON.stringify({ type: "message", content: "再加个按钮" }))
    await c.next("complete")
    const sent = lastRequest.messages.map((m: any) => `${m.role}:${m.content}`)
    // system、第一轮、手改那一轮、这一轮的提问
    expect(sent.at(-3)).toBe("user:（手动修改了代码）")
    expect(sent.at(-2)).toContain("<p>我改过的</p>")
    expect(sent.at(-2)).toContain("p { color: red }")
    expect(sent.at(-1)).toBe("user:再加个按钮")
    c.ws.close()
  })

  test("只回答问题、没给代码时 code 是 null", async () => {
    const { task, token } = await setup()
    PIECES = ["因为加了 ", "border-radius。"]
    const c = (await connect(`/ws/prompt/${task}?token=${token}`))!
    await c.next("init")
    c.ws.send(JSON.stringify({ type: "message", content: "为什么按钮是圆的？" }))
    const done = await c.next("complete")
    expect(done.code).toBeNull()
    expect(done.message_id).toBeGreaterThan(0)
    c.ws.close()
  })

  test("挑战的题目要求作为对照清单发给 AI，自由创作不发", async () => {
    const { task, token } = await setup()
    run(`UPDATE tasks SET content = $c WHERE id = $id`, { c: "做一个计时器，有开始和暂停按钮", id: task })
    const c = (await connect(`/ws/prompt/${task}?token=${token}`))!
    await c.next("init")
    c.ws.send(JSON.stringify({ type: "message", content: "做个页面" }))
    await c.next("complete")
    expect(lastRequest.messages[0].content).toContain("它是对照清单")
    expect(lastRequest.messages[0].content).toContain("题目要求：做一个计时器，有开始和暂停按钮")
    c.ws.close()

    const creation = makeTask("我的作品", "creation", 2)
    run(`UPDATE tasks SET content = '我想做一个相册', owner_id = (SELECT id FROM users WHERE username = 'stu') WHERE id = $id`, {
      id: creation,
    })
    const d = (await connect(`/ws/prompt/${creation}?token=${token}`))!
    await d.next("init")
    d.ws.send(JSON.stringify({ type: "message", content: "做个页面" }))
    await d.next("complete")
    expect(lastRequest.messages[0].content).not.toContain("题目要求")
    d.ws.close()
  })

  test("token 无效或任务不存在时握手失败", async () => {
    const { task, token } = await setup()
    expect(await connect(`/ws/prompt/${task}?token=bad`)).toBeNull()
    expect(await connect(`/ws/prompt/9999?token=${token}`)).toBeNull()
  })
})

describe("学生自己的 key", () => {
  test("保存前先查余额；只返回尾号，库里是加密的；没开放时不能填", async () => {
    makeUser("stu")
    const stu = await client("stu")
    expect((await stu("GET", "/api/account/llm-key")).json).toEqual({ enabled: true, key: null, balance: null })
    expect((await stu("PUT", "/api/account/llm-key", { key: "sk-short" })).status).toBe(400)
    expect((await stu("PUT", "/api/account/llm-key", { key: "sk-wrong-0123456789abcdef" })).status).toBe(400)
    const saved = await stu("PUT", "/api/account/llm-key", { key: GOOD_KEY })
    expect(saved.status).toBe(200)
    expect(saved.json.key.tail).toBe("sk-…cdef")
    expect(saved.json.balance).toEqual({ available: true, balances: [{ currency: "CNY", total: "12.30" }] })
    const stored = all(`SELECT key_enc FROM user_llm_keys`)
    expect(stored).toHaveLength(1)
    expect(JSON.stringify(stored)).not.toContain("good-0123456789")
    expect((await stu("GET", "/api/account/llm-key")).json.key.tail).toBe("sk-…cdef")

    Object.assign(config, { userKeySecret: "" })
    try {
      expect((await stu("GET", "/api/account/llm-key")).json.enabled).toBe(false)
      expect((await stu("PUT", "/api/account/llm-key", { key: GOOD_KEY })).status).toBe(400)
    } finally {
      Object.assign(config, { userKeySecret: "test-secret" })
    }
    expect((await stu("DELETE", "/api/account/llm-key")).status).toBe(200)
    expect(all(`SELECT 1 FROM user_llm_keys`)).toHaveLength(0)
  })

  test("填了 key 的学生生成代码用自己的 key，记成 own_key；没钱了直接告诉他", async () => {
    const { task, token } = await setup()
    const stu = await client("stu")
    await stu("PUT", "/api/account/llm-key", { key: GOOD_KEY })
    const c = (await connect(`/ws/prompt/${task}?token=${token}`))!
    await c.next("init")
    c.ws.send(JSON.stringify({ type: "message", content: "做个页面" }))
    await c.next("complete")
    expect(lastAuth).toBe(`Bearer ${GOOD_KEY}`)
    expect(all(`SELECT own_key FROM llm_usage WHERE purpose = 'chat'`)).toEqual([{ own_key: 1 }])

    await stu("PUT", "/api/account/llm-key", { key: BROKE_KEY })
    c.ws.send(JSON.stringify({ type: "message", content: "再改改" }))
    expect((await c.next("error")).content).toContain("余额不足")
    c.ws.close()

    // 删掉以后又用学校的
    await stu("DELETE", "/api/account/llm-key")
    const again = (await connect(`/ws/prompt/${task}?token=${token}`))!
    await again.next("init")
    again.ws.send(JSON.stringify({ type: "message", content: "做个页面" }))
    await again.next("complete")
    expect(lastAuth).toBe("Bearer k")
    again.ws.close()
  })
})

describe("WebSocket 帮我写清楚", () => {
  test("教练能看到题目要求、之前的提问和 AI 上一次的说明", async () => {
    const { task, token } = await setup()
    run(`UPDATE tasks SET content = $c WHERE id = $id`, { c: "做一个计时器，![图](a.png) 有开始和暂停按钮", id: task })
    const p = (await connect(`/ws/prompt/${task}?token=${token}`))!
    await p.next("init")
    p.ws.send(JSON.stringify({ type: "message", content: "做个计时器" }))
    await p.next("complete")
    p.ws.close()

    const g = (await connect(`/ws/guidance/${task}?token=${token}`))!
    await g.next("init")
    g.ws.send(JSON.stringify({ type: "message", content: "改成粉色" }))
    await g.next("complete")
    const system = lastRequest.messages[0]
    expect(system.role).toBe("system")
    expect(system.content).toContain("题目要求：做一个计时器， 有开始和暂停按钮")
    expect(system.content).toContain("1. 做个计时器")
    expect(system.content).toContain("AI 上一次的说明：好的")
    expect(system.content).not.toContain("<p>hi</p>")
    expect(lastRequest.messages.at(-1)).toEqual({ role: "user", content: "改成粉色" })
    // 等后台打完层级再结束，不然假接口关了它会报错
    const level = () => all(`SELECT prompt_level FROM messages WHERE source = 'guidance' AND role = 'user'`)[0]?.prompt_level
    for (let i = 0; i < 50 && level() == null; i++) await Bun.sleep(20)
    g.ws.close()
  })
})

describe("游戏联机房间", () => {
  // 直接建一个游戏；status 是 listed 才在大厅里
  async function gameSetup(status = "listed") {
    const aliceId = makeUser("alice")
    makeUser("bob")
    makeUser("carol")
    const task = makeTask("五子棋", "game")
    run(`UPDATE tasks SET owner_id = $uid WHERE id = $id`, { uid: aliceId, id: task })
    run(`INSERT INTO games (task_id, status) VALUES ($id, $status)`, { id: task, status })
    const tokens: Record<string, string> = {}
    for (const name of ["alice", "bob", "carol"]) tokens[name] = (await client(name)).tokens.access_token
    const join = (name: string) => connect(`/ws/game/${task}/?token=${tokens[name]}`)
    return { task, join }
  }
  const send = (c: Conn, data: unknown) => c.ws.send(JSON.stringify(data))

  test("开房间、别人在列表里看到、加入后两边开始；消息只转给对手；再来一局两边都收到；离开后房间散了", async () => {
    resetRooms()
    const { join } = await gameSetup()
    const alice = (await join("alice"))!
    const bob = (await join("bob"))!
    expect((await alice.next("rooms")).rooms).toEqual([])
    expect((await bob.next("rooms")).rooms).toEqual([])

    send(alice, { type: "create" })
    const waiting = await alice.next("waiting")
    const list = (await bob.next("rooms")).rooms
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ id: waiting.room, host: "alice" })

    send(bob, { type: "join", room: waiting.room })
    expect(await alice.next("start")).toMatchObject({ me: 0, players: ["alice", "bob"] })
    expect(await bob.next("start")).toMatchObject({ me: 1, players: ["alice", "bob"] })
    // 满了就不在等人的列表里
    expect((await bob.next("rooms")).rooms).toEqual([])

    send(alice, { type: "send", data: { type: "move", x: 3, y: 4 } })
    expect((await bob.next("message")).data).toEqual({ type: "move", x: 3, y: 4 })
    send(bob, { type: "restart" })
    expect((await alice.next("restart")).by).toBe("bob")
    expect((await bob.next("restart")).by).toBe("bob")
    expect(alice.msgs.filter((m) => m.type === "message")).toEqual([])

    bob.ws.close()
    expect((await alice.next("left")).name).toBe("bob")
    // 离开后再发不会出错，也没人收到
    send(alice, { type: "send", data: 1 })
    alice.ws.close()
  })

  test("草稿只有作者和老师能连；不能和自己玩；房间满了进不去", async () => {
    resetRooms()
    const draft = await gameSetup("draft")
    expect(await draft.join("bob")).toBeNull()
    const own = (await draft.join("alice"))!
    own.ws.close()

    resetRooms()
    freshDb()
    const { join } = await gameSetup()
    const a1 = (await join("alice"))!
    const a2 = (await join("alice"))!
    send(a1, { type: "create" })
    const { room } = await a1.next("waiting")
    send(a2, { type: "join", room })
    expect((await a2.next("error")).content).toContain("不能和自己玩")

    const bob = (await join("bob"))!
    const carol = (await join("carol"))!
    send(bob, { type: "join", room })
    await a1.next("start")
    send(carol, { type: "join", room })
    expect((await carol.next("error")).content).toContain("满了")
    for (const c of [a1, a2, bob, carol]) c.ws.close()
  })

  test("消息太大或太快的发不出去", async () => {
    resetRooms()
    const { join } = await gameSetup()
    const alice = (await join("alice"))!
    const bob = (await join("bob"))!
    send(alice, { type: "create" })
    const { room } = await alice.next("waiting")
    send(bob, { type: "join", room })
    await bob.next("start")

    // 限速按整秒计，从一秒的开头发，免得跨到下一秒
    await Bun.sleep(1005 - (Date.now() % 1000))
    send(alice, { type: "send", data: "x".repeat(MAX_DATA_CHARS) })
    expect((await alice.next("error")).content).toContain("太大")
    for (let i = 0; i < MAX_PER_SECOND + 5; i++) send(alice, { type: "send", data: i })
    expect((await alice.next("error")).content).toContain("太快")
    await Bun.sleep(100)
    const got = bob.msgs.filter((m) => m.type === "message").length
    // 前面那条太大的也算了一次
    expect(got).toBeLessThanOrEqual(MAX_PER_SECOND - 1)
    expect(got).toBeGreaterThan(0)
    alice.ws.close()
    bob.ws.close()
  })

  test("心跳：ping 回 pong，不算限速；太久没消息的连接被关掉，对手收到离开", async () => {
    resetRooms()
    const { join } = await gameSetup()
    const alice = (await join("alice"))!
    const bob = (await join("bob"))!
    send(alice, { type: "create" })
    const { room } = await alice.next("waiting")
    send(bob, { type: "join", room })
    await bob.next("start")

    await Bun.sleep(1005 - (Date.now() % 1000))
    for (let i = 0; i < MAX_PER_SECOND + 5; i++) send(alice, { type: "ping" })
    await alice.next("pong")
    send(alice, { type: "send", data: "hi" })
    expect((await bob.next("message")).data).toBe("hi")
    expect(alice.msgs.filter((m) => m.type === "pong")).toHaveLength(MAX_PER_SECOND + 5)
    expect(alice.msgs.filter((m) => m.type === "error")).toEqual([])

    // alice 之后再没发过消息，bob 过一会儿发了心跳
    await Bun.sleep(200)
    send(bob, { type: "ping" })
    await bob.next("pong")
    const closed = new Promise((r) => (alice.ws.onclose = r))
    // 都还没到期限
    dropSilent(Date.now() + SILENT_MS - 1000)
    await Bun.sleep(50)
    expect(bob.msgs.filter((m) => m.type === "left")).toEqual([])
    // 拨到 bob 的心跳之后差 100 毫秒到期限：alice 已经超了，bob 还没有
    dropSilent(Date.now() + SILENT_MS - 100)
    expect((await bob.next("left")).name).toBe("alice")
    await closed
    bob.ws.close()
  })
})
