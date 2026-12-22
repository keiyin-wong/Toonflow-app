<template>
  <div v-if="status" class="replyStatus" :class="{ stalled: status.stalled }" role="status">
    <icon-loader-2 class="spinning" :size="14" aria-hidden="true" />
    <span>{{ status.label }}… {{ status.seconds }} 秒</span>
    <span v-if="status.stalled" class="stallHint">很久没有新动静，可能卡住了，可以停止后重发</span>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from "vue";
import { IconLoader2 } from "@tabler/icons-vue";
import type { AgentMessage } from "../types";

/** 生成中的回复底部：正在等什么、等了几秒；工具已完成、模型还没回下一步时也看得出它在不在动。 */
const { message } = defineProps<{ message: AgentMessage }>();
const mountedAt = Date.now();
const now = ref(Date.now());
const timer = setInterval(() => { now.value = Date.now(); }, 1000);
onBeforeUnmount(() => clearInterval(timer));

// 模型超过 2 分钟没有任何输出算可疑；工具（导出、ffmpeg）本来就可能跑很久，放宽到 10 分钟。
const modelStallSeconds = 120;
const toolStallSeconds = 600;

const status = computed(() => {
  const parts = message.parts ?? [];
  // 还没有任何内容时有自带的加载动画。
  if (!parts.some(part => part.type === "tool" || part.content)) return;
  const seconds = Math.max(0, Math.floor((now.value - (message.activityAt ?? mountedAt)) / 1000));
  const running = parts.findLast(part => part.type === "tool" && part.tool.status === "running");
  if (running?.type === "tool") {
    // 等用户回答、子 Agent 自己有进度，不算卡住。
    if (running.tool.question) return;
    const subAgent = running.tool.name === "subAgent";
    return { label: `${subAgent ? "子 Agent 工作中" : `${running.tool.name || "工具"} 执行中`}`, seconds, stalled: !subAgent && seconds >= toolStallSeconds };
  }
  const last = parts.at(-1);
  // 文字或思考正在往外流时不打扰。
  if (last?.type !== "tool" && seconds < 3) return;
  return { label: last?.type === "thinking" ? "思考中" : "等待模型回复", seconds, stalled: seconds >= modelStallSeconds };
});
</script>

<style scoped lang="scss">
.replyStatus {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  color: var(--el-text-color-secondary);
  font-size: 12px;

  .spinning { animation: spin 1s linear infinite; }
  .stallHint { color: var(--el-color-warning); }
  &.stalled { color: var(--el-color-warning); }
}

@keyframes spin { to { transform: rotate(360deg); } }
</style>
