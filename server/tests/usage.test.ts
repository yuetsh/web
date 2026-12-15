import { beforeEach, describe, expect, test } from "bun:test"
import { run } from "../src/db"
import { isPeak } from "../src/services/usage"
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
})
