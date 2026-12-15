import { randomBytes } from "node:crypto"
import { resolve } from "node:path"

const env = process.env

export const DEV = env.ENV !== "production"

function price(value: string | undefined, fallback: number) {
  const n = Number(value)
  return value && Number.isFinite(n) && n >= 0 ? n : fallback
}

export const config = {
  port: Number(env.PORT ?? 8000),
  dbPath: resolve(env.DB_PATH ?? "data/db.sqlite3"),
  mediaRoot: resolve(env.MEDIA_ROOT ?? "../media"),
  mediaUrl: "/media/",
  // 允许跨域访问 / 发起写请求 / 建立 WebSocket 的前端来源
  allowedOrigins: (
    env.ALLOWED_ORIGINS ??
    (DEV
      ? "http://localhost:3000"
      : "https://web.xuyue.cc,http://10.13.114.114:91")
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  // 未配置时每次启动随机生成：重启后 access token 全部失效，前端会用 refresh token 自动换新的
  jwtSecret: env.JWT_SECRET || randomBytes(32).toString("hex"),
  accessTokenSeconds: 15 * 60,
  refreshTokenSeconds: 60 * 60 * 24 * 14,

  // 测试时不调用真实的模型接口
  llmApiKey: env.NODE_ENV === "test" ? "" : (env.LLM_API_KEY ?? ""),
  llmBaseUrl: env.LLM_BASE_URL ?? "https://api.deepseek.com",
  llmModel: env.LLM_MODEL ?? "deepseek-flash",
  // 高峰时段每百万 token 的价格，单位元（默认是 deepseek-flash 的，见 DeepSeek 中文价格页）。
  // 空闲时段（工作日北京时间 9–12、14–18 点以外）乘 llmOffpeakFactor，DeepSeek 是半价
  llmPrice: {
    cacheHit: price(env.LLM_PRICE_CACHE_HIT, 0.04),
    cacheMiss: price(env.LLM_PRICE_CACHE_MISS, 2),
    output: price(env.LLM_PRICE_OUTPUT, 8),
  },
  llmOffpeakFactor: price(env.LLM_OFFPEAK_FACTOR, 0.5),
  llmCurrency: env.LLM_CURRENCY ?? "¥",
  // 加密学生自己的 DeepSeek key 用；不配置就不让学生填 key。配好后不要再改，改了已存的 key 全部失效
  userKeySecret: env.USER_KEY_SECRET ?? "",
}
