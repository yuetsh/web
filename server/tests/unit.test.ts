import { describe, expect, test } from "bun:test"
import { pyRound, pySum } from "../src/services/pyround"
import {
  extractCode,
  gamePrompt,
  parseGuidanceResponse,
  streamChat,
  streamGuidance,
  trimHistory,
  userFacingError,
} from "../src/services/llm"
import { config } from "../src/config"
import { GAME_ASSET_LIST } from "../src/services/gameAssets"
import { readFileSync } from "node:fs"
import { checkPassword, makePassword } from "../src/auth"
import { now, uuid } from "../src/db"
import { toCsv } from "../src/services/gradebook"

describe("pyRound", () => {
  test("银行家舍入，与 Python round() 一致", () => {
    expect(pyRound(2.5)).toBe(2)
    expect(pyRound(3.5)).toBe(4)
    expect(pyRound(0.125, 2)).toBe(0.12)
    expect(pyRound(0.375, 2)).toBe(0.38)
    // 2.675 的二进制值略小于 2.675
    expect(pyRound(2.675, 2)).toBe(2.67)
    expect(pyRound(1 / 3, 2)).toBe(0.33)
    expect(pyRound(95.5)).toBe(96)
  })
})

describe("pySum", () => {
  test("补偿求和，与 Python 3.12+ 的 sum() 一致", () => {
    expect(pySum([0.1, 0.2, 0.3])).toBe(0.6)
    expect(pySum([1e100, 1, -1e100])).toBe(1)
    expect(pySum([])).toBe(0)
  })
})

describe("extractCode", () => {
  test("单个 html 代码块拆出 style 和 script", () => {
    const text = "说明\n```html\n<style>\na{}\n</style>\n<a>x</a>\n<script>\nf()\n</script>\n```"
    expect(extractCode(text)).toEqual({ html: "<a>x</a>", css: "a{}", js: "f()" })
  })
  test("分开的代码块（旧格式）", () => {
    const text = "```html\n<p/>\n```\n```css\np{}\n```\n```javascript\nx()\n```"
    expect(extractCode(text)).toEqual({ html: "<p/>", css: "p{}", js: "x()" })
  })
  test("没有代码块", () => {
    expect(extractCode("hello")).toEqual({ html: null, css: null, js: null })
  })
  test("最后的 </script> 漏写了，脚本取到结尾", () => {
    const text = "```html\n<style>a{}</style>\n<div id=\"g\"></div>\n<script>\nnew Game()\n```"
    expect(extractCode(text)).toEqual({ html: '<div id="g"></div>', css: "a{}", js: "new Game()" })
  })
  test("多个 style / script 都保留", () => {
    const text = "```html\n<style>a{}</style><p/><style>b{}</style>\n<script>f()</script>\n<script>g()</script>\n```"
    expect(extractCode(text)).toEqual({ html: "<p/>", css: "a{}\n\nb{}", js: "f()\n\ng()" })
  })
})

test("parseGuidanceResponse", () => {
  expect(parseGuidanceResponse("[READY]\n\n好")).toEqual(["好", true])
  expect(parseGuidanceResponse("再想想")).toEqual(["再想想", false])
})

test("兼容 Django 的 pbkdf2 密码哈希", async () => {
  // 由 Django 的 PBKDF2PasswordHasher 生成的 "secret" 的哈希
  const django = "pbkdf2_sha256$1000$abcdefghijklmnopqrstuv$1nE4fvOmiD+ZePp39y6TYTXfkn5HEwJDyz8e6UkQE1w="
  expect(await checkPassword("secret", django)).toBe(true)
  expect(await checkPassword("Secret", django)).toBe(false)
  expect(await checkPassword("secret", await makePassword("secret"))).toBe(true)
  expect(await checkPassword("wrong", await makePassword("secret"))).toBe(false)
  expect(await checkPassword("secret", "bcrypt$xxx")).toBe(false)
})

test("时间与 UUID 格式", () => {
  const times = Array.from({ length: 5 }, now)
  expect(times[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  // 同一毫秒内连续调用也严格递增
  expect([...times].sort()).toEqual(times)
  expect(new Set(times).size).toBe(times.length)
  expect(uuid("01234567-89AB-cdef-0123-456789abcdef")).toBe("01234567-89ab-cdef-0123-456789abcdef")
  expect(uuid("0123456789abcdef0123456789abcdef")).toBe("01234567-89ab-cdef-0123-456789abcdef")
  expect(uuid("nope")).toBeNull()
})

test("CSV 转义", () => {
  expect(toCsv([["a", 'b"c', "d,e"], [1, 2.5, ""]])).toBe('a,"b""c","d,e"\r\n1,2.5,\r\n')
})

describe("streamChat", () => {
  test("用配置里的模型，最后一行没有换行也能读到；生成代码开思考，引导不开", async () => {
    let model = ""
    let thinking: unknown
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        ;({ model, thinking } = (await req.json()) as any)
        const line = (s: string) => `data: ${JSON.stringify({ choices: [{ delta: { content: s } }] })}`
        // 一行拆在两个分块之间，最后一行不带换行
        const body = `${line("你好")}\n\n${line("世")}\n${line("界")}`
        const enc = new TextEncoder()
        const cut = body.indexOf("世") + 2
        return new Response(
          new ReadableStream({
            async start(ctrl) {
              ctrl.enqueue(enc.encode(body.slice(0, cut)))
              await Bun.sleep(5)
              ctrl.enqueue(enc.encode(body.slice(cut)))
              ctrl.close()
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        )
      },
    })
    const saved = { ...config }
    Object.assign(config, { llmApiKey: "k", llmBaseUrl: `http://localhost:${server.port}` })
    try {
      let out = ""
      for await (const s of streamChat([{ role: "user", content: "hi" }], { usage: {} })) out += s
      expect(out).toBe("你好世界")
      expect(model).toBe(config.llmModel)
      expect(thinking).toEqual({ type: "enabled" })
      for await (const _ of streamGuidance([{ role: "user", content: "hi" }], "题目：x", {}));
      expect(thinking).toEqual({ type: "disabled" })
    } finally {
      Object.assign(config, saved)
      server.stop(true)
    }
  })

})

test("trimHistory 只留最近 20 条，旧回复的代码换成占位", () => {
  const history = Array.from({ length: 30 }, (_, i) => ({
    role: (i % 2 ? "assistant" : "user") as "user" | "assistant",
    content: i % 2 ? `第${i}版\n\`\`\`html\n<p>${i}</p>\n\`\`\`` : `改一下 ${i}`,
  }))
  const out = trimHistory(history)
  expect(out).toHaveLength(20)
  expect(out[0]!.content).toBe("改一下 10")
  expect(out.at(-1)!.content).toContain("<p>29</p>")
  expect(out.at(-3)!.content).toBe("第27版\n```\n（旧版本代码已省略）\n```")
  expect(out.filter((m) => m.content.includes("<p>"))).toHaveLength(1)
})

test("trimHistory 最后一条回复没有代码时，保留之前最新的那份代码", () => {
  const out = trimHistory([
    { role: "user", content: "做个页面" },
    { role: "assistant", content: "第1版\n```html\n<p>1</p>\n```" },
    { role: "user", content: "加个按钮" },
    { role: "assistant", content: "第2版\n```html\n<p>2</p>\n```" },
    { role: "user", content: "为什么按钮是圆的？" },
    { role: "assistant", content: "因为加了 border-radius。" },
  ])
  expect(out[3]!.content).toContain("<p>2</p>")
  expect(out[1]!.content).not.toContain("<p>1</p>")
})

test("userFacingError 不透出接口原始返回", () => {
  const quiet = console.error
  console.error = () => {}
  try {
    expect(userFacingError(new Error('Error code: 401 - {"error":"invalid api key sk-xxx"}'))).toBe(
      "AI 服务出错（401），请稍后重试",
    )
    expect(userFacingError(new Error("Error code: 429 - busy"))).toBe("AI 服务繁忙，请稍后重试")
    expect(userFacingError(new Error("模型响应超时"))).toBe("AI 响应超时，请重试")
    expect(userFacingError(new Error("fetch failed: ECONNREFUSED 10.0.0.1"))).toBe("AI 服务出错，请稍后重试")
  } finally {
    console.error = quiet
  }
})

describe("游戏提示词", () => {
  test("拼进了素材清单", () => {
    const p = gamePrompt()
    expect(p).not.toContain("{{")
    expect(p).toContain("player-green（")
    expect(p).toContain("bg-forest（")
  })

  test("素材清单和 assets.json 一致（改了 assets.json 要运行 client/scripts/game-assets.ts）", () => {
    const catalog = JSON.parse(readFileSync(`${import.meta.dir}/../../client/public/game/assets.json`, "utf8"))
    const names = [
      ...catalog.groups.flatMap((g: any) => g.sprites.map((s: any) => s.name)),
      ...catalog.backgrounds.map((b: any) => b.name),
    ]
    const listed = [...GAME_ASSET_LIST.matchAll(/([a-z][a-z-]*)（/g)].map((m) => m[1])
    expect(listed.sort()).toEqual(names.sort())
  })
})

describe("openDb 升级表结构", () => {
  test("早先部署时建的 llm_usage 缺列，打开时补上", async () => {
    const { Database } = await import("bun:sqlite")
    const { openDb } = await import("../src/db")
    const { mkdtempSync, rmSync } = await import("node:fs")
    const { tmpdir } = await import("node:os")
    const dir = mkdtempSync(`${tmpdir()}/wp-db-`)
    try {
      // 第一版的 llm_usage：没有 message_id 和 estimated
      const path = `${dir}/old.sqlite3`
      const old = new Database(path)
      old.run(`CREATE TABLE llm_usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT, created TEXT NOT NULL, user_id INTEGER, task_id INTEGER,
        purpose TEXT NOT NULL, model TEXT NOT NULL, peak INTEGER NOT NULL, own_key INTEGER NOT NULL DEFAULT 0,
        cache_hit INTEGER NOT NULL, cache_miss INTEGER NOT NULL, output INTEGER NOT NULL,
        reasoning INTEGER NOT NULL DEFAULT 0)`)
      old.run(`INSERT INTO llm_usage (created, purpose, model, peak, cache_hit, cache_miss, output)
               VALUES ('2026-12-15T02:00:00.000Z', 'chat', 'deepseek-flash', 1, 1, 2, 3)`)
      // 后来换掉的索引
      old.run(`CREATE TABLE coin_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, amount INTEGER NOT NULL, kind TEXT NOT NULL,
        ref TEXT, actor_id INTEGER, created TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '')`)
      old.run(`CREATE INDEX coin_ledger_user ON coin_ledger (user_id, created)`)
      old.run("PRAGMA user_version = 1")
      old.close()

      const db = openDb(path)
      const cols = db.query<{ name: string }, []>("PRAGMA table_info(llm_usage)").all().map((c) => c.name)
      expect(cols).toEqual(expect.arrayContaining(["message_id", "own_key", "estimated"]))
      expect(db.query("SELECT estimated, message_id, output FROM llm_usage").all()).toEqual([
        { estimated: 0, message_id: null, output: 3 },
      ])
      expect(db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version).toBe(3)
      const indexes = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name)
      expect(indexes).toEqual(expect.arrayContaining(["coin_ledger_user_amount", "game_plays_task_first"]))
      expect(indexes).not.toContain("coin_ledger_user")
      db.close()
      // 再打开一次不会出错
      openDb(path).close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
