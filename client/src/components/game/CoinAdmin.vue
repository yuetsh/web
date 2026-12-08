<template>
  <div>
    <n-flex style="margin-bottom: 8px" align="center">
      <n-select
        v-model:value="classname"
        :options="classOptions"
        clearable
        placeholder="全部班级"
        size="small"
        style="width: 160px"
        @update:value="load(1)"
      />
      <n-input
        v-model:value="search"
        size="small"
        clearable
        placeholder="搜名字"
        style="width: 160px"
        @keyup.enter="load(1)"
        @clear="load(1)"
      />
      <n-button size="small" @click="load(1)">查找</n-button>
      <span class="hint">余额从多到少。发现互刷，点“记录”看金币从哪来，再“加减”扣回</span>
    </n-flex>
    <n-data-table
      :columns="columns"
      :data="users"
      :loading="loading"
      :bordered="false"
      size="small"
      remote
      :pagination="pagination"
    />

    <n-modal
      v-model:show="showLedger"
      preset="card"
      :title="`${target?.username ?? ''} 的金币记录（余额 ${ledgerBalance}）`"
      style="width: 680px; max-width: calc(100vw - 32px)"
    >
      <n-data-table
        :columns="ledgerColumns"
        :data="ledger"
        :bordered="false"
        size="small"
        remote
        :pagination="ledgerPagination"
        max-height="60vh"
      />
    </n-modal>

    <n-modal
      v-model:show="showAdjust"
      preset="card"
      :title="`给 ${target?.username ?? ''} 加减金币`"
      style="width: 420px; max-width: calc(100vw - 32px)"
    >
      <n-form label-placement="top">
        <n-form-item label="多少（扣就写负数）">
          <n-input-number v-model:value="amount" :min="-1000" :max="1000" :step="5" style="width: 100%" />
        </n-form-item>
        <n-form-item label="原因（学生会看到）">
          <n-input v-model:value="reason" maxlength="100" show-count placeholder="例如：课堂展示做得好；和同学互刷评分" />
        </n-form-item>
      </n-form>
      <template #footer>
        <n-flex justify="flex-end">
          <n-button @click="showAdjust = false">取消</n-button>
          <n-button type="primary" :disabled="!amount || !reason.trim()" :loading="adjusting" @click="confirmAdjust">
            {{ (amount ?? 0) < 0 ? `扣 ${-(amount ?? 0)} 枚` : `加 ${amount ?? 0} 枚` }}
          </n-button>
        </n-flex>
      </template>
    </n-modal>
  </div>
</template>

<script setup lang="ts">
import { h, onMounted, reactive, ref } from "vue"
import { NButton, NFlex, useMessage, type DataTableColumns } from "naive-ui"
import { Account, Coins } from "../../api"
import { parseTime } from "../../utils/helper"
import type { CoinLedgerItem, CoinUser } from "../../utils/type"

// 老师看学生的金币：余额、每一笔记录，加减金币（要写原因）。后端 routes/coins.ts
const PAGE_SIZE = 20
const KINDS: Record<string, string> = {
  play: "新玩家",
  rating: "被打分",
  helpful: "留言有用",
  badge: "徽章",
  featured: "老师推荐",
  grant: "老师加减",
  buy: "买东西",
}

const message = useMessage()
const loading = ref(false)
const classname = ref<string | null>(null)
const classOptions = ref<{ label: string; value: string }[]>([])
const search = ref("")
const users = ref<CoinUser[]>([])
const pagination = reactive({
  page: 1,
  pageSize: PAGE_SIZE,
  itemCount: 0,
  onChange: (p: number) => load(p),
})

async function load(page = pagination.page) {
  loading.value = true
  try {
    const res = await Coins.users({
      classname: classname.value ?? undefined,
      search: search.value.trim() || undefined,
      page,
      page_size: PAGE_SIZE,
    })
    users.value = res.items
    pagination.page = page
    pagination.itemCount = res.count
  } finally {
    loading.value = false
  }
}

const target = ref<CoinUser | null>(null)

// ── 记录 ──

const showLedger = ref(false)
const ledger = ref<CoinLedgerItem[]>([])
const ledgerBalance = ref(0)
const ledgerPagination = reactive({
  page: 1,
  pageSize: PAGE_SIZE,
  itemCount: 0,
  onChange: (p: number) => loadLedger(p),
})

async function loadLedger(page: number) {
  if (!target.value) return
  const res = await Coins.userLedger(target.value.id, { page, page_size: PAGE_SIZE })
  ledger.value = res.items
  ledgerBalance.value = res.balance
  ledgerPagination.page = page
  ledgerPagination.itemCount = res.count
}

function openLedger(u: CoinUser) {
  target.value = u
  ledger.value = []
  showLedger.value = true
  loadLedger(1)
}

const ledgerColumns: DataTableColumns<CoinLedgerItem> = [
  { title: "时间", key: "created", width: 110, render: (r) => parseTime(r.created, "M月D日 HH:mm") },
  { title: "金币", key: "amount", width: 60, render: (r) => (r.amount > 0 ? `+${r.amount}` : `${r.amount}`) },
  { title: "类型", key: "kind", width: 80, render: (r) => KINDS[r.kind] ?? r.kind },
  { title: "原因", key: "reason", render: (r) => (r.actor ? `${r.reason}（${r.actor}）` : r.reason) },
]

// ── 加减 ──

const showAdjust = ref(false)
const amount = ref<number | null>(10)
const reason = ref("")
const adjusting = ref(false)

function openAdjust(u: CoinUser) {
  target.value = u
  amount.value = 10
  reason.value = ""
  showAdjust.value = true
}

async function confirmAdjust() {
  if (!target.value || !amount.value) return
  adjusting.value = true
  try {
    const res = await Coins.adjust(target.value.id, amount.value, reason.value.trim())
    message.success(`${target.value.username} 现在有 ${res.balance} 枚`)
    showAdjust.value = false
    load()
  } catch (err: any) {
    message.error(err.response?.data?.detail ?? "操作失败")
  } finally {
    adjusting.value = false
  }
}

const columns: DataTableColumns<CoinUser> = [
  { title: "名字", key: "username" },
  { title: "班级", key: "classname", width: 120 },
  { title: "余额", key: "balance", width: 80 },
  { title: "一共赚了", key: "earned", width: 90 },
  {
    title: "",
    key: "actions",
    width: 150,
    render: (u) =>
      h(NFlex, { size: 6 }, () => [
        h(NButton, { size: "tiny", onClick: () => openLedger(u) }, () => "记录"),
        h(NButton, { size: "tiny", onClick: () => openAdjust(u) }, () => "加减"),
      ]),
  },
]

onMounted(async () => {
  load(1)
  try {
    classOptions.value = (await Account.listClasses()).map((c) => ({ label: c, value: c }))
  } catch {
    // 拿不到班级就只能搜名字
  }
})
</script>

<style scoped>
.hint {
  color: var(--wp-muted);
  font-size: 12px;
}
</style>
