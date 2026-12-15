import { config } from "../config"
import { all, get, now, run } from "../db"
import { fetchBalance } from "./userKeys"

// AI 调用的用量和花费。token 数是 DeepSeek 每次返回的 usage，钱 = token × 配置里的单价（空闲时段乘 llmOffpeakFactor），
// 在查询时现算，改了单价历史记录也按新价格算。中途停掉的请求收不到 usage，记不到

export const PURPOSES = ["chat", "guidance", "classify", "game_notes"] as const
export type Purpose = (typeof PURPOSES)[number]

export interface UsageTag {
  purpose: Purpose
  userId?: number | null
  taskId?: number | null
  // 用的是这个人自己的 key
  ownKey?: boolean
}

// DeepSeek 的高峰时段：周一到周五 UTC 01:00–04:00、06:00–10:00（北京时间 9–12 点、14–18 点）。
// 节假日不算高峰，这里不管
export function isPeak(date: Date) {
  const day = date.getUTCDay()
  if (day === 0 || day === 6) return false
  const h = date.getUTCHours()
  return (h >= 1 && h < 4) || (h >= 6 && h < 10)
}

interface Tokens {
  peak: number | boolean
  cache_hit: number
  cache_miss: number
  output: number
}

// 一次调用花了多少（元），和 usageSummary 里的 SQL 算法一样
export function costOf(t: Tokens) {
  const p = config.llmPrice
  const raw = (t.cache_hit * p.cacheHit + t.cache_miss * p.cacheMiss + t.output * p.output) / 1_000_000
  return t.peak ? raw : raw * config.llmOffpeakFactor
}

export interface RecordedUsage {
  id: number
  cost: number
}

// 记一次调用，返回这行的 id 和花费；记失败返回 null
// 后台分类时任务或人可能刚被删掉：查不到就记成 NULL，钱照样记上
export function recordUsage(tag: UsageTag, usage: any): RecordedUsage | null {
  try {
    const prompt = Number(usage?.prompt_tokens) || 0
    const hit = Number(usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens) || 0
    const miss = Number(usage?.prompt_cache_miss_tokens ?? prompt - hit) || 0
    const created = now()
    const row = {
      peak: isPeak(new Date(created)),
      cache_hit: hit,
      cache_miss: miss,
      output: Number(usage?.completion_tokens) || 0,
    }
    const res = run(
      `INSERT INTO llm_usage (created, user_id, task_id, purpose, model, peak, own_key, cache_hit, cache_miss, output, reasoning)
       VALUES ($created, (SELECT id FROM users WHERE id = $user_id), (SELECT id FROM tasks WHERE id = $task_id),
         $purpose, $model, $peak, $own_key, $hit, $miss, $output, $reasoning)`,
      {
        created,
        user_id: tag.userId ?? null,
        task_id: tag.taskId ?? null,
        purpose: tag.purpose,
        model: config.llmModel,
        peak: row.peak,
        own_key: !!tag.ownKey,
        hit,
        miss,
        output: row.output,
        reasoning: Number(usage?.completion_tokens_details?.reasoning_tokens) || 0,
      },
    )
    return { id: Number(res.lastInsertRowid), cost: costOf(row) }
  } catch (e) {
    // 记账失败不能影响学生用 AI
    console.error("record llm usage failed:", e)
    return null
  }
}

// 返回给前端的一次花费：保留 4 位小数；estimated 是开始记账以前按聊天记录估算的
export const costOut = (amount: number, estimated = false) => ({
  amount: Math.round(amount * 10000) / 10000,
  currency: config.llmCurrency,
  estimated,
})

// 对话里每条 AI 回复花了多少：message_id → 元；estimated 是开始记账以前按聊天记录估的
export function messageCosts(messageIds: number[]) {
  const map = new Map<number, { cost: number; estimated: boolean }>()
  if (!messageIds.length) return map
  // id 都是查出来的整数，可以直接拼进 SQL
  const rows = all<Tokens & { message_id: number; estimated: number }>(
    `SELECT message_id, peak, cache_hit, cache_miss, output, estimated FROM llm_usage
     WHERE message_id IN (${messageIds.join(",")})`,
  )
  for (const r of rows) {
    const prev = map.get(r.message_id)
    map.set(r.message_id, {
      cost: (prev?.cost ?? 0) + costOf(r),
      estimated: (prev?.estimated ?? false) || !!r.estimated,
    })
  }
  return map
}

export function linkUsageToMessage(usageId: number, messageId: number) {
  run(`UPDATE llm_usage SET message_id = $message_id WHERE id = $id`, { message_id: messageId, id: usageId })
}

// ── 统计 ──────────────────────────────────────────────────────────────────────

const COST = `(u.cache_hit * $ph + u.cache_miss * $pm + u.output * $po)
  * (CASE WHEN u.peak = 1 THEN 1 ELSE $of END) / 1000000.0`
const SUMS = `COUNT(*) AS calls, SUM(${COST}) AS cost, SUM(u.cache_hit) AS cache_hit, SUM(u.cache_miss) AS cache_miss,
  SUM(u.output) AS output, SUM(u.reasoning) AS reasoning,
  SUM(CASE WHEN u.estimated = 1 THEN ${COST} ELSE 0 END) AS estimated_cost`

export interface Sums {
  calls: number
  cost: number
  cache_hit: number
  cache_miss: number
  output: number
  reasoning: number
  // 其中按聊天记录估算的部分（开始记账以前）
  estimated_cost: number
}

const round = (n: number | null) => Math.round((n ?? 0) * 10000) / 10000
function sums<T extends Sums>(row: T): T {
  return {
    ...row,
    cost: round(row.cost),
    estimated_cost: round(row.estimated_cost),
    cache_hit: row.cache_hit ?? 0,
    cache_miss: row.cache_miss ?? 0,
    output: row.output ?? 0,
    reasoning: row.reasoning ?? 0,
  }
}

// 北京时间的日期 YYYY-MM-DD → 那天 0 点的 UTC 时间
const beijingStart = (date: string) => new Date(`${date}T00:00:00+08:00`).toISOString()
const DAY_MS = 86_400_000

// from / to 是北京时间的日期，含两头。只算老师的 key（own_key = 0）
export function usageSummary(from: string, to: string) {
  const params = {
    from: beijingStart(from),
    to: new Date(Date.parse(beijingStart(to)) + DAY_MS).toISOString(),
    ph: config.llmPrice.cacheHit,
    pm: config.llmPrice.cacheMiss,
    po: config.llmPrice.output,
    of: config.llmOffpeakFactor,
  }
  const where = `u.created >= $from AND u.created < $to AND u.own_key = 0`
  const total = sums(
    get<Sums & { peak_cost: number | null }>(
      `SELECT ${SUMS}, SUM(CASE WHEN u.peak = 1 THEN ${COST} ELSE 0 END) AS peak_cost FROM llm_usage u WHERE ${where}`,
      params,
    )!,
  )
  // 学生用自己 key 花的，不算在上面，单独给个数
  const own = sums(
    get<Sums>(
      `SELECT ${SUMS} FROM llm_usage u WHERE u.created >= $from AND u.created < $to AND u.own_key = 1`,
      params,
    )!,
  )
  const byDay = all<Sums & { date: string }>(
    `SELECT date(u.created, '+8 hours') AS date, ${SUMS} FROM llm_usage u WHERE ${where}
     GROUP BY date ORDER BY date DESC`,
    params,
  ).map(sums)
  const byPurpose = all<Sums & { purpose: Purpose }>(
    `SELECT u.purpose, ${SUMS} FROM llm_usage u WHERE ${where} GROUP BY u.purpose ORDER BY cost DESC`,
    params,
  ).map(sums)
  // 老师自己（没有班级）和已删除的人各算一组
  const byClass = all<Sums & { classname: string | null }>(
    `SELECT CASE WHEN us.id IS NULL THEN NULL ELSE us.classname END AS classname, ${SUMS}
     FROM llm_usage u LEFT JOIN users us ON us.id = u.user_id WHERE ${where}
     GROUP BY 1 ORDER BY cost DESC`,
    params,
  ).map(sums)
  const byUser = all<Sums & { username: string | null; classname: string | null }>(
    `SELECT us.username, us.classname, x.* FROM (
       SELECT u.user_id, ${SUMS} FROM llm_usage u WHERE ${where} AND u.user_id IS NOT NULL
       GROUP BY u.user_id ORDER BY cost DESC LIMIT 20
     ) x JOIN users us ON us.id = x.user_id ORDER BY x.cost DESC`,
    params,
  ).map(({ user_id: _, ...r }: any) => sums(r))
  const byTask = all<Sums & { task_type: string; display: number; title: string }>(
    `SELECT t.task_type, t.display, t.title, x.* FROM (
       SELECT u.task_id, ${SUMS} FROM llm_usage u WHERE ${where} AND u.task_id IS NOT NULL
       GROUP BY u.task_id ORDER BY cost DESC LIMIT 20
     ) x JOIN tasks t ON t.id = x.task_id ORDER BY x.cost DESC`,
    params,
  ).map(({ task_id: _, ...r }: any) => sums(r))
  return {
    currency: config.llmCurrency,
    prices: { ...config.llmPrice, offpeak_factor: config.llmOffpeakFactor },
    total: { ...total, peak_cost: round(total.peak_cost) },
    own_key: { calls: own.calls, cost: own.cost },
    by_day: byDay,
    by_purpose: byPurpose,
    by_class: byClass,
    by_user: byUser,
    by_task: byTask,
  }
}

// 学校 key 的余额；一分钟内重复打开页面不再去查
let balanceCache: { at: number; value: unknown } | null = null
export async function accountBalance() {
  if (!config.llmApiKey) return { configured: false }
  if (balanceCache && Date.now() - balanceCache.at < 60_000) return balanceCache.value
  const balance = await fetchBalance(config.llmApiKey)
  if (!balance) throw new Error("学校的 key 不对，查不到余额")
  const value = { configured: true, ...balance }
  balanceCache = { at: Date.now(), value }
  return value
}
