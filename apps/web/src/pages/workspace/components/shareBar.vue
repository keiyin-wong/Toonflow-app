<template>
  <div class="shareBar">
    <template v-if="session">
      <el-tooltip :content="statusText" placement="bottom" :showArrow="false">
        <span class="statusDot" :class="session.status.value" aria-hidden="true" />
      </el-tooltip>
      <span class="projectName" :title="session.marker.server">{{ session.projectName.value || "共享项目" }}</span>
      <div class="people" aria-label="在线成员">
        <el-tooltip v-for="person in people" :key="person.clientId" :content="person.title" placement="bottom" :showArrow="false">
          <span class="avatar" :class="{ agent: person.agent }" :style="{ background: person.color }">{{ person.name.slice(0, 1) }}</span>
        </el-tooltip>
      </div>
      <el-tooltip v-if="progress?.running" :content="`同步文件 ${progress.done}/${progress.total}`" placement="bottom" :showArrow="false">
        <span class="syncing"><icon-loader-2 class="isLoading" :size="14" aria-hidden="true" />{{ progress.done }}/{{ progress.total }}</span>
      </el-tooltip>
    </template>
    <el-button v-else class="shareButton" size="small" text :loading="publishing" :disabled="!workspaceStore.project" @click="publish">
      <icon-share class="shareIcon" :size="14" aria-hidden="true" />共享
    </el-button>
  </div>
  <div v-if="session?.status.value === 'removed'" class="shareOffline" role="alert">
    <div class="offlineCard">
      <icon-cloud-off :size="18" aria-hidden="true" />
      <div>
        <div class="offlineTitle">服务器上已没有这个共享项目</div>
        <div class="offlineDetail">它可能已被删除。本机的文件都还在，可以转为普通本地项目继续编辑；想再和别人一起编辑，转换后重新点「共享」。</div>
        <el-button class="detachButton" type="primary" size="small" :loading="detaching" @click="detach">转为本地项目</el-button>
      </div>
    </div>
  </div>
  <div v-else-if="session && session.status.value !== 'online'" class="shareOffline" role="alert">
    <div class="offlineCard">
      <icon-loader-2 class="isLoading" :size="18" aria-hidden="true" />
      <div>
        <div class="offlineTitle">{{ session.status.value === "connecting" ? "正在连接共享服务器…" : "连接已断开，正在重连…" }}</div>
        <div class="offlineDetail">共享项目必须联网才能编辑，连上后自动恢复。{{ session.error.value }}</div>
      </div>
    </div>
  </div>
  <component :is="'style'" v-if="presenceCss">{{ presenceCss }}</component>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconCloudOff, IconLoader2, IconShare } from "@tabler/icons-vue";
import { useWorkspaceStore } from "@/stores/workspace";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { errorText, markerName, shareHost, shareSettings, startSync, syncStatus, type SyncProgress } from "@/lib/share/api";
import { claimsOf, currentShare, encodeDoc, listDocuments, openShare, type PresenceState } from "@/lib/share/session";

const props = defineProps<{ beforeShare?: () => Promise<void> }>();
const workspaceStore = useWorkspaceStore();
const session = currentShare;
const publishing = ref(false);
const detaching = ref(false);
const progress = ref<SyncProgress | null>(null);
let pollTimer: ReturnType<typeof setInterval> | undefined;

watch(() => workspaceStore.project?.directory, directory => {
  void openShare(directory).then(started => { if (started) pollProgress(); }).catch(error => ElMessage.error(errorText(error, "共享项目连接失败")));
}, { immediate: true });
onBeforeUnmount(() => {
  clearInterval(pollTimer);
  currentShare.value?.close();
  currentShare.value = null;
});

const statusText = computed(() => {
  const value = session.value;
  if (!value) return "";
  if (value.status.value === "online") return `已连接 ${value.marker.server}`;
  if (value.status.value === "removed") return "服务器上已没有这个共享项目";
  return value.error.value || (value.status.value === "connecting" ? "正在连接…" : "连接已断开，正在重连…");
});

const people = computed(() => {
  const value = session.value;
  if (!value) return [];
  const describe = (name: string, state: PresenceState | null | undefined, self = false) =>
    [...new Set([self ? `${name}（我）` : name, state?.doc ? `正在看 ${state.doc.split("/").at(-1)!.replace(/\.json$/i, "")}` : "", ...claimsOf(state).map(claim => claim.kind === "generate" ? "正在生成" : claim.kind === "agent" ? "Agent 修改中" : `正在编辑${claim.label}`), state?.agent ? "Agent 修改中" : ""])].filter(Boolean).join(" · ");
  return [
    { clientId: "self", name: value.name, color: value.color, agent: false, title: describe(value.name, null, true) },
    ...value.peers.value.map(peer => ({ clientId: peer.clientId, name: peer.name, color: peer.color, agent: !!peer.state?.agent, title: describe(peer.name, peer.state) })),
  ];
});

/** 别人选中的画布节点、时间线片段：用他的颜色描边并标上名字。 */
const presenceCss = computed(() => {
  const rules: string[] = [];
  for (const peer of session.value?.peers.value ?? []) {
    for (const id of peer.state?.selection ?? []) {
      const escaped = CSS.escape(id);
      const label = JSON.stringify(peer.state?.agent ? `${peer.name} · Agent` : peer.name);
      rules.push(`.vue-flow__node[data-id="${escaped}"],[data-item-id="${escaped}"]{outline:2px solid ${peer.color};outline-offset:2px;}`);
      rules.push(`.vue-flow__node[data-id="${escaped}"]::after{content:${label};position:absolute;left:0;bottom:calc(100% + 6px);padding:1px 6px;border-radius:4px;background:${peer.color};color:#fff;font-size:11px;line-height:16px;white-space:nowrap;pointer-events:none;z-index:10;}`);
    }
  }
  return rules.join("\n");
});

function pollProgress() {
  clearInterval(pollTimer);
  const directory = workspaceStore.project?.directory;
  if (!directory) return;
  let idle = 0;
  pollTimer = setInterval(() => {
    void syncStatus(directory).then(value => {
      progress.value = value;
      if (value?.conflicts.length && !value.running) ElMessage.warning(`有 ${value.conflicts.length} 个文件两边都改过，本地版本已另存为 .conflict 副本`);
      if (!value?.running && ++idle > 3) clearInterval(pollTimer);
    }).catch(() => clearInterval(pollTimer));
  }, 1000);
}

/** 项目已从服务器删除：去掉共享标记，回到普通本地项目。 */
async function detach() {
  const value = session.value;
  if (!value || detaching.value) return;
  detaching.value = true;
  try {
    await value.detach();
    if (currentShare.value === value) currentShare.value = null;
    ElMessage.success("已转为本地项目");
  } catch (error) {
    ElMessage.error(errorText(error, "转换失败"));
  } finally { detaching.value = false; }
}

/** 共享当前项目：在服务器建项目并上传画布、剪辑工程，写标记文件，再后台上传全部文件。 */
async function publish() {
  const project = workspaceStore.project;
  if (!project || publishing.value) return;
  const settings = shareSettings();
  if (!settings.server) return ElMessage.warning("请先在 设置 › 工作区与共享 填写共享服务器地址和密码");
  try {
    await ElMessageBox.confirm(`把「${project.name}」共享到 ${settings.server}？会上传画布、剪辑工程和项目里的全部文件，知道密码的人都能拉取和编辑。`, "共享项目", { confirmButtonText: "共享", type: "info" });
  } catch { return; }
  publishing.value = true;
  try {
    await props.beforeShare?.();
    const files = useWorkspaceFiles(project.directory);
    const docs: Record<string, Record<string, string>> = {};
    for (const path of await listDocuments(files)) {
      const doc = await files.readJson<Record<string, unknown>>(path);
      docs[path] = Object.fromEntries(encodeDoc(doc.toonflowVideo === true ? "video" : "canvas", doc));
    }
    const created = await shareHost<{ id: string; name: string }>("projects/create", { method: "POST", body: JSON.stringify({ name: project.name, docs }) });
    await files.writeJson(markerName, { id: created.id, name: created.name, server: settings.server });
    await startSync(project.directory);
    await openShare(project.directory);
    pollProgress();
    ElMessage.success("已共享，正在后台上传文件");
  } catch (error) {
    ElMessage.error(errorText(error, "共享失败"));
  } finally { publishing.value = false; }
}
</script>

<style scoped lang="scss">
.shareBar {
  position: absolute;
  top: 52px;
  left: 50%;
  z-index: 5;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 60%;
  padding: 2px 8px;
  border: 1px solid var(--el-border-color-light);
  border-radius: var(--ui-radius-large);
  background: color-mix(in srgb, var(--el-bg-color-overlay) 70%, transparent);
  backdrop-filter: blur(6px);
  box-shadow: var(--el-box-shadow-light);
  font-size: 12px;
  transform: translateX(-50%);
  pointer-events: auto;

  &:has(.shareButton) { padding: 0 2px; }

  .statusDot {
    width: 8px;
    height: 8px;
    flex-shrink: 0;
    border-radius: 50%;
    background: var(--el-color-warning);

    &.online { background: var(--el-color-success); }
    &.offline, &.removed { background: var(--el-color-danger); }
  }

  .projectName {
    overflow: hidden;
    max-width: 160px;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .people {
    display: flex;
    align-items: center;

    .avatar {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      margin-left: -4px;
      border: 2px solid var(--el-bg-color-overlay);
      border-radius: 50%;
      color: #fff;
      font-size: 11px;
      font-weight: 600;

      &:first-child { margin-left: 0; }
      &.agent { box-shadow: 0 0 0 2px var(--el-color-primary); }
    }
  }

  .syncing {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--el-text-color-secondary);
  }

  .shareButton { height: 24px; padding: 0 8px; }
  .shareIcon { margin-inline-end: 4px; }
}

.isLoading { animation: spin 1s linear infinite; }

@keyframes spin { to { transform: rotate(360deg); } }

.shareOffline {
  position: absolute;
  inset: 0;
  z-index: 4;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 96px;
  background: color-mix(in srgb, var(--el-bg-color) 45%, transparent);
  pointer-events: auto;

  .offlineCard {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    max-width: 420px;
    padding: 12px 16px;
    border: 1px solid var(--el-border-color-light);
    border-radius: var(--ui-radius-large);
    background: var(--el-bg-color-overlay);
    box-shadow: var(--el-box-shadow-light);

    .offlineTitle { font-weight: 600; }
    .offlineDetail { margin-top: 4px; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; }
    .detachButton { margin-top: 10px; }
  }
}
</style>
