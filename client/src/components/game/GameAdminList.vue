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
      <n-select
        v-model:value="status"
        :options="statusOptions"
        clearable
        placeholder="全部状态"
        size="small"
        style="width: 120px"
        @update:value="load(1)"
      />
      <n-input
        v-model:value="search"
        size="small"
        clearable
        placeholder="搜游戏名或作者"
        style="width: 180px"
        @keyup.enter="load(1)"
        @clear="load(1)"
      />
      <n-button size="small" @click="load(1)">查找</n-button>
      <span class="hint">最近改过的在前。没发布的草稿点开看到的是作者工作台里的当前代码</span>
    </n-flex>
    <n-data-table
      :columns="columns"
      :data="games"
      :loading="loading"
      :bordered="false"
      size="small"
      remote
      :pagination="pagination"
      :scroll-x="1000"
    />
  </div>
</template>

<script setup lang="ts">
import { h, onMounted, reactive, ref } from "vue"
import { RouterLink } from "vue-router"
import type { DataTableColumns } from "naive-ui"
import { Account, Game } from "../../api"
import { parseTime } from "../../utils/helper"
import type { GameAdminItem, GameStatus } from "../../utils/type"

const PAGE_SIZE = 20
const STATUS: Record<GameStatus, string> = { draft: "没发布", listed: "在大厅", taken_down: "已下架" }

const loading = ref(false)
const classname = ref<string | null>(null)
const classOptions = ref<{ label: string; value: string }[]>([])
const status = ref<GameStatus | null>(null)
const statusOptions = (Object.keys(STATUS) as GameStatus[]).map((value) => ({ label: STATUS[value], value }))
const search = ref("")
const games = ref<GameAdminItem[]>([])
const pagination = reactive({
  page: 1,
  pageSize: PAGE_SIZE,
  itemCount: 0,
  onChange: (p: number) => load(p),
})

async function load(page = pagination.page) {
  loading.value = true
  try {
    const res = await Game.adminGames({
      classname: classname.value ?? undefined,
      status: status.value ?? undefined,
      search: search.value.trim() || undefined,
      page,
      page_size: PAGE_SIZE,
    })
    games.value = res.items
    pagination.page = page
    pagination.itemCount = res.count
  } finally {
    loading.value = false
  }
}

const time = (v: string | null) => (v ? parseTime(v, "M月D日 HH:mm") : "—")

const columns: DataTableColumns<GameAdminItem> = [
  {
    title: "游戏",
    key: "title",
    minWidth: 160,
    render: (g) => h(RouterLink, { to: { name: "game", params: { display: g.display } }, target: "_blank" }, () => g.title),
  },
  { title: "作者", key: "author", width: 140, ellipsis: { tooltip: true } },
  { title: "班级", key: "classname", width: 100, ellipsis: { tooltip: true } },
  { title: "状态", key: "status", width: 80, render: (g) => STATUS[g.status] },
  { title: "版本", key: "latest_version", width: 60, render: (g) => g.latest_version || "—" },
  { title: "玩过", key: "play_count", width: 60 },
  {
    title: "评分",
    key: "rating",
    width: 120,
    render: (g) => (g.rating === null ? "—" : `${g.rating}（${g.rating_count} 人）`),
  },
  { title: "最近发布", key: "last_published", width: 130, render: (g) => time(g.last_published) },
  { title: "最近改动", key: "modified", width: 130, render: (g) => time(g.modified) },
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
