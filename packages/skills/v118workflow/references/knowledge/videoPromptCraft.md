# 视频模式、模型模板与声音知识

用于视频准备与验收。先读取已确认分镜、制作单元及真实参考，再只读本文件中本次适用模板；风格使用 [视觉风格](visualStyles.md) 的当前确认条目，镜头、计时与连续性用 [镜头知识](shotCraft.md)。本文件吸收 v1.1.8 的四份模型提示词，另加 MiniMax H3 官方格式（非 v1.1.8 原有，2026-11-17 用户加入），不引入其他 workflow 的 Seedance 路由或默认模型。

## 先选实际输入模式

| 已确认能力与路线 | 可采用的模板（模型专用优先） | 制作单位 |
|---|---|---|
| Seedance 2.0，实际可用的文本多参输入 | 下文中文三段式 | 一个确认片段，包含原有全部子镜头 |
| Wan 2.6，实际支持单图首帧 | 下文英文叙事单首帧 | 一个确认镜头及一张首帧 |
| 已确认首帧/首尾帧，要求连续镜头 | 下文 Visual/Motion/Camera/Audio/Narrative | 一个已确认连续动作单元；本流程首帧路线默认每镜一单元 |
| Meta Muse Video 2，文生 / 关键帧 / 多参 / 编辑 / 动作与白模参考 / 续拍 | 完整读取 [Muse Video 2 指南](museVideo2.md)；执行指令用中文，台词、OS/VO 和画内文字保留原文，不套通用模板 | 文生、多参按确认片段，首帧按镜；编辑处理原段，续拍只写新增内容 |
| 其他实际可用的多参模式 | 下文 References/Instruction | 一个确认片段；真实分镜图可有可无 |
| MiniMax H3，按真实输入为无参考 / 首帧 / 首尾帧 / 尾帧 / 参考素材 | 下文 MiniMax H3 官方格式（T2VA / I2VA / FL2VA / L2VA / Ref2VA） | 一个确认片段或镜头，4–15 秒 |
| HappyWan / HappyWan Prime（即梦），文生 / 首尾帧 / 多参 | 下文 HappyWan 中文四段式 | 一个确认片段，包含原有全部子镜头 |

这张表是内容模板选择，不是模型兼容性白名单。先查模型支持的媒体类型/数量、模式、时长、分辨率、声音与当前节点配置。未指定模型先确认，不因出现“短剧”就选 Seedance；2.5 或其他版本不能冒称已被 v1.1.8 模板验证；H3、HappyWan 模板分别按各自官方指南，同样不是 v1.1.8 原有。

旧 generateVideoPrompt 路由实际优先级为：数据库已绑定且可读的自定义模型提示词 → 模型名包含 wan 和 2.6 → 名称匹配 Seedance 2.0/2-0 → 首尾帧相关 mode → 字符串数组形式的多参 mode → 通用提示词配置备选。Wan 分支注释写“首尾帧”，实际加载文件和正文都是单图首帧，不能据注释要求尾帧。这些是旧路由事实，当前不访问旧数据库或拼旧 mode 字符串；用户明确选择的模板与当前 schema 优先。

旧通用模板假定收到 12 项 videoDesc 字段、分镜图标志等，真实路由最终只注入 videoDesc 和 duration。迁移时直接读取本集保存的完整分镜、节点输出和采用记录，不因旧模板写过某字段就认为它实际存在。

## 所有模板共用的内容约束

1. 先列单元来源、原镜号顺序、完整台词、声音、动作起终状态、实际参考及总时长；不重新分组、不合并已确认镜头。
2. 一份提示词只服务当前制作单元。开头或正文的说明要与实际输入一致；资产图负责身份/外观，分镜图负责该镜构图，不把角色卡说成首帧画面。实际输入 A 特写全身三视图时，用一个编号说明「左侧特写定脸和发型，右侧正、侧、背三个全身定体型、整套服装和各角度外观，四个形象是同一个角色」。实际输入 B 单脸三格卡时，用同一个引用编号说明「左格定脸，中格定体型和正面服装，右格定背面发型与服装，三格是同一个头身完整的角色」。实际输入 C 半身三视图时，用一个编号说明「同一人正面、斜侧与背面胸像，参考脸、发型与可见上装」，不把三个角度当成转身动作或时间顺序，图外衣鞋以已确认设定为准。按镜头景别呈现，不复制拼版、缺头或分身效果。
3. 图像、视频、音频必须是真的媒体输入，不是 URL 字符串、文件名或虚构编号。统一输入序列与供应商分类型请求的映射按 [画布执行](../canvasOperations.md) 核对；无法证明映射时停在待确认，不自行改编号。
4. 模板出现 {{ref N}} 时只是宿主执行引用占位，编号须回读后填写。旧 @图N / @图片N 不直接照抄；尤其不能沿用旧模板把音频称为“图片”。
5. 说话者与声音归属明确。普通对白有对应口型；OS/VO 不让画面人物跟着张嘴，听者反应镜也不转移说话人。所有台词保持原语言原字句。
6. 人物表演/对白默认优先参考 [FOYEGE 对白暗流编排](foyegeDialogueFlow.md)，非对白肢体表演取适用原则，纯环境不硬套。最终 prompt 的既有动作/叙事段落须简短自然地连写源剧情或已确认设计支持的目标/原因、触发、可见动作/声音及对方反应/状态变化，不只留在内部分析或制作说明，不新开字段、不改变模板。动作仍写可见过程、速度和结束状态；原因不能替代动作，不逐动作附心理解释。不添加台词、隐藏动机、地点、人物或装饰事件，不强加结巴、抢话、沉默或情绪微动作，无依据的环节不补。
   - **活人底色（默认要写，2026-11-17 用户加入，参考 aigc-film-studio《ACTING SYSTEM》）**：每个看得见的角色同时写四项——①手上有事做，只用场景或角色身上已有的物件与身体，不新增道具；②本单元最有分量的一句台词或事件让手上的事停住，之后继续、变慢或不再继续，每单元 1–2 次；③对方说话时听者有呼吸、视线、手上的变化，可在话未说完时开始；④眼睛是活的（死眼是 AI 表演最常见的破绽）：视线在说话对象、手上的东西、身边物件之间移动并落回，不冻结在一点，眼睛先于头转；眼睛湿润、有眼神光；开口前或听到要紧处眼神先变，再说话或动作；眨眼频率和视线稳定度随情况变（紧张快而不稳，平静慢而稳），单元内情况一变眼睛跟着变；源剧情或已确认人设是冷静、强势的角色时可少眨、盯得久，写成有意的且视线仍缓慢移动，不是冻住，不为气场自行给角色定这种性格。底色不改变人物/道具的位置、数量、归属、状态、关系或信息，不算新增动作或微表情；仍不新增拿取/放下/递交/起身/走位等状态变化、道具或剧情，不借底色暗示源剧情没有的情绪；只写本镜看得见的部位。拿不准属于底色还是剧情事件时按剧情事件处理，不写。
7. 继承已采用场景光照和视觉风格；不根据旧英文示例另造黄昏、冷调、服装或风向。旧模板光影段仅在确认输入确有相应信息时保留。
8. 默认只用真实环境声、动作声，不自行配乐。画内文字与画外字幕分开；不能为了默认“无文字”删掉剧本中的信件、招牌、屏幕信息或用户明确字幕需求。
9. 时长在画布配置与台词容量中必须明确，即使所选写作模板不在 prompt 正文写秒数，也不能交给模型随意推断。单元上限为本流程 15 秒与实际模型能力较小者；不兼容则回分镜确认。

## Seedance 2.0 中文文本多参

沿用旧模板“三段式”：先定义主体/场景/道具，再依原镜号写全部镜头，最后给简短风格与稳定性约束。只适用于本次确认采用该模型及输入模式时；不强制其他模型改成这套语法。

### 填写方法

- 第一段把每个实际参考与两三个核实过的稳定特征绑定，角色用 <主体1>、场景用 <场景1>、道具用 <道具1>；三类标签分别编号。标签是 prompt 内部指代，不是节点 ID。
- 同场已有确认承接说明，原样放在定义之后，作为首镜起始状态。新场首片段不强行写承接；实际上一段输出还未采用时只记规划状态。
- 一镜对应原分镜一条，不跳镜、不调序。每镜按“景别及主要运镜 → 动作/表情 → 位置与朝向 → 台词/音效”组织。
- 一镜使用一个主要运镜；正文用原镜号，不写绝对时间轴。旧模板认为精确秒数表达不稳定，因此采用此写法；真实时长仍配置在节点并留在单元说明。
- 台词用花括号，音效用尖括号；不把内部资产 ID、工具调用、审核说明塞进执行 prompt。

~~~text
将 {{ref 1}} 中的[已核实的稳定身份特征]定义为 <主体1>（角色A）；
将 {{ref 2}} 中的[已确认空间锚点]定义为 <场景1>（场景名）；
将 {{ref 3}} 中的[已确认结构特征]定义为 <道具1>（道具名）。

[有则逐字保留：承接上镜的确认说明]

镜头1：[景别 + 一个主要运镜]。<主体1> 在 <场景1> 的[位置]面朝[方向]，
[确认动作及表情的可见演进]，与 <道具1> [真实互动]。
<主体1> 说 {原台词}，音色：[已确认声音特征或真实音频引用]。<[具体声源]>。
镜头2：[原分镜的下一镜，沿用身份、道具归属与前镜结束状态]。
[无台词镜只写无台词及实际音效；OS/VO使用对应标注并保持人物不对口型]

[当前已确认风格的必要短标签]；主体身份与脸部稳定，动作连贯，
保持明确的角色差异和空间关系，无无依据分身、水印或画外覆盖文字。
~~~

音色只在有语音时安排。已有确认音频样本且模型支持该输入时，绑定该角色真实音频；无样本不强制用户提供。可按“年龄感、音高、清亮/沙哑等质感、厚薄、发音、气息、语速、情绪特征”提出简洁声音方案，未经确认不把旧表按性别/反派身份给出的默认声音当事实。无需九个维度都堆满，也不能给没有声音能力的模型许诺音色控制。

~~~text
普通对白：<主体1> 说 {原台词}，音色：[确认描述]；只有该说话者口型对应。
内心独白：<主体1> 内心OS {原台词}，音色：[确认描述]；嘴部不随声音开合。
画外音：画外音VO {原台词}，[明确声音来源]；在画人物不跟随旁白对口型。
无台词：无台词，<[需要的环境声或动作声]>。
~~~

约束包只加本单元需要的项。普通多主体场景可明确人数与辨识特征，防止克隆；剧情确有双胞胎不能套旧“禁止外形相同人物”删角色。不能因旧模板多人动态例子写“固定机位”就覆盖用户确认的跟拍。

## Wan 2.6 单图首帧

输入是一张已采用首帧和一个确认镜头。用英文叙事段落：风格基调 → 主体动作和环境 → 摄像机收尾。没有尾帧，不使用参考编号；首帧仍通过真实图像输入传入。

人物只写由首帧核实的少量识别特征，重点放在接下来怎么动。情绪用动作暗示，例如“目光下落、肩膀缓慢沉下”须是确认表演，不能用模板凭空增加。不用 4K、cinematic、high quality 反复堆砌，不靠英文翻译更改台词语言。

~~~text
[A concise sentence expressing the approved visual style.]
[Character name and a few verified identity features] begins in [the exact adopted first-frame state],
then [the confirmed action, pace and emotional progression], ending in [the confirmed end state].
[The verified setting, relevant object and spatial relationship; no invented scenery.]
[Only an already approved and consistent lighting constraint, if necessary.]
"[原语言完整台词]" — [Speaker] (dialogue / inner monologue, OS / voiceover, VO).
[Specific environmental and action sounds, or No dialogue where applicable.]
Captured in [starting shot size and angle], [the confirmed camera movement and endpoint],
as one continuous shot.
~~~

无台词时删台词行，写 No dialogue；有 OS/VO 时明确人物 silent lips。模板正文不写秒数，节点 duration 仍使用已确认值。旧路由只凭名称命中不能证明今天的 Wan 节点支持同样音频或时长，遇能力冲突先调整方案确认。

## 通用首帧/首尾帧五段式

用于用户已确认的连续镜头：首帧给起始状态，尾帧仅在当前模式支持且实际需要时使用。纯文本描述主体，不在正文内编号引用帧；起尾帧位置由真实模式/输入绑定。

~~~text
[Visual]
[Character A]: [verified identity anchors], [starting position and posture], [speaking/silent].
[Character B, if present]: [verified identity anchors], [position], [speaking/silent].
[Confirmed setting, relevant prop and approved style.]

[Motion]
0s-[t1]s: [The first confirmed action and state change].
[t1]s-[total]s: [The subsequent confirmed action ending in the adopted end-frame state if supplied].

[Camera]
[Starting size and angle], [one continuous camera path and final framing],
single continuous take, no cuts.

[Audio]
[Actual planned interval]: "[原语言完整台词]" — [speaker] (dialogue, lip-sync active).
[OS/VO, if present, with silent lips; other characters remain silent].
[Specific environmental and action sounds].

[Narrative]
[The existing dramatic beat and its relation to this confirmed unit; no added event].
~~~

时间轴只在该模板且真实模式适合时使用，每段至少 1 秒、连续覆盖已确认总时长；秒数需按对白容量和动作分配，不平均切块、不捏造精确控制保证。说话状态可以随区间变化；不同人物各有台词时明确谁何时 speaking，其他时段 silent，不把角色永久标 silent。

首尾帧不得表现无法在给定时长内完成的位移/形变，也不能用“无切镜”把原来两场硬拼成一个空间。旧模板示例含多个分镜，但其正文要求一个连续镜头；若现有确认单元包含真实切镜，回模式/分镜确认，不自行删镜去适配。

## 通用多参 References/Instruction

适用于其他真实可用多参模式。保留“参考用途清单 + 英文执行说明”，画面身份由实际参考承担；台词保持原文，时长在节点配置中明确。

~~~text
[References]
{{ref 1}}: [Character A identity reference].
{{ref 2}}: [Confirmed scene reference].
[Only list other real inputs; describe their actual type and purpose.]

[Instruction]
[Approved visual style in a short phrase].
Shot [original number]: [Shot size and camera move].
The character from {{ref 1}} [confirmed action and expression],
[explicit screen position, facing direction and interaction],
in the environment of {{ref 2}}.
"[原语言完整台词]" — [speaker] (dialogue / inner monologue, OS / voiceover, VO).
[Specific physical sounds; other characters' lip-sync state when needed].
Shot [next original number]: [Next confirmed shot with matching continuity].
[Retain the confirmed ending state and exclude only unrequested overlays or duplicates].
~~~

如果实际接入了本镜已采用分镜图，可加“Use {{ref N}} as the composition reference for shot K”；缺分镜图便不写这句、不分配假编号，资产参考仍然有效。若整单元确实无媒体输入且模型允许，使用已确认的纯文本路线与可读主体名，不假装多参参考存在。

旧通用文件同时写“单条分镜不做跨镜”却用跨分镜示例，又在无分镜图时禁止所有引用；迁移保留其参考与正文分离的写法，以本集确认单位与真实输入为准。多镜只在当前模型/模式和已确认分组允许时使用，不能从这个模板推出所有多参模型都支持镜头切换。

## MiniMax H3 官方格式（2026-11-17 用户加入）

非 v1.1.8 原有，按 MiniMax 官方指南。只在本次确认采用 H3 时使用；不把 H3 语法套到其他模型。

### 选模式并完整读取官方指南

| 本单元真实输入 | 模式 | 完整读取 |
|---|---|---|
| 无参考媒体 | T2VA | [h3PromptBase.md](h3PromptBase.md) |
| 仅首帧 | I2VA | 同上 |
| 首帧 + 尾帧 | FL2VA | 同上 |
| 仅尾帧 | L2VA | 同上 |
| 资产图、参考视频或参考音频（可与首尾帧并存） | Ref2VA | [h3PromptReference.md](h3PromptReference.md)；其中指向基础指南的镜头、运镜、说话人、对白规则查 h3PromptBase.md 对应节 |

写之前完整读取所选那份，字段名、顺序、标签和时间写法照官方。首尾帧只在当前模式支持且用户选定时使用。

### 宿主引用映射

- 官方格式中指代真实媒体的 `<Picture N>` / `<Video N>` / `<Audio N>`（含 FL2VA 指令中的 `Picture 1` / `Picture 2`）改写为宿主 `{{ref N}}`，编号按真实输入顺序回读填写（共用约束 3、4 与 [画布执行](../canvasOperations.md)）；`<Subject N>` 是纯文本标签，照官方保留。其余语法照官方。
- 原因：宿主对图片、视频、音频统一编号，供应商适配在发送前把 `{{ref N}}` 替换成各自标签（如 apiMart → `Image 1` / `Video 1` / `Audio 1`，metaso → `图片1`，首尾帧 → `首帧` / `尾帧`）；直接写 `<Picture N>` 不会被替换，编号也可能错位。

### 模板

~~~text
For the target video, at 0.00 seconds into the target video, {{ref 1}} (from [Shot 1]) is fully referenced.

integrated_multimodal_description: [Shot 1] [Approved style], [opening composition]... [Shot 2] At 00:04.500, the camera cuts to ...

overall_soundscape: ...

non_diegetic_music: N/A
~~~

T2VA 没有首行指令；I2VA / FL2VA / L2VA 首行指令照 h3PromptBase.md 2.1 原句，只换成 `{{ref N}}`。Ref2VA 按 h3PromptReference.md 依次写 `subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music`，资产身份写成 `<Subject 1> is ... in {{ref 1}}`。

### 填写要点

- 字段内容英文；台词、歌词与画内文字保持原语言逐字，台词写在 `<d>[Language] 原句</d>` 内，只出现一次。说话人用 `(S1)` 并全段稳定；VO 用 `says in an off-screen voiceover` 并紧接写明人物嘴唇闭合。
- `[Shot 1]` 不带时间戳，后续镜头 `[Shot N] At MM:SS.mmm` 严格递增，切点按已确认各镜时长计算，总长等于单元时长；`[Shot N]` 在单元内从 1 编号，原镜号对应关系记在本集说明，不调序、不删镜。
- 时长 4–15 秒（官方口径），与本流程 15 秒上限一致；低于 4 秒或超过 15 秒的单元返回分镜/模式确认，不加戏凑时长。
- `overall_soundscape` 只写环境声、动作声和非语言人声，不重复台词；`non_diegetic_music` 默认 `N/A`（共用约束 8），用户明确要求配乐时才写乐器、速度和动态。
- 不新增官方以外的顶层字段，不另写负面词清单；风格词按官方放在 `[Shot 1]` 或 Ref2VA 开头，其余用具体视觉/声音细节代替 beautiful 等空词。
- **FOYEGE 表演因果（默认优先参考 [对白暗流编排](foyegeDialogueFlow.md)）**：人物表演写成「有依据的目标/原因 → 触发词或事件 → 可见动作/声音 → 对方反应或状态变化」，落在对应 `[Shot N]` 里，不另起字段；身份 → `subject_definitions`，任务 → `summary`，保留 → `retention_analysis`，表演与切点 → description，环境与同期声 → `overall_soundscape`。镜内反应用触发词或 `about N seconds in`，不为反应额外切镜；停顿只放在心理上难说的词或阻碍处，听者可在某个词上开始反应，不每句统一加停顿；人物默认常速。无依据的动机不补，纯环境不硬套。
- **中文对照（2026-11-17 用户加入）**：定稿后另写逐字段对应的中文翻译（字段名、`[Shot N]`、切镜时间、`{{ref N}}`、`<Subject N>` 原样保留，台词原句不改），放进生成节点旁标签为「<单元名> 中文对照」的文本节点（见 [画布执行](../canvasOperations.md)）。只供审阅，不写进 `prompt`，**不连接生成节点**；用户改中文时先同步英文正文再重写对照。

## HappyWan 中文四段式（2026-12-15 用户加入）

非 v1.1.8 原有。只在本次确认采用 HappyWan / HappyWan Prime 时使用。写之前**完整读取 [happywanPe.md](happywanPe.md)**（官方 happywan-pe Skill 原文），四段式字段、素材绑定、镜头、表演、声音与时间、排除项和交付前检查都照它；本节只写宿主映射、与本流程的衔接，以及官方 [Prompt 指南](https://platform.qianwenai.com/docs/developer-guides/accuracy-tuning/happywan-prompt-guide) 中 Skill 没写的补充。

### 选模式

| 本单元真实输入 | 节点模式 | 写法 |
|---|---|---|
| 无参考媒体 | 文生 | 省去【参考素材绑定】；单镜简单内容可用基础公式“主体 + 场景 + 动作或事件” |
| 首帧 / 首尾帧 | 首尾帧 | 首句“以 {{ref 1}} 为首帧（以 {{ref 2}} 收尾）”，写清中间动作；官方 API 首尾帧不能与参考图/视频/音频混用，身份只靠首帧与文字 |
| 资产图、参考视频、参考音频 | 多参 | 完整四段式 |

### 模板

~~~text
【概要】
[一句话：视频类型、主要事件和整体氛围；不写秒数和画幅]

【参考素材绑定】
{{ref 1}} 提供[角色A]的面容和发型，[服装按成片设定 / 沿用图中服装]。
[另有单独的角度图时] {{ref 2}}、{{ref 3}} 是[角色A]的不同视角，指向同一个人。
{{ref 4}} 提供[场景名]的[门、桌等]布局，适用全片，成片不出现图里的人物。
[有真实分镜图时] 镜头一的构图参考 {{ref 5}}。
[有真实音频时] [角色A]的音色参考 {{ref 6}}，按分镜中的台词生成对白。

【整体设定】
[场景与环境：地点、时间、天气、布局，人物相对门/桌等固定物的位置]
[主体：每个角色的固定外观、道具归属、彼此关系；跨镜沿用的声线]
[美学：已确认视觉风格放在前面，加一两项可见的光线、色彩、材质特征]
[全局控制：全片拍法；必须一致的外观、道具与布局；无配乐、无对白字幕，保留[具体环境声]]

【分镜设计】
镜头一（0–4 秒）。[拍摄位置] + [画面事件：起始状态 → 触发 → 谁对谁做什么 → 结果] + [拍摄方式：景别带对象、起幅 → 运镜 → 落幅]。[说话人、情绪与语速]说「原台词」。[本镜的音效或环境声]
镜头二（4–9.5 秒）。[换镜方式写在本镜开头，如“在她收回手时切到近景”]……
~~~

### 宿主与本流程的衔接

- **编号**：官方写 `@图片1` / `@视频1` / `@音频1`，本宿主一律写 `{{ref N}}`，Dreamina 供应商在发送前换成即梦素材标记；编号按真实输入顺序回读填写（共用约束 3、4），不手写 `@图片N`。
- **时长与画幅**：正文不写成片总时长和画幅（Skill 第一节），放在节点 duration / ratio；镜头区间照写。模型单次可到 45 秒，本流程单元上限仍为 15 秒（共用约束 9），不合并已确认片段。
- **台词时长**：按 Skill 估算，中文主要对白约 4.5 字/秒，普通短促的次要对白约 6 字/秒；官方指南的“中文 10 字/秒、英文 5 词/秒”只是过密筛查上限。说不完时回分镜确认延长或拆分，不删台词、不压语速。
- **表演（以 FOYEGE 为准，2026-12-15 用户确认）**：人物表演完整按共用约束 6 与 [对白暗流编排](foyegeDialogueFlow.md) 写，落在对应镜头的画面事件里：有依据的目标/原因 → 触发 → 可见动作/声音 → 对方反应或状态变化；活人底色四项（手上有事做、要紧处停住、听者反应、眼睛是活的）每个看得见的角色照写，不因官方 Skill/指南“只选一两处反应”而删减或压缩。Skill 的文戏写法只用作措辞参考（情绪与外在幅度分开写、程度词落在具体部位）。
- **排除项**：默认“无配乐、无对白字幕”并写明保留的环境声（共用约束 8）；“无对白”“无字幕”各管各的，不为凑齐默认写静音或无水印。剧本里的信件、招牌等画内文字照写。
- **语言**：正文用中文（Skill：“使用用户的语言”，官方示例也全为中文），台词和画面文字保持原语言原字句；非中文台词注明语种。
- **中文对照**：正文本身是中文，不另写对照节点。

### 官方指南补充（Skill 未写）

- **声音特殊字符**：台词 `「」`，音效 `{}`（`{画外右侧传来敲门声}`），语气词与非语言发声 `「< >」` 可与台词连用（`「<抽泣>我没事……真的。」`），希望出现的字幕用 `" "` 并写明位置。
- **台词公式**：说话人 + 情绪及强度 + 语气及意图 + 语速 + 音量 + 发声类型；**人声公式**：角色 + 性别 + 年龄 + 音色 + 语种 + 口音。
- **常见问题**：哭戏写明强度并排除夸张表现（“悲伤但克制，眼眶微湿，不落泪”“鼻部保持原有肤色”）；空间用一套固定物参照系，移动按“起点 → 路径 → 终点 → 朝向”；道具同一名称，变化显式写拿起、放下等动作；群像逐一写出外观差异；少用照片级、8K、超写实。
- **实测教训**（nawusijia/happywan-test）：持续的空间约束（如“始终站在柜台外”）每个相关镜头都要写，漏写会穿模。

## 动作、声音与镜头词汇

镜头术语要精确表达画面，而非盲套旧映射。大远景可用 extreme wide shot，远景 wide shot，全景 full shot，中景 medium shot，近景 medium close-up，特写 close-up，大特写 extreme close-up。近景不能一律翻成面部特写，构图部位有歧义时写清裁切。

固定为 static camera；推为 push in/dolly in；拉为 pull back/dolly out；跟拍 tracking shot；摇须说明 pan left/right 或 tilt；升降 crane up/down；环绕 orbit around 并说明方向。空间动词如 holding、standing beside、following behind、sitting in 必须与画面和道具归属一致。handheld、slow motion、Dutch angle 只在确认分镜需要时出现。

英文模板中描述语句可英文，台词原文不翻译。对白时间可跨听者反应镜，声音仍归说话人；OS/VO 的有声信息和无口型关系要同时明确。纯文字信息的语音化、逐行点亮或提示音属于需确认的呈现方案，不因旧模板默认添加。

## 本集记录、执行前核对与验收

在本集已有制作说明/阶段记录中保存：

- 采用模板及理由、当前实际模型/模式、片段或镜头范围、目标时长与规格。
- 全部原镜号对应提示词段落，完整台词与说话人/OS/VO、声音来源和口型要求。
- 实际参考类型、顺序、用途、源资产版本与当前节点；首尾帧注明起终作用，未就绪项不删除后重编号。
- 首镜开始状态、上一片段采用结果或规划依据、结束状态与下一段衔接方式。
- 完整执行 prompt 和用户确认范围；模板正文不混入审核报告，审核意见保存在可读说明。

写入后通过节点函数回读 prompt、配置、连线及输出基线，确认用户批准的是这一实际方案。生成状态遵守 [画布执行](../canvasOperations.md)；“generating”、reload 后 idle 或旧输出不能证明本次成功。

验收时看实际媒体的身份、动作/道具接触、人物左右与视线、镜头顺序、对白完整性、声音来源与口型、末尾是否截断，以及前后片段的实际交界状态。逐项写明已查看的证据与问题位置。当前工具无法播放/理解视频或读取音轨时，由用户预览回报，记录“待用户核验”；文件路径与成功状态不能冒充已经看过、听过。用户采用前，成功视频仍是候选。

依据 v1.1.8（cd3e7c4）中 data/modelPrompt/video/seedance2Multi-parameterMode.md、wan2.6Single-imageFirstFrameMode.md、universalFirstAndLastFrameMode.md、universalMulti-parameterMode.md，以及 src/routes/production/workbench/generateVideoPrompt.ts。旧模板描述的语法和效果不是对当前模型的实测承诺。MiniMax H3 部分依据用户 2026-11-17 提供的官方指南（[h3PromptBase.md](h3PromptBase.md)、[h3PromptReference.md](h3PromptReference.md)）。HappyWan 部分依据千问平台官方 [Prompt 指南](https://platform.qianwenai.com/docs/developer-guides/accuracy-tuning/happywan-prompt-guide) 与 [视频生成文档](https://platform.qianwenai.com/docs/developer-guides/video-generation/happywan-guide)（2026-12-15 读取全文）与官方 happywan-pe Skill 原文（[happywanPe.md](happywanPe.md)），穿模教训来自 nawusijia/happywan-test 实测。
