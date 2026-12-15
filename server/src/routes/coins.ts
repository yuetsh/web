import { Hono } from "hono"
import { z } from "zod"
import { all, get, run, tx, now } from "../db"
import { Role, requireAdmin, requireUser } from "../auth"
import { HttpError, body, intParam, orNotFound, pageQuery, pageWindow, qs, query, type Env } from "../http"
import {
  COIN_RULES,
  DAILY_CAP,
  SHOP,
  SHOP_BY_ID,
  SLOTS,
  balanceOf,
  earnedToday,
  styleOf,
  type Slot,
} from "../services/coins"

// 金币：/api/coins。规则和商店在 services/coins.ts
export const coins = new Hono<Env>()

const ADJUST_MAX = 1000
const REASON_MAX = 100

interface LedgerRow {
  id: number
  amount: number
  kind: string
  reason: string
  created: string
  actor: string | null
}

function ledgerPage(userId: number, page: { page: number; page_size?: number }) {
  const { limit, offset } = pageWindow(page)
  const count = get<{ n: number }>(`SELECT COUNT(*) AS n FROM coin_ledger WHERE user_id = $uid`, { uid: userId })!.n
  const items = all<LedgerRow>(
    `SELECT l.id, l.amount, l.kind, l.reason, l.created, a.username AS actor
     FROM coin_ledger l LEFT JOIN users a ON a.id = l.actor_id
     WHERE l.user_id = $uid ORDER BY l.created DESC, l.id DESC LIMIT $limit OFFSET $offset`,
    { uid: userId, limit, offset },
  )
  return { items, count }
}

function wearing(userId: number) {
  return (
    get<Record<Slot, string | null>>(`SELECT color, icon, title, frame FROM user_style WHERE user_id = $uid`, {
      uid: userId,
    }) ?? { color: null, icon: null, title: null, frame: null }
  )
}

// 自己的金币：余额、今天赚了多少、规则、商店（买过没有）、正在用的
coins.get("/me", (c) => {
  const user = requireUser(c)
  const owned = new Set(
    all<{ item: string }>(`SELECT item FROM user_items WHERE user_id = $uid`, { uid: user.id }).map((r) => r.item),
  )
  return c.json({
    balance: balanceOf(user.id),
    today: earnedToday(user.id),
    daily_cap: DAILY_CAP,
    rules: COIN_RULES,
    shop: SHOP.map((i) => ({ ...i, owned: owned.has(i.id) })),
    wearing: wearing(user.id),
    style: styleOf(user.id),
  })
})

coins.get("/me/ledger", (c) => {
  const user = requireUser(c)
  return c.json(ledgerPage(user.id, query(c, pageQuery)))
})

// 买：扣钱、记下买过，并且直接戴上
coins.post("/buy", async (c) => {
  const user = requireUser(c)
  const p = await body(c, z.object({ item: z.string() }))
  const item = SHOP_BY_ID.get(p.item)
  if (!item) throw new HttpError(400, "没有这件东西")
  tx(() => {
    if (get(`SELECT 1 FROM user_items WHERE user_id = $uid AND item = $item`, { uid: user.id, item: item.id })) {
      throw new HttpError(400, "已经买过了")
    }
    if (balanceOf(user.id) < item.price) throw new HttpError(400, "金币不够")
    const ts = now()
    run(
      `INSERT INTO coin_ledger (user_id, amount, kind, ref, created, reason)
       VALUES ($uid, $amount, 'buy', $ref, $ts, $reason)`,
      { uid: user.id, amount: -item.price, ref: `buy:${item.id}`, ts, reason: `买了「${item.label}」` },
    )
    run(`INSERT INTO user_items (user_id, item, created) VALUES ($uid, $item, $ts)`, { uid: user.id, item: item.id, ts })
    wear(user.id, item.slot, item.id)
  })
  return c.json({ balance: balanceOf(user.id), wearing: wearing(user.id), style: styleOf(user.id) })
})

function wear(userId: number, slot: Slot, item: string | null) {
  // 列名来自 SLOTS，不是用户输入
  run(
    `INSERT INTO user_style (user_id, ${slot}) VALUES ($uid, $item)
     ON CONFLICT (user_id) DO UPDATE SET ${slot} = excluded.${slot}`,
    { uid: userId, item },
  )
}

// 换着戴：item 为 null 是摘下
coins.put("/wear", async (c) => {
  const user = requireUser(c)
  const p = await body(c, z.object({ slot: z.enum(SLOTS as [Slot, ...Slot[]]), item: z.string().nullable() }))
  if (p.item !== null) {
    const item = SHOP_BY_ID.get(p.item)
    if (!item || item.slot !== p.slot) throw new HttpError(400, "这件东西不能戴在这里")
    if (!get(`SELECT 1 FROM user_items WHERE user_id = $uid AND item = $item`, { uid: user.id, item: item.id })) {
      throw new HttpError(400, "还没买")
    }
  }
  wear(user.id, p.slot, p.item)
  return c.json({ wearing: wearing(user.id), style: styleOf(user.id) })
})

// ── 老师 ──────────────────────────────────────────────────────────────────────

// 学生的金币：按余额从多到少，可以按班级、名字筛
coins.get("/users", (c) => {
  requireAdmin(c)
  const q = query(c, pageQuery.extend({ classname: qs.opt(z.string()), search: qs.opt(z.string().trim()) }))
  const { limit, offset } = pageWindow(q)
  const where = ["u.role = $role", "u.is_active = 1"]
  const params: Record<string, string | number> = { role: Role.NORMAL }
  if (q.classname) {
    where.push("u.classname = $classname")
    params.classname = q.classname
  }
  if (q.search) {
    where.push("instr(u.username, $search) > 0")
    params.search = q.search
  }
  const whereSql = where.join(" AND ")
  const count = get<{ n: number }>(`SELECT COUNT(*) AS n FROM users u WHERE ${whereSql}`, params)!.n
  // 只算筛出来的这些人（按班级看时只读这个班的流水），每人一段 coin_ledger_user_amount 索引，不回表
  const items = all<{ id: number; username: string; classname: string; balance: number; earned: number }>(
    `SELECT u.id, u.username, u.classname,
       (SELECT COALESCE(SUM(l.amount), 0) FROM coin_ledger l WHERE l.user_id = u.id) AS balance,
       (SELECT COALESCE(SUM(l.amount), 0) FROM coin_ledger l WHERE l.user_id = u.id AND l.kind != 'buy') AS earned
     FROM users u
     WHERE ${whereSql}
     ORDER BY balance DESC, u.username LIMIT $limit OFFSET $offset`,
    { ...params, limit, offset },
  )
  return c.json({ items, count })
})

coins.get("/users/:id/ledger", (c) => {
  requireAdmin(c)
  const id = intParam(c, "id")
  const u = orNotFound(get<{ username: string }>(`SELECT username FROM users WHERE id = $id`, { id }), "用户不存在")
  return c.json({ username: u.username, balance: balanceOf(id), ...ledgerPage(id, query(c, pageQuery)) })
})

// 老师加减金币（课堂奖励、罚互刷），要写原因；可以减成负数
coins.post("/users/:id/adjust", async (c) => {
  const actor = requireAdmin(c)
  const id = intParam(c, "id")
  orNotFound(get(`SELECT 1 FROM users WHERE id = $id`, { id }), "用户不存在")
  const p = await body(
    c,
    z.object({
      amount: z
        .number()
        .int()
        .min(-ADJUST_MAX)
        .max(ADJUST_MAX)
        .refine((n) => n !== 0, "不能是 0"),
      reason: z.string().trim().min(1).max(REASON_MAX),
    }),
  )
  run(
    `INSERT INTO coin_ledger (user_id, amount, kind, actor_id, created, reason)
     VALUES ($uid, $amount, 'grant', $actor, $ts, $reason)`,
    { uid: id, amount: p.amount, actor: actor.id, ts: now(), reason: p.reason },
  )
  return c.json({ balance: balanceOf(id) })
})
