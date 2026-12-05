# OpenChatCut → Toonflow 剪辑面板移植进度

把 OpenChatCut（`C:\Users\keiyi\Personal\AI\OpenChatCut`，React + Remotion，约 28 万行）的剪辑能力用 Vue 原生实现到
Toonflow 工作区「剪辑」面板（`apps/web/src/pages/workspace/panels/video/`），同时让内置 Agent 与外部 MCP 都能调用。

- 不嵌入、不复制 OpenChatCut 代码（AGPL）；按其算法与功能重新实现，沿用 Toonflow 的工程结构 `VideoDoc`、FFmpeg 导出管线与画布通道。
- Agent / MCP 的剪辑工具定义在 `apps/server/src/agent/tools/videoEditor.ts`；MCP 通过 `createAgentTools` 自动暴露同一套工具，前端执行在面板 `index.vue` 的 `agentCall` 与 `agentOps.ts`。
- 状态：✅ 已完成　🟡 部分完成　⬜ 未开始　➖ 不移植（Toonflow 已有等价功能或不适用）

## 已有基础（移植前 Toonflow 已具备）

多轨时间线（磁性 V1）、切开/合并/波纹删除/提升提取、源监视器三点编辑、14 种转场、调整图层特效、关键帧与缓动、蒙版、混合模式、
调色基础参数、文字/图形/贴纸、SRT 导入导出、标记、快照版本、录音配音、音乐库、FFmpeg 导出（MP4/GIF/MP3/WAV、分段、单轨）、
Agent/MCP 工具 `getVideoEditor`、`openVideoProject`、`editVideo`、`exportVideo`。

## 功能对照与进度

| # | OpenChatCut 功能 | 对应 OCC 模块 | 状态 | 说明 |
| --- | --- | --- | --- | --- |
| 1 | 静音检测、去除停顿 | `src/audio/silence.ts`、`silence-tools` | ✅ | RMS 包络 + 相对/绝对阈值；V1 片段同步切除所有轨道。OCC 的 Silero VAD 二次确认未移植 |
| 2 | 节拍检测、节拍标记、卡点剪辑 | `src/audio/beats.ts`、`beat-tools` | ✅ | 频谱通量 + 自相关测速 + 相位拟合 + 4/4 重拍 |
| 3 | 响度标准化（LUFS） | `src/audio/loudness.ts`、`loudness-tools` | ✅ | 400ms 门限块积分响度（未做 K 加权），设片段音量 |
| 4 | FCPXML 导出 | `src/export/fcpxml.ts` | ✅ | FCPXML 1.9：V1 主故事线，其余视频/音频轨为连接片段，变速写 timeMap；文字暂不导出 |
| 5 | Agent/MCP：音频分析与上述操作 | `agent/tools/*` | ✅ | 新工具 `analyzeVideoAudio`（只读）；`editVideo` 新增 `removeSilence`、`beatMarkers`、`cutToBeats`、`normalizeLoudness`；`exportVideo` 支持 `fcpxml` |
| 6 | Agent/MCP：更完整的编辑操作 | `edit-item-*`、`effect-tools`、`captions-tools` | ✅ | `setClip` 增加调色、旋转、裁切、混合模式、边框；`editVideo` 新增 `setTextStyle`、`addEffect`、`keyframes`；新工具 `undoVideo`（撤销/重做） |
| 7 | 逐词转写、文本剪辑（删词即删片段） | `src/transcript/*` | ✅ | 本地 whisper.cpp v1.9.2（服务端一键安装命令行 + ggml 模型 base/small/large-v3-turbo-q5_0，HF 与 hf-mirror 双源），token 时间戳按字节合并成逐词；「文稿」面板点词跳转、拖选删除即剪，同轨同素材的所有片段一起切。OCC 的云 ASR（AssemblyAI 等）、说话人与译文变体未移植 |
| 8 | 口癖/重复语句清理 | `clean-script-rules`、`script-tools` | ✅ | 嗯/呃/um/uh 等口癖（汉语语气词只在独立出现时删）、紧接着重复的词组删前一次；可选删「那个」「就是说」等口头禅 |
| 9 | 说话人区分、多机位 | `src/multicam/*`、`multicam-tools` | 🟡 | 多机位同步 ✅：50 Hz 起音包络互相关对齐（合成测试误差 10ms），其他机位放到「机位N」轨道（静音、隐藏），外接录音放「外录N」并静音参考片段；`showAngle` 指定时间段切到某机位。右键「多机位同步（按声音对齐）」/ Agent `multicamSync`、`showAngle`。说话人区分需要额外模型，不做 |
| 10 | 字幕样式预设、逐词高亮（卡拉 OK）、字幕避让人脸 | `src/captions/*`、`caption-avoidance-tools` | ✅ | 8 种短剧字幕样式（白字黑边、黄字、短剧大字、综艺描边、电影细字、黑底、粉色甜宠、悬疑红字）；逐词高亮按转写时间逐字变色，预览实时绘制，导出按阶段生成 PNG 用 concat 清单叠加。避让人脸不做（字幕固定在下方，短剧通用） |
| 11 | LUT 调色、自动调色、示波器 | `src/color/*`、`auto-grade-tools`、`color-scope-tools` | ✅ | 10 种内置短剧风格 LUT（青橙电影、冷峻悬疑、暖阳甜宠、复古胶片、赛博霓虹、古装暖金、夜景蓝调、冷硬褪色、高反差黑白、清新日系）+ 导入 .cube，可调强度；预览 WebGL2 三维纹理，导出 FFmpeg `lut3d`。自动调色：抽 8 帧统计亮度/反差/饱和度，设亮度、对比度、饱和度（右键「自动调色」/ `autoColor`）；色彩检查 `inspectVideoColor` 返回统计、直方图、过曝死黑与偏色（代替示波器给 Agent 用） |
| 12 | 转场全集 | `src/gl/*`、`shader-tools` | ✅ | 共 24 种：原 14 种 + 闪色（可选颜色）、亮度溶解、柔边擦除、亮线擦除、翻页、焦点转移、烧胶片、冲击、蓄力推进、径向模糊。预览 CSS / 导出 FFmpeg 滤镜，24 种均用 FFmpeg 实际导出核对。不另做通用着色器体系 |
| 13 | 动态图形（MG）模板 | `mg-*-tools`、`template-tools` | ✅ | 短剧常用的手机界面模板 `phoneUi.ts`：IG 多图滑动 / 帖子左右滑 / 信息流上下刷、小红书笔记、微信聊天、IG 私信、消息通知、微博热搜、来电、手机外框；素材面板「手机」页、属性面板编辑内容、右键「放进手机外框」；导出按状态去重生成 PNG 序列。Agent `phoneScreen`、`setPhoneScreen`、`phoneFrame`。OCC 的代码生成 MG 不做 |
| 14 | 智能重构图（自动换画幅跟随主体） | `src/reframe/*`、`reframe-tools` | ✅ | 不用检测模型：64 像素灰度帧上按边缘 + 运动能量找主体窗口，3 帧中值、死区、镜头切换直接跳，写成 x（或 y）缓动关键帧，片段改为填充。右键「自动跟随主体（换画幅）」/ `reframe`。合成移动物体测试导出后主体始终在 9:16 画面内 |
| 15 | 场景检测（镜头切分） | `src/scene-detection/*` | ✅ | FFmpeg 低分辨率、自适应帧率计算 scene 分数，去抖并区分硬切/渐变；在切换处切开或加标记。OCC 的切点前后证据帧缩略图未移植 |
| 16 | 人声分离 | `isolate-voice-tools` | ✅ | 接入设置 → 插件市场 → 人声分离（GPT-SoVITS 的 BS-Roformer，本地显卡）：右键「人声分离」或 Agent `separateVoice`，人声 / 伴奏 WAV 放到空闲音轨，原片段静音；结果存 `assets/videoEditor/stems` 并按文件复用 |
| 17 | AI 生成图片/视频/配音/音乐/音效 | `generate-tools`、`server/plugins/*` | ➖ | 由 Toonflow 画布节点与媒体供应商负责，素材经「从画布挑选」进入剪辑 |
| 18 | 素材库在线搜索（Stock） | `stock-tools`、`media-search` | ➖ | 需第三方素材库 API key；短剧素材由画布生成 |
| 19 | 剪映草稿导出 | `jianying-export-tool` | ✅ | 导出对话框「剪映草稿」/ Agent `exportVideo format:jianying`：写 draft_content.json（含 draft_info.json）与 draft_meta_info.json，服务端复制到本机剪映专业版与 CapCut 草稿目录并登记到草稿列表（root_meta_info.json，先备份为 .toonflow.bak）。含片段入出点、变速、音量、位置缩放旋转、不透明度、模糊背景与文字；转场、特效、蒙版、关键帧、LUT 不写入 |
| 20 | EDL / FCPXML 导入 | `timeline-import-*` | ➖ | 短剧在 Toonflow 内生成与剪辑，不需要从其他软件导入 |
| 21 | 导出质检（黑帧、静音段、响度） | `export-qa-tools` | ✅ | MP4 导出后自动质检：黑场、冻帧（排除图片片段）、1.5 秒以上无声、EBU R128 积分响度（建议 −16 至 −12 LUFS）、真峰值（> −1 dBTP 报警）；导出状态旁可点开问题并定位，Agent 导出结果附带质检摘要 |
| 22 | 片段替换、项目内语义搜索 | `media-pool-tools`、`semantic-search` | ➖ | 需向量模型，短剧工程素材量小，不做；文稿内按文字找台词位置见 `transcribeVideo query` |
| 24 | 素材导入 | `import_media`、`import_url_asset`、`download_media` | ✅ | 面板「导入」按钮与拖放（已有）；Agent `importVideoMedia` 在服务端把本机文件 / 文件夹 / http(s) 直链（≤500MB，拒绝内网地址）复制到 `assets/videoEditor/imports`，`listVideoMedia` 列工作区素材 |
| 25 | Agent/MCP 工具对齐 OCC | 约 100 个 OCC 工具 | ✅ | 新工具 `viewVideoFrames`（按导出效果渲染时间线或素材画面，以图片返回）、`probeVideoMedia`、`listVideoMedia`、`importVideoMedia`、`inspectVideoColor`、`manageVideoProjects`（列出/重命名/复制，不删除）、`videoVersions`（快照）、`listVideoFonts`、`videoExports`；`editVideo` 新增 `duplicate`、`setTrack`、`removeTrack`、`clearTimeline`、`watermark` 及上面各项。OCC 的网页搜索、素材库、发布、技能、代码执行、AI 生成不对应 |
| 26 | 播放与声音行为 | 预览播放器 | ✅ | 播放速度 0.25–4×（记住）；重新打开工程回到上次播放头；点击/拖动时间线定位先暂停；播放中按 M 打标记扣除声卡延迟；主时钟在没有 V1 画面时跟随正在发声的音频元素，避免纯音频段漂移 |
| 23 | 发布到平台 | `publish-tools` | ➖ | 需各平台账号授权，导出后手动发布 |
| 27 | 精彩片段（高光） | `find_highlights` | ✅ | 不用模型：每 0.5 秒按音量、声音起伏（20ms 能量上升）、画面变化打稳健标准分，加权后滑窗取得分最高且互不重叠的几段，边界挪到 ±0.75 秒内最安静处；给关键词时念到的位置加分（需转写）。只读工具 `findVideoHighlights`（时间线片段或素材文件），`editVideo highlightReel` 只留高光，右键「只保留精彩片段」。切掉部分里的字幕、其他片段会在 notes 列出 |
| 28 | 安全区避让 | `apply_caption_avoidance`、`place_graphics_in_safe_zone` | ✅ | 抖音 / Reels / Shorts / 三者合并 / 通用 5% 安全区；文字按绘制规则估算大小，先收窄换行、仍放不下再缩字号，画中画 / 贴纸挪动或缩小；字幕再避开同一时间的图形（先上后下）。V1、手机模板、锁定轨不动，有位置动画的片段只提示。`editVideo safeZone`，右键「移进安全区」/ 空白处「全部移进安全区」。OCC 的避让人脸不做 |
| 29 | 音画联动组 | `manage_link_group` | ✅ | 片段 `link` 字段；分离音频、人声分离、多机位外录自动联动。每次修改（含拖动中）比较前后时间线：同组一起移动、修剪、切开、删除；V1 片段只带动别人。复制时副本另成一组，只复制一个则不联动；只切了一轨的去静音会解除该组。右键「音画联动」/「解除联动」，片段名前显示 🔗；`editVideo link` / `unlink` |

## 文件位置（本次新增）

- `apps/web/src/pages/workspace/panels/video/audioAnalysis.ts`：静音、节拍、响度的纯函数与时间线编辑。
- `apps/web/src/pages/workspace/panels/video/fcpxml.ts`：FCPXML 生成。
- `apps/web/src/pages/workspace/panels/video/media.ts`：新增 `samplesOf` 读取单声道 PCM。
- `apps/web/src/pages/workspace/panels/video/scenes.ts`：镜头切换解析、去抖、切开与标记；`media.ts` 新增 `scenesOf`。
- Agent/MCP：新工具 `detectVideoScenes`（只读）；`editVideo` 新增 `splitScenes`、`sceneMarkers`。
- `apps/server/src/utils/whisper/`：whisper.cpp 安装、转写任务（提取 16k 单声道 → `whisper-cli -ojf`）、按文件缓存到工作区 `.toonflowVideo/cache/transcript-*.json`；`words.ts` 把 token 合并成逐词。接口 `/api/whisper/{status,install,cancel,transcribe,job,stop}`。
- `apps/web/src/pages/workspace/panels/video/transcript.ts`：词的时间换算、删词即剪、口癖与重复、字幕分行；`whisper.ts`：接口与转写设置；`components/transcriptPanel.vue`：「文稿」面板（顶栏文件图标，与属性面板共用右侧）。
- Agent/MCP：新工具 `transcribeVideo`（只读，返回「词序号 源文件秒 词」）；`editVideo` 新增 `cutWords`、`cleanSpeech`、`speechSubtitles`。右键菜单「文稿」：打开文稿 / 清理口癖与重复 / 按对白生成字幕。
- `captions.ts` 逐词高亮绘制；`presets.ts` 的 `captionPresets` 字幕样式；文稿面板可选样式与「逐词高亮」；`speechSubtitles` 新增 `preset`、`karaoke`。
- `exportQa.ts`：导出质检的滤镜与报告；`media.ts` 新增 `checkFile`。
- `lut.ts`：内置 LUT 生成、.cube 解析与强度混合；`components/lutCanvas.vue`：预览的 WebGL2 LUT 画布；`setClip` 新增 `lut`、`lutAmount`。
- `jianying.ts`：剪映草稿生成；`apps/server/src/routes/jianying/install.ts`：复制到本机剪映 / CapCut 草稿目录。
- `separation.ts` 与 `apps/server/src/utils/vocalSeparation/separate.ts`：剪辑面板的人声分离任务，接口 `/api/vocalSeparation/{separate,separateJob,separateStop}`；`timeline.ts` 新增 `placeStems`；`editVideo` 新增 `separateVoice`。
- `phoneUi.ts`、`components/templateFields.vue`：手机界面模板；`reframe.ts`：自动换画幅；`multicam.ts`：多机位同步与切机位；`colorMatch.ts`：色彩统计与自动调色；`media.ts` 新增 `framesOf`、`colorFramesOf`、`peekFrames`。
- `apps/server/src/agent/tools/videoMedia.ts`：服务端素材导入、素材列表、导出记录（不经过页面）。
- `highlights.ts`：精彩片段打分与挑选；`safeZone.ts`：平台安全区、文字 / 片段范围估算与避让；`links.ts`：音画联动与同步（`useHistory` 新增 `normalize` 参数，面板传入 `syncLinks`）；`timeline.ts` 新增 `relinkCopies`。
- 右键菜单：视频片段「镜头检测」（切开 / 加标记 / 灵敏检测含渐变）；片段「去除静音」「检测节拍并标记」「按节拍卡点」「响度标准化」；导出对话框新增 FCPXML。

## 变更记录

- 2026-12-05：建立对照表；完成 #1–#6。web / server 类型检查与构建通过；DSP 与时间线函数用合成音频手动核对（静音段、120 BPM 节拍、卡点、FCPXML 结构）。
  尚未在运行中的应用里实测：右键「声音分析」菜单、真实素材上的效果、FCPXML 导入 Final Cut / 达芬奇。
- 2026-12-05：完成 #15 镜头检测。类型检查与构建通过；用本机 FFmpeg 对合成的三镜头视频实测滤镜，3 秒、6 秒两处切换检出，切开后入出点正确。面板内右键菜单尚未实测。

- 2026-12-05：完成 #7 逐词转写、#8 口癖清理，#10 完成按对白生成字幕。类型检查与构建通过；whisper.cpp v1.9.2 压缩包已下载核对 SHA256；逐词合并用模拟的 `-ojf` 输出（含被拆开的汉字字节）核对，删词、口癖、重复、字幕分行用合成文稿核对。
  未实测：在本机实际运行 whisper-cli 识别真实语音（会话中运行被权限拦下），以及面板内的安装、转写与删词交互。

- 2026-12-05：按短剧用途收尾。完成 #10（字幕样式、逐词高亮）、#11（LUT）、#16（人声分离接入）、#19（剪映草稿）、#21（导出质检）；#9、#12、#13、#14、#18、#20、#22、#23 判定为短剧不需要或 Toonflow 已覆盖，标为 ➖。
  类型检查与 web / server 构建通过。用本机 FFmpeg 核对：逐词高亮的 concat 叠加时序、LUT 经 `lut3d` 后的颜色与 JS 计算一致、质检在合成片上检出黑场 / 冻帧 / 无声 / 响度偏低；剪映草稿结构对照本机 CapCut 草稿核对字段。
  未实测：剪映 / CapCut 实际打开生成的草稿、面板里的 LUT 预览画布、人声分离在真实素材上运行、导出质检在应用里的显示。

- 2026-12-05：补齐转场（24 种）、手机界面模板、自动换画幅、多机位同步、自动调色 / 色彩检查、素材导入、Agent/MCP 工具对齐 OCC、播放行为。#9 🟡、#11–#14 ✅，新增 #24–#26。
  web / server 类型检查与构建通过。本机 FFmpeg 实测：24 种转场全部导出成功并核对转场中点画面；自动换画幅对合成移动物体导出 9:16，主体全程在画面内；
  逻辑测试 25 项（多机位对齐 2.37 秒误差 10ms、切机位、自动调色、文稿搜索、手机界面 / 水印 / 轨道 / 清空等新操作）全部通过；服务端工具测试（全部 schema 生成、新操作参数校验、查看画面返回图片内容、素材导入复制 / 重名 / 拒绝内网地址、素材列表、导出记录）全部通过。
  未实测：通过真实 MCP 客户端连到运行中的 Toonflow 调用（本机 MCP 设置为关闭，会话中未改设置）；手机模板的浏览器绘制与导出、面板内各右键菜单。
- 2026-12-05：Toonflow 自带 Agent（Claude Opus 5.5）在运行中的应用里实测全部剪辑工具（Agent → 画布通道 → 剪辑面板 agentCall），测试工作区 openchatcut-test，共 3 轮 30 余次调用：
  导入文件夹、素材列表 / 信息、工程列出 / 新建、多机位同步（算出 1.5 秒）、切机位（截帧确认）、自动调色、竖屏跟拍、转场 dipColor（中点整屏 #ff3366）、图片水印、手机微信聊天、轨道改名、复制、撤销 / 重做、查看画面、色彩检查、字体、快照、导出与质检、导出记录均成功；transcribeVideo 因本机未装 whisper 按预期提示安装。
  据此修正：manageVideoProjects、videoVersions 改为平铺参数并默认 list，save 名称可省略（按时间命名）——原联合类型在模型省略参数时直接拒绝；openVideoProject 新建可带 aspect（9:16 / 16:9 / 1:1 / 4:5 / 3:4）；
  导出混音总线加 alimiter（约 −2 dBFS，不自动增益）——响度统一后真峰值曾达 +4.59 dBTP，加后同样素材 ×4 音量导出为 −1.8 dBTP。

- 2026-12-05：补上短剧用到的三项 OCC 功能：#27 精彩片段、#28 安全区避让、#29 音画联动组；修正文字水印位置（文字 x 是文字块中心，原按边缘算，右上角水印会超出画面）。
  web / server 类型检查与构建通过。逻辑测试 33 项通过（联动的移动 / 修剪 / V1 前插入 / 切开分组 / 删除 / 复制 / 去静音 / 撤销与拖动、安全区字幕 / 长标题 / 画中画 / 字幕避让 / 横屏、合成音频高光、水印边距、高光删字幕提示）；原 25 项逻辑测试仍通过。
  Toonflow 自带 Agent 实测（openchatcut-test 新建「短剧补充测试」）：findVideoHighlights 在合成素材里找到 15–20.5 秒的响亮段，highlightReel、safeZone、link / move / unlink、viewVideoFrames 全部成功；据其反馈 highlightReel / removeSilence 的 notes 增加被一并删除的文字与片段。
  面板实测：右键「分离音频」后两片段带 🔗，音频右键有「解除联动」，水印右键有「移进安全区」。未实测：鼠标拖动联动片段、带关键词的高光（本机未装 whisper）。

- 2026-12-06：viewVideoFrames（及「导出当前帧」）提速。原单帧把 `-ss` 放在输出端，每张都从时间线 0 秒合成到该帧，且每张另跑一次 ffmpeg 转 JPEG。
  现在单帧只渲染取帧时刻前 0.25 秒到后 0.25 秒（`frameWindow`）：窗口外的片段、文字、特效不进滤镜图，各输入跳到窗口起点（时间戳按跳转点换算回时间线秒），纯色与静态图片流移到窗口起点，末尾 `trim` 取帧；
  prepare 只画该时刻出现的文字 / 蒙版 / LUT，逐词高亮与手机界面只画当时一张；查看画面渲染时直接缩小输出 JPEG。
  实测（合成 58 秒 720×1280 时间线：倍速片段、淡化与推入转场、调色、Ken Burns、带蒙版与旋转关键帧的图片、抖动与缩放特效、字幕，8 个时间点）：旧 60 秒 → 新 1.9 秒，第 57.9 秒单张 17.6 秒 → 0.2 秒；
  与旧渲染逐像素相同，只有 Ken Burns 片段相差不到一像素（zoompan 时钟，PSNR 35–44 dB，去掉 Ken Burns 后全部相同）。web 类型检查与构建通过。未实测：在运行中的应用里由 Agent 调用、逐词高亮与手机界面的单帧。
- 2026-12-06：时间线转场标记（对应 OCC 的 transition marker 与转场右键菜单）。原来只有被缩略图盖住的白色渐变、无名称。
  现在 V1 上与上一片段重叠的部分画斜纹，切点正中放「⇄ 转场名」标记（片段窄于 90px 时只显示图标），悬停显示类型、方向、实际时长；点击选中后一片段；
  右键：转场类型、时长（0.3–2 秒）、方向（有方向的类型）、删除转场（锁定轨道上不可用）。`withTransition` 移到 videoModel.ts，与检查器共用。
  面板实测（工程「我们是不是见过」EP 001）：6 个转场分别显示漏光、交叉叠化、闪白等名称，右键菜单弹出且选中后一片段；未在实测中修改转场。

## 下一步建议

1. 实测：重启 server、Ctrl+F5 后，转写一段口播（#7），生成「短剧大字 + 逐词高亮」字幕并导出 MP4，看质检结果。
2. 导出一份剪映草稿，在剪映 / CapCut 里打开核对；若剪映提示草稿损坏，按其报错补字段。
3. 给片段套 LUT，对照预览与导出颜色。
