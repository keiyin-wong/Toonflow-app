import { dlopen, FFIType, ptr } from "bun:ffi";

// ACT: 双显卡笔记本上 WebView2 默认用核显，画布和视频预览会卡。WebView2 由 Electrobun 主线程创建，从进程环境读取这个变量；
// 本入口跑在 Worker 里，process.env 只是 Worker 的副本，须用 SetEnvironmentVariableW 写进进程环境（2026-12-12 实测）。
// 作为入口的第一个 import，在任何窗口打开前执行。
if (process.platform === "win32") {
  const name = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
  const browserArguments = process.env[name] ?? "";
  if (!browserArguments.includes("--force_high_performance_gpu")) {
    const value = `${browserArguments} --force_high_performance_gpu`.trim();
    try {
      const kernel32 = dlopen("kernel32.dll", { SetEnvironmentVariableW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 } });
      kernel32.symbols.SetEnvironmentVariableW(ptr(Buffer.from(`${name}\0`, "utf16le")), ptr(Buffer.from(`${value}\0`, "utf16le")));
      kernel32.close();
      process.env[name] = value;
    } catch (error) {
      console.error("设置 WebView2 高性能显卡失败：", error);
    }
  }
}
