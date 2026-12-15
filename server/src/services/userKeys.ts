import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto"
import { config } from "../config"
import { get, now, run } from "../db"

// 学生自己的 DeepSeek key：填了以后这个人的所有 AI 调用都用它（services/llm.ts），花费记成 own_key。
// 库里存 AES-256-GCM 加密后的 key，密钥是 USER_KEY_SECRET；没配置就不开放这个功能。
// 完整的 key 从不返回给前端，只给尾号

export const userKeysEnabled = () => !!config.userKeySecret

const secret = () => createHash("sha256").update(config.userKeySecret).digest()

function encrypt(text: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", secret(), iv)
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()])
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64")).join(".")
}

function decrypt(text: string) {
  const [iv, tag, data] = text.split(".").map((s) => Buffer.from(s, "base64"))
  const decipher = createDecipheriv("aes-256-gcm", secret(), iv!)
  decipher.setAuthTag(tag!)
  return Buffer.concat([decipher.update(data!), decipher.final()]).toString("utf8")
}

export const keyTail = (key: string) => `${key.slice(0, 3)}…${key.slice(-4)}`

// 这个人自己的 key；没填、功能没开、或者解不开（换了 USER_KEY_SECRET）都当没填
export function userKeyOf(userId: number): string | null {
  if (!userKeysEnabled()) return null
  const row = get<{ key_enc: string }>(`SELECT key_enc FROM user_llm_keys WHERE user_id = $id`, { id: userId })
  if (!row) return null
  try {
    return decrypt(row.key_enc)
  } catch {
    console.error(`user ${userId}: cannot decrypt LLM key (USER_KEY_SECRET changed?)`)
    return null
  }
}

export function userKeyInfo(userId: number) {
  return get<{ key_tail: string; created: string }>(
    `SELECT key_tail, created FROM user_llm_keys WHERE user_id = $id`,
    { id: userId },
  )
}

export function saveUserKey(userId: number, key: string) {
  run(
    `INSERT INTO user_llm_keys (user_id, key_enc, key_tail, created) VALUES ($id, $enc, $tail, $ts)
     ON CONFLICT (user_id) DO UPDATE SET key_enc = excluded.key_enc, key_tail = excluded.key_tail, created = excluded.created`,
    { id: userId, enc: encrypt(key), tail: keyTail(key), ts: now() },
  )
}

export function deleteUserKey(userId: number) {
  run(`DELETE FROM user_llm_keys WHERE user_id = $id`, { id: userId })
}

// DeepSeek 的余额接口（GET /user/balance）；key 不对返回 null
export async function fetchBalance(apiKey: string) {
  const res = await fetch(`${config.llmBaseUrl.replace(/\/$/, "")}/user/balance`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(10_000),
  })
  if (res.status === 401 || res.status === 403) return null
  if (!res.ok) throw new Error(`查余额失败：${res.status}`)
  const json: any = await res.json()
  return {
    available: !!json.is_available,
    balances: ((json.balance_infos ?? []) as any[]).map((b) => ({
      currency: String(b.currency),
      total: String(b.total_balance),
    })),
  }
}
