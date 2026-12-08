/**
 * 按现在的门槛补发游戏的自动徽章（百人玩过、好评如潮、进步之星、金牌评测员）。
 * 平时打分、游玩、点“有用”时会自动发；门槛定下或改低之后，跑一次给之前已经达标的补上。
 *
 *   bun scripts/award-game-badges.ts [--dry-run]
 */
import { all, tx } from "../src/db"
import { BADGES, checkAllBadges } from "../src/services/gameBadges"

const count = () =>
  all<{ badge: string; n: number }>(
    `SELECT badge, COUNT(*) AS n FROM game_badges WHERE awarded_by IS NULL GROUP BY badge ORDER BY badge`,
  )
const before = new Map(count().map((r) => [r.badge, r.n]))

const dryRun = process.argv.includes("--dry-run")
try {
  tx(() => {
    checkAllBadges()
    for (const r of count()) {
      const added = r.n - (before.get(r.badge) ?? 0)
      if (added) console.log(`${BADGES[r.badge] ?? r.badge}：补发 ${added} 个`)
    }
    if (dryRun) throw new Error("dry-run")
  })
} catch (e) {
  if (!dryRun || (e as Error).message !== "dry-run") throw e
  console.log("（--dry-run，没有写入）")
}
console.log("完成")
