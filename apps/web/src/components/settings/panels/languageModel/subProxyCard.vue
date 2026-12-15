<template>
  <el-card v-if="status" class="subProxyCard" shadow="never">
    <div class="subProxyHeader">
      <div class="subProxyTitle">
        <el-text tag="strong">本机订阅（Claude / Gemini / Codex / Antigravity）</el-text>
        <el-tag v-if="status.provider" size="small" type="success" effect="plain">已添加</el-tag>
      </div>
      <el-space wrap>
        <el-button text :icon="IconRefresh" :loading="checking || querying" @click="check">重新检测</el-button>
        <el-button v-if="status.running" type="primary" plain :loading="adding" :disabled="!anyReady" @click="add">
          <template v-if="status.provider">补充新登录的模型</template>
          <template v-else>添加本机订阅模型</template>
        </el-button>
      </el-space>
    </div>
    <el-text v-if="!status.running" class="subProxyNote" size="small" type="info">
      没有检测到本机订阅代理。桌面版会随应用自动启动它；网页版需要自己运行 claude-sub-proxy。
    </el-text>
    <template v-else>
      <el-text class="subProxyNote" size="small" type="info">
        用你自己电脑上已登录的 Claude Code、Gemini CLI 等订阅账号，不需要 API Key。没装或没登录的按下面的步骤做，做完点「重新检测」。
      </el-text>
      <el-text v-if="status.legacy" class="subProxyNote" size="small" type="warning">代理版本较旧，检测不到登录状态，可以直接添加试用。</el-text>
      <ul v-else class="subProxyRows">
        <li v-for="row in rows" :key="row.name" class="subProxyRow">
          <component :is="row.ready ? IconCircleCheck : IconCircleDashed" class="rowIcon" :class="{ ready: row.ready }" :size="16" aria-hidden="true" />
          <div class="rowText">
            <el-text tag="strong" size="small">{{ row.name }}</el-text>
            <el-text size="small" :type="row.ready ? 'success' : 'info'">{{ row.state }}</el-text>
            <el-text v-if="!row.ready" class="rowHelp" size="small" type="info">{{ row.help }}</el-text>
            <template v-if="row.quota">
              <el-text v-if="querying" size="small" type="info">正在查询额度…</el-text>
              <el-text v-else-if="!row.quota.length" size="small" type="info">暂无额度数据</el-text>
              <template v-else>
                <el-text v-for="(item, index) in row.quota" :key="index" size="small" :type="item.remaining === 0 ? 'warning' : 'info'">
                  {{ item.name }} {{ item.window }} · {{ t`剩余 ${Number(item.remaining.toFixed(2))}%` }}
                  <template v-if="item.reset"> · {{ t`${new Date(item.reset).toLocaleString()} 重置` }}</template>
                </el-text>
              </template>
            </template>
          </div>
        </li>
      </ul>
    </template>
  </el-card>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { t } from "@toonflow/i18n/vue";
import { IconCircleCheck, IconCircleDashed, IconRefresh } from "@tabler/icons-vue";
import { addSubProxyProvider, readSubProxyStatus, readSubProxyQuota, type SubProxyQuota, type SubProxyAddResult, type SubProxyStatus } from "@/lib/subProxy";

const status = ref<SubProxyStatus>();
const checking = ref(false);
const adding = ref(false);
const quota = ref<SubProxyQuota>({});
const querying = ref(false);
let checkId = 0;

const claudeReady = computed(() => !!status.value?.claude?.installed && !!status.value.claude.loggedIn);
const anyReady = computed(() => !!status.value?.legacy || claudeReady.value || !!status.value?.agy?.installed);
const rows = computed(() => {
  const value = status.value;
  if (!value) return [];
  const claude = value.claude;
  const geminiSetUp = value.gemini?.ready ?? value.gemini?.loggedIn;
  const geminiState = !value.gemini?.loggedIn ? t`未登录` : !geminiSetUp ? t`已登录，Gemini CLI 还没完成初始化` : claudeReady.value ? t`已登录` : t`已登录，还需要 Claude Code`;
  const codexState = value.codex?.loggedIn ? claudeReady.value ? t`已登录` : t`已登录，还需要 Claude Code` : t`未登录`;
  return [
    {
      name: t`Claude Code（Claude Pro / Max 订阅）`, ready: claudeReady.value,
      state: claudeReady.value ? t`已安装并登录` : claude?.installed ? t`已安装，未登录` : t`未安装`,
      help: claude?.installed
        ? t`打开 PowerShell 运行 claude，按提示用 Claude 账号登录一次。`
        : t`打开 PowerShell 运行 ${"irm https://claude.ai/install.ps1 | iex"} 安装，再运行 claude 用 Claude Pro / Max 账号登录。Gemini、Codex 模型也要靠它运行。`,
    },
    {
      name: t`Gemini CLI（Google 账号）`, ready: claudeReady.value && !!geminiSetUp, state: geminiState,
      help: !value.gemini?.loggedIn
        ? t`先装 Node.js，再运行 ${"npm install -g @google/gemini-cli"}，然后运行 gemini 用 Google 账号登录。`
        : !geminiSetUp ? t`在 PowerShell 运行 gemini，按提示完成首次设置并发一句话试试；公司或 Workspace 账号还要设置 GOOGLE_CLOUD_PROJECT。` : t`先按第一项装好并登录 Claude Code。`,
    },
    {
      name: t`Codex（ChatGPT 订阅）`, ready: claudeReady.value && !!value.codex?.loggedIn, state: codexState, quota: value.codex?.loggedIn ? quota.value.codex ?? [] : undefined,
      help: value.codex?.loggedIn ? t`先按第一项装好并登录 Claude Code。` : t`先装 Node.js，再运行 ${"npm install -g @openai/codex"}，然后运行 codex 登录 ChatGPT 账号。`,
    },
    {
      name: t`Antigravity（Google AI Pro / Ultra 订阅）`, ready: !!value.agy?.installed, quota: value.agy?.installed ? quota.value.agy ?? [] : undefined,
      state: value.agy?.installed ? t`已安装` : t`未安装`,
      help: t`安装 Google Antigravity 并用 Google AI Pro / Ultra 账号登录。`,
    },
  ];
});

const reasons: Record<NonNullable<SubProxyAddResult["reason"]>, () => string> = {
  done: () => t`已自动添加过`,
  noProxy: () => t`没有检测到本机订阅代理`,
  exists: () => t`已有本机订阅供应商`,
  noModels: () => t`这台电脑上还没有登录好的 Claude Code、Gemini CLI 或 Antigravity`,
  allAdded: () => t`模型都已添加`,
};

async function check() {
  const id = ++checkId;
  checking.value = true;
  querying.value = false;
  quota.value = {};
  try {
    const result = await readSubProxyStatus();
    if (id !== checkId) return;
    status.value = result;
    if (result.running && (result.codex?.loggedIn || result.agy?.installed)) {
      querying.value = true;
      checking.value = false;
      const data = await readSubProxyQuota().catch(() => ({}));
      if (id === checkId) quota.value = data;
    }
  } catch {
    if (id === checkId) status.value = { running: false, provider: null };
  } finally {
    if (id === checkId) {
      checking.value = false;
      querying.value = false;
    }
  }
}

async function add() {
  adding.value = true;
  try {
    const result = await addSubProxyProvider();
    if (result.changed) ElMessage.success(result.added ? t`已添加 ${result.added} 个本机订阅模型` : t`已更新本机订阅模型的上下文窗口`);
    else ElMessage.info(result.reason ? reasons[result.reason]() : t`没有可添加的模型`);
    await check();
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error));
  } finally {
    adding.value = false;
  }
}

onMounted(check);
</script>

<style lang="scss" scoped>
.subProxyCard {
  .subProxyHeader { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
  .subProxyTitle { display: flex; gap: 8px; align-items: center; }
  .subProxyNote { display: block; margin-top: 6px; line-height: 1.6; }
  .subProxyRows { display: flex; flex-direction: column; gap: 8px; padding: 0; margin: 10px 0 0; list-style: none; }
  .subProxyRow { display: flex; gap: 8px; align-items: flex-start; }
  .rowIcon { flex: none; margin-top: 2px; color: var(--el-text-color-placeholder); &.ready { color: var(--el-color-success); } }
  .rowText { display: flex; flex-direction: column; gap: 2px; align-items: flex-start; min-width: 0; }
  .rowHelp { line-height: 1.5; word-break: break-word; }
}
</style>
