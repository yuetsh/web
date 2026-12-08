import { all, get, run, now } from "../db"

// 游戏板块的金币：做游戏、给反馈赚，换名字装饰、称号、封面边框。只在游戏板块里用，不进成绩。
// 每一笔都记在 coin_ledger 里，余额是总和；老师能看每个人的流水，也能加减（要写原因）

// 每次给多少（2026-12-08 定）
export const COIN_RULES = {
  play: 1, // 自己的游戏有新玩家（玩满 30 秒，每人每个游戏一次）
  rating: 2, // 同学第一次给自己的游戏打分（每人每个游戏一次，不分星级：星级对作者匿名）
  helpful: 1, // 自己的留言被点“有用”（每人每条一次，取消再点不再给）
  badge: 20, // 拿到徽章（自动的和老师颁发的）
  featured: 20, // 游戏被老师推荐到首页（每个游戏一次）
} as const
type EarnKind = keyof typeof COIN_RULES
// play / rating / helpful 每天（北京时间）合计最多这么多；徽章和推荐是一次性的，不算在里面
export const DAILY_CAP = 30
const CAPPED: EarnKind[] = ["play", "rating", "helpful"]

// 商店。id 存在 user_items / user_style 里，只能加不能改；槽位是 id 的前缀
export type Slot = "color" | "icon" | "title" | "frame"
interface ShopItem {
  id: string
  slot: Slot
  label: string
  price: number
}
const PRICES: Record<Slot, number> = { color: 30, icon: 40, title: 60, frame: 100 }
const ITEMS: [Slot, string, string][] = [
  ["color", "red", "红色名字"],
  ["color", "orange", "橙色名字"],
  ["color", "gold", "金色名字"],
  ["color", "green", "绿色名字"],
  ["color", "blue", "蓝色名字"],
  ["color", "purple", "紫色名字"],
  ["color", "pink", "粉色名字"],
  // 名字旁边的像素小图标，用的是游戏内置素材（client/public/game/assets.json）
  ["icon", "coin", "金币"],
  ["icon", "gem", "宝石"],
  ["icon", "heart", "爱心"],
  ["icon", "key", "钥匙"],
  ["icon", "mushroom", "蘑菇"],
  ["icon", "sword", "宝剑"],
  ["icon", "potion-red", "药水"],
  ["icon", "chest", "宝箱"],
  ["icon", "donut", "甜甜圈"],
  ["icon", "ice-cream", "冰淇淋"],
  ["icon", "knight", "骑士"],
  ["icon", "wizard", "法师"],
  ["icon", "monster-ghost", "幽灵"],
  ["icon", "enemy-slime", "史莱姆"],
  ["icon", "ship-blue", "战机"],
  ["icon", "snowman", "雪人"],
  ["title", "level-master", "关卡大师"],
  ["title", "pixel-artist", "像素画家"],
  ["title", "sound-maker", "音效达人"],
  ["title", "adventurer", "冒险家"],
  ["title", "reviewer", "评测达人"],
  ["title", "speedrunner", "速通高手"],
  ["title", "designer", "游戏策划"],
  ["title", "bug-hunter", "捉虫能手"],
  ["frame", "gold", "金边框"],
  ["frame", "silver", "银边框"],
  ["frame", "rainbow", "彩虹边框"],
  ["frame", "brick", "砖块边框"],
]
export const SHOP: ShopItem[] = ITEMS.map(([slot, key, label]) => ({
  id: `${slot}:${key}`,
  slot,
  label,
  price: PRICES[slot],
}))
export const SHOP_BY_ID = new Map(SHOP.map((i) => [i.id, i]))
export const SLOTS: Slot[] = ["color", "icon", "title", "frame"]

// 北京时间今天 0 点（UTC 的 ISO 字符串）
const BEIJING_MS = 8 * 3600_000
export function todayStart(ms = Date.now()) {
  const d = new Date(ms + BEIJING_MS)
  d.setUTCHours(0, 0, 0, 0)
  return new Date(d.getTime() - BEIJING_MS).toISOString()
}

export function balanceOf(userId: number) {
  return get<{ n: number | null }>(`SELECT SUM(amount) AS n FROM coin_ledger WHERE user_id = $uid`, { uid: userId })!.n ?? 0
}

// 今天已经自动赚了多少（受上限的那几种）
export function earnedToday(userId: number) {
  return (
    get<{ n: number | null }>(
      `SELECT SUM(amount) AS n FROM coin_ledger
       WHERE user_id = $uid AND created >= $since AND kind IN ('play', 'rating', 'helpful')`,
      { uid: userId, since: todayStart() },
    )!.n ?? 0
  )
}

// 自动给金币。ref 记过的不再给；到了每天上限也记一行 0（流水里能看到“今天满了”），这件事以后也不再给。
// 要在调用方的事务里调用；返回实际给了多少
export function earn(userId: number, kind: EarnKind, ref: string, reason: string) {
  if (get(`SELECT 1 FROM coin_ledger WHERE user_id = $uid AND ref = $ref`, { uid: userId, ref })) return 0
  let amount: number = COIN_RULES[kind]
  if (CAPPED.includes(kind)) {
    amount = Math.max(0, Math.min(amount, DAILY_CAP - earnedToday(userId)))
    if (!amount) reason += `（今天已经赚满 ${DAILY_CAP} 枚）`
  }
  run(
    `INSERT INTO coin_ledger (user_id, amount, kind, ref, created, reason)
     VALUES ($uid, $amount, $kind, $ref, $ts, $reason)`,
    { uid: userId, amount, kind, ref, ts: now(), reason },
  )
  return amount
}

// 名字装饰：颜色、图标、称号（中文）、封面边框；什么都没戴是 null
export interface UserStyle {
  color: string | null
  icon: string | null
  title: string | null
  frame: string | null
}

const keyOf = (id: string | null) => (id ? id.slice(id.indexOf(":") + 1) : null)

export function stylesOf(userIds: number[]) {
  const map = new Map<number, UserStyle>()
  const ids = [...new Set(userIds)].filter((id) => Number.isInteger(id))
  if (!ids.length) return map
  // id 都是整数，可以直接拼进 SQL
  const rows = all<{ user_id: number; color: string | null; icon: string | null; title: string | null; frame: string | null }>(
    `SELECT user_id, color, icon, title, frame FROM user_style WHERE user_id IN (${ids.join(",")})`,
  )
  for (const r of rows) {
    if (!r.color && !r.icon && !r.title && !r.frame) continue
    map.set(r.user_id, {
      color: keyOf(r.color),
      icon: keyOf(r.icon),
      title: r.title ? (SHOP_BY_ID.get(r.title)?.label ?? null) : null,
      frame: keyOf(r.frame),
    })
  }
  return map
}

export const styleOf = (userId: number) => stylesOf([userId]).get(userId) ?? null
