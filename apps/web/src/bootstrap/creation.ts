import { createApp, watch, type App } from "vue";
import { createPinia } from "pinia";
import { createPersistedState } from "pinia-plugin-persistedstate";
import type { UserSession } from "@toonflow/multi-tenant-user-web/types";
import { actualPlatform } from "@/lib/platform";
import { pluginServerKey } from "@toonflow/plugin-server/vue";
import { createPluginServerHost } from "@/lib/pluginServer";

export async function createCreationApp(session: UserSession): Promise<App<Element>> {
  // ACT: 创作端的模块会注册设备轮询和 MCP 等能力；确认身份后才加载，登录页不接触全局设置。
  const [
    { default: appRoot }, { default: router }, { loadSettings, settingsStorage, multiTenantEnabled }, { registerLanguage },
    { registerAnonymousData }, { registerDownloads }, { registerDesktopProtocol }, { registerDesktopAutoUpdate },
  ] = await Promise.all([
    import("@/App.vue"), import("@/router"), import("@/stores/settings"), import("@/lib/i18n"),
    import("@/lib/anonymousData"), import("@/lib/saveFile"), import("@/lib/desktopProtocol"), import("@/stores/desktopUpdate"),
  ]);
  await loadSettings();
  const app = createApp(appRoot);
  const pluginServer = createPluginServerHost();
  app.provide(pluginServerKey, pluginServer.createServer);
  app.onUnmount(pluginServer.dispose);
  app.onUnmount(registerLanguage());
  app.use(createPinia().use(createPersistedState({ storage: settingsStorage })));
  app.use(router);
  await router.isReady();
  if (session.user?.role !== "user") app.onUnmount(registerAnonymousData());
  app.onUnmount(registerDownloads());
  if (!session.publicWeb) app.onUnmount(watch(multiTenantEnabled, enabled => { if (enabled) window.location.reload(); }));
  // ACT: 首次启动时把本机订阅（Claude Code 等登录态）里能用的模型自动加成供应商；没有代理或没登录时什么都不做。
  if (session.user?.role !== "user" && !session.publicWeb && !multiTenantEnabled.value) {
    void import("@/lib/subProxy").then(({ addSubProxyProvider }) => addSubProxyProvider(true)).catch(error => console.warn("本机订阅检测失败：", error));
  }
  if (actualPlatform.isLocalDesktop && !session.publicWeb) {
    app.onUnmount(registerDesktopProtocol());
    app.onUnmount(registerDesktopAutoUpdate());
  }
  return app;
}
