import { beforeEach, describe, expect, test } from "bun:test"
import { all, run } from "../src/db"
import { createConversation, insertMessage } from "../src/services/prompt"
import { isPeak, recordUsage } from "../src/services/usage"
import { estimatePastUsage, estimateTokens } from "../src/services/usageEstimate"
import { client, freshDb, makeTask, makeUser } from "./helpers"

beforeEach(freshDb)

const M = 1_000_000

function usageRow(p: {
  created: string
  user_id: number | null
  task_id: number | null
  purpose?: string
  peak?: boolean
  own_key?: boolean
}) {
  run(
    `INSERT INTO llm_usage (created, user_id, task_id, purpose, model, peak, own_key, cache_hit, cache_miss, output, reasoning)
     VALUES ($created, $user_id, $task_id, $purpose, 'deepseek-flash', $peak, $own_key, $m, $m, $m, 0)`,
    { purpose: "chat", peak: false, own_key: false, m: M, ...p },
  )
}

describe("AI 花费", () => {
  test("高峰时段：工作日北京时间 9–12、14–18 点", () => {
    expect(isPeak(new Date("2026-12-14T01:00:00Z"))).toBe(true) // 周一 9:00
    expect(isPeak(new Date("2026-12-14T03:59:59Z"))).toBe(true)
    expect(isPeak(new Date("2026-12-14T04:00:00Z"))).toBe(false) // 12:00
    expect(isPeak(new Date("2026-12-14T06:30:00Z"))).toBe(true) // 14:30
    expect(isPeak(new Date("2026-12-14T10:00:00Z"))).toBe(false) // 18:00
    expect(isPeak(new Date("2026-12-13T02:00:00Z"))).toBe(false) // 周日
  })

  test("按天、用途、班级、学生、任务汇总；高峰翻倍，学生自己的 key 不算；只有超管能看", async () => {
    const stu = makeUser("stu", "normal", "一班")
    makeUser("teacher", "admin")
    makeUser("boss", "super")
    const task = makeTask("挑战一")
    // 北京时间 12 月 14 日：一次空闲时段 5.02 元（半价），一次高峰 10.04 元，一次学生自己的 key
    usageRow({ created: "2026-12-13T20:00:00.000Z", user_id: stu, task_id: task })
    usageRow({ created: "2026-12-14T02:00:00.000Z", user_id: stu, task_id: task, peak: true })
    usageRow({ created: "2026-12-14T03:00:00.000Z", user_id: stu, task_id: task, own_key: true })
    usageRow({ created: "2026-12-14T05:00:00.000Z", user_id: null, task_id: null, purpose: "classify" })
    // 范围外
    usageRow({ created: "2026-12-10T05:00:00.000Z", user_id: stu, task_id: task })

    const teacher = await client("teacher")
    expect((await teacher("GET", "/api/usage/summary")).status).toBe(403)
    const boss = await client("boss")
    const res = await boss("GET", "/api/usage/summary?from=2026-12-14&to=2026-12-14")
    expect(res.status).toBe(200)
    const s = res.json
    expect(s.total).toMatchObject({ calls: 3, cost: 20.08, peak_cost: 10.04, output: 3 * M })
    expect(s.by_day.map((d: any) => [d.date, d.calls, d.cost])).toEqual([["2026-12-14", 3, 20.08]])
    expect(s.by_purpose.map((p: any) => [p.purpose, p.calls, p.cost])).toEqual([
      ["chat", 2, 15.06],
      ["classify", 1, 5.02],
    ])
    expect(s.by_class.map((c: any) => [c.classname, c.cost])).toEqual([
      ["一班", 15.06],
      [null, 5.02],
    ])
    expect(s.by_user.map((u: any) => [u.username, u.classname, u.calls])).toEqual([["stu", "一班", 2]])
    expect(s.by_task.map((t: any) => [t.title, t.task_type, t.cost])).toEqual([["挑战一", "challenge", 15.06]])

    expect((await boss("GET", "/api/usage/summary?from=2026-12-15&to=2026-12-14")).status).toBe(400)
  })

  test("token 按中文 0.6、其他 0.3 估", () => {
    expect(estimateTokens("你好")).toBe(2) // 1.2 → 2
    expect(estimateTokens("hello world")).toBe(4) // 3.3 → 4
  })

  test("补估开始记账以前的花费：生成代码、帮我写清楚、提示词分类；可以重跑，真实记录不动", async () => {
    const stu = makeUser("stu", "normal", "一班")
    makeUser("boss", "super")
    const task = makeTask("挑战一")
    run(`UPDATE tasks SET content = '做一个计时器' WHERE id = $id`, { id: task })
    const conv = createConversation(stu, task)
    const say = (role: string, content: string, source = "conversation") =>
      insertMessage({ conversation_id: conv, role, content, source })
    const q1 = say("user", "做一个倒计时，从 60 秒开始")
    const a1 = say("assistant", "**做了什么**：做了倒计时。\n\n```html\n<p id=t>60</p>\n```")
    const q2 = say("user", "数字变红")
    const a2 = say("assistant", "**做了什么**：变红了。\n\n```html\n<p id=t style=color:red>60</p>\n```")
    say("user", "我想让它更好看", "guidance")
    say("assistant", "你想让哪里更好看？", "guidance")
    run(`UPDATE messages SET prompt_level = 3 WHERE id IN ($a, $b)`, { a: q1, b: q2 })
    // 开始记账以后的真实记录
    recordUsage({ purpose: "chat", userId: stu, taskId: task }, { prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 10_000, completion_tokens: 10_000 })

    expect(estimatePastUsage({ reasoningRatio: 2, dryRun: true }).rows).toBe(5)
    expect(all(`SELECT 1 FROM llm_usage WHERE estimated = 1`)).toHaveLength(0)

    const r = estimatePastUsage({ reasoningRatio: 2 })
    expect(r.byPurpose).toEqual({ classify: 2, chat: 2, guidance: 1 })
    const chat = all(
      `SELECT message_id, cache_hit, cache_miss, output, reasoning FROM llm_usage
       WHERE estimated = 1 AND purpose = 'chat' ORDER BY id`,
    )
    expect(chat.map((c) => c.message_id)).toEqual([a1, a2])
    // 思考按看得见的输出的 2 倍，算在 output 里
    for (const c of chat) expect(c.output).toBe(c.reasoning * 1.5)
    // 第二次和第一次开头相同的那几条算缓存命中
    expect(chat[1].cache_hit).toBeGreaterThan(chat[0].cache_hit)
    expect(all(`SELECT user_id, task_id, own_key FROM llm_usage WHERE estimated = 1 GROUP BY 1, 2, 3`)).toEqual([
      { user_id: stu, task_id: task, own_key: 0 },
    ])

    // 重跑不会重复；真实记录还在
    estimatePastUsage({ reasoningRatio: 3 })
    expect(all(`SELECT 1 FROM llm_usage WHERE estimated = 1`)).toHaveLength(5)
    expect(all(`SELECT 1 FROM llm_usage WHERE estimated = 0`)).toHaveLength(1)

    const boss = await client("boss")
    const s = (await boss("GET", "/api/usage/summary?from=2020-01-01")).json
    expect(s.total.calls).toBe(6)
    expect(s.total.estimated_cost).toBeGreaterThan(0)
    expect(s.total.estimated_cost).toBeLessThan(s.total.cost)
  })
})
