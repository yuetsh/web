import { Hono } from "hono"
import { randomInt } from "node:crypto"
import { z } from "zod"
import { all, get, run, tx, now, likeEscape } from "../db"
import {
  Role,
  authenticate,
  issueTokens,
  makePassword,
  refreshAccessToken,
  revokeRefreshToken,
  requireSuper,
  requireUser,
  setPassword,
} from "../auth"
import {
  deleteUserKey,
  fetchBalance,
  saveUserKey,
  userKeyInfo,
  userKeyOf,
  userKeysEnabled,
} from "../services/userKeys"
import { HttpError, body, bool, intParam, orNotFound, pageQuery, pageWindow, query, type Ctx, type Env } from "../http"

const router = new Hono<Env>()

const roleEnum = z.enum([Role.SUPER, Role.ADMIN, Role.NORMAL])

// 只用 2-9 的数字，避免和字母 O/l 混淆
function generatePassword(length = 6) {
  return Array.from({ length }, () => String(randomInt(2, 10))).join("")
}

async function insertUser(u: {
  username: string
  password: string
  role?: string
  classname?: string
}) {
  // 先算哈希（异步），再同步地查重 + 插入：中间没有 await，并发注册同名不会撞唯一约束变成 500
  const password = await makePassword(u.password)
  if (userExists(u.username)) throw new HttpError(400, "用户已存在")
  const res = run(
    `INSERT INTO users (username, password, raw_password, role, classname, created)
     VALUES ($username, $password, $raw, $role, $classname, $now)`,
    {
      password,
      username: u.username,
      now: now(),
      role: u.role ?? Role.NORMAL,
      raw: u.password.slice(0, 20),
      classname: u.classname ?? "",
    },
  )
  return Number(res.lastInsertRowid)
}

const userExists = (username: string) =>
  !!get(`SELECT 1 FROM users WHERE username = $username`, { username })

// 登录失败次数限制（进程内存里计数）：同一用户名 10 分钟内失败 10 次、同一 IP 失败 100 次后暂停登录。
// 机房的电脑共用一个出口 IP，IP 的阈值要放宽，主要防的是对单个账号猜密码
const LOGIN_WINDOW_MS = 10 * 60_000
const MAX_FAILS_PER_USER = 10
const MAX_FAILS_PER_IP = 100
const loginFailures = new Map<string, { n: number; reset: number }>()

const failCount = (key: string) => {
  const f = loginFailures.get(key)
  return f && f.reset > Date.now() ? f.n : 0
}
function recordFailure(key: string) {
  const now = Date.now()
  const f = loginFailures.get(key)
  if (f && f.reset > now) f.n++
  else loginFailures.set(key, { n: 1, reset: now + LOGIN_WINDOW_MS })
}
setInterval(() => {
  const now = Date.now()
  for (const [k, f] of loginFailures) if (f.reset <= now) loginFailures.delete(k)
}, LOGIN_WINDOW_MS).unref()

// 生产环境经过 Caddy，它会把 X-Forwarded-For 设成真实的客户端地址
const clientIp = (c: Ctx) => c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || "local"

router.post("/login", async (c) => {
  const payload = await body(c, z.object({ username: z.string(), password: z.string() }))
  const userKey = `user:${payload.username}`
  const ipKey = `ip:${clientIp(c)}`
  if (failCount(userKey) >= MAX_FAILS_PER_USER || failCount(ipKey) >= MAX_FAILS_PER_IP) {
    throw new HttpError(429, "登录失败次数太多，请 10 分钟后再试")
  }
  const user = await authenticate(payload.username, payload.password)
  if (!user) {
    recordFailure(userKey)
    recordFailure(ipKey)
    throw new HttpError(401, "账号密码错误")
  }
  loginFailures.delete(userKey)
  return c.json({ username: user.username, role: user.role, ...(await issueTokens(user)) })
})

router.post("/refresh", async (c) => {
  const payload = await body(c, z.object({ refresh_token: z.string() }))
  return c.json({ access_token: await refreshAccessToken(payload.refresh_token) })
})

// access token 是无状态的，退出只需作废 refresh token；不要求登录，过期了也能退出
router.post("/logout", async (c) => {
  const payload = await body(c, z.object({ refresh_token: z.string().optional() }))
  if (payload.refresh_token) revokeRefreshToken(payload.refresh_token)
  return c.json({ message: "退出成功" })
})

router.get("/profile", (c) => {
  const user = c.get("user")
  if (user) return c.json({ username: user.username, role: user.role })
  return c.json({ username: "", role: Role.NORMAL })
})

// ── 自己的 DeepSeek key（services/userKeys.ts）：填了以后自己的 AI 调用都用它 ──

async function balanceOrNull(key: string) {
  try {
    return await fetchBalance(key)
  } catch (e) {
    console.error("fetch balance failed:", e)
    return null
  }
}

router.get("/llm-key", async (c) => {
  const user = requireUser(c)
  const info = userKeyInfo(user.id)
  const key = info ? userKeyOf(user.id) : null
  return c.json({
    enabled: userKeysEnabled(),
    key: info ? { tail: info.key_tail, created: info.created } : null,
    balance: key ? await balanceOrNull(key) : null,
  })
})

router.put("/llm-key", async (c) => {
  const user = requireUser(c)
  if (!userKeysEnabled()) throw new HttpError(400, "服务器还没开放填自己的 key")
  const { key } = await body(c, z.object({ key: z.string().trim().min(1).max(200) }))
  if (/\s/.test(key) || key.length < 20) throw new HttpError(400, "key 的格式不对，应该是 sk- 开头的一长串")
  let balance
  try {
    balance = await fetchBalance(key)
  } catch {
    throw new HttpError(502, "连不上 DeepSeek，过一会儿再试")
  }
  if (!balance) throw new HttpError(400, "这个 key 用不了，检查一下有没有复制全")
  saveUserKey(user.id, key)
  const info = userKeyInfo(user.id)!
  return c.json({ enabled: true, key: { tail: info.key_tail, created: info.created }, balance })
})

router.delete("/llm-key", (c) => {
  const user = requireUser(c)
  deleteUserKey(user.id)
  return c.json({ message: "已删除，之后用学校的 key" })
})

router.get("/list", (c) => {
  requireSuper(c)
  const q = query(
    c,
    pageQuery.extend({
      username: z.string().default(""),
      role: z.string().optional(),
    }),
  )
  const where = [`username LIKE $username ESCAPE '\\'`]
  const params: Record<string, unknown> = { username: likeEscape(q.username) }
  if (q.role) {
    where.push(`role = $role`)
    params.role = q.role
  }
  const whereSql = where.join(" AND ")
  const { limit, offset } = pageWindow(q)
  const rows = all(
    `SELECT id, username, raw_password, role, classname, created, last_login, is_active
     FROM users WHERE ${whereSql} ORDER BY id DESC LIMIT $limit OFFSET $offset`,
    { ...params, limit, offset },
  )
  const count = get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM users WHERE ${whereSql}`,
    params,
  )!.n
  return c.json({
    items: rows.map((u) => ({
      id: u.id,
      username: u.username,
      raw_password: u.role !== Role.SUPER ? u.raw_password : "",
      role: u.role,
      classname: u.classname,
      date_joined: u.created,
      last_login: u.last_login,
      is_active: bool(u.is_active),
    })),
    count,
  })
})

router.post("/batch", async (c) => {
  requireSuper(c)
  const payload = await body(
    c,
    z.object({ names: z.array(z.string()), classname: z.string() }),
  )
  const names = payload.names.map((n) => n.trim()).filter(Boolean)
  const usernames = names.map((n) => "web" + payload.classname + n)
  if (new Set(usernames).size !== usernames.length) {
    throw new HttpError(400, "名单中有重复的名字，创建失败")
  }
  if (usernames.some(userExists)) {
    throw new HttpError(400, "有些用户已经存在，创建失败")
  }

  const users = await Promise.all(
    usernames.map(async (username) => {
      const raw = generatePassword()
      return { username, raw, password: await makePassword(raw) }
    }),
  )
  const ts = now()
  tx(() => {
    // 算哈希期间可能有人建了同名用户，插入前在同一个同步事务里再查一次
    if (usernames.some(userExists)) throw new HttpError(400, "有些用户已经存在，创建失败")
    for (const u of users) {
      run(
        `INSERT INTO users (username, password, raw_password, role, classname, created)
         VALUES ($username, $password, $raw, 'normal', $classname, $now)`,
        { password: u.password, username: u.username, now: ts, raw: u.raw, classname: payload.classname },
      )
    }
  })
  return c.json({ message: "批量创建成功" })
})

// 新建单个用户
router.post("/create", async (c) => {
  requireSuper(c)
  const payload = await body(
    c,
    z.object({
      username: z.string().trim().min(1, "用户名不能为空").max(150),
      password: z.string().min(6, "密码至少 6 位").max(20, "密码最多 20 位"),
      role: roleEnum.default(Role.NORMAL),
      classname: z.string().trim().max(50).default(""),
    }),
  )
  const id = await insertUser(payload)
  return c.json({ id, message: "创建成功" })
})

// 修改用户
router.put("/:id{[0-9]+}", async (c) => {
  requireSuper(c)
  const id = intParam(c, "id")
  const payload = await body(
    c,
    z.object({
      username: z.string().trim().min(1, "用户名不能为空").max(150).optional(),
      password: z.string().max(20, "密码最多 20 位").optional(),
      role: roleEnum.optional(),
      classname: z.string().trim().max(50).optional(),
    }),
  )
  const user = orNotFound(
    get<{ id: number; username: string; role: string }>(
      `SELECT id, username, role FROM users WHERE id = $id`,
      { id },
    ),
    "查无此人",
  )
  if (user.role === Role.SUPER) throw new HttpError(400, "不能在这里修改超级管理员")
  if (payload.password && payload.password.length < 6) {
    throw new HttpError(400, "密码至少 6 位")
  }
  if (payload.username && payload.username !== user.username && userExists(payload.username)) {
    throw new HttpError(400, "用户名已存在")
  }
  run(
    `UPDATE users SET
       username = COALESCE($username, username),
       role = COALESCE($role, role),
       classname = COALESCE($classname, classname)
     WHERE id = $id`,
    {
      id,
      username: payload.username ?? null,
      role: payload.role ?? null,
      classname: payload.classname ?? null,
    },
  )
  if (payload.password) await setPassword(id, payload.password)
  return c.json({ message: "修改成功" })
})

router.get("/:id{[0-9]+}", (c) => {
  requireSuper(c)
  const u = orNotFound(
    get<{ is_active: number }>(
      `SELECT id, username, role, classname, is_active FROM users WHERE id = $id`,
      { id: intParam(c, "id") },
    ),
    "查无此人",
  )
  return c.json({ ...u, is_active: bool(u.is_active) })
})

router.put("/active/:id", (c) => {
  requireSuper(c)
  const id = intParam(c, "id")
  const user = orNotFound(
    get<{ username: string; is_active: number }>(
      `SELECT username, is_active FROM users WHERE id = $id`,
      { id },
    ),
    "查无此人",
  )
  const active = !user.is_active
  run(`UPDATE users SET is_active = $active WHERE id = $id`, { active, id })
  if (!active) run(`DELETE FROM refresh_tokens WHERE user_id = $id`, { id })
  return c.json({ message: `${user.username} ${active ? "解封" : "封号"}成功` })
})

router.get("/classes", (c) => {
  const rows = all<{ classname: string }>(
    `SELECT DISTINCT classname FROM users WHERE classname > '' ORDER BY classname`,
  )
  return c.json(rows.map((r) => r.classname))
})

router.get("/names", (c) => {
  const { classname } = query(c, z.object({ classname: z.string() }))
  const prefix = "web" + classname
  const rows = all<{ username: string }>(
    `SELECT username FROM users
     WHERE classname = $classname AND substr(username, 1, $len) = $prefix
     ORDER BY username`,
    { classname, prefix, len: prefix.length },
  )
  return c.json(rows.map((u) => ({ name: u.username.slice(prefix.length), username: u.username })))
})

export default router
