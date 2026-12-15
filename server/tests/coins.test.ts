import { beforeEach, describe, expect, test } from "bun:test"
import { all, get, run } from "../src/db"
import { DAILY_CAP, balanceOf, todayStart } from "../src/services/coins"
import { createConversation, insertMessage } from "../src/services/prompt"
import { client, freshDb, makeUser } from "./helpers"

beforeEach(freshDb)

type Client = Awaited<ReturnType<typeof client>>

// 新建并发布一个游戏
async function publishedGame(author: Client, ownerId: number, title = "接金币") {
  const res = await author("POST", "/api/game", { title })
  const conv = createConversation(ownerId, res.json.task_id)
  insertMessage({ conversation_id: conv, role: "user", content: "做一个游戏" })
  const messageId = insertMessage({
    conversation_id: conv,
    role: "assistant",
    content: "好了",
    code_html: "",
    code_css: "",
    code_js: "new Phaser.Game({})",
  })
  await author("POST", `/api/game/${res.json.display}/releases`, { message_id: messageId, tags: ["catch"] })
  return { display: res.json.display as number, taskId: res.json.task_id as number }
}

const ledger = (uid: number) =>
  all<{ amount: number; kind: string; reason: string }>(
    `SELECT amount, kind, reason FROM coin_ledger WHERE user_id = $uid ORDER BY id`,
    { uid },
  )

describe("金币：怎么赚", () => {
  test("新玩家、第一次被打分、留言被点有用都给作者；同一件事只给一次", async () => {
    const aliceId = makeUser("alice")
    const bobId = makeUser("bob")
    makeUser("carol")
    const [alice, bob, carol] = await Promise.all([client("alice"), client("bob"), client("carol")])
    const { display } = await publishedGame(alice, aliceId)

    await alice("POST", `/api/game/${display}/play`) // 作者自己玩不算
    await bob("POST", `/api/game/${display}/play`)
    await bob("POST", `/api/game/${display}/play`)
    expect(ledger(aliceId)).toEqual([{ amount: 1, kind: "play", reason: "《接金币》有新玩家" }])

    await bob("PUT", `/api/game/${display}/rating`, { stars: 1, comment: "第二关太难" })
    await bob("PUT", `/api/game/${display}/rating`, { stars: 5 }) // 改分不再给
    // 不写是谁、几星
    expect(ledger(aliceId).at(-1)).toEqual({ amount: 2, kind: "rating", reason: "《接金币》收到一个评分" })

    // 发新版后再打分也不再给
    await alice("PUT", `/api/game/${display}/code`, { js: "new Phaser.Game({ v: 2 })" })
    await alice("POST", `/api/game/${display}/releases`, { tags: ["catch"] })
    await bob("PUT", `/api/game/${display}/rating`, { stars: 4, comment: "好多了" })
    expect(balanceOf(aliceId)).toBe(3)

    // 点有用给留言的人；取消再点不再给
    await carol("POST", `/api/game/${display}/play`)
    const id = (await alice("GET", `/api/game/${display}/ratings`)).json.items[0].id
    for (let i = 0; i < 3; i++) await carol("POST", `/api/game/ratings/${id}/helpful`)
    expect(ledger(bobId)).toEqual([{ amount: 1, kind: "helpful", reason: "你在《接金币》的留言被点了“有用”" }])
  })

  test("每天最多自动赚 30 枚，满了记一行 0；昨天的不算；徽章和推荐不受上限", async () => {
    const aliceId = makeUser("alice")
    makeUser("bob")
    makeUser("carol")
    makeUser("teacher", "admin")
    const [alice, bob, carol, teacher] = await Promise.all([
      client("alice"),
      client("bob"),
      client("carol"),
      client("teacher"),
    ])
    const { display } = await publishedGame(alice, aliceId)
    const yesterday = new Date(Date.parse(todayStart()) - 1000).toISOString()
    run(`INSERT INTO coin_ledger (user_id, amount, kind, created) VALUES ($uid, 50, 'play', $ts)`, {
      uid: aliceId,
      ts: yesterday,
    })
    run(`INSERT INTO coin_ledger (user_id, amount, kind, created) VALUES ($uid, $n, 'rating', $ts)`, {
      uid: aliceId,
      n: DAILY_CAP - 1,
      ts: new Date().toISOString(),
    })
    await bob("POST", `/api/game/${display}/play`)
    await carol("POST", `/api/game/${display}/play`)
    expect(ledger(aliceId).slice(-2)).toEqual([
      { amount: 1, kind: "play", reason: "《接金币》有新玩家" },
      { amount: 0, kind: "play", reason: `《接金币》有新玩家（今天已经赚满 ${DAILY_CAP} 枚）` },
    ])

    await teacher("PUT", `/api/game/${display}/featured`, { featured: true })
    await teacher("PUT", `/api/game/${display}/featured`, { featured: false })
    await teacher("PUT", `/api/game/${display}/featured`, { featured: true }) // 同一个游戏只给一次
    await teacher("POST", `/api/game/${display}/badges`, { badge: "creative" })
    expect(ledger(aliceId).slice(-2)).toEqual([
      { amount: 20, kind: "featured", reason: "《接金币》被老师推荐到首页" },
      { amount: 20, kind: "badge", reason: "《接金币》拿到徽章「最有创意」" },
    ])
    expect(balanceOf(aliceId)).toBe(50 + DAILY_CAP + 40)
    expect((await alice("GET", "/api/coins/me")).json).toMatchObject({ today: DAILY_CAP, daily_cap: DAILY_CAP })
  })

  test("北京时间 0 点换天", () => {
    // 2026-12-08 15:59:59Z 是北京时间 23:59:59
    expect(todayStart(Date.parse("2026-12-08T15:59:59Z"))).toBe("2026-12-07T16:00:00.000Z")
    expect(todayStart(Date.parse("2026-12-08T16:00:00Z"))).toBe("2026-12-08T16:00:00.000Z")
  })
})

describe("金币：商店", () => {
  test("钱不够买不了；买了扣钱并戴上；不能重复买；能换着戴、摘下；装饰显示在大厅和留言里", async () => {
    const aliceId = makeUser("alice")
    makeUser("bob")
    makeUser("teacher", "admin")
    const [alice, bob, teacher] = await Promise.all([client("alice"), client("bob"), client("teacher")])
    const { display } = await publishedGame(alice, aliceId)

    expect((await alice("POST", "/api/coins/buy", { item: "color:red" })).json.detail).toBe("金币不够")
    await teacher("POST", `/api/coins/users/${aliceId}/adjust`, { amount: 200, reason: "课堂展示" })
    const bought = await alice("POST", "/api/coins/buy", { item: "color:red" })
    expect(bought.json.balance).toBe(170)
    expect(bought.json.style).toEqual({ color: "red", icon: null, title: null, frame: null })
    expect((await alice("POST", "/api/coins/buy", { item: "color:red" })).json.detail).toBe("已经买过了")
    expect((await alice("POST", "/api/coins/buy", { item: "color:nope" })).status).toBe(400)
    await alice("POST", "/api/coins/buy", { item: "title:pixel-artist" })
    await alice("POST", "/api/coins/buy", { item: "frame:gold" })
    expect(balanceOf(aliceId)).toBe(10)

    // 没买的、槽位不对的不能戴
    expect((await alice("PUT", "/api/coins/wear", { slot: "color", item: "color:blue" })).json.detail).toBe("还没买")
    expect((await alice("PUT", "/api/coins/wear", { slot: "icon", item: "color:red" })).status).toBe(400)
    const off = await alice("PUT", "/api/coins/wear", { slot: "color", item: null })
    expect(off.json.style).toEqual({ color: null, icon: null, title: "像素画家", frame: "gold" })
    await alice("PUT", "/api/coins/wear", { slot: "color", item: "color:red" })

    const style = { color: "red", icon: null, title: "像素画家", frame: "gold" }
    expect((await bob("GET", "/api/game/hall")).json.items[0].author_style).toEqual(style)
    expect((await bob("GET", `/api/game/${display}`)).json.author_style).toEqual(style)
    // 留言里是留言人的装饰；bob 什么都没戴
    await bob("POST", `/api/game/${display}/play`)
    await bob("PUT", `/api/game/${display}/rating`, { stars: 5, comment: "好玩" })
    expect((await alice("GET", `/api/game/${display}/ratings`)).json.items[0]).toMatchObject({ username: "bob", style: null })

    const me = (await alice("GET", "/api/coins/me")).json
    expect(me.shop.filter((i: any) => i.owned).map((i: any) => i.id)).toEqual(["color:red", "title:pixel-artist", "frame:gold"])
    expect(me.wearing).toEqual({ color: "color:red", icon: null, title: "title:pixel-artist", frame: "frame:gold" })
    const mine = (await alice("GET", "/api/coins/me/ledger")).json
    expect(mine.count).toBe(6) // 老师发的、买的三样、bob 玩、bob 打分
    expect(mine.items.at(-1)).toMatchObject({ amount: 200, kind: "grant", reason: "课堂展示", actor: "teacher" })
  })
})

describe("金币：老师", () => {
  test("看学生的余额和流水、加减金币要写原因、学生不能加", async () => {
    const aliceId = makeUser("alice", "normal", "1班")
    const bobId = makeUser("bob", "normal", "2班")
    makeUser("teacher", "admin")
    const [alice, teacher] = await Promise.all([client("alice"), client("teacher")])

    expect((await alice("POST", `/api/coins/users/${aliceId}/adjust`, { amount: 5, reason: "我自己" })).status).toBe(403)
    expect((await alice("GET", "/api/coins/users")).status).toBe(403)
    expect((await teacher("POST", `/api/coins/users/${bobId}/adjust`, { amount: 5, reason: "" })).status).toBe(422)
    expect((await teacher("POST", `/api/coins/users/${bobId}/adjust`, { amount: 0, reason: "x" })).status).toBe(422)
    await teacher("POST", `/api/coins/users/${bobId}/adjust`, { amount: 30, reason: "课堂展示" })
    // 罚互刷可以减成负数
    expect((await teacher("POST", `/api/coins/users/${aliceId}/adjust`, { amount: -10, reason: "互刷" })).json).toEqual({
      balance: -10,
    })

    // 买东西花的不算“赚了多少”；一笔流水都没有的是 0
    makeUser("carol", "normal", "2班")
    await (await client("bob"))("POST", "/api/coins/buy", { item: "color:red" })

    const list = (await teacher("GET", "/api/coins/users")).json
    expect(list.items.map((u: any) => [u.username, u.balance, u.earned])).toEqual([
      ["bob", 0, 30],
      ["carol", 0, 0],
      ["alice", -10, -10],
    ])
    expect((await teacher("GET", "/api/coins/users?classname=1班")).json.items.map((u: any) => u.username)).toEqual([
      "alice",
    ])
    expect((await teacher("GET", "/api/coins/users?classname=2班")).json.items.map((u: any) => u.username)).toEqual([
      "bob",
      "carol",
    ])
    expect((await teacher("GET", "/api/coins/users?search=bo")).json.count).toBe(1)
    const l = (await teacher("GET", `/api/coins/users/${aliceId}/ledger`)).json
    expect(l).toMatchObject({ username: "alice", balance: -10, count: 1 })
    expect(l.items[0]).toMatchObject({ amount: -10, kind: "grant", reason: "互刷", actor: "teacher" })
    expect(get(`SELECT actor_id FROM coin_ledger WHERE user_id = $uid`, { uid: aliceId })).toBeTruthy()
  })
})
