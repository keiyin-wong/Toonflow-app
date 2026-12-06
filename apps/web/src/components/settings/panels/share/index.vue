<template>
  <el-form class="sharePanel" labelPosition="top" :disabled="saving" @submit.prevent="save">
    <section class="section">
      <h3 class="sectionTitle">工作区</h3>
      <p class="description">新建项目时浏览的服务器工作区、拉取的共享项目都放在这里。留空使用默认位置（数据目录下的 workspaces）。</p>
      <el-form-item label="工作区根目录">
        <el-input v-model="form.workspaceRoot" dir="ltr" placeholder="例如 D:\Toonflow\workspaces" autocomplete="off" clearable />
      </el-form-item>
      <p v-if="currentRoot" class="description">当前使用：<span dir="ltr">{{ currentRoot }}</span></p>
    </section>

    <section class="section">
      <h3 class="sectionTitle">连接共享服务器</h3>
      <p class="description">拉取别人共享的项目、把自己的项目共享出去，都通过这台服务器。画布和剪辑工程实时同步，图片视频下载一次存到本机。</p>
      <div class="fields">
        <el-form-item label="服务器地址">
          <el-input v-model="form.server" dir="ltr" placeholder="例如 http://192.168.1.20:3000" autocomplete="off" />
        </el-form-item>
        <el-form-item label="共享密码">
          <el-input v-model="form.password" type="password" showPassword autocomplete="off" />
        </el-form-item>
        <el-form-item label="显示名称">
          <el-input v-model="form.name" maxlength="40" placeholder="别人看到的你的名字" autocomplete="off" />
        </el-form-item>
      </div>
      <div class="actions">
        <el-button :loading="testing" :disabled="saving" @click="test">测试连接</el-button>
        <span v-if="testResult" class="testResult" :class="{ failed: testFailed }">{{ testResult }}</span>
      </div>
    </section>

    <section class="section">
      <h3 class="sectionTitle">本机作为共享服务器</h3>
      <p class="description">打开后，别人可以用本机地址（端口 {{ localPort }}）和下面的密码连接。共享项目的数据保存在本机数据目录的 share 文件夹。</p>
      <el-switch v-model="form.hostEnabled" activeText="开启共享服务器" />
      <el-form-item v-if="form.hostEnabled" label="服务器密码" class="hostPassword">
        <el-input v-model="form.hostPassword" type="password" showPassword autocomplete="off" placeholder="别人连接时填写的密码" />
      </el-form-item>
    </section>

    <el-alert v-if="saveError" :title="saveError" type="error" :closable="false" showIcon />
    <div class="footer">
      <el-button type="primary" nativeType="submit" :loading="saving">确定</el-button>
    </div>
  </el-form>
</template>

<script setup lang="ts">
import axios from "axios";
import { onMounted, reactive, ref, watch } from "vue";
import { ElMessage } from "element-plus";
import { saveSettings, settings } from "@/stores/settings";
import { errorText, hostRequest, shareSettings } from "@/lib/share/api";

const saved = shareSettings();
const form = reactive({
  workspaceRoot: typeof settings.value.workspaceRoot === "string" ? settings.value.workspaceRoot : "",
  server: saved.server,
  password: saved.password,
  name: saved.name,
  hostEnabled: saved.hostEnabled,
  hostPassword: saved.hostPassword,
});
const saving = ref(false);
const testing = ref(false);
const testResult = ref("");
const testFailed = ref(false);
const saveError = ref("");
const currentRoot = ref("");
const localPort = location.port || (location.protocol === "https:" ? "443" : "80");
watch(form, () => { saveError.value = ""; });

async function loadRoot() {
  try {
    const { data } = await axios.get<{ data: { absolutePath: string } }>("/api/workspaces/list", { params: { path: "" } });
    currentRoot.value = data.data.absolutePath;
  } catch { currentRoot.value = ""; }
}
onMounted(loadRoot);

async function test() {
  testing.value = true;
  testResult.value = "";
  testFailed.value = false;
  try {
    const server = form.server.trim().replace(/\/+$/, "");
    const info = await hostRequest<{ enabled: boolean; authorized: boolean }>(server, form.password, "info");
    if (!info.enabled) throw new Error("连上了，但这台 Toonflow 没有开启共享服务器");
    if (!info.authorized) throw new Error("连上了，但共享密码不正确");
    testResult.value = "连接成功";
  } catch (error) {
    testFailed.value = true;
    testResult.value = errorText(error, "连接失败");
  } finally { testing.value = false; }
}

async function save() {
  if (saving.value) return;
  saving.value = true;
  saveError.value = "";
  try {
    if (form.hostEnabled && !form.hostPassword) throw new Error("开启共享服务器前请设置服务器密码");
    const root = form.workspaceRoot.trim();
    if (root && !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(root)) throw new Error("工作区根目录必须是绝对路径");
    await saveSettings(() => ({
      workspaceRoot: root,
      share: { server: form.server.trim().replace(/\/+$/, ""), password: form.password, name: form.name.trim(), hostEnabled: form.hostEnabled, hostPassword: form.hostPassword },
    }));
    await loadRoot();
    ElMessage.success("已保存");
  } catch (error) {
    saveError.value = errorText(error, "保存失败");
  } finally { saving.value = false; }
}
</script>

<style lang="scss" scoped>
.sharePanel {
  display: flex;
  flex-direction: column;
  gap: 24px;
  padding: 0 4px 8px;

  .section {
    display: flex;
    flex-direction: column;
    gap: 8px;

    .sectionTitle {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
    }

    .fields {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 0 16px;
    }

    .actions {
      display: flex;
      align-items: center;
      gap: 12px;

      .testResult {
        color: var(--el-color-success);
        font-size: 13px;

        &.failed { color: var(--el-color-danger); }
      }
    }

    .hostPassword { margin-top: 8px; max-width: 360px; }
  }

  .description {
    margin: 0;
    color: var(--el-text-color-secondary);
    font-size: 13px;
    line-height: 1.6;
  }

  .el-form-item { margin-bottom: 8px; }

  .footer {
    display: flex;
    justify-content: flex-end;
  }
}
</style>
