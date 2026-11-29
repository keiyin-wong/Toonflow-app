<template>
  <div class="vocalPanel">
    <el-card class="installCard" shadow="never">
      <div class="componentHeader">
        <div class="componentTitle">
          <h3><icon-microphone :size="18" aria-hidden="true" />人声分离</h3>
          <el-tag :type="statusError ? 'danger' : busy ? 'info' : inUse ? 'success' : ready ? 'primary' : 'warning'">
            {{ statusError ? '检测失败' : busy ? '正在安装' : inUse ? '已启用' : ready ? '已安装，未启用' : '未安装' }}
          </el-tag>
        </div>
        <el-button :icon="IconRefresh" :loading="loading" :disabled="busy || submitting" @click="refreshStatus()">重新检测</el-button>
      </div>
      <p class="introduction">把一段音频或视频的声音分成「人声」和「伴奏」，在本机运行，不扣费。安装后在音频节点选模型「人声分离」即可使用（供应商：GPT-SoVITS（本地））。</p>
      <el-alert v-if="statusError" :title="statusError" type="error" :closable="false" showIcon />
      <el-alert v-if="status && !status.supported" title="一键安装目前只支持 Windows（x64）。" type="warning" :closable="false" showIcon />

      <div class="fieldHeader">安装位置</div>
      <div class="actions">
        <el-input v-model="directory" :disabled="busy || submitting" placeholder="选择或填写一个文件夹" aria-label="安装位置" @change="refreshStatus()" />
        <el-button :icon="IconFolder" :disabled="busy || submitting" @click="chooseDirectory">选择文件夹</el-button>
      </div>
      <p class="description">需要约 {{ device === 'cuda' ? '5' : '1.4' }} GB 空间。已经装有完整 GPT-SoVITS 的，选它的文件夹即可直接使用，不用再装。</p>

      <div class="fieldHeader">运行方式</div>
      <el-radio-group v-model="device" :disabled="busy || submitting" @change="deviceChosen = true">
        <el-radio value="cuda">显卡（NVIDIA，约 5 GB，快）</el-radio>
        <el-radio value="cpu">CPU（约 1.4 GB，慢约 15 倍：10 秒素材约 2～3 分钟）</el-radio>
      </el-radio-group>
      <p v-if="status" class="description">{{ status.gpu ? '已检测到 NVIDIA 显卡，建议选「显卡」。' : '没有检测到 NVIDIA 显卡，建议选「CPU」。' }}</p>

      <div class="actions">
        <el-button v-if="ready && !inUse" type="primary" :icon="IconCheck" :disabled="busy || submitting" @click="useDirectory">使用此文件夹</el-button>
        <el-button type="primary" :plain="ready" :icon="IconDownload" :loading="submitting || busy" :disabled="!canInstall" @click="submit('install')">
          {{ busy ? '正在安装' : install.phase === 'error' ? '重试安装' : ready ? '重新安装' : '一键安装' }}
        </el-button>
        <el-button v-if="busy" :disabled="submitting" @click="submit('cancel')">取消</el-button>
      </div>

      <div v-if="install.phase !== 'idle'" class="progress" aria-live="polite">
        <div class="progressHeader">
          <span>{{ install.phase === 'running' ? `${install.step}/${install.steps} ${install.label}` : phaseLabels[install.phase] }}</span>
          <span v-if="busy && install.total">{{ formatBytes(install.received) }} / {{ formatBytes(install.total) }}</span>
        </div>
        <el-progress
          :percentage="percentage"
          :status="install.phase === 'error' ? 'exception' : install.phase === 'completed' ? 'success' : undefined" />
        <pre v-if="install.log.length" class="log">{{ install.log.join('\n') }}</pre>
      </div>
      <el-alert v-if="operationError || install.error" :title="operationError || install.error" type="error" :closable="false" showIcon />
      <p class="description">安装中途失败或取消可直接重试，已完成的步骤和已下载的部分会接着用。</p>
    </el-card>
    <workspacePicker ref="directoryPicker" hideTrigger />
  </div>
</template>

<script setup lang="ts">
import { translate } from "@toonflow/i18n/vue";
import { computed, onBeforeUnmount, ref, watch } from "vue";
import axios from "axios";
import { ElMessage } from "element-plus";
import { IconCheck, IconDownload, IconFolder, IconMicrophone, IconRefresh } from "@tabler/icons-vue";
import workspacePicker from "@/pages/home/workspacePicker.vue";
import { saveSettings, settings } from "@/stores/settings";

type InstallState = {
  phase: "idle" | "running" | "completed" | "error" | "cancelled";
  directory: string; device?: "cuda" | "cpu"; step: number; steps: number; label: string;
  received: number; total?: number; log: string[]; error?: string;
};
type Check = { directory: string; python: boolean; model: boolean; code: boolean; ready: boolean };
type Status = { supported: boolean; defaultDirectory: string; gpu: boolean; check: Check; install: InstallState };

const providerId = "gptSovits";
const props = withDefaults(defineProps<{ visible?: boolean }>(), { visible: true });
const headers = { "x-toonflow-workspace": "1" };
const phaseLabels = { idle: "", running: "正在安装", completed: "安装完成", error: "安装失败", cancelled: "已取消" };

const status = ref<Status>();
const install = ref<InstallState>({ phase: "idle", directory: "", step: 0, steps: 8, label: "", received: 0, log: [] });
const directory = ref("");
const device = ref<"cuda" | "cpu">("cuda");
const loading = ref(false);
const submitting = ref(false);
const statusError = ref("");
const operationError = ref("");
const directoryPicker = ref<InstanceType<typeof workspacePicker>>();
let timer: ReturnType<typeof setTimeout> | undefined;
const deviceChosen = ref(false);

const configuredDirectory = computed(() => {
  const configs = settings.value.mediaProviderConfigs as Record<string, Record<string, unknown>> | undefined;
  return String(configs?.[providerId]?.gptSovitsDir ?? "").trim();
});
const busy = computed(() => install.value.phase === "running");
const ready = computed(() => !!status.value?.check.ready);
const samePath = (a: string, b: string) => !!a && !!b && a.replaceAll("\\", "/").replace(/\/$/, "").toLowerCase() === b.replaceAll("\\", "/").replace(/\/$/, "").toLowerCase();
const inUse = computed(() => ready.value && samePath(status.value!.check.directory, configuredDirectory.value));
const canInstall = computed(() => !!status.value?.supported && !!directory.value.trim() && !busy.value && !submitting.value && !loading.value);
const percentage = computed(() => {
  const state = install.value;
  if (state.phase === "completed") return 100;
  if (!state.steps) return 0;
  const within = state.total ? state.received / state.total : 0;
  return Math.min(99, Math.round(((Math.max(state.step, 1) - 1 + within) / state.steps) * 100));
});


function errorMessage(error: unknown) {
  return axios.isAxiosError<{ message?: string }>(error) ? error.response?.data?.message || error.message : error instanceof Error ? error.message : translate("操作失败");
}

function formatBytes(bytes: number) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
}

function poll() {
  clearTimeout(timer);
  if (!props.visible || !busy.value) return;
  timer = setTimeout(async () => {
    try {
      await refreshStatus(true);
    } catch (error) {
      operationError.value = errorMessage(error);
    }
  }, 1500);
}

async function refreshStatus(quiet = false) {
  clearTimeout(timer);
  if (!quiet) loading.value = true;
  statusError.value = "";
  const wasBusy = busy.value;
  try {
    const { data } = await axios.get<{ code: number; data: Status; message?: string }>("/api/vocalSeparation/status", { headers, params: { directory: directory.value.trim() } });
    if (data.code !== 200) throw new Error(data.message || "读取人声分离状态失败");
    status.value = data.data;
    install.value = data.data.install;
    if (!deviceChosen.value) device.value = data.data.gpu ? "cuda" : "cpu";
    // 刚装好时自动启用，供应商立即可用。
    if (wasBusy && install.value.phase === "completed" && data.data.check.ready) await useDirectory();
    poll();
  } catch (error) {
    statusError.value = errorMessage(error);
  } finally {
    loading.value = false;
  }
}

async function chooseDirectory() {
  const chosen = await directoryPicker.value?.chooseDirectory();
  if (!chosen) return;
  directory.value = chosen;
  await refreshStatus();
}

async function useDirectory() {
  const path = status.value?.check.directory;
  if (!path) return;
  try {
    await saveSettings(current => {
      const configs = (current.mediaProviderConfigs ?? {}) as Record<string, Record<string, unknown>>;
      return { mediaProviderConfigs: { ...configs, [providerId]: { ...configs[providerId], gptSovitsDir: path } } };
    });
    ElMessage.success("已启用：音频节点里选「人声分离」即可使用");
  } catch (error) {
    ElMessage.error(errorMessage(error));
  }
}

async function submit(action: "install" | "cancel") {
  if (submitting.value || action === "install" && !canInstall.value) return;
  submitting.value = true;
  operationError.value = "";
  try {
    const { data } = await axios.post<{ code: number; data: InstallState; message?: string }>(`/api/vocalSeparation/${action}`,
      action === "install" ? { directory: directory.value.trim(), device: device.value } : {}, { headers });
    if (data.code !== 200) throw new Error(data.message || "操作失败");
    install.value = data.data;
    poll();
  } catch (error) {
    operationError.value = errorMessage(error);
  } finally {
    submitting.value = false;
  }
}

watch(() => props.visible, async visible => {
  if (!visible) return clearTimeout(timer);
  await refreshStatus();
  if (!directory.value) {
    directory.value = install.value.directory || configuredDirectory.value || status.value?.defaultDirectory || "";
    if (directory.value) await refreshStatus();
  }
}, { immediate: true });
onBeforeUnmount(() => clearTimeout(timer));
</script>

<style lang="scss" scoped>
.vocalPanel {
  .description {
    margin: 6px 0 0;
    color: var(--el-text-color-secondary);
    font-size: 12px;
    line-height: 1.6;
    overflow-wrap: anywhere;
  }

  .installCard {
    :deep(.el-card__body) { padding: 12px; }

    .componentHeader, .progressHeader {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }

    .componentTitle {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;

      h3 {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0;
        font-size: 14px;
        font-weight: 600;
      }
    }

    .introduction {
      margin: 10px 0 0;
      color: var(--el-text-color-regular);
      font-size: 13px;
      line-height: 1.6;
    }

    .fieldHeader {
      margin-top: 16px;
      color: var(--el-text-color-regular);
      font-size: 13px;
    }

    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 8px;

      .el-input { flex: 1 1 260px; min-width: 0; }
      .el-button { margin-left: 0; }
    }

    .progress {
      margin-top: 16px;

      .progressHeader {
        margin-bottom: 8px;
        color: var(--el-text-color-secondary);
        font-size: 12px;
      }

      .log {
        max-height: 160px;
        margin: 8px 0 0;
        padding: 8px;
        overflow: auto;
        border-radius: var(--el-border-radius-base);
        background: var(--el-fill-color-light);
        color: var(--el-text-color-secondary);
        font-size: 11px;
        line-height: 1.5;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
    }
  }

  .el-alert { margin: 12px 0; }
}
</style>
