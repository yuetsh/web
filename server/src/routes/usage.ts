import { Hono } from "hono"
import { z } from "zod"
import { requireSuper } from "../auth"
import { HttpError, qs, query, type Env } from "../http"
import { accountBalance, usageSummary } from "../services/usage"

// AI 花费：/api/usage，只有超管能看（钱是超管的 key 出的）
export const usage = new Hono<Env>()

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const beijingToday = () => new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10)
const daysBefore = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10)

// from / to：北京时间的日期，含两头；默认最近 7 天
usage.get("/summary", (c) => {
  requireSuper(c)
  const q = query(c, z.object({ from: qs.opt(DATE), to: qs.opt(DATE) }))
  const to = q.to ?? beijingToday()
  const from = q.from ?? daysBefore(to, 6)
  if (from > to) throw new HttpError(400, "开始日期不能晚于结束日期")
  return c.json({ from, to, ...usageSummary(from, to) })
})

usage.get("/balance", async (c) => {
  requireSuper(c)
  try {
    return c.json(await accountBalance())
  } catch (e) {
    throw new HttpError(502, e instanceof Error ? e.message : "查余额失败")
  }
})
