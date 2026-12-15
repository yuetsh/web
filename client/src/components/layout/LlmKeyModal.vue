<template>
  <n-modal
    v-model:show="llmKeyModal"
    preset="card"
    title="我的 AI key"
    style="width: 480px; max-width: calc(100vw - 32px)"
    @after-enter="load"
  >
    <n-spin :show="loading">
      <p v-if="status && !status.enabled" class="hint">老师还没开放这个功能，现在都用学校的 key。</p>
      <template v-else-if="status">
        <p class="hint">
          填上自己的 DeepSeek key 以后，你用 AI 的花费都从你自己的账户扣，不用学校的。key 在
          DeepSeek 开放平台（platform.deepseek.com）的“API keys”里创建，账户要先充值。
        </p>

        <div v-if="status.key" class="current">
          <div>
            正在用你自己的 key：<code>{{ status.key.tail }}</code>
          </div>
          <div v-if="status.balance" class="balance">
            余额
            <span v-for="b in status.balance.balances" :key="b.currency">{{ b.total }} {{ b.currency }}</span>
            <span v-if="!status.balance.available" class="warn">（不够用了）</span>
          </div>
          <div v-else class="muted">查不到余额</div>
        </div>
        <div v-else class="current muted">还没填，现在用的是学校的 key</div>

        <n-input
          v-model:value="input"
          type="password"
          show-password-on="click"
          :placeholder="status.key ? '换一个 key：sk-…' : 'sk-…'"
          :input-props="{ autocomplete: 'off' }"
          @keyup.enter="save"
        />
        <p class="hint small">保存前会先用这个 key 查一次余额，查得到才保存。保存后网站不会再把完整的 key 显示出来。</p>
      </template>
    </n-spin>
    <template #footer>
      <n-flex justify="space-between">
        <n-popconfirm v-if="status?.key" @positive-click="remove">
          <template #trigger>
            <n-button type="error" ghost :disabled="saving">删掉，改用学校的</n-button>
          </template>
          删掉以后用学校的 key，确定吗？
        </n-popconfirm>
        <span v-else />
        <n-flex>
          <n-button @click="llmKeyModal = false">关闭</n-button>
          <n-button
            v-if="status?.enabled"
            type="primary"
            :loading="saving"
            :disabled="!input.trim()"
            @click="save"
          >
            保存
          </n-button>
        </n-flex>
      </n-flex>
    </template>
  </n-modal>
</template>

<script setup lang="ts">
import { ref } from "vue"
import { useMessage } from "naive-ui"
import { Account } from "../../api"
import { llmKeyModal } from "../../store/modal"
import type { LlmKeyStatus } from "../../utils/type"

const message = useMessage()
const status = ref<LlmKeyStatus | null>(null)
const loading = ref(false)
const saving = ref(false)
const input = ref("")

async function load() {
  input.value = ""
  loading.value = true
  try {
    status.value = await Account.llmKey()
  } finally {
    loading.value = false
  }
}

async function save() {
  const key = input.value.trim()
  if (!key || saving.value) return
  saving.value = true
  try {
    status.value = await Account.setLlmKey(key)
    input.value = ""
    message.success("保存好了，之后用 AI 都用你自己的 key")
  } catch (err: any) {
    message.error(err.response?.data?.detail ?? "保存失败")
  } finally {
    saving.value = false
  }
}

async function remove() {
  saving.value = true
  try {
    await Account.deleteLlmKey()
    message.success("已删除，之后用学校的 key")
    await load()
  } finally {
    saving.value = false
  }
}
</script>

<style scoped>
.hint {
  margin: 0 0 12px;
  color: var(--wp-muted);
  font-size: 13px;
  line-height: 1.6;
}

.hint.small {
  margin: 8px 0 0;
  font-size: 12px;
}

.current {
  margin-bottom: 12px;
  padding: 10px 12px;
  border: 1px solid var(--wp-line);
  border-radius: 6px;
  font-size: 13px;
}

.balance span + span {
  margin-left: 8px;
}

.muted {
  color: var(--wp-muted);
}

.warn {
  color: var(--wp-bad);
}
</style>
