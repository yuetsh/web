// 预览里跑的是用户写的代码（可能是别人的提交），不能给 allow-same-origin，
// 否则它和本站同源，能读 localStorage 里的登录 token
export const PREVIEW_SANDBOX =
  "allow-scripts allow-modals allow-forms allow-popups allow-pointer-lock"

import { storageShim, type PreviewStorage } from "./previewStorage"
import { gameScriptTag } from "./gameRuntime"
// 内联进预览：预览 iframe 是“无源”页面用不上缓存，用 <link> 的话每个预览都要重新下载
import normalizeCss from "../styles/normalize.min.css?raw"

interface PreviewDocumentOptions {
  html: string
  css: string
  js: string
  assetBaseUrl?: string
  // 不传：localStorage 替身只存在内存里；传入：带上已存的数据并写回主页面；
  // false：不注入替身（下载成文件时用，浏览器里直接打开有真正的 localStorage）
  storage?: PreviewStorage | false
  // 游戏：先加载 Phaser、ZzFX、内置素材和辅助代码（public/game/runtime.js），画布铺满预览
  game?: boolean
  // 联机游戏里的这一方：runtime.js 的 online.me / online.players
  online?: OnlineSeat | null
}

export interface OnlineSeat {
  me: number
  players: string[]
}

// 名字是用户起的，< 要转义，免得写出 </script>
const onlineScript = (seat: OnlineSeat) =>
  `<script>window.__WP_ONLINE=${JSON.stringify(seat).replace(/</g, "\\u003c")}<\/script>`

// 脚本先用 loadGameRuntime() 加载好（utils/gameRuntime.ts），这里内联进去
const gameHead = (online?: OnlineSeat | null) => `<style>html,body{margin:0;height:100%;overflow:hidden;background:#000}</style>
    ${gameScriptTag(0)}
    ${gameScriptTag(1)}
    ${online ? onlineScript(online) : ""}
    ${gameScriptTag(2)}
    ${gameScriptTag(3)}`

export function buildPreviewDocument({
  html,
  css,
  js,
  assetBaseUrl,
  storage,
  game,
  online,
}: PreviewDocumentOptions) {
  return `<!DOCTYPE html>
<html lang="zh-Hans-CN">
  <head>
    <meta charset="UTF-8" />
    ${storage === false ? "" : storageShim(storage)}
    <title>预览</title>
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    ${assetBaseUrl ? `<base href="${assetBaseUrl}">` : ""}
    ${game ? gameHead(online) : ""}
    <!-- normalize 要在学生的样式前面，否则同样写法的规则（body、h1 的边距等）会被它盖掉 -->
    <style>${normalizeCss}</style>
    <style>${css}</style>
  </head>
  <body>
    ${html}
    <script>${js}<\/script>
  </body>
</html>`
}
