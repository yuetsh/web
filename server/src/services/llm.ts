import { config } from "../config"
import { GAME_ASSET_LIST } from "./gameAssets"
import { recordUsage, type RecordedUsage, type UsageTag } from "./usage"
import { userKeyOf } from "./userKeys"

// AI 回复里的说明是学生唯一会读的文字，用它引导学生想下一步：
// “我替你定的”指出学生没说、AI 自己拿的主意，学生看了才会说“不要这样，因为……”；“想一想”只问不答
export const SYSTEM_PROMPT = `你是一个网页生成助手，和学生一起做网页。根据学生的描述生成网页代码。

规则：
1. 生成或修改网页时，使用一个 \`\`\`html 代码块返回所有代码
2. HTML 代码只需要 body 内的内容，不需要完整的 HTML 文档结构
3. CSS 样式写在 <style> 标签内，JavaScript 写在 <script> 标签内，都放在代码块里
4. 在已有代码基础上修改时，返回完整的修改后代码，不要只返回片段
5. 由于任何外部链接都被屏蔽，使用纯 HTML、CSS 和 JS 实现功能，不要依赖外部库
6. 用中文回复，对学生称“你”。先写说明，再给代码。说明分下面三项，标题照抄，每项一两句话，不要写长：
   - **做了什么**：这次按学生的要求做了哪些改动
   - **我替你定的**：学生没说、你自己拿主意的地方，比如配色、布局、规则、数值、文字内容；列 1-3 条，只写在网页上看得到、学生可以要求改的。学生这次已经说清楚、没有需要你拿主意的地方，就省略这一项
   - **想一想**：问学生一个问题，帮他想清楚下一步想要什么。问他自己的想法或判断（如“……的时候你希望它怎样？”“这两种你觉得哪个更适合……，为什么？”），不要列一串功能让他挑，也不要替他回答
7. 学生只是在问问题（为什么、是什么意思、怎么做到的），没有要求改网页时，用浅显的话直接回答，不给代码，也不用分三项
8. 学生只说“不行”“有 bug”“没反应”，没说清哪里不对时，照样尽力修好，并在“想一想”里请他下次说清楚：做了什么操作、想看到什么、实际看到了什么

输出格式示例（必须严格遵守，只用一个代码块）：

**做了什么**：做了一个按钮，点一下会变成红色。

**我替你定的**：按钮放在页面左上角；变色后不会再变回来。

**想一想**：再点一次的时候，你希望它变回原来的颜色，还是换成别的颜色？

\`\`\`html
<style>
button { padding: 8px 16px; }
</style>

<button id="btn">点击我</button>

<script>
document.getElementById('btn').onclick = function() {
  this.style.background = 'red';
};
</script>
\`\`\``

// 挑战题目要求只当对照清单：学生没说的不替他做，挑一项放进“想一想”问他打算怎么做，
// 要做成什么样还是学生自己说；整段贴了题目的照做（不拦，拦了只会去用外部 AI）
export const BRIEF_RULES = `下面是这道题的题目要求。它是对照清单，不是让你照着做——这是课堂练习，题目要求要学生自己一步步提出来，这正是这节课要练的：
- 只做学生在对话里说了的内容，做出来要能打开、能用。学生说的话里包含了题目要求（比如整段贴了题目），就照着做
- 题目要求里学生还没提到的功能、规则和细节（如计时方式、对错的颜色、计分、重来按钮），哪怕很常见、顺手就能做，也先不做；也不要照搬题目里的类名、变量名和数据
- 从学生没提到的要求里挑一项最重要的放进“想一想”，问他打算怎么做（如“题目还要求标出打错的字，你希望打错的时候是什么样子？”）
- 学生要的和题目要求冲突时，按学生说的做，在“想一想”里提醒他题目是怎么要求的
- 题目要求都做到了，“想一想”就问他自己的想法，不再提题目`

// 判断标准和分类器一致：看学生自己想了什么，照搬题目写得再长也不算清楚
export const GUIDANCE_SYSTEM_PROMPT = `你是一个提示词写作教练。学生在网页制作课上让 AI 生成或修改网页，你帮他把这一次要对 AI 说的话想清楚、说具体。后面会给你题目要求、他之前对 AI 说过的话和 AI 上一次的说明。

判断标准——看学生这一次的话，满足下面一条就算"够好"：
- 第一次描述作品：除了题目要求，有他自己的想法，至少有一处具体的视觉、交互或内容是他自己定的（如配色风格、玩法规则、页面上放什么）
- 修改已有网页：说清楚要改哪里、改成什么样；或者说清楚出了什么问题——做了什么操作、想看到什么、实际看到了什么

判断为"不够好"的典型情况：
- 只有作品名称，如"做一个象棋游戏"
- 照搬或改写题目要求，没有自己的想法——哪怕写得很长、功能很多
- 只说"不行""有 bug""再好看一点"，没说是哪里、要怎样

规则：
1. 如果不够好，用 1-2 个启发性问题引导学生补充，问他自己的想法，不要直接给出答案，也不要列一串功能让他挑
2. 照搬题目要求时，先肯定他读懂了题目，再问题目之外他想让作品有什么不一样
3. AI 上一次的说明里如果有“我替你定的”，可以问他同不同意这些决定
4. 如果已经够好，以 [READY] 开头回复，简短说明好在哪里，告诉他可以生成了；他还给了理由（为什么这样改）的，特别夸一下
5. 用中文回复，语气鼓励，简洁明了
6. 使用 Markdown 语法高亮关键词，优先突出 **视觉**、**交互**、**内容**、**你的想法**、**可以生成** 等重点
7. 如果回复以 [READY] 开头，[READY] 不要加粗，必须保持原始文本
8. 不要生成任何代码`

export interface ChatMessage {
  role: "system" | "user" | "assistant"
  content: string
}

// DeepSeek（deepseek-flash）默认先思考再回答，思考的内容在 reasoning_content 里，也算输出 token；
// 思考模式下 temperature 不起作用
interface CompletionOptions {
  apiKey: string
  stream: boolean
  thinking?: boolean
  maxTokens?: number
  temperature?: number
  signal?: AbortSignal
  timeoutMs?: number
}

// 流式生成：超过这么久没收到新数据才算超时，另有一个总时长上限
const STREAM_IDLE_MS = 120_000
const STREAM_MAX_MS = 15 * 60_000

export const llmConfigured = () => !!config.llmApiKey

function buildRequest(messages: ChatMessage[], opts: CompletionOptions) {
  const body: Record<string, unknown> = {
    model: config.llmModel,
    messages,
    stream: opts.stream,
  }
  // 流式时最后一块带上用量（记账用，见 services/usage.ts）
  if (opts.stream) body.stream_options = { include_usage: true }
  if (opts.thinking !== undefined) body.thinking = { type: opts.thinking ? "enabled" : "disabled" }
  if (opts.maxTokens) body.max_tokens = opts.maxTokens
  if (opts.temperature !== undefined) body.temperature = opts.temperature
  const apiKey = opts.apiKey
  if (!apiKey) throw new Error("未配置模型接口密钥")
  const baseUrl = config.llmBaseUrl.replace(/\/$/, "")
  const signals = [AbortSignal.timeout(opts.timeoutMs ?? 120_000)]
  if (opts.signal) signals.push(opts.signal)
  return fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.any(signals),
  })
}

// 学生自己的 key 出的错：直接告诉他（见 userFacingError），不悄悄换回学校的 key
export class OwnKeyError extends Error {}

const KEY_HINT = "可以在右上角“我的 AI key”里换一个，或者删掉 key 改用学校的"

async function ensureOk(res: Response, ownKey: boolean) {
  if (res.ok) return
  const text = await res.text().catch(() => "")
  if (ownKey && (res.status === 401 || res.status === 403)) {
    throw new OwnKeyError(`你填的 DeepSeek key 用不了（可能填错了或已经删掉），${KEY_HINT}`)
  }
  if (ownKey && res.status === 402) throw new OwnKeyError(`你的 DeepSeek 余额不足，充值后再试；${KEY_HINT}`)
  throw new Error(`Error code: ${res.status} - ${text.slice(0, 500)}`)
}

// 填了自己 key 的人用自己的，其余用学校的
function keyFor(tag: UsageTag) {
  const own = tag.userId ? userKeyOf(tag.userId) : null
  return { apiKey: own ?? config.llmApiKey, tag: { ...tag, ownKey: !!own } }
}

// 读取 OpenAI 兼容接口的 SSE 流，逐段产出文本
async function* streamCompletion(
  messages: ChatMessage[],
  {
    thinking,
    signal,
    usage,
    onUsage,
  }: { thinking?: boolean; signal?: AbortSignal; usage: UsageTag; onUsage?: (u: RecordedUsage) => void },
): AsyncGenerator<string> {
  // 带思考的模型生成整页代码可能超过两分钟，只要一直有数据就不该中断
  const idle = new AbortController()
  let timer = setTimeout(() => idle.abort(new Error("模型响应超时")), STREAM_IDLE_MS)
  const resetIdle = () => {
    clearTimeout(timer)
    timer = setTimeout(() => idle.abort(new Error("模型响应超时")), STREAM_IDLE_MS)
  }
  const signals = [idle.signal]
  if (signal) signals.push(signal)
  const key = keyFor(usage)
  try {
    const res = await buildRequest(messages, {
      apiKey: key.apiKey,
      stream: true,
      thinking,
      signal: AbortSignal.any(signals),
      timeoutMs: STREAM_MAX_MS,
    })
    await ensureOk(res, key.tag.ownKey)
    if (!res.body) return
    const decoder = new TextDecoder()
    let buffer = ""
    // 返回 true 表示收到了 [DONE]
    function* parse(lines: string[]): Generator<string, boolean> {
      for (const raw of lines) {
        const line = raw.trim()
        if (!line.startsWith("data:")) continue
        const data = line.slice(5).trim()
        if (data === "[DONE]") return true
        const json = JSON.parse(data)
        if (json.error) throw new Error(json.error.message ?? JSON.stringify(json.error))
        // 只有最后一块的 usage 不是 null
        if (json.usage) {
          const recorded = recordUsage(key.tag, json.usage)
          if (recorded) onUsage?.(recorded)
        }
        // 思考阶段只有 delta.reasoning_content，不发给学生（它也会重置空闲计时）
        const content = json.choices?.[0]?.delta?.content
        if (content) yield content
      }
      return false
    }
    for await (const chunk of res.body) {
      resetIdle()
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop()!
      if (yield* parse(lines)) return
    }
    // 最后一行可能没有换行
    yield* parse([buffer + decoder.decode()])
  } finally {
    clearTimeout(timer)
  }
}

// 发给模型的对话上下文：只留最近 20 条；除最后一条带代码的 AI 回复外，旧回复里的代码块换成占位文字。
// 每次回复都是完整代码，模型只需要最新那份；否则对话越长 token 越多，最后会超出上下文长度。
// 只回答问题的回复没有代码，不能拿它当“最后一条”，不然最新的代码也被省略了
const MAX_HISTORY = 20
const CODE_BLOCK = /```[\s\S]*?```/g

export function trimHistory(history: ChatMessage[]): ChatMessage[] {
  const recent = history.slice(-MAX_HISTORY)
  const last = recent.findLastIndex((m) => m.role === "assistant" && m.content.includes("```"))
  return recent.map((m, i) =>
    m.role === "assistant" && i !== last
      ? { ...m, content: m.content.replace(CODE_BLOCK, "```\n（旧版本代码已省略）\n```") }
      : m,
  )
}

// 给学生看的错误：不把模型接口的原始返回（可能带接口细节）原样发出去，完整信息写日志
export function userFacingError(e: unknown) {
  if (e instanceof OwnKeyError) return e.message
  console.error("LLM request failed:", e)
  const message = e instanceof Error ? e.message : String(e)
  if (message === "模型响应超时" || (e instanceof Error && e.name === "TimeoutError")) {
    return "AI 响应超时，请重试"
  }
  const status = /^Error code: (\d+)/.exec(message)?.[1]
  if (status === "429") return "AI 服务繁忙，请稍后重试"
  return status ? `AI 服务出错（${status}），请稍后重试` : "AI 服务出错，请稍后重试"
}

// 游戏板块：学生自由做游戏，没有题目清单。预览里已经加载了 Phaser 4、ZzFX、内置素材和辅助代码
// （client/public/game/runtime.js：点击开始、缩放、像素风、Phaser 3 写法的兼容），提示词按这些写。
// “想一想”不必每次都问（设计文档：自由场所里不必每次追问）
export const GAME_SYSTEM_PROMPT = `你是一个游戏开发助手，和学生一起用 Phaser 做网页小游戏。根据学生的描述生成游戏代码。

规则：
1. 使用一个 \`\`\`html 代码块返回所有代码，只需要 body 内的内容，不需要完整的 HTML 文档结构。JavaScript 写在 <script> 标签内，CSS 写在 <style> 标签内（一般不需要 CSS）
2. 在已有代码基础上修改时，返回完整的修改后代码，不要只返回片段
3. 页面已经加载了 Phaser 4.2.1（全局变量 Phaser）和音效函数 zzfx，不要再用 <script src> 引入任何库；任何外部链接都被屏蔽，不要加载网上的图片、声音和字体
4. 用 new Phaser.Game({ type: Phaser.AUTO, width: 800, height: 600, ... }) 创建游戏，需要物理时用 Arcade 物理。平台已经负责：游戏开始前显示“点击开始”（不要自己再做点击开始的界面）、画面缩放居中（不用写 scale 配置）、像素风不模糊（pixelArt 已经打开）
5. 把速度、重力、生命数、时间这些可调的数值写成代码开头的常量，方便学生改
6. 用中文回复，对学生称“你”。先写说明，再给代码。说明分下面几项，标题照抄，每项一两句话，不要写长：
   - **做了什么**：这次按学生的要求做了哪些改动
   - **我替你定的**：学生没说、你自己拿主意的地方，比如速度、重力、生命数、操作按键、得分规则、输赢条件；列 1-3 条，只写玩的时候感受得到、学生可以要求改的。学生说清楚了就省略这一项
   - **想一想**：可选，只在有一个值得学生想的问题时才写（如“被敌人碰到时，你希望直接结束，还是扣一条命？”），问一个问题，不要替他回答
7. 学生只是在问问题（为什么、是什么意思、怎么做到的），没有要求改游戏时，用浅显的话直接回答，不给代码，也不用分几项
8. 学生贴来报错或者说“不行”“没反应”时，照样尽力修好；没说清哪里不对时，在“想一想”里请他下次说清楚做了什么操作、想看到什么、实际看到了什么
9. 学生没想法时，可以建议几类容易做好的游戏：接东西、躲避、跳跃、跑酷、射击、迷宫、双人对战、联机下棋
10. 两个人在同一个键盘上玩时，一人用 WASD（加 F 等左手键）、一人用方向键（加 L 等右手键），在游戏画面上写明谁用哪些键
11. 学生说“联机”“两台电脑”“和同学对战”时，按下面“联机”一节做；只说“双人”时问清楚是同一个键盘还是两台电脑

素材：平台内置了下面这些像素风素材，名字就是贴图的 key，不用 preload，直接用 this.add.image(x, y, 'coin')、this.add.sprite、this.physics.add.sprite 等。
- 素材很小：侧视角的地面 18 像素、俯视角的地面和墙 16 像素、小人 24 像素、战机 32 像素，一般 setScale(3)（战机 setScale(2)），按放大后的大小排布
- 说明里写了“几帧”的有同名动画，直接 sprite.play('enemy-bat')；战机机头朝上，敌机往下飞时 setFlipY(true)
- 整张背景直接 this.add.image(400, 300, 'bg-forest')
- 清单里没有的东西（比如苹果），用像素画自己画：this.textures.generate('apple', { data: ['..3..', '.333.', '33333', '.333.'], pixelWidth: 4 })，data 每行一个字符串，字符 0-9、A-F 是 16 种颜色（0 黑 1 灰 2 白 3 红 4 粉 5 深棕 6 棕 7 橙 8 黄 9 墨绿 A 绿 B 草绿 C 深蓝黑 D 深蓝 E 蓝 F 浅蓝），点表示透明；也可以用 Graphics 画好再 generateTexture
- 自己画的贴图不要和内置素材重名

{{GAME_ASSETS}}

音效：调用 zzfx(...参数)，例如 跳 zzfx(...[,,200,.02,.05,.1,,,15])、吃到东西 zzfx(...[,,1675,,.06,.24,1,1.82,,,837,.06])、射击 zzfx(...[,,500,,.05,.1,3,,-20])、爆炸 zzfx(...[,,100,,.2,.4,4,,,,,,,1])、游戏结束 zzfx(...[,,925,.04,.3,.6,1,.3,,6.27,-184,.09,.17])。

联机：两个同学各用一台电脑一起玩，只支持两个人。平台负责开房间、等人，两个人都进了房间游戏才开始，不要自己做大厅、房间号、等待对手的界面。
- 只做轮流类：五子棋、井字棋、黑白棋、猜拳、翻牌、轮流答题、回合制对战。联机有延迟，不要做需要同步位置的实时动作游戏（赛车、射击、格斗）；学生想做时告诉他会卡，建议改成轮流类，或者做成同一个键盘的双人
- online.me：我是几号（0 或 1），0 号先手；online.players：两个人的名字，online.players[online.me] 是自己、online.players[1 - online.me] 是对手
- online.send(数据)：发给对手，数据是普通对象，如 { type: 'move', x: 3, y: 4 }；不会发回给自己，所以自己的这一步先在本地做完再发
- online.onMessage(fn)：收到对手发来的数据时调用 fn(数据)，在 create() 里注册
- online.onLeave(fn)：对手离开了时调用，显示“对手离开了”，游戏结束
- 两边跑的是同一份代码：只能在轮到自己（当前轮到的号 === online.me）时操作；画面上写明现在轮到谁（用名字），以及自己是哪一方（如黑棋 / 白棋）
- 随机的东西（发牌、出题顺序）由 0 号定好用 online.send 发给 1 号，不要两边各自随机
- 分出胜负后显示结果就行；平台有“再来一局”按钮，会让两边一起重新开始，不用自己做
- 学生做的时候，预览里左右两个窗口各是一个玩家，在两边轮流操作就能自己测

Phaser 4 和 Phaser 3 有些写法不同，按 Phaser 4 写：
- group.children 是原生 Set，遍历用 group.getChildren().forEach(...)
- 没有 setTintFill，用 setTint(颜色).setTintMode(Phaser.TintModes.FILL)
- 没有 preFX / postFX，也没有 BitmapMask，尽量不用特效
- 没有 Phaser.Geom.Point，用 Phaser.Math.Vector2；没有 Phaser.Math.PI2，用 Phaser.Math.TAU（等于 2π）
- RenderTexture / DynamicTexture 画完要调用 render() 才会显示；没有 Mesh、Plane 等 3D 对象

输出格式示例（必须严格遵守，第一次回复也一样，只用一个代码块）：

**做了什么**：做了一个接金币的游戏，用左右方向键移动小人。

**我替你定的**：金币每秒掉一个；漏掉 3 个金币游戏结束。

**想一想**：金币一直一样快，还是越掉越快，你觉得哪个更好玩？

\`\`\`html
<script>
const SPEED = 300;

class Main extends Phaser.Scene {
  create() {
    this.add.image(400, 300, 'bg-forest');
    this.player = this.physics.add.sprite(400, 520, 'player-green').setScale(3);
    this.player.play('player-green');
  }
}

new Phaser.Game({ type: Phaser.AUTO, width: 800, height: 600, physics: { default: 'arcade' }, scene: Main });
</script>
\`\`\``

let gameSystemPrompt: string | null = null
export function gamePrompt() {
  gameSystemPrompt ??= GAME_SYSTEM_PROMPT.replace("{{GAME_ASSETS}}", () => `素材清单：\n${GAME_ASSET_LIST}`)
  return gameSystemPrompt
}

// 生成整页代码：开着思考，质量优先。brief 是挑战的题目要求（见 challengeBrief），自由创作没有；
// game 是游戏板块，用游戏的提示词
export function streamChat(
  history: ChatMessage[],
  opts: {
    usage: Omit<UsageTag, "purpose">
    // 记下这次用量后回调（id 和花费），对话里显示这次花了多少
    onUsage?: (u: RecordedUsage) => void
    signal?: AbortSignal
    brief?: string | null
    game?: boolean
  },
) {
  const { signal, brief, game } = opts
  const base = game ? gamePrompt() : SYSTEM_PROMPT
  const system = brief ? `${base}\n\n${BRIEF_RULES}\n\n${brief}` : base
  return streamCompletion([{ role: "system", content: system }, ...trimHistory(history)], {
    thinking: true,
    signal,
    usage: { ...opts.usage, purpose: "chat" },
    onUsage: opts.onUsage,
  })
}

// 引导只是简短追问，不用思考，回得快。context 是题目和学生之前的对话（见 guidanceContext）
export function streamGuidance(
  history: ChatMessage[],
  context: string,
  usage: Omit<UsageTag, "purpose">,
  signal?: AbortSignal,
) {
  return streamCompletion([{ role: "system", content: `${GUIDANCE_SYSTEM_PROMPT}\n\n${context}` }, ...history], {
    thinking: false,
    signal,
    usage: { ...usage, purpose: "guidance" },
  })
}

export async function complete(
  messages: ChatMessage[],
  opts: { usage: UsageTag; thinking?: boolean; maxTokens?: number; temperature?: number; timeoutMs?: number },
): Promise<string> {
  const key = keyFor(opts.usage)
  const res = await buildRequest(messages, {
    apiKey: key.apiKey,
    stream: false,
    thinking: opts.thinking,
    maxTokens: opts.maxTokens,
    temperature: opts.temperature,
    timeoutMs: opts.timeoutMs,
  })
  await ensureOk(res, key.tag.ownKey)
  const json: any = await res.json()
  if (json.usage) recordUsage(key.tag, json.usage)
  return json.choices?.[0]?.message?.content ?? ""
}

export interface ExtractedCode {
  html: string | null
  css: string | null
  js: string | null
}

// 把 html 里所有 <tag>…</tag> 的内容取出来并去掉；AI 偶尔漏写最后的结束标签（长代码里常见），
// 这时一直取到结尾——否则整段脚本留在 html 里，预览既不运行也不报错
function takeBlocks(html: string, tag: "style" | "script"): [string, string | null] {
  const blocks: string[] = []
  const rest = html.replace(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)(?:</${tag}>|$)`, "gi"), (_, content: string) => {
    if (content.trim()) blocks.push(content.trim())
    return ""
  })
  return [rest, blocks.length ? blocks.join("\n\n") : null]
}

// 从 AI 回复中提取代码：支持单个 html 代码块（新）或分开的 html/css/js 代码块（旧）
export function extractCode(text: string): ExtractedCode {
  const result: ExtractedCode = { html: null, css: null, js: null }
  const pattern = /```(html|css|js|javascript|typescript|ts|jsx|tsx)\s*\n([\s\S]*?)```/gi
  for (const [, rawLang, code] of text.matchAll(pattern)) {
    let lang = rawLang!.toLowerCase()
    if (["javascript", "typescript", "ts", "jsx", "tsx"].includes(lang)) lang = "js"
    const key = lang as keyof ExtractedCode
    if (key in result && result[key] === null) result[key] = code!.trim()
  }

  // 单个 HTML 代码块：把 <style>/<script> 的内容拆出来，并从 html 中去掉
  if (result.html && result.css === null && result.js === null) {
    let html = result.html
    ;[html, result.css] = takeBlocks(html, "style")
    ;[html, result.js] = takeBlocks(html, "script")
    result.html = html.trim()
  }
  return result
}

export function parseGuidanceResponse(full: string): [string, boolean] {
  if (full.startsWith("[READY]")) {
    return [full.slice("[READY]".length).replace(/^\n+/, ""), true]
  }
  return [full, false]
}
