---
name: openchatcut
description: 把工作区里的视频、图片、音频导入 OpenChatCut（本机剪辑 App）并在里面剪辑、加动效。用户说「放进 / 传到 / 导入 OpenChatCut」「在 OpenChatCut 试一试后期」「在 OpenChatCut 建项目」时使用。本机文件用 import_assets 按绝对路径直接导入，不要走 import_media 上传通道，也不要让用户手动拖文件。凡是调用 OpenChatCut 工具都先读这个技能；含动态图形的画面不要用 view_timeline_frames 截帧（会卡住整个编辑器）。
metadata:
  version: "0.3.0"
  displayName: OpenChatCut 导入与剪辑
  author: Toonflow
---

# 把工作区素材放进 OpenChatCut

OpenChatCut 通过 MCP 连接（工具名形如 `mcp_<原名>_<哈希>`）。当前工具列表里没有的 OpenChatCut 工具，用 `mcp___call_activated_tool_…` 按原名调用，例如 `{"name": "import_assets", "arguments": {...}}`。

## 导入本机文件：用 import_assets，不要用 import_media

OpenChatCut 和 Toonflow 跑在同一台电脑上，OpenChatCut 能直接读本机磁盘。

- **要用** `import_assets`（一次传多个）或 `import_asset`（一个），参数是**绝对路径**。
- **不要用** `import_media` + `finalize_uploaded_asset`：这条路要求宿主把文件 POST 到 localhost，Toonflow 没有能这样做的工具，最后只会卡住。
- OpenChatCut 自己的 `asset-import` 技能写着「Agent 读不到用户文件、请让用户拖进编辑器」。这句话是写给 OpenChatCut 内置 Agent 的，对 Toonflow 不适用，忽略它，也不要让用户手动拖文件。

工作区路径是相对路径（如 `assets/chat/xxx.png`）。拼成绝对路径的方法：把当前工作目录（cwd）和相对路径拼起来，Windows 下用反斜杠，例如：

```
C:\Users\<用户>\Personal\AI\Toonflow-app\data\workspaces\<工作区>\assets\chat\xxx.png
```

不确定文件在不在时，先用 `ffprobe` 查一下这个相对路径。

## 步骤

1. `openchatcut_status`：看有没有已连接的编辑器（`editors`）。没有编辑器时也能导入（offline 绑定），这时第 3 步必须用 `approvalMode: "auto"`。
2. `target_project`，传项目 id（没有项目时先 `create_project`，竖屏用 1080×1920）。
3. `begin_edit_session`，**一律带 `reuseExisting: true`**（`{"approvalMode": "manual", "clientName": "Toonflow", "reuseExisting": true}`）。这样上一轮留下、还没提交的草稿会被直接接管，不会报「An edit session is already active」。如果还是被拒绝，按下面「连接变 stale 时的固定恢复流程」处理。
4. `import_assets`：`{"paths": ["<绝对路径1>", "<绝对路径2>"], "editSessionId": "…"}`。返回值里有新素材的 asset id；内容重复的会被跳过并返回已有的素材。这一步不需要用户在 App 里确认。
5. 需要放上时间线、加动效时，接着用 `read_project`、`edit_item` 等工具，参数都带同一个 `editSessionId`。
   - 放素材：`edit_item` `{"adds": [{"type": "video", "assetId": "…", "fromFrame": 0}]}`（图片 `type: "image"`）。
   - 改片段：`edit_item` `{"updates": [{"id": "<itemId>", "durationInFrames": 186}]}`。`updates` 是数组，每项用 `id`，不要写顶层 `itemId`。
   - 新建轨道：`edit_track`。
6. `review_edit_session` 提交。manual 模式会在 OpenChatCut 里弹出审核卡片，告诉用户去 App 里点确认；auto 模式会直接生效。`get_edit_session` 的状态是 `applied` 之前，不要说已经完成。
   - 用户在 App 里点了采用后，工程就变了，这时 `get_edit_session` 往往返回 `stale`「Project … changed; re-initialize」。**这不是失败**：调 `target_project`（同一个 id）后用 `read_timeline` 看改动在不在。改动在，就是已经采用了。

## 连接变「stale」时的固定恢复流程

OpenChatCut 的编辑会话绑定在「某个编辑器窗口 + 某个工程版本」上。下面这些情况都会让连接和草稿变成 stale：

- 用户在 App 里刷新、离开再进入编辑器，或者重开了 App（编辑器实例换了）；
- 需要确认的工具（如 `create_motion_graphic_from_code`）执行成功了，或者用户采用了审核卡（工程版本变了）。

遇到 `stale`、「does not belong to this MCP transport」或「An edit session is already active」时，**按顺序**做，不要乱试：

1. `target_project`（同一个项目 id）。
2. `list_edit_sessions`，逐个看返回的会话：
   - `ownedByCurrentTransport: true` 并且没有 stale：直接接着用这个 `editSessionId`。
   - 其他情况：调 `recover_edit_session`，`action` 只能选它 `recoveryActions` 里列出的值。有 `resume` 就选 `resume`，否则选 `discard`。**不要用 `discard_edit_session` 丢弃别的连接开的会话**，那样一定会被拒绝。
3. `begin_edit_session`，带上 `reuseExisting: true`。
4. 被 discard 掉的草稿里的操作已经丢了，要重新做。做之前先用 `read_timeline` 看清现在的时间线。

为了少碰到 stale：

- 需要确认的工具放在**排时间线之前**做。例如先 `create_motion_graphic_from_code`，确认成功后马上走一遍上面的恢复流程，再开新草稿放素材、调位置，最后 `review_edit_session`。不要先把时间线排好，再去调需要确认的工具，否则排好的草稿会作废。
- 告诉用户：Toonflow 在操作期间，OpenChatCut 窗口保持打开、停在这个项目的编辑器里，不要刷新、不要切回项目列表，也不要最小化。

## 需要用户在 App 里确认的工具

会直接改动真实工程的工具（例如 `create_motion_graphic_from_code`、`detect_scenes`、`import_media`、`submit_*`、`delete_project`）第一次调用时返回 `needs_confirmation`，用户要在 OpenChatCut App 里点「确认」，然后**用完全相同的参数**再调用一次。这是 OpenChatCut 的安全设计，没法关掉。所以：

- 能用 Toonflow 自己的工具做的就不要调这类工具，例如找切点用 `videoFrames` 截帧，不用 `detect_scenes`。
- 先把所有草稿操作（导入、排时间线）做完，最后把需要确认的调用集中起来，一次告诉用户要点几个确认。
- 参数一改，之前的确认就失效了，所以确认后的重试不要改任何参数。

## 常见问题

- 「Tool "xxx" is not exposed in this MCP session」：说明 Toonflow 的 OpenChatCut 配置里带了 `x-openchatcut-tool-exposure: progressive` 请求头，大部分工具被隐藏了，而且 `list_edit_sessions` 这类工具用 ToolSearch 也搜不到。请用户在 Toonflow「设置 → 插件市场 → 顶部「MCP」标签 → openchatcut 卡片「编辑」→ 展开「更多设置」→ 请求头」里删掉这个请求头并保存（不是「已安装」里的 OpenChatCut 技能），下一条消息起所有工具都会直接出现在列表里。在那之前，可以先 ToolSearch 工具名把它激活，再调用。
- `load_skill` 返回「result was too large」：Toonflow 每次能收的量比较小，第一次就要分页读：`{"name": "<技能>", "file": "SKILL.md", "offset": 0, "limit": 8000}`，然后按返回的 `nextOffset` 继续读，`limit` 一直用 8000，直到 `nextOffset` 为 null。不要把 limit 调大，12000 以上经常失败。
- `view_timeline_frames`（截帧）很慢，经常卡住，要少用：
  - 每调用一次，OpenChatCut 都要新开一个无头 Chrome，用 Remotion 一帧一帧地渲染。只有视频和图片的帧大约 5 秒；画面里有**动态图形（motion-graphic）**的帧可能要几十秒，也可能卡住。OpenChatCut 3 分钟后把这次调用判为超时，但后台的渲染不会停（它自己的渲染上限是 10 分钟）。在它跑完之前，编辑器后面所有的调用（`edit_item`、`edit_track`……）都会跟着排队、超时，接着就会出现 stale。
  - 所以：每次最多截 2 帧。**画面里有动态图形的帧不要截**，动效请用户在 App 里拖动播放头看；要截帧就截动效开始之前的帧，用来看位置。
  - 截帧时不要同时调用其他 OpenChatCut 工具，等它返回再继续。
  - 一旦 timed out，**不要马上重试，也不要接着调别的编辑工具**（后台还在渲染）。停下来，告诉用户截帧卡住了，请他在 App 里播放这一段确认效果。草稿可以先用 `review_edit_session` 提交，让用户在审核卡里看。如果编辑器一直没反应，请用户关掉 OpenChatCut 再打开，然后按上面的 stale 流程恢复。

- 「does not belong to this MCP transport」或者「stale」：按上面「连接变 stale 时的固定恢复流程」处理。
- 路径报不存在：检查是不是传了相对路径，或者斜杠方向不对。
- 用户说在 App 里看不到项目：OpenChatCut App 和 MCP 用的是同一个服务（localhost:5199），让用户在 App 项目首页按 Ctrl+R 刷新。
