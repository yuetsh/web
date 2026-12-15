<template>
  <div class="usage">
    <header class="head">
      <div>
        <h2>AI 花费</h2>
        <p class="sub">
          每次调用 AI 记下用的 token，按峰谷价格算钱（北京时间工作日 9–12、14–18 点是高峰，其余时间是空闲时段，价格 ×{{
            prices?.offpeak_factor ?? 0.5
          }}）。
          学生中途点了停止或断网的那次记不到，所以会比 DeepSeek 实际扣的略少。
          开始记账以前的花费是照着聊天记录估算的（思考用的 token 没存下来，只能按倍数估），只能当个大概
        </p>
      </div>
      <div class="balance">
        <span class="label">DeepSeek 余额</span>
        <span v-if="balanceError" class="muted">{{ balanceError }}</span>
        <template v-else-if="balance?.configured">
          <span v-for="b in balance.balances" :key="b.currency" class="value">{{ b.total }} {{ b.currency }}</span>
          <span v-if="!balance.available" class="warn">余额不够用了</span>
        </template>
        <span v-else-if="balance" class="muted">没配置 key</span>
        <span v-else class="muted">…</span>
      </div>
    </header>

    <n-flex align="center" style="margin-bottom: 16px">
      <n-radio-group v-model:value="preset" size="small" @update:value="applyPreset">
        <n-radio-button value="today">今天</n-radio-button>
        <n-radio-button value="7">最近 7 天</n-radio-button>
        <n-radio-button value="30">最近 30 天</n-radio-button>
        <n-radio-button value="all">全部</n-radio-button>
      </n-radio-group>
      <n-date-picker
        v-model:formatted-value="range"
        type="daterange"
        value-format="yyyy-MM-dd"
        size="small"
        :clearable="false"
        style="width: 240px"
        @update:formatted-value="onPickRange"
      />
    </n-flex>

    <n-spin :show="loading">
      <template v-if="data">
        <div class="tiles">
          <div class="tile">
            <div class="tile-label">花了</div>
            <div class="tile-value">{{ money(data.total.cost) }}</div>
            <div v-if="data.total.estimated_cost" class="tile-note">
              其中 {{ money(data.total.estimated_cost) }} 是估算的
            </div>
          </div>
          <div class="tile">
            <div class="tile-label">其中高峰时段</div>
            <div class="tile-value">{{ money(data.total.peak_cost) }}</div>
            <div class="tile-note">{{ percent(data.total.peak_cost, data.total.cost) }}</div>
          </div>
          <div class="tile">
            <div class="tile-label">调用次数</div>
            <div class="tile-value">{{ data.total.calls.toLocaleString() }}</div>
          </div>
          <div class="tile">
            <div class="tile-label">输出 token</div>
            <div class="tile-value">{{ tokens(data.total.output) }}</div>
            <div class="tile-note">其中思考 {{ percent(data.total.reasoning, data.total.output) }}</div>
          </div>
        </div>
        <p class="prices">
          <template v-if="data.own_key.calls">
            另外学生用自己的 key 调用了 {{ data.own_key.calls }} 次，花了 {{ money(data.own_key.cost) }}，不算在上面。
          </template>
          单价（高峰时段，每百万 token）：输入命中缓存 {{ data.currency }}{{ data.prices.cacheHit }}，没命中
          {{ data.currency }}{{ data.prices.cacheMiss }}，输出 {{ data.currency }}{{ data.prices.output }}。改单价在服务器的
          .env 里
        </p>

        <n-tabs type="line" animated>
          <n-tab-pane name="purpose" tab="按用途">
            <n-data-table :columns="purposeColumns" :data="data.by_purpose" :bordered="false" size="small" />
          </n-tab-pane>
          <n-tab-pane name="day" tab="按天">
            <n-data-table :columns="dayColumns" :data="data.by_day" :bordered="false" size="small" />
          </n-tab-pane>
          <n-tab-pane name="class" tab="按班级">
            <n-data-table :columns="classColumns" :data="data.by_class" :bordered="false" size="small" />
          </n-tab-pane>
          <n-tab-pane name="user" tab="花得最多的学生">
            <n-data-table :columns="userColumns" :data="data.by_user" :bordered="false" size="small" />
          </n-tab-pane>
          <n-tab-pane name="task" tab="花得最多的任务">
            <n-data-table :columns="taskColumns" :data="data.by_task" :bordered="false" size="small" />
          </n-tab-pane>
        </n-tabs>
      </template>
    </n-spin>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue"
import type { DataTableColumns } from "naive-ui"
import { Usage } from "../api"
import type { UsageBalance, UsagePurpose, UsageSummary, UsageSums } from "../utils/type"

const PURPOSES: Record<UsagePurpose, string> = {
  chat: "生成代码",
  guidance: "帮我写清楚",
  classify: "提示词分类",
  game_notes: "游戏更新说明",
}
const TASK_TYPES: Record<string, string> = { tutorial: "教程", challenge: "挑战", creation: "创作", game: "游戏" }

const loading = ref(false)
const data = ref<UsageSummary | null>(null)
const prices = computed(() => data.value?.prices)
const balance = ref<UsageBalance | null>(null)
const balanceError = ref("")

// 北京时间的日期
const beijingDate = (offsetDays = 0) =>
  new Date(Date.now() + 8 * 3600_000 - offsetDays * 86_400_000).toISOString().slice(0, 10)
type Preset = "today" | "7" | "30" | "all"
const preset = ref<Preset | null>("7")
const range = ref<[string, string]>([beijingDate(6), beijingDate()])

// “全部”从很早开始，包括按聊天记录补估的
function applyPreset(p: Preset) {
  const from = p === "all" ? "2020-01-01" : beijingDate(p === "today" ? 0 : Number(p) - 1)
  range.value = [from, beijingDate()]
  load()
}

function onPickRange() {
  preset.value = null
  load()
}

async function load() {
  loading.value = true
  try {
    data.value = await Usage.summary({ from: range.value[0], to: range.value[1] })
  } finally {
    loading.value = false
  }
}

async function loadBalance() {
  try {
    balance.value = await Usage.balance()
  } catch (err: any) {
    balanceError.value = err.response?.data?.detail ?? "查不到"
  }
}

const money = (v: number) => {
  const cur = data.value?.currency ?? ""
  return `${cur}${v < 1 ? v.toFixed(4) : v.toFixed(2)}`
}
const tokens = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n)
const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—")

// 每张表后面都是这几列
function sumColumns<T extends UsageSums>(): DataTableColumns<T> {
  return [
    { title: "花费", key: "cost", width: 110, render: (r) => money(r.cost) },
    {
      title: "其中估算",
      key: "estimated_cost",
      width: 100,
      render: (r) => (r.estimated_cost ? money(r.estimated_cost) : "—"),
    },
    { title: "占比", key: "share", width: 70, render: (r) => percent(r.cost, data.value?.total.cost ?? 0) },
    { title: "次数", key: "calls", width: 80 },
    { title: "每次", key: "per", width: 100, render: (r) => (r.calls ? money(r.cost / r.calls) : "—") },
    { title: "输入（命中缓存）", key: "cache_hit", width: 130, render: (r) => tokens(r.cache_hit) },
    { title: "输入（没命中）", key: "cache_miss", width: 120, render: (r) => tokens(r.cache_miss) },
    { title: "输出", key: "output", width: 90, render: (r) => tokens(r.output) },
    { title: "其中思考", key: "reasoning", width: 90, render: (r) => tokens(r.reasoning) },
  ]
}

const purposeColumns: DataTableColumns<UsageSummary["by_purpose"][number]> = [
  { title: "用途", key: "purpose", render: (r) => PURPOSES[r.purpose] ?? r.purpose },
  ...sumColumns(),
]
const dayColumns: DataTableColumns<UsageSummary["by_day"][number]> = [
  { title: "日期", key: "date", width: 110 },
  ...sumColumns(),
]
const classColumns: DataTableColumns<UsageSummary["by_class"][number]> = [
  {
    title: "班级",
    key: "classname",
    render: (r) => (r.classname === null ? "已删除的人" : r.classname || "老师（没有班级）"),
  },
  ...sumColumns(),
]
const userColumns: DataTableColumns<UsageSummary["by_user"][number]> = [
  { title: "学生", key: "username", width: 110 },
  { title: "班级", key: "classname", width: 100 },
  ...sumColumns(),
]
const taskColumns: DataTableColumns<UsageSummary["by_task"][number]> = [
  { title: "任务", key: "title", render: (r) => `${TASK_TYPES[r.task_type] ?? r.task_type} ${r.display}・${r.title}` },
  ...sumColumns(),
]

onMounted(() => {
  load()
  loadBalance()
})
</script>

<style scoped>
.usage {
  max-width: 1200px;
  padding: 20px 24px 40px;
}

.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 24px;
  margin-bottom: 16px;
}

h2 {
  margin: 0;
  font-size: 20px;
}

.sub {
  margin: 4px 0 0;
  color: var(--wp-muted);
  font-size: 13px;
  max-width: 720px;
}

.balance {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}

.balance .label {
  color: var(--wp-muted);
  font-size: 12px;
}

.balance .value {
  font-size: 20px;
  font-weight: 600;
}

.muted {
  color: var(--wp-muted);
}

.warn {
  color: var(--wp-bad);
  font-size: 12px;
}

.tiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.tile {
  padding: 12px 16px;
  border: 1px solid var(--wp-line);
  border-radius: 8px;
  background: var(--wp-surface);
}

.tile-label {
  color: var(--wp-muted);
  font-size: 12px;
}

.tile-value {
  font-size: 24px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.tile-note {
  color: var(--wp-muted);
  font-size: 12px;
}

.prices {
  margin: 8px 0 12px;
  color: var(--wp-muted);
  font-size: 12px;
}
</style>
