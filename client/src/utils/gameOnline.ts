// 联机游戏：代码里用了预览注入的 online 对象（public/game/runtime.js）。
// 和后端 routes/game.ts 的 usesOnline 一样
const ONLINE_RE = /\bonline\s*\.\s*(?:send|onMessage|onLeave|me|players)\b/

export function usesOnline(code: { html?: string | null; js?: string | null } | null | undefined) {
  if (!code) return false
  return ONLINE_RE.test(code.js ?? "") || ONLINE_RE.test(code.html ?? "")
}

// 一个人试玩两边时两个预览的名字
export const PAIR_NAMES = ["玩家 1", "玩家 2"]
