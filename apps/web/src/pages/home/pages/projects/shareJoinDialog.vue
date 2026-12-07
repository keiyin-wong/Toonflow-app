<template>
  <el-dialog v-model="visible" title="拉取共享项目" width="min(680px, 92vw)" appendToBody :closeOnClickModal="!pulling" :closeOnPressEscape="!pulling" :showClose="!pulling" @open="load">
    <p class="description">服务器：<span dir="ltr">{{ server || "未设置" }}</span>。项目会下载到工作区根目录，之后画布和剪辑工程实时同步。出问题时可以删掉本地文件夹重新拉取。</p>
    <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" showIcon />
    <el-table v-loading="loading" :data="projects" height="260" emptyText="服务器上还没有共享项目" highlightCurrentRow @currentChange="pick">
      <el-table-column label="项目" prop="name" minWidth="160" showOverflowTooltip />
      <el-table-column label="内容" width="140">
        <template #default="{ row }">{{ row.docs }} 个文档 · {{ row.files }} 个文件</template>
      </el-table-column>
      <el-table-column label="共享时间" width="110">
        <template #default="{ row }">{{ formatTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="在线" prop="online" width="56" align="right" />
      <el-table-column width="64" align="center">
        <template #default="{ row }">
          <el-tooltip content="从服务器删除" placement="top" :showArrow="false">
            <el-button class="removeButton" text size="small" :icon="IconTrash" :disabled="pulling" :loading="removingId === row.id" aria-label="从服务器删除" @click.stop="remove(row as ShareProject)" />
          </el-tooltip>
        </template>
      </el-table-column>
    </el-table>
    <el-form v-if="selected" class="target" labelPosition="top" @submit.prevent="pull">
      <el-form-item label="本地文件夹名称">
        <el-input v-model="folder" :disabled="pulling" maxlength="80" />
      </el-form-item>
    </el-form>
    <div v-if="pulling" class="progress">
      <span>{{ stage }}</span>
      <el-progress :percentage="percent" :strokeWidth="6" />
    </div>
    <template #footer>
      <el-button :disabled="pulling" @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="pulling" :disabled="!selected || !folder.trim()" @click="pull">拉取并打开</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import axios from "axios";
import { computed, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { IconTrash } from "@tabler/icons-vue";
import useWorkspaceFiles from "@/lib/workspaceFiles";
import { errorText, markerName, shareHost, shareSettings, startSync, syncStatus, type ShareProject } from "@/lib/share/api";
import { decode } from "@/lib/share/entries";
import { docText, writeDocFile } from "@/lib/share/session";

const visible = defineModel<boolean>({ default: false });
const emit = defineEmits<{ open: [directory: string] }>();
const server = computed(() => shareSettings().server);
const projects = ref<ShareProject[]>([]);
const loading = ref(false);
const loadError = ref("");
const selected = ref<ShareProject | null>(null);
const folder = ref("");
const pulling = ref(false);
const stage = ref("");
const percent = ref(0);
const removingId = ref("");

const formatTime = (time: number) => {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** 删除服务器上的共享项目；已拉取的人本机文件不受影响，打开时会提示转为本地项目。 */
async function remove(project: ShareProject) {
  if (pulling.value || removingId.value) return;
  const online = project.online ? `现在有 ${project.online} 人在编辑，会被断开。` : "";
  try {
    await ElMessageBox.confirm(
      `删除服务器上的「${project.name}」（${formatTime(project.createdAt)} 共享）？服务器上这份画布、剪辑工程和文件会被删除，无法恢复。${online}大家电脑上已经拉下来的文件不受影响。`,
      "删除共享项目", { confirmButtonText: "删除", cancelButtonText: "取消", type: "warning", confirmButtonClass: "el-button--danger" },
    );
  } catch { return; }
  removingId.value = project.id;
  try {
    await shareHost("projects/remove", { method: "POST", body: JSON.stringify({ id: project.id }) });
    projects.value = projects.value.filter(item => item.id !== project.id);
    if (selected.value?.id === project.id) selected.value = null;
    ElMessage.success("已从服务器删除");
  } catch (error) {
    ElMessage.error(errorText(error, "删除失败"));
  } finally { removingId.value = ""; }
}

async function load() {
  loading.value = true;
  loadError.value = "";
  selected.value = null;
  try { projects.value = await shareHost<ShareProject[]>("projects/list"); }
  catch (error) { projects.value = []; loadError.value = errorText(error, "读取共享项目失败"); }
  finally { loading.value = false; }
}

function pick(project: ShareProject | null) {
  if (pulling.value) return;
  selected.value = project;
  folder.value = (project?.name ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim();
}

/** 在工作区根目录建文件夹，写入画布、剪辑工程和标记文件，再下载全部文件后打开。 */
async function pull() {
  const project = selected.value;
  const name = folder.value.trim();
  if (!project || !name || pulling.value) return;
  if (/[\\/:*?"<>|]/.test(name) || name === "." || name === "..") return ElMessage.warning("文件夹名称不能包含特殊字符");
  pulling.value = true;
  percent.value = 0;
  try {
    stage.value = "创建文件夹";
    const { data } = await axios.get<{ data: { absolutePath: string } }>("/api/workspaces/list", { params: { path: "" } });
    const root = data.data.absolutePath;
    const rootFiles = useWorkspaceFiles(root);
    const existing = new Set((await rootFiles.list()).entries.map(entry => entry.name.toLowerCase()));
    let target = name;
    for (let index = 2; existing.has(target.toLowerCase()); index++) target = `${name} (${index})`;
    await rootFiles.mkdir(target);
    const directory = `${root.replace(/[\\/]+$/, "")}${root.includes("\\") ? "\\" : "/"}${target}`;
    const files = useWorkspaceFiles(directory);

    stage.value = "下载画布和剪辑工程";
    const settings = shareSettings();
    const joined = await shareHost<{ token: string; name: string; docs: Record<string, Record<string, string>> }>("join", { method: "POST", body: JSON.stringify({ projectId: project.id, name: settings.name || "未命名", color: "#909399" }) });
    void shareHost("leave", { method: "POST", body: JSON.stringify({ token: joined.token }) }).catch(() => {});
    for (const [path, entries] of Object.entries(joined.docs)) {
      const text = docText(decode(new Map(Object.entries(entries))));
      if (text !== null) await writeDocFile(files, path, text);
    }
    await files.writeJson(markerName, { id: project.id, name: joined.name, server: settings.server });

    stage.value = "下载文件";
    await startSync(directory);
    for (;;) {
      const status = await syncStatus(directory);
      if (status) percent.value = status.total ? Math.round(status.done / status.total * 100) : 100;
      if (!status?.running) {
        if (status?.error) throw new Error(status.error);
        break;
      }
      stage.value = `下载文件 ${status.done}/${status.total}`;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    visible.value = false;
    emit("open", directory);
  } catch (error) {
    ElMessage.error(errorText(error, "拉取失败"));
  } finally { pulling.value = false; }
}
</script>

<style scoped lang="scss">
.description {
  margin: 0 0 12px;
  color: var(--el-text-color-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.target { margin-top: 12px; }

.removeButton:not(.is-disabled):hover { color: var(--el-color-danger); }

.progress {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
  font-size: 13px;
}
</style>
