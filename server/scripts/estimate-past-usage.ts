/**
 * 补上开始记账以前的 AI 花费：照着聊天记录估每次调用用了多少 token，写进 llm_usage（estimated = 1），
 * 后台“AI 花费”页和对话里就能看到（标着“估算”）。怎么估、哪里估不准见 src/services/usageEstimate.ts。
 * 会先删掉以前估的再重写，可以反复跑（比如换了思考倍数）。真实记录不动。
 *
 *   bun scripts/estimate-past-usage.ts [--reasoning-ratio 2] [--before 2026-12-16T00:00:00Z] [--dry-run]
 *
 * --reasoning-ratio：思考用的 token 是看得见的输出的几倍（没存下来，只能估），默认 2。
 *   开始记账以后，“AI 花费”页的“输出 / 其中思考”能算出真实的倍数，拿它重跑一次更准
 * --before：只估这个时间以前的消息，默认是第一条真实记录的时间
 */
import { estimatePastUsage } from "../src/services/usageEstimate"

const args = process.argv.slice(2)
const opt = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const reasoningRatio = Number(opt("--reasoning-ratio") ?? 2)
if (!Number.isFinite(reasoningRatio) || reasoningRatio < 0) {
  console.log("--reasoning-ratio 要是一个不小于 0 的数")
  process.exit(1)
}
const before = opt("--before")
if (before && Number.isNaN(Date.parse(before))) {
  console.log("--before 要是一个时间，比如 2026-12-16T00:00:00Z")
  process.exit(1)
}
const dryRun = args.includes("--dry-run")

const started = Date.now()
const r = estimatePastUsage({ reasoningRatio, before: before && new Date(before).toISOString(), dryRun })
console.log(`估算 ${r.before} 以前的调用（思考按输出的 ${reasoningRatio} 倍）`)
console.log(`对话 ${r.conversations} 个，估出 ${r.rows} 次调用：`, r.byPurpose)
console.log(dryRun ? "（--dry-run，没写进数据库）" : "已写进数据库，打开“AI 花费”看", `${Date.now() - started} ms`)
