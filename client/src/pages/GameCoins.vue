<template>
  <main class="game-coins">
    <n-button text class="back" @click="$router.push({ name: 'game-home' })">
      <Icon icon="lucide:arrow-left" :width="16" /> 游戏大厅
    </n-button>

    <n-spin :show="!me">
      <template v-if="me">
        <section class="top">
          <div class="box wallet">
            <div class="balance">
              <span class="coin" :style="coinIcon" aria-hidden="true"></span>
              <span class="n">{{ me.balance }}</span>
              <span class="unit">枚金币</span>
            </div>
            <div class="today">
              今天自动赚了 {{ me.today }} / {{ me.daily_cap }} 枚
              <n-progress
                type="line"
                :percentage="Math.min(100, (me.today / me.daily_cap) * 100)"
                :show-indicator="false"
                :height="6"
                style="width: 160px"
              />
            </div>
          </div>
          <div class="box look">
            <h3>现在的样子</h3>
            <div :class="['look-card', me.style?.frame && `coin-frame coin-frame-${me.style.frame}`]">
              <div class="look-cover"><Icon icon="lucide:gamepad-2" :width="28" /></div>
              <UserName :name="user.username" :user-style="me.style" />
            </div>
            <p class="muted">名字装饰显示在游戏页、留言、房间列表和大厅里；边框加在你的游戏卡片上</p>
          </div>
          <div class="box rules">
            <h3>怎么赚</h3>
            <ul>
              <li><b>+{{ me.rules.play }}</b> 你的游戏有新同学玩满 30 秒</li>
              <li><b>+{{ me.rules.rating }}</b> 同学第一次给你的游戏打分</li>
              <li><b>+{{ me.rules.helpful }}</b> 你的留言被同学点“有用”</li>
              <li><b>+{{ me.rules.badge }}</b> 拿到徽章</li>
              <li><b>+{{ me.rules.featured }}</b> 游戏被老师推荐到首页</li>
            </ul>
            <p class="muted">
              前三种每天最多 {{ me.daily_cap }} 枚；同一个人、同一件事只算一次。老师能看到每一笔从哪来，互相刷的会被扣回。
            </p>
          </div>
        </section>

        <section v-for="g in GROUPS" :key="g.slot" class="box shop">
          <h3>{{ g.title }} <span class="muted">每样 {{ priceOf(g.slot) }} 枚</span></h3>
          <div class="items">
            <div v-for="item in bySlot(g.slot)" :key="item.id" :class="['item', { wearing: isWearing(item) }]">
              <div class="preview">
                <UserName v-if="g.slot === 'color'" :name="user.username" :user-style="sample({ color: key(item) })" />
                <span v-else-if="g.slot === 'icon'" class="big-icon" :style="iconStyle(key(item), 32)!"></span>
                <span v-else-if="g.slot === 'title'" class="title-chip">{{ item.label }}</span>
                <span v-else :class="['frame-sample', `coin-frame coin-frame-${key(item)}`]"></span>
              </div>
              <div class="label">{{ item.label }}</div>
              <n-button
                v-if="!item.owned"
                size="tiny"
                type="primary"
                :disabled="me.balance < item.price"
                :loading="busy === item.id"
                @click="buy(item)"
              >
                {{ me.balance < item.price ? `差 ${item.price - me.balance} 枚` : `买（${item.price}）` }}
              </n-button>
              <n-button v-else-if="isWearing(item)" size="tiny" :loading="busy === item.id" @click="wear(item, null)">
                摘下
              </n-button>
              <n-button v-else size="tiny" type="primary" secondary :loading="busy === item.id" @click="wear(item, item.id)">
                戴上
              </n-button>
            </div>
          </div>
        </section>

        <section class="box">
          <h3>金币记录</h3>
          <n-data-table
            :columns="columns"
            :data="ledger"
            :bordered="false"
            size="small"
            remote
            :pagination="pagination"
          />
        </section>
      </template>
    </n-spin>
  </main>
</template>

<script setup lang="ts">
import { computed, h, onMounted, reactive, ref } from "vue"
import { useMessage, type DataTableColumns } from "naive-ui"
import { Icon } from "../icons"
import { Coins } from "../api"
import UserName from "../components/game/UserName.vue"
import { iconStyle } from "../utils/coins"
import { parseTime } from "../utils/helper"
import { user } from "../store/user"
import type { CoinLedgerItem, CoinShopItem, CoinSlot, CoinsMe, UserStyle } from "../utils/type"

// 我的金币：余额、怎么赚、商店（买了直接戴上，能换着戴）、每一笔记录。后端 routes/coins.ts
const GROUPS: { slot: CoinSlot; title: string }[] = [
  { slot: "color", title: "名字颜色" },
  { slot: "icon", title: "名字图标" },
  { slot: "title", title: "称号" },
  { slot: "frame", title: "游戏封面边框" },
]
const PAGE_SIZE = 20

const message = useMessage()
const me = ref<CoinsMe | null>(null)
const busy = ref("")
const coinIcon = computed(() => iconStyle("coin", 28) ?? undefined)

const key = (item: CoinShopItem) => item.id.slice(item.id.indexOf(":") + 1)
const bySlot = (slot: CoinSlot) => me.value?.shop.filter((i) => i.slot === slot) ?? []
const priceOf = (slot: CoinSlot) => bySlot(slot)[0]?.price ?? 0
const isWearing = (item: CoinShopItem) => me.value?.wearing[item.slot] === item.id
const sample = (s: Partial<UserStyle>): UserStyle => ({ color: null, icon: null, title: null, frame: null, ...s })

async function load() {
  me.value = await Coins.me()
}

async function buy(item: CoinShopItem) {
  busy.value = item.id
  try {
    const res = await Coins.buy(item.id)
    if (me.value) {
      me.value.balance = res.balance
      me.value.wearing = res.wearing
      me.value.style = res.style
      item.owned = true
    }
    message.success(`买好了，已经戴上「${item.label}」`)
    loadLedger(1)
  } catch (err: any) {
    message.error(err.response?.data?.detail ?? "没买成，请重试")
  } finally {
    busy.value = ""
  }
}

async function wear(item: CoinShopItem, id: string | null) {
  busy.value = item.id
  try {
    const res = await Coins.wear(item.slot, id)
    if (me.value) {
      me.value.wearing = res.wearing
      me.value.style = res.style
    }
  } catch (err: any) {
    message.error(err.response?.data?.detail ?? "操作失败")
  } finally {
    busy.value = ""
  }
}

// ── 记录 ──

const ledger = ref<CoinLedgerItem[]>([])
const pagination = reactive({
  page: 1,
  pageSize: PAGE_SIZE,
  itemCount: 0,
  onChange: (p: number) => loadLedger(p),
})

async function loadLedger(page = pagination.page) {
  const res = await Coins.ledger({ page, page_size: PAGE_SIZE })
  ledger.value = res.items
  pagination.page = page
  pagination.itemCount = res.count
}

const columns: DataTableColumns<CoinLedgerItem> = [
  { title: "时间", key: "created", width: 120, render: (r) => parseTime(r.created, "M月D日 HH:mm") },
  {
    title: "金币",
    key: "amount",
    width: 70,
    render: (r) => h("b", { class: r.amount > 0 ? "plus" : r.amount < 0 ? "minus" : "zero" }, r.amount > 0 ? `+${r.amount}` : `${r.amount}`),
  },
  {
    title: "原因",
    key: "reason",
    render: (r) => (r.kind === "grant" && r.actor ? `老师 ${r.actor}：${r.reason}` : r.reason),
  },
]

onMounted(() => {
  load()
  loadLedger(1)
})
</script>

<style scoped>
.game-coins {
  max-width: 1100px;
  margin: 0 auto;
  padding: 16px 24px 40px;
}

.back {
  margin-bottom: 12px;
}

.box {
  padding: 16px;
  border: 1px solid var(--wp-line);
  border-radius: 10px;
  background: var(--wp-surface);
}

/* 上面一排三个格子在网格里，不加 */
section.box {
  margin-top: 16px;
}

h3 {
  margin: 0 0 10px;
  font-size: 15px;
}

.muted {
  color: var(--wp-muted);
  font-size: 12px;
  font-weight: 400;
}

.top {
  display: grid;
  grid-template-columns: 1fr 1fr 1.3fr;
  gap: 16px;
}

.wallet {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 12px;
}

.balance {
  display: flex;
  align-items: center;
  gap: 8px;
}

.coin {
  display: inline-block;
  background-repeat: no-repeat;
}

.balance .n {
  font-size: 36px;
  font-weight: 700;
  color: var(--wp-name-gold);
}

.unit,
.today {
  color: var(--wp-muted);
  font-size: 13px;
}

.today {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.look-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px;
}

.look-card:not(.coin-frame) {
  border: 1px solid var(--wp-line);
  border-radius: 10px;
}

.look-cover {
  width: 48px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  /* 封面是游戏画面，深浅主题都用深底 */
  background: #11141c;
  color: #8a93a6;
}

.look p {
  margin: 8px 0 0;
}

.rules ul {
  margin: 0;
  padding-left: 0;
  list-style: none;
  font-size: 13px;
  line-height: 1.9;
}

.rules b {
  display: inline-block;
  min-width: 34px;
  color: var(--wp-name-gold);
}

.rules p {
  margin: 6px 0 0;
}

.items {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(118px, 1fr));
  gap: 10px;
}

.item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 10px 6px;
  border: 1px solid var(--wp-line);
  border-radius: 8px;
}

.item.wearing {
  border-color: var(--wp-brand);
  background: var(--wp-brand-soft);
}

.preview {
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
}

.big-icon {
  display: inline-block;
  background-repeat: no-repeat;
}

.title-chip {
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--wp-line);
  color: var(--wp-muted);
  font-size: 12px;
  line-height: 20px;
}

.frame-sample {
  display: block;
  width: 48px;
  height: 34px;
  box-sizing: border-box;
}

.label {
  font-size: 12px;
}

:deep(.plus) {
  color: var(--wp-brand);
}

:deep(.minus) {
  color: var(--wp-bad);
}

:deep(.zero) {
  color: var(--wp-faint);
}

@media (max-width: 900px) {
  .top {
    grid-template-columns: 1fr;
  }
}
</style>
