import { all, get, run, now } from "../db"
import { earn } from "./coins"

// 游戏徽章。key 存在 game_badges 里，只能加不能改；要改叫法只改中文。
// 自动徽章在玩满 30 秒、打分、点“有用”时顺手检查，拿到就不收回（分数后来掉了、留言被删了也一样）
export const TEACHER_BADGES = { creative: "最有创意", "best-update": "最佳更新" } as const
export const AUTO_GAME_BADGES = {
  "hundred-players": "百人玩过",
  acclaimed: "好评如潮",
  "rising-star": "进步之星",
} as const
// 玩家徽章，发给人不发给游戏（task_id 为 NULL）
export const PLAYER_BADGES = { "top-reviewer": "金牌评测员" } as const
export const BADGES: Record<string, string> = { ...TEACHER_BADGES, ...AUTO_GAME_BADGES, ...PLAYER_BADGES }

export type TeacherBadge = keyof typeof TEACHER_BADGES
type AutoGameBadge = keyof typeof AUTO_GAME_BADGES

// 门槛（2026-12-08 定）
export const HUNDRED_PLAYERS = 100 // 不同的同学玩满 30 秒，作者不算
export const ACCLAIMED_RATINGS = 10 // 最新版至少这么多人打分……
export const ACCLAIMED_AVG = 4.5 // ……平均分到这么多
export const RISING_RATINGS = 3 // 进步之星：新旧两版都要这么多人打分（和大厅显示分数一样）
export const RISING_DELTA = 1 // 新版平均分比上一个发布版高这么多
export const TOP_REVIEWER_HELPFUL = 10 // 自己的留言累计被点“有用”的次数

// 拿到徽章的人同时得金币（services/coins.ts）
export function badgeCoins(badgeId: number) {
  const b = get<{ user_id: number; badge: string; title: string | null }>(
    `SELECT b.user_id, b.badge, t.title FROM game_badges b LEFT JOIN tasks t ON t.id = b.task_id WHERE b.id = $id`,
    { id: badgeId },
  )
  if (!b) return
  const label = BADGES[b.badge] ?? b.badge
  earn(b.user_id, "badge", `badge:${badgeId}`, b.title ? `《${b.title}》拿到徽章「${label}」` : `拿到徽章「${label}」`)
}

function awardGame(taskId: number, badge: AutoGameBadge) {
  if (get(`SELECT 1 FROM game_badges WHERE task_id = $id AND badge = $badge`, { id: taskId, badge })) return false
  const res = run(
    `INSERT INTO game_badges (user_id, task_id, badge, created)
     SELECT owner_id, id, $badge, $ts FROM tasks WHERE id = $id`,
    { id: taskId, badge, ts: now() },
  )
  badgeCoins(Number(res.lastInsertRowid))
  return true
}

export function checkPlayBadges(taskId: number) {
  const g = get<{ play_count: number }>(`SELECT play_count FROM games WHERE task_id = $id`, { id: taskId })
  if (g && g.play_count >= HUNDRED_PLAYERS) awardGame(taskId, "hundred-players")
}

// 打分后检查：好评如潮看最新版，进步之星比最新版和上一个发布版
export function checkRatingBadges(taskId: number) {
  const [latest, previous] = all<{ rating_sum: number; rating_count: number }>(
    `SELECT rating_sum, rating_count FROM game_releases WHERE task_id = $id ORDER BY version DESC LIMIT 2`,
    { id: taskId },
  )
  if (!latest) return
  // 不做除法，免得浮点误差：sum / count >= 4.5 ⇔ sum >= count * 4.5（count * 4.5 是精确的）
  if (latest.rating_count >= ACCLAIMED_RATINGS && latest.rating_sum >= latest.rating_count * ACCLAIMED_AVG) {
    awardGame(taskId, "acclaimed")
  }
  if (
    previous &&
    latest.rating_count >= RISING_RATINGS &&
    previous.rating_count >= RISING_RATINGS &&
    // latest.sum / latest.count - previous.sum / previous.count >= 1，两边乘上两个人数
    latest.rating_sum * previous.rating_count - previous.rating_sum * latest.rating_count >=
      RISING_DELTA * latest.rating_count * previous.rating_count
  ) {
    awardGame(taskId, "rising-star")
  }
}

export function checkReviewerBadge(userId: number) {
  const has = get(
    `SELECT 1 FROM game_badges WHERE user_id = $uid AND badge = 'top-reviewer' AND task_id IS NULL`,
    { uid: userId },
  )
  if (has) return
  const total = get<{ n: number | null }>(`SELECT SUM(helpful_count) AS n FROM game_ratings WHERE user_id = $uid`, {
    uid: userId,
  })!.n
  if ((total ?? 0) < TOP_REVIEWER_HELPFUL) return
  const res = run(`INSERT INTO game_badges (user_id, badge, created) VALUES ($uid, 'top-reviewer', $ts)`, {
    uid: userId,
    ts: now(),
  })
  badgeCoins(Number(res.lastInsertRowid))
}

// 补发：门槛定下之前已经达标的游戏和人（scripts/award-game-badges.ts 用）
export function checkAllBadges() {
  for (const { task_id } of all<{ task_id: number }>(`SELECT task_id FROM games WHERE latest_version > 0`)) {
    checkPlayBadges(task_id)
    checkRatingBadges(task_id)
  }
  for (const { user_id } of all<{ user_id: number }>(
    `SELECT user_id FROM game_ratings GROUP BY user_id HAVING SUM(helpful_count) >= $n`,
    { n: TOP_REVIEWER_HELPFUL },
  )) {
    checkReviewerBadge(user_id)
  }
}
