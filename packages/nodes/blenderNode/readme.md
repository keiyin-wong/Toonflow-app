# Blender

用电脑上安装的 Blender 编辑场景，建模、打灯、做镜头和运镜，AI 也能帮你打开、修改和保存；没有本机 Blender 时可以用网页版。每个节点有自己的 `.blend` 文件。

## 输入与输出

- “镜头画面”输出活动摄像机的图片，每次保存自动更新（本机 Blender 在后台渲染，约 3 秒）。
- “运镜视频”按场景帧范围逐帧输出 MP4，可接到图生视频、视频参考等节点。

## 使用方法

1. 电脑上装有 Blender 时，点节点画面或“打开”用本机 Blender 打开场景；按 Ctrl+S 保存后节点画面自动更新。“网页版”在浏览器里打开网页版 Blender，较慢。
2. 没有本机 Blender（或 Toonflow 在另一台电脑）时，“打开编辑”进入网页版。首次使用会下载约 62 MB 的运行文件，所有项目共用。在网页版里按 Ctrl+S，或点右上角关闭，都会保存到节点。编辑器可以收起为小窗继续使用画布。
3. “导出”可输出镜头画面、运镜视频，或下载 `.blend`、GLB、FBX、OBJ、STL。
4. 把 `.blend`（或备份文件 `.blend1`）直接拖进画布，会新建一个 Blender 节点；节点上的“导入 .blend”则用现有文件替换当前场景。

## 用本机 Blender 打开

- Toonflow 和浏览器在同一台电脑：直接启动本机 Blender。默认查找系统安装位置，也可用环境变量 `BLENDER_PATH` 指定。在 Blender 里保存后，节点画面自动更新。
- Toonflow 在另一台服务器：先把场景存到本机，双击打开；页面保持打开时，每次保存会自动传回节点。浏览器不支持时改为下载，编辑后再导入。
- 打开本机 Blender 前会先保存并关闭网页编辑器，避免两边同时改同一个文件。两边都改过时，保存会先询问是否覆盖。

## 复制

复制、创建副本、粘贴得到的节点各有一份独立的场景文件，修改互不影响。粘贴时取原节点最近一次保存的内容。

## AI 操作

AI 通过社区开源插件 [MCP for Blender](https://mcp-for-blender.com/)（GPL）操作本机 Blender。

1. 节点提示“AI 操作 Blender 需要 MCP for Blender 插件”时点“一键安装”：没有 uv 时先安装 uv，再从网络下载插件装进 Blender，附带白模积木模块 `toonflow_blockout`，并在设置里登记、启用名为 blender 的 MCP 服务。需要联网，约 1–3 分钟。
2. 装好后，Agent 可以用节点的 `openBlender` 打开场景，再用插件的工具读场景、执行 Blender Python、查看画面，改完保存，节点画面自动更新。`setVideo` 把渲染好的运镜视频接到视频端口，`loadScene` 从其他节点复制场景。
3. 节点上的 AI 开关关闭时，Agent 看不到这个节点的函数。

- 插件同一时间只连接一个 Blender：同时开着多个 Blender 时，AI 可能操作到别的文件，请只开一个。
- 插件的数据收集默认关闭，Toonflow 登记的 MCP 服务另用环境变量关闭。插件的生成 3D、素材库等功能需要用户自己的账号或付费额度。

## 要求与限制

- 需要新版 Chrome 或 Edge、显卡支持 WebGPU，并通过 `localhost` 或 HTTPS 访问。不支持在页面内嵌入的浏览器会改为单独窗口打开。
- 网页版是 Blender 5.3 Alpha，不含 Cycles；用更新版本的 Blender 保存过的文件，在网页版里可能丢失新版本才有的数据，重要场景请另存备份。
- 输出的画面和运镜是视口效果。网页版的 EEVEE 渲染预览阴影不准确，正式渲染请用本机 Blender。网页版没有 AI 操作。
- 单个场景文件不超过 100 MB。同一页面同时只运行一个网页版 Blender。
- 运行文件来自 [HeyPuter/blender-wasm](https://github.com/HeyPuter/blender-wasm)，按 GPL 许可发布，不随 Toonflow 分发。
