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
      <el-dropdown v-if="session.status.value !== 'removed'" trigger="click" placement="bottom-end" :disabled="leaving" @command="onShareCommand">
        <el-button class="menuButton" size="small" text :loading="leaving" aria-label="共享选项" title="共享选项">
          <icon-chevron-down :size="14" aria-hidden="true" />
        </el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="leave">我不共享了（只有我）</el-dropdown-item>
            <el-dropdown-item command="stopAll" divided>大家都不共享了…</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </template>
    <template v-else-if="leftMarker">
      <span class="leftName" :title="leftMarker.server">已退出共享「{{ leftMarker.name }}」</span>
      <el-button class="shareButton" size="small" text :loading="rejoining" @click="rejoin">
        <icon-share class="shareIcon" :size="14" aria-hidden="true" />重新加入
      </el-button>
      <el-dropdown trigger="click" placement="bottom-end" :disabled="rejoining" @command="forget">
        <el-button class="menuButton" size="small" text aria-label="更多" title="更多">
          <icon-chevron-down :size="14" aria-hidden="true" />
        </el-button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="forget">不再加入，作为普通本地项目</el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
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
import { computed, h, onBeforeUnmount, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconChevronDown, IconCloudOff, IconLoader2, IconShare } from "@tabler/icons-vue";
import { useWorkspaceStore } from "@/stores/workspace";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { errorText, hostRequest, markerName, shareHost, shareSettings, startSync, syncStatus, type ShareMarker, type ShareProject, type SyncProgress } from "@/lib/share/api";
import { claimsOf, currentShare, encodeDoc, listDocuments, openShare, readMarker, type PresenceState } from "@/lib/share/session";

const props = defineProps<{ beforeShare?: () => Promise<void> }>();
const workspaceStore = useWorkspaceStore();
const session = currentShare;
const publishing = ref(false);
const detaching = ref(false);
const leaving = ref(false);
const rejoining = ref(false);
/** 本机已退出共享的项目：显示「重新加入」。 */
const leftMarker = ref<ShareMarker | null>(null);
const progress = ref<SyncProgress | null>(null);
let pollTimer: ReturnType<typeof setInterval> | undefined;

watch(() => workspaceStore.project?.directory, directory => {
  leftMarker.value = null;
  void openShare(directory).then(started => {
    if (started) pollProgress();
    else if (directory) void loadLeft(directory);
  }).catch(error => ElMessage.error(errorText(error, "共享项目连接失败")));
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

async function loadLeft(directory: string) {
  const marker = await readMarker(directory);
  if (marker?.left && workspaceStore.project?.directory === directory) leftMarker.value = marker;
}

/** 共享菜单：只有本机退出（leave），或从服务器删除、所有人停止共享（stopAll）。 */
async function onShareCommand(command: string) {
  const value = session.value;
  if (!value || leaving.value) return;
  const others = value.peers.value.length;
  const name = value.projectName.value || value.marker.name;
  try {
    if (command === "leave") {
      await ElMessageBox.confirm(`只有你这台电脑停止同步，${others ? `在线的 ${others} 个人` : "其他人"}继续一起编辑。本机文件都留着，之后可以点「重新加入」回到同一个共享项目。`, "我不共享了", { confirmButtonText: "退出共享", cancelButtonText: "取消", type: "info" });
    } else {
      await ElMessageBox.confirm(`从服务器删除「${name}」，所有人都停止同步。${others ? `正在编辑的 ${others} 个人会被断开。` : ""}服务器上的画布、剪辑工程和文件会被删除，无法恢复；每个人电脑上的文件都留着。`, "大家都不共享了", { confirmButtonText: "删除并停止共享", cancelButtonText: "取消", type: "warning", confirmButtonClass: "el-button--danger" });
    }
  } catch { return; }
  leaving.value = true;
  try {
    if (command === "leave") {
      await value.leave();
      leftMarker.value = { ...value.marker, left: true };
    } else {
      await hostRequest(value.marker.server, shareSettings().password, "projects/remove", { method: "POST", body: JSON.stringify({ id: value.marker.id }) });
      await value.detach();
    }
    if (currentShare.value === value) currentShare.value = null;
    clearInterval(pollTimer);
    progress.value = null;
    ElMessage.success(command === "leave" ? "已退出共享，本机文件都还在" : "已停止共享，项目转为本地项目");
  } catch (error) {
    ElMessage.error(errorText(error, "操作失败"));
  } finally { leaving.value = false; }
}

/** 已退出共享的项目重新加入：用回同一个文件夹，连上后以服务器版本为准，本机新建的文档加入共享。 */
async function rejoin() {
  const marker = leftMarker.value;
  const project = workspaceStore.project;
  if (!marker || !project || rejoining.value) return;
  try {
    await ElMessageBox.confirm(h("div", [
      h("p", `重新加入「${marker.name}」，用回这个文件夹：`),
      h("p", "· 你退出期间新建的画布、剪辑工程会加入共享。"),
      h("p", "· 大家都有的画布和剪辑工程以服务器上的为准，你这段时间对它们的修改会被覆盖。"),
      h("p", "· 两边都改过的其他文件，本机版本另存为 .conflict 副本。"),
    ]), "重新加入共享", { confirmButtonText: "重新加入", cancelButtonText: "取消", type: "info" });
  } catch { return; }
  rejoining.value = true;
  try {
    const projects = await hostRequest<ShareProject[]>(marker.server, shareSettings().password, "projects/list");
    if (!projects.some(item => item.id === marker.id)) {
      rejoining.value = false;
      try {
        await ElMessageBox.confirm("服务器上已没有这个共享项目，可能已被删除。转为普通本地项目吗？之后想和别人一起编辑，再点「共享」。", "无法重新加入", { confirmButtonText: "转为本地项目", cancelButtonText: "取消", type: "warning" });
      } catch { return; }
      return forget();
    }
    await props.beforeShare?.();
    if (workspaceStore.project?.directory !== project.directory) return;
    const { left: _left, ...joined } = marker;
    await useWorkspaceFiles(project.directory).writeJson(markerName, joined);
    leftMarker.value = null;
    if (await openShare(project.directory)) pollProgress();
    ElMessage.success("已重新加入共享");
  } catch (error) {
    ElMessage.error(errorText(error, "重新加入失败"));
  } finally { rejoining.value = false; }
}

/** 不再加入：删掉已退出的标记，回到普通本地项目，「共享」按钮重新出现。 */
async function forget() {
  const project = workspaceStore.project;
  if (!project || !leftMarker.value) return;
  try {
    await useWorkspaceFiles(project.directory).remove(markerName);
    leftMarker.value = null;
    ElMessage.success("已转为本地项目");
  } catch (error) {
    ElMessage.error(errorText(error, "转换失败"));
  }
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
  .menuButton { width: 22px; height: 22px; padding: 0; }

  .leftName {
    overflow: hidden;
    max-width: 200px;
    padding-inline-start: 6px;
    color: var(--el-text-color-secondary);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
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
