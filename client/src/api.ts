import axios from "axios"
import { router } from "./router"
import type {
  TutorialIn,
  ChallengeIn,
  FlagType,
  SubmissionOut,
  PromptMessage,
  PromptHistoryItem,
  TaskStatsOut,
  TaskAsset,
  AwardSection,
  AwardManageIn,
  AwardManageOut,
  AwardItemIn,
  AwardItemUpdateIn,
  AwardItemManageOut,
  GradebookOut,
  GradebookQuery,
  ShowcaseDetail,
  PromptRound,
  RandomRatingItem,
  CreationSlim,
  CreationDetail,
  CreationIn,
  ReviewOptions,
  ReviewProgress,
  ReviewStudent,
  PeerWorks,
  GameCard,
  GameDetail,
  GameLeaderItem,
  GameLogItem,
  GameRating,
  GameReplayRound,
  GameReport,
  GameTag,
  GameTakedown,
  GameAdminItem,
  GameStatus,
  UsageBalance,
  LlmKeyStatus,
  UsageSummary,
  GameWorkspace,
  MyGame,
  CoinLedgerItem,
  CoinSlot,
  CoinUser,
  CoinsMe,
  UserStyle,
} from "./utils/type"
import { BASE_URL } from "./utils/const"
import {
  clearTokens,
  getAccessToken,
  getRefreshToken,
  hasLogin,
  refreshAccessToken,
  setTokens,
} from "./token"
import { user } from "./store/user"

const http = axios.create({
  baseURL: BASE_URL,
})

http.interceptors.request.use(async (config) => {
  const token = await getAccessToken()
  if (token) config.headers.Authorization = `Bearer ${token}`
  return config
})

http.interceptors.response.use(
  (res) => {
    return res
  },
  async (err) => {
    if (err.response) {
      // access token 失效（如服务端重启换了密钥）：刷新一次后重试
      if (
        err.response.status === 401 &&
        hasLogin() &&
        !err.config._retried
      ) {
        err.config._retried = true
        if (await refreshAccessToken()) return http(err.config)
        // 刷新失败但 refresh token 还在，说明只是网络问题：保留登录，下次请求再试
        if (hasLogin()) return Promise.reject(err)
      }
      switch (err.response.status) {
        case 401: // 未授权
          clearTokens()
          user.username = ""
          router.push("/")
          break
        case 403: // 禁止访问
          alert("权限不够，禁止访问")
          router.push("/")
          break
        default:
          console.error("出现错误：", err.response.status, err.response.data)
      }
    } else {
      console.error("出现错误：", err.message)
    }
    return Promise.reject(err)
  },
)

export const Account = {
  async login(username: string, password: string) {
    const res = await http.post("/account/login", { username, password })
    setTokens(res.data)
    return res.data
  },

  async logout() {
    const refresh_token = getRefreshToken()
    clearTokens()
    await http.post("/account/logout", { refresh_token })
  },

  async getMyProfile() {
    const res = await http.get("/account/profile")
    return res.data
  },

  async list(query: { username: string; page: number }) {
    const res = await http.get("/account/list", {
      params: query,
    })
    return res.data
  },

  async create(payload: {
    username: string
    password: string
    role: string
    classname: string
  }) {
    const res = await http.post("/account/create", payload)
    return res.data
  },

  async update(
    id: number,
    payload: {
      username?: string
      password?: string
      role?: string
      classname?: string
    },
  ) {
    const res = await http.put(`/account/${id}`, payload)
    return res.data
  },

  async toggleActive(id: number) {
    const res = await http.put(`/account/active/${id}`)
    return res.data
  },

  async batchCreate(payload: { classname: string; names: string[] }) {
    const res = await http.post("/account/batch", payload)
    return res.data
  },

  async llmKey(): Promise<LlmKeyStatus> {
    return (await http.get("/account/llm-key")).data
  },

  async setLlmKey(key: string): Promise<LlmKeyStatus> {
    return (await http.put("/account/llm-key", { key })).data
  },

  async deleteLlmKey() {
    return (await http.delete("/account/llm-key")).data
  },

  async listClasses(): Promise<string[]> {
    const res = await http.get("/account/classes")
    return res.data
  },

  async listNamesByClass(
    classname: string,
  ): Promise<{ name: string; username: string }[]> {
    const res = await http.get("/account/names", { params: { classname } })
    return res.data
  },
}

export const Tutorial = {
  async list() {
    const res = await http.get("/tutorial/list")
    return res.data
  },

  async createOrUpdate(payload: TutorialIn) {
    const res = await http.post("/tutorial", payload)
    return res.data
  },

  async togglePublic(display: number) {
    const res = await http.put(`/tutorial/public/${display}`)
    return res.data
  },

  async remove(display: number) {
    await http.delete(`/tutorial/${display}`)
  },

  async get(display: number) {
    const res = await http.get(`/tutorial/${display}`)
    return res.data
  },

  async listDisplay() {
    const res = await http.get("/tutorial/display")
    return res.data
  },
}

export const Challenge = {
  async list() {
    const res = await http.get("/challenge/list")
    return res.data
  },

  async createOrUpdate(payload: ChallengeIn) {
    const res = await http.post("/challenge", payload)
    return res.data
  },

  async togglePublic(display: number) {
    const res = await http.put(`/challenge/public/${display}`)
    return res.data
  },

  async remove(display: number) {
    await http.delete(`/challenge/${display}`)
  },

  async get(display: number) {
    const res = await http.get(`/challenge/${display}`)
    return res.data
  },

  async listDisplay() {
    const res = await http.get("/challenge/display")
    return res.data
  },
}

export const Creation = {
  async listMine(): Promise<CreationSlim[]> {
    const res = await http.get("/creation/mine")
    return res.data
  },

  async create(payload: CreationIn): Promise<CreationDetail> {
    const res = await http.post("/creation", payload)
    return res.data
  },

  async get(display: number): Promise<CreationDetail> {
    const res = await http.get(`/creation/${display}`)
    return res.data
  },

  async update(display: number, payload: CreationIn): Promise<CreationDetail> {
    const res = await http.put(`/creation/${display}`, payload)
    return res.data
  },

  async saveCode(
    display: number,
    code: { html: string; css: string; js: string },
  ): Promise<CreationDetail> {
    const res = await http.put(`/creation/${display}/code`, code)
    return res.data
  },

  async remove(display: number) {
    const res = await http.delete(`/creation/${display}`)
    return res.data
  },
}

export const Submission = {
  async create(
    taskId: number,
    code: {
      html?: string
      css?: string
      js?: string
      prompt?: string
    },
    messageId?: number,
    reflection?: string,
  ) {
    const { prompt, ...rest } = code
    const data = {
      task_id: taskId,
      ...rest,
      prompt: prompt || null,
      message_id: messageId ?? null,
      reflection: reflection || null,
    }
    const res = await http.post("/submission", data)
    return res.data
  },

  async list(query: {
    page: number
    page_size?: number
    username?: string
    user_id?: number
    flag?: string | null
    zone?: string | null
    task_id?: number
    task_type?: string
    score_min?: number
    score_max_exclusive?: number
    score_lt_threshold?: number
    ordering?: string
    grouped?: boolean
  }) {
    const res = await http.get("/submission", {
      params: query,
    })
    return res.data
  },

  async listByUserTask(userId: number, taskId: number) {
    const res = await http.get("/submission/by-user-task", {
      params: { user_id: userId, task_id: taskId },
    })
    return res.data as SubmissionOut[]
  },

  async get(id: string) {
    const res = await http.get("/submission/" + id)
    return res.data
  },

  async getPromptChain(id: string): Promise<PromptRound[]> {
    const res = await http.get(`/submission/${id}/prompt-chain`)
    return res.data
  },

  async delete(id: string) {
    const res = await http.delete("/submission/" + id)
    return res.data
  },

  async incrementView(id: string) {
    await http.post(`/submission/${id}/view`)
  },

  // 返回作者名：互评打分前是匿名的
  async updateScore(
    id: string,
    score: number,
  ): Promise<{ message: string; username?: string }> {
    const res = await http.put(`/submission/${id}/score`, { score })
    return res.data
  },

  async randomForRating(excludeId?: string) {
    const res = await http.get("/submission/random-for-rating", {
      params: excludeId ? { exclude_id: excludeId } : {},
    })
    return res.data as RandomRatingItem | null
  },

  async updateFlag(id: string, flag: FlagType) {
    const res = await http.put(`/submission/${id}/flag`, { flag })
    return res.data
  },

  async getStats(taskId: number, classname?: string): Promise<TaskStatsOut> {
    const params: Record<string, string | number> = {}
    if (classname) params.classname = classname
    const res = await http.get(`/submission/stats/${taskId}`, { params })
    return res.data as TaskStatsOut
  },
}

function gradebookParams(query: GradebookQuery) {
  const params: Record<string, string | boolean> = {
    classname: query.classname,
  }
  if (query.task_type) params.task_type = query.task_type
  if (query.username) params.username = query.username
  if (query.include_all_tasks) params.include_all_tasks = true
  return params
}

function filenameFromDisposition(
  disposition: string | undefined,
  fallback: string,
) {
  const match = disposition?.match(/filename\*=UTF-8''([^;]+)/)
  return match ? decodeURIComponent(match[1]) : fallback
}

export const Gradebook = {
  async get(query: GradebookQuery): Promise<GradebookOut> {
    const res = await http.get("/submission/gradebook", {
      params: gradebookParams(query),
    })
    return res.data
  },

  async downloadCsv(query: GradebookQuery) {
    const res = await http.get("/submission/gradebook/export", {
      params: gradebookParams(query),
      responseType: "blob",
    })
    const blob = new Blob([res.data], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = filenameFromDisposition(
      res.headers["content-disposition"],
      `gradebook-${query.classname}.csv`,
    )
    a.click()
    URL.revokeObjectURL(url)
  },
}

export const Prompt = {
  // 保存一个不是 AI 生成的版本：手改的代码，或者带提示词的外部 AI 代码
  async saveVersion(
    taskId: number,
    code: { html: string; css: string; js: string },
    prompt?: string,
  ): Promise<{ message_id: number; user_message_id: number; source: string }> {
    const res = await http.post("/prompt/versions", {
      task_id: taskId,
      ...code,
      prompt: prompt || undefined,
    })
    return res.data
  },

  async listConversations(taskId?: number, userId?: number) {
    const params: Record<string, number> = {}
    if (taskId) params.task_id = taskId
    if (userId) params.user_id = userId
    return (await http.get("/prompt/conversations", { params })).data
  },

  async listHistory(taskId: number): Promise<PromptHistoryItem[]> {
    const res = await http.get(`/prompt/history/${taskId}`)
    return res.data
  },

  async getMessages(conversationId: string): Promise<PromptMessage[]> {
    return (
      await http.get<PromptMessage[]>(
        `/prompt/conversations/${conversationId}/messages`,
      )
    ).data
  },

  async getMessagesByUserTask(
    taskId: number,
    userId: number,
  ): Promise<PromptMessage[]> {
    const convs = await this.listConversations(taskId, userId)
    if (!convs.length) return []
    return this.getMessages(convs[0].id)
  },

  async deleteMessagePair(
    messageId: number,
  ): Promise<{ deleted: boolean; submission_deleted: boolean }> {
    const res = await http.delete(`/prompt/messages/${messageId}/pair`)
    return res.data
  },
}

export const Helper = {
  async upload(file: File) {
    const form = new window.FormData()
    form.append("image", file)
    const res = await http.post("/upload", form, {
      headers: { "content-type": "multipart/form-data" },
    })
    return !!res.data.url ? res.data.url : ""
  },
}

// 老师按“班级 × 任务”批改；学生看本班同学的作品
export const Review = {
  async options(): Promise<ReviewOptions> {
    return (await http.get("/submission/review/options")).data
  },
  // classname 不传就是全部班级
  async progress(classname?: string): Promise<ReviewProgress> {
    return (await http.get("/submission/review/progress", { params: { classname } })).data
  },
  async classWall(classname: string | undefined, taskId: number): Promise<ReviewStudent[]> {
    return (
      await http.get("/submission/review/class", {
        params: { classname, task_id: taskId },
      })
    ).data
  },
  // scope：class 只看本班，all 看所有班
  async peers(taskId: number, scope: "class" | "all" = "class"): Promise<PeerWorks> {
    return (await http.get(`/submission/review/peers/${taskId}`, { params: { scope } })).data
  },
}

export const Showcase = {
  async list(): Promise<AwardSection[]> {
    const res = await http.get("/submission/showcase")
    return res.data
  },

  async listManageAwards(): Promise<AwardManageOut[]> {
    const res = await http.get("/submission/showcase/manage/awards")
    return res.data
  },

  async createAward(payload: AwardManageIn): Promise<AwardManageOut> {
    const res = await http.post("/submission/showcase/manage/awards", payload)
    return res.data
  },

  async updateAward(
    id: number,
    payload: AwardManageIn,
  ): Promise<AwardManageOut> {
    const res = await http.put(
      `/submission/showcase/manage/awards/${id}`,
      payload,
    )
    return res.data
  },

  async deleteAward(id: number) {
    const res = await http.delete(`/submission/showcase/manage/awards/${id}`)
    return res.data
  },

  async listAwardItems(id: number): Promise<AwardItemManageOut[]> {
    const res = await http.get(`/submission/showcase/manage/awards/${id}/items`)
    return res.data
  },

  async addAwardItem(
    id: number,
    payload: AwardItemIn,
  ): Promise<AwardItemManageOut> {
    const res = await http.post(
      `/submission/showcase/manage/awards/${id}/items`,
      payload,
    )
    return res.data
  },

  async updateAwardItem(
    itemId: number,
    payload: AwardItemUpdateIn,
  ): Promise<AwardItemManageOut> {
    const res = await http.put(
      `/submission/showcase/manage/items/${itemId}`,
      payload,
    )
    return res.data
  },

  async deleteAwardItem(itemId: number) {
    const res = await http.delete(`/submission/showcase/manage/items/${itemId}`)
    return res.data
  },

  async refreshAwardItem(itemId: number): Promise<AwardItemManageOut> {
    const res = await http.put(
      `/submission/showcase/manage/items/${itemId}/refresh`,
    )
    return res.data
  },

  async getDetail(submissionId: string): Promise<ShowcaseDetail> {
    const res = await http.get(`/submission/showcase/${submissionId}`)
    return res.data
  },

  async getPromptChain(submissionId: string): Promise<PromptRound[]> {
    const res = await http.get(
      `/submission/showcase/${submissionId}/prompt-chain`,
    )
    return res.data
  },
}

export const TaskAssets = {
  async listChallenge(display: number): Promise<TaskAsset[]> {
    return (await http.get<TaskAsset[]>(`/assets/challenge/${display}`)).data
  },
  async uploadChallenge(
    display: number,
    name: string,
    file: File,
  ): Promise<TaskAsset> {
    const form = new window.FormData()
    form.append("name", name)
    form.append("file", file)
    return (
      await http.post<TaskAsset>(`/assets/challenge/${display}`, form, {
        headers: { "content-type": "multipart/form-data" },
      })
    ).data
  },
  async deleteChallenge(display: number, name: string) {
    return (
      await http.delete(
        `/assets/challenge/${display}/${encodeURIComponent(name)}`,
      )
    ).data
  },
  async listTutorial(display: number): Promise<TaskAsset[]> {
    return (await http.get<TaskAsset[]>(`/assets/tutorial/${display}`)).data
  },
  async uploadTutorial(
    display: number,
    name: string,
    file: File,
  ): Promise<TaskAsset> {
    const form = new window.FormData()
    form.append("name", name)
    form.append("file", file)
    return (
      await http.post<TaskAsset>(`/assets/tutorial/${display}`, form, {
        headers: { "content-type": "multipart/form-data" },
      })
    ).data
  },
  async deleteTutorial(display: number, name: string) {
    return (
      await http.delete(
        `/assets/tutorial/${display}/${encodeURIComponent(name)}`,
      )
    ).data
  },
}

// 游戏板块（后端 server/src/routes/game.ts）
export type GameSection = "featured" | "hot" | "new" | "updated" | "top" | "random"

export const Game = {
  async tags(): Promise<GameTag[]> {
    return (await http.get("/game/tags")).data
  },

  async mine(): Promise<MyGame[]> {
    return (await http.get("/game/mine")).data
  },

  async create(payload: { title: string; content?: string }): Promise<GameWorkspace> {
    return (await http.post("/game", payload)).data
  },

  async hall(params: {
    section: GameSection
    tag?: string
    page?: number
    page_size?: number
  }): Promise<{ items: GameCard[]; count: number }> {
    return (await http.get("/game/hall", { params })).data
  },

  async leaderboard(period: "week" | "month"): Promise<GameLeaderItem[]> {
    return (await http.get("/game/leaderboard", { params: { period } })).data
  },

  async get(display: number): Promise<GameDetail> {
    return (await http.get(`/game/${display}`)).data
  },

  async workspace(display: number): Promise<GameWorkspace> {
    return (await http.get(`/game/${display}/workspace`)).data
  },

  async update(display: number, payload: { title: string; content: string }): Promise<GameWorkspace> {
    return (await http.put(`/game/${display}`, payload)).data
  },

  async saveCode(display: number, code: { html: string; css: string; js: string }) {
    return (await http.put(`/game/${display}/code`, code)).data
  },

  async remove(display: number) {
    return (await http.delete(`/game/${display}`)).data
  },

  async publish(
    display: number,
    payload: { message_id?: number; notes: string; tags: string[] },
  ): Promise<{ version: number; status: string }> {
    return (await http.post(`/game/${display}/releases`, payload)).data
  },

  async notesDraft(display: number): Promise<{ notes: string }> {
    return (await http.post(`/game/${display}/notes-draft`)).data
  },

  // 封面是预览截的 data: URL，转成文件上传
  async uploadCover(display: number, dataUrl: string): Promise<{ cover: string }> {
    const blob = await (await fetch(dataUrl)).blob()
    const form = new FormData()
    form.append("image", blob, "cover.png")
    return (await http.put(`/game/${display}/cover`, form)).data
  },

  async setReplayPublic(display: number, isPublic: boolean) {
    return (await http.put(`/game/${display}/replay`, { public: isPublic })).data
  },

  async appeal(display: number) {
    return (await http.post(`/game/${display}/appeal`)).data
  },

  async release(display: number, version: number) {
    return (await http.get(`/game/${display}/releases/${version}`)).data
  },

  async ratings(
    display: number,
    params: { version?: number; page?: number; page_size?: number } = {},
  ): Promise<{ items: GameRating[]; count: number }> {
    return (await http.get(`/game/${display}/ratings`, { params })).data
  },

  async replay(display: number): Promise<{ rounds: GameReplayRound[] }> {
    return (await http.get(`/game/${display}/replay`)).data
  },

  async play(display: number): Promise<{ counted: boolean; play_count: number }> {
    return (await http.post(`/game/${display}/play`)).data
  },

  async rate(
    display: number,
    payload: { stars: number; comment?: string },
  ): Promise<{ stars: number; comment: string | null; rating: number | null; rating_count: number }> {
    return (await http.put(`/game/${display}/rating`, payload)).data
  },

  async toggleHelpful(ratingId: number): Promise<{ helped: boolean; helpful_count: number }> {
    return (await http.post(`/game/ratings/${ratingId}/helpful`)).data
  },

  async report(display: number, reason: string) {
    return (await http.post(`/game/${display}/report`, { reason })).data
  },

  // ── 老师 ──

  async takedown(display: number, reason: string) {
    return (await http.post(`/game/${display}/takedown`, { reason })).data
  },

  async restore(display: number): Promise<{ status: string }> {
    return (await http.post(`/game/${display}/restore`)).data
  },

  async setFeatured(display: number, featured: boolean) {
    return (await http.put(`/game/${display}/featured`, { featured })).data
  },

  async awardBadge(display: number, badge: "creative" | "best-update") {
    return (await http.post(`/game/${display}/badges`, { badge })).data
  },

  async deleteComment(ratingId: number) {
    return (await http.delete(`/game/ratings/${ratingId}/comment`)).data
  },

  async summary(): Promise<{ pending_reports: number; appeals: number }> {
    return (await http.get("/game/admin/summary")).data
  },

  async reports(params: {
    status: "pending" | "all"
    page?: number
    page_size?: number
  }): Promise<{ items: GameReport[]; count: number }> {
    return (await http.get("/game/admin/reports", { params })).data
  },

  async resolveReport(id: number) {
    return (await http.post(`/game/admin/reports/${id}/resolve`)).data
  },

  async adminGames(params: {
    status?: GameStatus
    classname?: string
    search?: string
    page?: number
    page_size?: number
  }): Promise<{ items: GameAdminItem[]; count: number }> {
    return (await http.get("/game/admin/games", { params })).data
  },

  async takedowns(): Promise<GameTakedown[]> {
    return (await http.get("/game/admin/takedowns")).data
  },

  async log(params: { page?: number; page_size?: number }): Promise<{ items: GameLogItem[]; count: number }> {
    return (await http.get("/game/admin/log", { params })).data
  },
}

// 金币（后端 server/src/routes/coins.ts）
export const Coins = {
  async me(): Promise<CoinsMe> {
    return (await http.get("/coins/me")).data
  },

  async ledger(params: { page?: number; page_size?: number }): Promise<{ items: CoinLedgerItem[]; count: number }> {
    return (await http.get("/coins/me/ledger", { params })).data
  },

  async buy(item: string): Promise<{ balance: number; wearing: CoinsMe["wearing"]; style: UserStyle | null }> {
    return (await http.post("/coins/buy", { item })).data
  },

  async wear(slot: CoinSlot, item: string | null): Promise<{ wearing: CoinsMe["wearing"]; style: UserStyle | null }> {
    return (await http.put("/coins/wear", { slot, item })).data
  },

  async users(params: {
    classname?: string
    search?: string
    page?: number
    page_size?: number
  }): Promise<{ items: CoinUser[]; count: number }> {
    return (await http.get("/coins/users", { params })).data
  },

  async userLedger(
    id: number,
    params: { page?: number; page_size?: number },
  ): Promise<{ username: string; balance: number; items: CoinLedgerItem[]; count: number }> {
    return (await http.get(`/coins/users/${id}/ledger`, { params })).data
  },

  async adjust(id: number, amount: number, reason: string): Promise<{ balance: number }> {
    return (await http.post(`/coins/users/${id}/adjust`, { amount, reason })).data
  },
}

export const Usage = {
  async summary(params: { from?: string; to?: string }): Promise<UsageSummary> {
    return (await http.get("/usage/summary", { params })).data
  },

  async balance(): Promise<UsageBalance> {
    return (await http.get("/usage/balance")).data
  },
}
