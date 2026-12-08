<template>
  <span class="user-name">
    <span v-if="icon" class="icon" :style="icon" aria-hidden="true"></span>
    <b :class="['name', userStyle?.color && `c-${userStyle.color}`]">{{ name }}</b>
    <span v-if="userStyle?.title && !noTitle" class="title">{{ userStyle.title }}</span>
  </span>
</template>

<script setup lang="ts">
import { computed } from "vue"
import { iconStyle } from "../../utils/coins"
import type { UserStyle } from "../../utils/type"

// 游戏板块里的名字：带上用金币换的颜色、像素图标、称号（后端 services/coins.ts）
const props = defineProps<{ name: string; userStyle?: UserStyle | null; noTitle?: boolean }>()
const icon = computed(() => iconStyle(props.userStyle?.icon))
</script>

<style scoped>
.user-name {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.icon {
  flex: none;
  display: inline-block;
  background-repeat: no-repeat;
}

.name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.c-red {
  color: var(--wp-name-red);
}
.c-orange {
  color: var(--wp-name-orange);
}
.c-gold {
  color: var(--wp-name-gold);
}
.c-green {
  color: var(--wp-name-green);
}
.c-blue {
  color: var(--wp-name-blue);
}
.c-purple {
  color: var(--wp-name-purple);
}
.c-pink {
  color: var(--wp-name-pink);
}

.title {
  flex: none;
  padding: 0 6px;
  border-radius: 999px;
  border: 1px solid var(--wp-line);
  color: var(--wp-muted);
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
}
</style>
