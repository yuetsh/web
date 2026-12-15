import { config } from "../config"
import { all, get, run, tx } from "../db"
import { CLASSIFY_SYSTEM_PROMPT } from "./classifier"
import { BRIEF_RULES, GUIDANCE_SYSTEM_PROMPT, SYSTEM_PROMPT, gamePrompt, trimHistory, type ChatMessage } from "./llm"
import { briefOf, challengeBrief, codeAsMarkdown } from "./prompt"
import { isPeak, type Purpose } from "./usage"

// 补上开始记账（llm_usage）以前的花费：照着聊天记录把每次发给 AI 的内容拼出来，估 token 数，写成 estimated = 1 的记录。
// 估不准的地方：
// - token 数按 DeepSeek 文档的换算估：1 个中文字约 0.6 个 token，1 个英文字符约 0.3 个
// - 思考用的 token 没存下来，按看得见的输出乘 reasoningRatio 估
// - 缓存：系统提示词大家共用，算命中；同一个对话里和上一次请求开头相同的消息也算命中
// - 学生中途停掉的请求没有回复，估不到；游戏更新说明没存，也估不到
// - 题目要求用的是现在的，不是当时的；以前用豆包的回复也按 DeepSeek 的价格算（消息里没记模型）

const PER_MESSAGE = 4

export function estimateTokens(text: string) {
  let n = 0
  for (const ch of text) {
    const c = ch.codePointAt(0)!
    // 中日韩文字和全角标点
    n += (c >= 0x2e80 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef) ? 0.6 : 0.3
  }
  return Math.ceil(n)
}

interface Msg {
  id: number
  role: string
  source: string
  content: string
  code_html: string | null
  code_css: string | null
  code_js: string | null
  prompt_level: number | null
  created: string
}

interface Row {
  created: string
  user_id: number
  task_id: number
  message_id: number | null
  purpose: Purpose
  cache_hit: number
  cache_miss: number
  output: number
  reasoning: number
}

const clip = (text: string, n: number) => (text.length > n ? text.slice(0, n) + "……" : text)

// 和 services/prompt.ts 的 guidanceContext 一样，只是按当时（这条消息之前）的聊天记录拼
function guidanceContextAt(task: { title: string; content: string }, before: Msg[]) {
  const asked = before
    .filter((m) => m.role === "user" && (m.source === "conversation" || m.source === "manual"))
    .slice(-5)
  const reply = before.findLast((m) => m.role === "assistant" && m.source === "conversation")
  const replyText = reply?.content.replace(/```[\s\S]*?(```|$)/g, "").trim()
  return [
    `题目：${task.title}`,
    `题目要求：${briefOf(task.content) || "（无）"}`,
    `学生之前对 AI 说过的话：${
      asked.length ? asked.map((m, i) => `\n${i + 1}. ${clip(m.content.trim(), 300)}`).join("") : "（还没有，这是第一次描述作品）"
    }`,
    `AI 上一次的说明：${replyText ? clip(replyText, 600) : "（无）"}`,
  ].join("\n\n")
}

export interface EstimateResult {
  before: string
  conversations: number
  rows: number
  byPurpose: Record<string, number>
}

// before：只估这个时间以前的消息（默认是第一条真实记录的时间，没有就是现在）。
// 先删掉以前估的，可以反复跑；dryRun 只算不写
export function estimatePastUsage(opts: { reasoningRatio: number; before?: string; dryRun?: boolean }): EstimateResult {
  const firstReal = get<{ created: string | null }>(
    `SELECT MIN(created) AS created FROM llm_usage WHERE estimated = 0`,
  )?.created
  const before = opts.before ?? firstReal ?? new Date().toISOString()

  const tasks = new Map<number, { title: string; content: string; task_type: string; system: string }>()
  const taskOf = (id: number) => {
    let t = tasks.get(id)
    if (!t) {
      const row = get<{ title: string; content: string; task_type: string }>(
        `SELECT title, content, task_type FROM tasks WHERE id = $id`,
        { id },
      )!
      const brief = challengeBrief(id)
      const base = row.task_type === "game" ? gamePrompt() : SYSTEM_PROMPT
      t = { ...row, system: brief ? `${base}\n\n${BRIEF_RULES}\n\n${brief}` : base }
      tasks.set(id, t)
    }
    return t
  }
  const tokensOfSystem = new Map<string, number>()
  const systemTokens = (text: string) => {
    let n = tokensOfSystem.get(text)
    if (n === undefined) tokensOfSystem.set(text, (n = estimateTokens(text) + PER_MESSAGE))
    return n
  }
  const chatSystemTokens = estimateTokens(SYSTEM_PROMPT)
  const guidanceSystemTokens = estimateTokens(GUIDANCE_SYSTEM_PROMPT)
  const classifySystemTokens = estimateTokens(CLASSIFY_SYSTEM_PROMPT) + PER_MESSAGE

  const rows: Row[] = []
  const conversations = all<{ id: string; user_id: number; task_id: number }>(
    `SELECT id, user_id, task_id FROM conversations WHERE created < $before`,
    { before },
  )
  for (const conv of conversations) {
    const msgs = all<Msg>(
      `SELECT id, role, source, content, code_html, code_css, code_js, prompt_level, created FROM messages
       WHERE conversation_id = $id AND created < $before ORDER BY created, id`,
      { id: conv.id, before },
    )
    if (!msgs.length) continue
    const task = taskOf(conv.task_id)
    const tokenCache = new Map<string, number>()
    const tokensOf = (m: ChatMessage) => {
      let n = tokenCache.get(m.content)
      if (n === undefined) tokenCache.set(m.content, (n = estimateTokens(m.content) + PER_MESSAGE))
      return n
    }
    const base = { user_id: conv.user_id, task_id: conv.task_id }
    let prevChat: ChatMessage[] = []

    msgs.forEach((m, i) => {
      const earlier = msgs.slice(0, i)

      // 生成代码：系统提示词 + 最近 20 条（conversation / edit / manual），和 ws.ts 一样
      if (m.role === "assistant" && m.source === "conversation" && msgs[i - 1]?.role === "user") {
        const history = trimHistory(
          earlier
            .filter((x) => x.source === "conversation" || x.source === "edit" || x.source === "manual")
            .map((x) => ({
              role: x.role as ChatMessage["role"],
              content: x.role === "assistant" && !x.content ? codeAsMarkdown(x) : x.content,
            })),
        )
        let same = 0
        while (
          same < history.length &&
          same < prevChat.length &&
          history[same]!.role === prevChat[same]!.role &&
          history[same]!.content === prevChat[same]!.content
        ) {
          same++
        }
        const sys = systemTokens(task.system)
        const total = history.reduce((n, x) => n + tokensOf(x), 0)
        const shared = history.slice(0, same).reduce((n, x) => n + tokensOf(x), 0)
        // 系统提示词里大家共用的部分算命中；带题目要求的那段只有同一个对话里第二次起才算
        const hit = (same > 0 || prevChat.length ? sys : Math.min(sys, chatSystemTokens)) + shared
        const visible = estimateTokens(m.content)
        const reasoning = Math.round(visible * opts.reasoningRatio)
        rows.push({
          ...base,
          created: m.created,
          message_id: m.id,
          purpose: "chat",
          cache_hit: hit,
          cache_miss: sys + total - hit,
          output: visible + reasoning,
          reasoning,
        })
        prevChat = history
      }

      // 帮我写清楚：提示词 + 当时的题目和对话 + 这一轮的引导对话（连续的 guidance 消息，一小时内）
      if (m.role === "assistant" && m.source === "guidance") {
        const session: Msg[] = []
        for (let j = i - 1; j >= 0; j--) {
          const x = msgs[j]!
          if (x.source !== "guidance" || Date.parse(m.created) - Date.parse(x.created) > 3600_000) break
          session.unshift(x)
        }
        const context = guidanceContextAt(task, earlier.filter((x) => x.source !== "guidance"))
        const input =
          guidanceSystemTokens +
          estimateTokens(context) +
          PER_MESSAGE +
          session.reduce((n, x) => n + estimateTokens(x.content) + PER_MESSAGE, 0)
        rows.push({
          ...base,
          created: m.created,
          message_id: null,
          purpose: "guidance",
          cache_hit: guidanceSystemTokens,
          cache_miss: input - guidanceSystemTokens,
          output: estimateTokens(m.content),
          reasoning: 0,
        })
      }

      // 提示词分类：打上了层级的提问各一次，和 classifier.ts 的 classifyInput 一样拼
      if (m.role === "user" && m.source !== "edit" && m.prompt_level !== null) {
        const guidance = m.source === "guidance"
        const prev = earlier.findLast(
          (x) => x.role === "user" && x.source !== "edit" && (x.source === "guidance") === guidance,
        )
        const text = [
          `题目：${task.title}`,
          `题目要求：${briefOf(task.content)}`,
          `上一轮提问：${prev ? clip(prev.content, 1500) : "（这是第一轮）"}`,
          `这一轮提问：${clip(m.content, 1500)}`,
        ].join("\n\n")
        rows.push({
          ...base,
          created: m.created,
          message_id: null,
          purpose: "classify",
          cache_hit: classifySystemTokens,
          cache_miss: estimateTokens(text) + PER_MESSAGE,
          output: 1,
          reasoning: 0,
        })
      }
    })
  }

  const byPurpose: Record<string, number> = {}
  for (const r of rows) byPurpose[r.purpose] = (byPurpose[r.purpose] ?? 0) + 1
  const result = { before, conversations: conversations.length, rows: rows.length, byPurpose }
  if (opts.dryRun) return result

  run(`DELETE FROM llm_usage WHERE estimated = 1`)
  // 分批写，一次不占着数据库太久（服务器可能正在用）
  for (let i = 0; i < rows.length; i += 1000) {
    tx(() => {
      for (const r of rows.slice(i, i + 1000)) {
        run(
          `INSERT INTO llm_usage (created, user_id, task_id, message_id, purpose, model, peak, own_key, estimated,
             cache_hit, cache_miss, output, reasoning)
           VALUES ($created, $user_id, $task_id, $message_id, $purpose, $model, $peak, 0, 1,
             $cache_hit, $cache_miss, $output, $reasoning)`,
          { ...r, model: config.llmModel, peak: isPeak(new Date(r.created)) },
        )
      }
    })
  }
  return result
}
