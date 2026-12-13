import { getRefreshToken, refreshAccessToken, wsUrl } from "../token"

const MAX_DELAY_MS = 30_000
// 连续这么多次没连上就放弃，让用户刷新页面
const MAX_FAILURES = 6
// 心跳：每隔这么久发一个 ping，服务器回 pong。连接上一直有数据，机房到服务器之间的网络设备就不会把
// 安静太久的连接悄悄掐掉；被掐掉了浏览器自己也不知道（不会触发 onclose），发出去的东西就没了
const PING_INTERVAL_MS = 20_000
// 发了 ping 这么久还什么都没收到，就当连接断了，按断线处理（重连、联机房间散掉）
const PONG_TIMEOUT_MS = 10_000

interface Handlers {
  onOpen?: () => void
  onMessage: (data: any) => void
  // 非主动断开（服务器重启、网络断了），之后会自动重连
  onDrop?: () => void
  onGiveUp?: () => void
}

// 带断线重连的 WebSocket：非主动关闭时按 1s、2s、4s… 退避重连。
// 握手就失败多半是 access token 失效（比如服务端重启换了密钥），重连前先强制刷新
export class ReconnectingSocket {
  private ws: WebSocket | null = null
  private path = ""
  // 取 token、等重连期间又调用了 connect/close 时，作废旧的那次
  private seq = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private failures = 0
  private pingTimer: ReturnType<typeof setInterval> | undefined
  private pongTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private handlers: Handlers) {}

  connect(path: string) {
    this.close()
    this.path = path
    this.failures = 0
    this.open(this.seq)
  }

  close() {
    this.seq++
    clearTimeout(this.timer)
    this.stopHeartbeat()
    const ws = this.ws
    this.ws = null
    ws?.close()
  }

  send(data: unknown) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    this.ws.send(JSON.stringify(data))
    return true
  }

  private async open(seq: number) {
    const url = await wsUrl(this.path)
    if (seq !== this.seq) return
    const socket = new WebSocket(url)
    this.ws = socket
    let opened = false

    socket.onopen = () => {
      if (socket !== this.ws) return
      opened = true
      this.failures = 0
      this.startHeartbeat(socket, () => dropped())
      this.handlers.onOpen?.()
    }
    socket.onmessage = (event) => {
      if (socket !== this.ws) return
      // 收到任何消息都说明连接还活着
      clearTimeout(this.pongTimer)
      this.pongTimer = undefined
      const data = JSON.parse(event.data)
      if (data?.type === "pong") return
      this.handlers.onMessage(data)
    }
    // 服务器关了连接，或者心跳发现连接断了
    const dropped = async () => {
      if (socket !== this.ws) return
      this.ws = null
      this.stopHeartbeat()
      // 心跳超时时连接可能还没关（关闭握手要等对面），不等它
      socket.close()
      this.handlers.onDrop?.()
      if (++this.failures > MAX_FAILURES || !getRefreshToken()) {
        this.handlers.onGiveUp?.()
        return
      }
      if (!opened) await refreshAccessToken()
      if (seq !== this.seq) return
      const delay = Math.min(1000 * 2 ** (this.failures - 1), MAX_DELAY_MS)
      this.timer = setTimeout(() => {
        if (seq === this.seq) this.open(seq)
      }, delay)
    }
    socket.onclose = dropped
  }

  private startHeartbeat(socket: WebSocket, onTimeout: () => void) {
    this.stopHeartbeat()
    this.pingTimer = setInterval(() => {
      if (socket !== this.ws || socket.readyState !== WebSocket.OPEN) return
      socket.send('{"type":"ping"}')
      this.pongTimer ??= setTimeout(onTimeout, PONG_TIMEOUT_MS)
    }, PING_INTERVAL_MS)
  }

  private stopHeartbeat() {
    clearInterval(this.pingTimer)
    clearTimeout(this.pongTimer)
    this.pingTimer = this.pongTimer = undefined
  }
}
