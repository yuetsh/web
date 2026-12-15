import { ref } from "vue"

// 游戏预览要先加载 Phaser、ZzFX、内置素材和辅助代码（public/game）。
// 预览 iframe 带 sandbox、没有 allow-same-origin，是“无源”页面，浏览器缓存对它不生效：
// 用 <script src> 的话每开一个游戏画面都要重新下载 1.3 MB 的 Phaser，网慢时要白屏好几秒。
// 所以由本站页面 fetch 一次（走正常缓存），内联进预览文档

// 改了 public/game 下的脚本就改这个版本号，浏览器才不会用缓存里的旧文件
const GAME_RUNTIME_VERSION = "2"

export const GAME_SCRIPTS = [
  "/game/vendor/phaser-4.2.1.min.js",
  "/game/vendor/zzfx-1.4.0.min.js",
  `/game/assets.js?v=${GAME_RUNTIME_VERSION}`,
  `/game/runtime.js?v=${GAME_RUNTIME_VERSION}`,
] as const

// 内联后的脚本，和 GAME_SCRIPTS 一一对应；加载失败时是 null，预览退回 <script src>
let inlined: string[] | null = null
let loading: Promise<void> | null = null

// 加载完（成功或失败）以后为 true，预览这时才生成文档
export const gameRuntimeReady = ref(false)

// 放进 <script> 里：</script 和 <!-- 会让 HTML 解析器提前结束或进入注释状态
const escapeScript = (s: string) =>
  s.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--")

export function loadGameRuntime() {
  loading ??= Promise.all(
    GAME_SCRIPTS.map(async (url) => {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`${url}: ${res.status}`)
      return escapeScript(await res.text())
    }),
  )
    .then((texts) => {
      inlined = texts
    })
    .catch(() => {
      inlined = null
    })
    .finally(() => {
      gameRuntimeReady.value = true
    })
  return loading
}

// 第 i 个脚本的标签：已加载就内联，否则用 src
export function gameScriptTag(i: number) {
  const text = inlined?.[i]
  return text != null
    ? `<script>${text}<\/script>`
    : `<script src="${GAME_SCRIPTS[i]}"><\/script>`
}
