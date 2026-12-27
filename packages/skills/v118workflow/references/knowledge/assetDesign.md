# 资产设计、变体与提示词方法

本文件融合 v1.1.8 各画风的角色、场景、道具、三类衍生与图像/视频视觉约束。执行资产提取前读取“设计依据与画布记录”；制作哪一类资产，再读取对应章节、模板和验收项。画风选择与差异见 [visualStyles.md](visualStyles.md)，真实画布工具操作见 [canvasOperations.md](../canvasOperations.md)。

## 设计依据与画布记录

所有资产的唯一主记录放在 `画布/资产.json`；`画布/剧本.json` 提供事实来源，分集制作画布只引用确认版本。知识文件提供设计方法，不替剧本新增人物、道具或剧情。

先分清三种信息：剧本明确事实、用户给定参考、待确认的美术选择。未知发型、服装或结构可以提出具体方案，但要标为提案。画风不能替代角色个性，更不能把旧模板的性别、身高、肤色和五官默认值套给所有人物。

每个资产说明节点至少保存以下设计卡；这些是内容要求，不是编造的节点字段。

| 项目 | 记录内容 |
|---|---|
| 身份与来源 | 唯一名称/别名、类别、出场集场、剧本依据或用户参考 |
| 核心辨识 | 角色面部/发型/轮廓，场景布局地标，道具形状与功能 |
| 视觉约定 | 所用风格、具体色盘、材质表达、背景和展示方式 |
| 光源与构图 | 基础光位、软硬、明暗关系、视图/机位和需要看清的细节 |
| 事实与提案 | 哪些已确认、哪些是补足视觉信息的待确认选择 |
| 变体 | 父资产与父图真实引用、不变项、仅允许改变的部分、适用集场 |
| 执行与选用 | 最终提示词、实际参考输入、已确认参数范围、候选图与选用图引用、状态 |

先确认可复用的设计，后写生成提示词。基础角色、空间布局或风格改变会影响下游：记录受影响的变体与分镜，回到对应确认点处理，不能覆写主记录后假装下游仍有效。

## 角色：先辨识，再造型

### 建立有差异的基础人物

用身份、年龄阶段、生活环境、性格和剧情职能推导外观，不用“美丽/英俊/高质量”代替设计。至少确定两三个跨角度可辨的特征，避免不同角色共享同一张模板脸。

| 维度 | 可观察的选择 |
|---|---|
| 头脸轮廓 | 长/圆/方、颧骨与下颌关系、额头宽度、下巴形状；不只替换名字 |
| 五官结构 | 眉形、眼裂与眼距、鼻梁转折、唇形、耳廓；保持组合而不是堆“精致” |
| 肤发特征 | 由设定确定的肤色、发际线、发色、长度、分缝、卷直、胡须、小痣或疤痕 |
| 体态 | 身高关系、体型、肩颈、重心和自然站姿；儿童、老人等服从实际年龄 |
| 基础服装 | 时代、身份、职业与日常状态匹配的完整衣服和鞋，便于后续换装 |
| 气质 | 从视线、眉眼放松程度、嘴角和站姿体现，基础图以中性微表情为主 |

真人都市电影可用清冷克制、温柔倾听、干练利落、青春直接、市井阅历等作为观察方向：分别改变骨相、眼神、表情与生活痕迹；不要把这些方向固定绑定某种性别、肤色或身高。保留自然皮肤纹理、碎发和适度不对称，避免所有角色都变成精修广告模特。

### 角色卡版式与定稿

按[角色卡版式选择](../generateAssets.md#角色卡版式选择)确定 A、B 或 C：先问用户，等到回答或已有明确指定才往下做。三种版式都分两步生成：

1. **正面半身锁脸照**：优先竖版 3:4，单人正面，完整头顶至腰胯附近，面部清楚、表情自然中性，简洁背景与均匀光照。以锁定五官、脸型、发际线、发型和肤色为主，保留上装与可见配饰。不要为展示裤脚或鞋缩小人脸。写实风格的肤质见下方“写实肤质”。
2. **角色卡**：实际输入已确认的正面半身照，沿用人物身份，不沿用半身构图；只继承与目标造型一致且可见的衣物及配饰，用户明确指定用旧照直接换装制卡时按下方分件替换。A、B 补全已确认的全身造型，C 只展示胸像范围。选用后供衍生、分镜与视频引用，半身照作为来源保留在同一资产记录中。模型不支持图片参考时，说明情况并请用户确认是否改为单次生成所选版式，不虚构参考绑定。

**B 单脸三格（推荐）**：一张横图，唯一正脸放大在左格，避免正面全身的小脸干扰身份参考。只有中格省略头部；右格用完整背影保留后脑、发长及头发与服装的遮挡关系。不画侧面，不把中格放大到与右格头顶齐平。优先横版 16:9，模型支持且已确认时用 4K。

**A 特写全身三视图**：一张横图，左侧约 37% 是正脸大特写，右侧从左至右为正面全身、约 90° 侧面全身、约 180° 背面全身，间距均匀。特写从完整头顶至胸部，双眼平视，左右脸完整可见，不用 3/4 侧脸或低头仰头代替，同时看清领口、上装和颈部配饰；三个全身等高，从头顶到脚底完整，不裁掉发饰、衣摆和鞋。全图有两张正脸，身份以左侧特写为准。优先横版 16:9，模型支持且已确认时用 4K，让全身像里的小脸也有足够像素。

**C 半身三视图**：优先横版 16:9，三幅等宽胸像从左至右是正面、朝画面左侧的斜侧面和正背面。头顶完整、下缘在胸线以下且腰线以上；重点记录同一人的脸部转折、发型层次和可见上装，不替代全身服装资料。

**写实肤质**：写实风格的锁脸照、A/B/C 角色卡和换装，写提示词和验收前都读取 [FOYEGE 皮肤活人感](foyegeSkinRealism.md)，并按[写实肤质填写](#写实肤质填写)补进提示词；用户已有参考图、跳过锁脸照直接制卡时同样要读。非写实风格不读、不填。参考脸图模糊或过度磨皮时先说明并建议更换或先修，因为后续图片和视频会放大这些问题。锁脸照优先提议所选模型支持的最高分辨率（有 4K 时用 4K），随生成方案一起确认。

三种版式共用：

- 同一人、同一体型、同一套衣服；发型只在保留头部的视图间一致（B 的中格不显示任何发丝）。只核对取景范围内可见的衣装结构、纹样和配饰位置。
- 简洁背景与主体有明度区别，灯光均匀而保留结构。常用浅灰；日式动画可用象牙白，国风二维可用月白，黏土可用暖奶油，真人都市电影可用中灰背景纸。
- 真人分支理解为同一次人物棚拍的记录，保留自然重心，不使用假人式立正；三维/二维用对应媒介表达，不能混入照片术语。
- 宽画幅便于并排，但只选当前模型实际支持的比例。若一次输出无法清楚容纳，先说明并确认分图方案，仍保留所选版式的全部视角。
- 国风赛博旧基础模板只有面部超特写；本流程保留其“差异化面孔”方法，再按所选版式补齐视角，不把单张脸部特写当作完整角色卡。

### 角色造型分层与变体

| 层 | 设计决定 | 保持边界 |
|---|---|---|
| 基础身份 | 已确认的脸、体型、肤发识别点和基准站姿 | 换装不能变成另一个人；明确变身需求另记允许改变的结构 |
| 妆容 | 素肌、日常、场合、盛典或剧情状态；眉眼、面颊、唇部具体变化 | 道具、天气、动作词不自动触发浓妆；妆后仍能认出角色 |
| 发型/头饰 | 梳理、扎束、盘发、编发与必要发饰 | 发际线、发色和未授权长度不变；侧背结构可对应 |
| 内搭 | 贴身层的领口、袖长、面料与颜色 | 层间关系合理，不穿插悬浮 |
| 主服/外套 | 时代、场合、温度、身份决定的廓形与剪裁 | 正侧背为同件服装，重量与褶皱符合材质 |
| 鞋与配饰 | 完整鞋款、腰带、首饰、眼镜、帽子、包袋 | 不漏鞋；配饰贴合身体，不凭空漂浮或嵌入皮肤 |

居家晨起可用素肌与松散发型；通勤用适度整理、合体衣物；正式会面加强剪裁和局部妆容；婚礼/盛典可以完整妆造。以上是提案方法，不自动给每个角色加妆或饰品。现代穿搭的叠穿应有天气/场合理由；传统穿搭重视领型、衣襟、腰带、裙袍与鞋的形制；赛博变体要说明传统载体与功能部件如何连接。

角色变体以已确认父图为真实输入，写清保留项与变化项。服装设定图不加入手持手机、咖啡杯、武器或背景剧情动作；这些通过独立道具和分镜整合。显著变身可以改变经确认的身体结构，但必须记录识别连续性与新边界。

## 场景：建立可复用的空间

### 基础场景设计

先确定这个地点的功能、时代地域、室内外、主要使用者和剧情路线，再设计结构。多数画风使用单张代表性主视图，看清入口、出口、主要活动区域与固定地标；国风赛博使用下述四方向设定，不能用漂亮局部代替完整空间。

| 层次 | 设计内容 |
|---|---|
| 固定骨架 | 墙、门窗、楼梯、柱、道路、水岸等的位置与关系；能支持人物实际行走 |
| 主要陈设 | 桌、柜、床、屏风、吧台、工位等的用途、材质和朝向 |
| 前中后景 | 门框/树枝/家具边作前景，活动区域在中景，走廊/窗外/远山作后景延伸 |
| 光源 | 哪个方向的窗、哪盏灯、太阳位置与时段，哪里产生投影和反射 |
| 环境 | 季节、天气、植被、地表状态；树种与地域、季节匹配 |
| 生活/历史痕迹 | 与地点经历有关的磨损、修补、摆放、灰尘；不是默认全场破旧 |

资产场景不出现人物、人影、人体轮廓或剪影。空场仍可叙事：一把未推回的椅子、半杯水表示刚离开；整齐的椅子与打开的投影表示即将开始；墙上挂钩与地面旧轮廓表示搬离。细节必须符合剧本，不额外暗示未发生的事件。

现代室内可从公寓、办公室、会议室、咖啡厅、便利店、医院、教室选功能结构；室外从街道、老巷、小区、天台、地铁口、河岸等选空间骨架。传统空间关注院落、回廊、殿堂、窗棂、飞檐及木石构造。赛博空间先有可辨的中式结构再加入技术系统，不用霓虹代替建筑。

构图以平视或能清楚交代布局的视角为起点。真人都市电影可用 24–35mm 式广角/标准视角与较大清晰范围；扁平风用色块遮挡和尺度关系；黏土用微缩布景与适量景深。镜头数值是美术表达，实际参数以当前工具为准。

### 国风赛博场景四方向设定

`3D_guofeng_cyber` 是旧版 11 种画风中场景展示方式的特例，基础与衍生场景均保留四方向资料。其他 10 种仍默认单画面，不将这个布局推广给所有风格。

- 同一中心点、同一视点高度，只改变朝向：左上前方 0°、右上右方 90°、左下后方 180°、右下左方 270°，排成 2×2。不是从场景外绕着建筑拍四张外立面。
- 小空间可采用人眼平视，大尺度都市可采用已确认的高空中心视点；父图一旦确认，变体沿用该中心点和高度，不把高空父图突然降到旧衍生模板的 1.6 米默认值。
- 建筑、入口、通道、赛博装置与固定陈设在同一世界中有唯一位置；相邻方向的边界、材质、季节和天气能对上。自然光及霓虹等人工光源保持世界位置，受光与阴影随观察方向合理变化，不要求每格都在画面同一侧亮。
- 旧版 1:1 适合 2×2 排布，实际比例与分辨率须受模型支持并得到确认。若四格无法清楚展示，说明缺口并确认拆为四张同一场景资料图；四图共同属于资产画布中的同一个场景及版本，不能宣称一张单向图已补齐资料。
- 分镜引用时注明采用哪一方向及其空间关系，输出仍为该镜的单画面，不把资产资料的四格布局带进分镜或视频。

### 场景变体

| 变体 | 必须保留 | 可以改变及其连带影响 |
|---|---|---|
| 时段 | 地点结构、陈设位置、镜头视角和已存在磨损 | 太阳高度/方向、冷暖、影长、窗外亮度、人工灯开关与光源层级 |
| 天气 | 同一地点、主要布局、未受影响物件 | 雨丝、玻璃雨痕、湿地反射、积雪位置、雾的远近层次；表面变化合乎材质 |
| 机位/焦段 | 世界结构、实际物件位置、时段天气、世界光源 | 取景范围、透视与遮挡关系、景深；不能把换角度变成换地方 |
| 明确的剧情状态 | 仍可辨识的空间骨架与连续性线索 | 仅已确认的修复、破损、装饰、布置等，说明原因和适用场次 |

v1.1.8 SOP 默认自动提取同地点时段变化；天气、机位、破损等在用户明确需要后才加入独立设计范围。知识中有这些方法，不等于流程自动扩张。变体沿用父场景展示方式：普通场景单幅，国风赛博四方向设定；四个方向同步改变已确认状态，不能一格白天、另一格夜晚。

白昼转夜不能只换天空：自然光减弱，路灯/室内灯重新成为主光，反射与投影同步改变。晴转雨不能只加雨线：地面变湿、玻璃挂水、空气与窗光改变。变换视角时保持光源在世界中的位置，重新计算画面中的受光方向。

## 道具：结构、材料与剧情状态

### 判断是否单列及如何展示

道具有独立剧情或视觉作用才建立资产；通用背景陈设可留在场景。写清用途、形状、尺寸关系、结构连接、主辅材质和状态，不用“精致道具”代替可检查信息。

| 类别 | 重点识别信息 |
|---|---|
| 通讯/电子设备 | 机身轮廓、屏幕与按键、接口、保护壳、开关状态与必要界面 |
| 餐饮器物 | 杯口、杯柄、器皿容量、材质、内容物及剧情要求的水汽/残留 |
| 办公/学习用品 | 封面、装订、页边、笔夹、工牌等；文字仅按剧情需要设计 |
| 出行/随身用品 | 钥匙齿形、伞骨与伞面、包袋结构、肩带、卡片边缘 |
| 饰品/信物 | 纹样、镶嵌、扣合、刻痕、独特缺口，以及为何可被认出 |
| 家居/健康用品 | 容器、开口、材质、使用方式所需结构；不凭空补真实个人信息 |
| 传统/幻想器物 | 时代工艺、木金玉陶等材料、形制和明确的特殊机制/效果 |

多数风格可用正面、侧面、背面加细节的 2×2 展示，主体完整、比例一致，各角度结构对得上。若单张足以识别或用户已确认其他方式，按需求选择。**真人都市电影 `realpeople_modern_city` 默认单张实物静物摄影**：灰背景纸、浅木纹或米白台面，有真实承载面、柔和接触阴影，不套四宫格建模布局。

独立道具图不出现人物、手、佩戴者或使用动作；饰品可以平放，武器或工具可以安全静置。背景简洁，道具完整入画，表面细节不被景深虚化掉。资产名称与用途写在画布说明中，不要求生成器把标签画进图里。

### 材质如何表达状态

先确定物件是否新、日常使用、长期使用、受损或封存，再选择具体痕迹。同一材质的老化和损伤有因果顺序；不要给陶瓷生锈、给纸张写金属凹痕。

| 材质 | 正常质感 | 时间或使用痕迹 | 可读损伤/环境变化 |
|---|---|---|---|
| 金属 | 拉丝、锻造或抛光反射，边缘高光 | 接触区磨亮、微划痕、适当氧化 | 凹陷、弯折、断口、锈蚀；雨水成珠或水膜 |
| 玉/石 | 温润透色或石纹，磨光差异 | 摩挲包浆、边角磨损 | 裂纹、缺口、崩片，保持原纹理身份 |
| 玻璃 | 通透、边缘折射、真实反射 | 手印、水渍、浅划痕 | 裂线、碎裂、缺片；湿度形成凝结 |
| 陶瓷 | 釉面柔光、胎釉区别 | 杯口/底磨损、细微开片 | 缺口、裂缝、碎片、露胎 |
| 木材 | 木纹、漆面与裸木差异 | 包浆、漆面磨损、色泽变深 | 劈裂、断口、虫蛀或烧痕，按剧情选择 |
| 纸 | 纤维、折痕、吸光表面 | 页边起毛、泛黄、反复翻阅痕迹 | 撕裂、缺角、浸湿起皱、墨迹洇开 |
| 织物 | 编织、绒感、垂坠与受力褶皱 | 褪色、起毛、受力部位磨薄 | 撕裂、脱线、破洞、湿重贴附或局部污渍 |
| 皮革 | 皮纹、柔硬、缝线与边油 | 弯折纹、包浆、边缘磨损 | 开裂、破口、表层剥落，五金单独变化 |
| 塑料/电子面板 | 注塑合模线、哑光/亮面、屏幕反光 | 微划痕、褪色、按键区磨亮 | 崩边、裂口、变形、碎屏、漏液或显示故障 |

上述物理痕迹须译成所选媒介：赛璐璐用线与色面，扁平设计用简洁符号，三维表现表面与反光，黏土保留手工痕迹，真人写实描述摄影机可见的材料行为。不能为扁平道具加写实纤维贴图。

道具变体保持原来的轮廓、核心纹样和结构锚点，以及展示机位、背景、光源。状态变化要一眼可辨、原因可追溯。关键残片保留可辨识部分；“被珍藏”可通过包裹与反复开合痕迹表达，“贴身心爱”可通过特定摩挲位置表达，不需要加入持有者的手。崭新状态与重度磨损互斥；电灯/屏幕正常发光与无依据魔法能量也要区分。

SOP 不自动提取道具衍生；仅对用户明确的额外状态需求使用这些方法，并单独确认范围。

## 可直接填充的提示词模板

方括号内填已确认内容，删除不适用项；以下是语义模板，不要求当前工具具有同名字段。参考必须绑定实际图片输入，单写“参考某路径”不构成参考图。专用引用标记仅在所选模型和当前工具确实支持时使用。

### 基础角色

第一步，正面半身锁脸照：

```text
[所选画风与媒介]的单人正面半身定妆照，[角色名/身份/年龄阶段]。
人物居中，头顶完整、上方略留空，画面下缘到腰胯附近。脸和双肩正对镜头，双眼平视，表情自然中性。
面部清晰，准确呈现[脸型、五官比例、肤色、发际线、发型、发色及辨识特征]。
穿着[目标上装的领型、颜色、材质及可见配饰]，双肩放松；[简洁背景]，[符合媒介的均匀光照]。
单幅半身构图，不拉远至全身，不加其他视角、剧情环境、手持道具或标签叠字。
```

第二步只填用户所选的版式，A、B、C 的模板都在下面。

**三种版式共用的参考图规则**：用英文填所选模板，不叠加其他版式的视角要求。先看制卡节点实际输入的图，不靠文件名、上一步提示词或预期结果判断图里穿了什么。`[portrait]` 是已确认的身份照；各图按真实输入顺序替换为模型支持的引用标记，不支持标记时用自然语言指明已绑定的图。

**先分清人物和衣物的依据。** 对照目标造型，只处理所选取景范围内的衣物和配饰。把适用句写进 REFERENCE，不输出判断过程：

- 已相符且看得见：`Keep [specific visible items and details] exactly as shown.` 新造型已定稿就不再提旧衣。
- 用户指定沿用原照身份但要换装：`Replace [visible old item] completely with [target item]. [Describe the new neckline, coverage or silhouette wherever visible, including the portrait.]` 旧衣只在替换句点名一次，不与保留项重叠。配饰单独判断去留，保留时写明相对锁骨、领口等的位置。
- 图外或被遮挡的部分只按确认设定写进 OUTFIT，不声称来自照片。另接服装图时写 `Use [wardrobe] only for [specified garments and construction], not for the wearer's face, build or pose.` 同一细节有冲突且用户未指定取舍时先确认。
- 脸部用原照中可核对的相对位置和轮廓，不猜脸型、族裔或妆容。保留角色已确认的年龄、身份与画风。只改获准的表情动作，例如 `Gently bring the lips together without changing their thickness, outline or natural texture.` 不需要闭唇就删去此句。

**A 特写全身三视图**：用下段。另接版式样图时，只取特写与全身的大小、位置和间距，不继承样图人物、发色、服装或配饰。包和帽子等只在已确认造型里有时才写。

```text
Create one [approved landscape ratio] character sheet in [visual style and medium] of [name, confirmed age and identity] wearing [target look]. Show the same person four times across one continuous [plain light gray backdrop]: one large close-up on the left, then three full-length figures.

REFERENCE — Use [portrait] as the sole source for facial identity, hairline, skin tone and neck-to-shoulder proportions. Do not copy its framing. [Item-specific instructions.] Keep the same face, hairstyle, hair color and makeup in every view.

CLOSE-UP (left, about 37% of the width) — Face and shoulders square to camera, eyes level with the lens, expression relaxed. Frame from just above the entire crown down to the chest. Preserve the size, spacing and tilt of the eyes, eyelid contours, nose and lip contours, jawline and natural asymmetry. Show [hairline, parting, hair framing the face and distinctive visible features] and [visible neckline, upper garment and accessories]. [Only the approved expression change.] Let the shoulders and long hair run off the left and lower edges when needed, clear of the figures on the right.

SCALE — Space three full-length figures of [confirmed build] evenly across the remaining width, at the same height, camera angle and distance. Align crowns, shoulders, waist, knees and soles horizontally. Natural relaxed stance, arms at the sides, feet slightly apart. Leave a small margin above the crowns and below the shoes. No figure overlaps another or the close-up.

FRONT — Body and face square to camera, with the same facial features and expression as the close-up.

SIDE — Whole body and head turned 90 degrees toward the right edge of the image, a true profile. Show [profile contour, side hair length and layers, sleeve, side seams and silhouette of the outfit].

BACK — Turned fully away, back of the head square to camera, no cheek or profile visible. Show [rear hair length and fall, back construction of the outfit and which parts the hair covers].

OUTFIT — [One outfit: fabric, color, fit, neckline, sleeves, hem, front and back construction, lower garment length, footwear and accessories.] Keep every visible detail consistent in all four views. [Any item worn on one side: name the wearer's left or right side; it stays on that side of the body as the figure turns.]

FINISH — [Lighting, texture and perspective appropriate to the chosen medium.] No dividing lines, borders, lettering, handheld props, watermarks or extra views.
```

**C 半身三视图**：用下段。若另接版式样图，只取三个朝向、胸像裁切、比例和间距，不继承样图人物、发色、服装或配饰。长发超出下缘时自然出画，不缩短发长或拉远镜头。

```text
Create one [approved landscape ratio] sheet of three equally sized bust portraits of [name, confirmed age and identity] in [visual style and medium]. Arrange the same person in three equal-width spaces on one continuous [plain neutral backdrop].

REFERENCE — Use [portrait] for facial identity, hairline, skin tone and neck-to-shoulder proportions. Preserve the eye spacing and tilt, nose and lip contours, jawline and natural asymmetry as the head turns. [Item-specific instructions for the visible upper body only.] Keep the same expression, makeup and hair color throughout.

FRAMING — Keep the camera at eye level at a fixed distance. Show all three heads in full with similar headroom, crowns and shoulders at matching heights and the same crop below the chest but above the waist. Leave space between silhouettes. Let long hair continue past the lower edge when needed.

LEFT — Face and shoulders square to camera, eyes looking straight into the lens. Show [fringe, parting, hair framing the face and visible neckline].

CENTER — Turn the head and shoulders together about 60 degrees toward the left edge of the image. Keep the gaze in the direction of the turn. Show the near eye, cheek, nose bridge, lips and jaw in a three-quarter view, with [side layers and how the hair falls over the shoulder]. Neither a second frontal pose nor a strict 90-degree profile.

RIGHT — Turn fully away, back of the head and shoulders square to camera. No cheek or profile visible. Show [crown, rear hair volume, layers, fall and how the hair overlaps the back neckline].

OUTFIT — [One approved top, neckline, fabric, color and accessories] seen from three angles, with natural occlusion. FINISH — [One lighting setup, color balance and texture appropriate to the medium]. No full-length figures, extra close-ups, dividers, captions, borders or watermarks.
```

**B 单脸三格**：仅此版使用中格遮罩和全身对齐规则。

```text
Create one [approved landscape ratio] character sheet in [visual style and medium] of [name, confirmed age and identity] wearing [target look]. Show the same person in three views across one continuous [neutral backdrop], with exactly one visible face, on the left.

REFERENCE — Use [portrait] as the sole source for facial identity. Preserve the outline from hairline to chin, skin tone, neck-to-shoulder proportions and [other confirmed traits to retain]. Do not copy the framing. [Item-specific instructions.]

LEFT (40%) — Straight-on close-up, eyes level with the lens, expression relaxed. Preserve the size, spacing and tilt of the eyes, eyelid contours, nose tip and nostril width, lip peaks and mouth corners, and the curve from cheeks to chin. Keep natural asymmetry and [distinctive visible features, hairline, parting, color and loose strands]. [Only the approved expression change.] Do not enlarge the eyes, slim the face, sharpen the chin or redesign the makeup. Frame the entire crown to just below the collarbones, showing [visible target neckline and accessories]. Shoulders may crop at the sides; keep hair out of the center view.

SCALE — Place two full figures of [confirmed build] at the same height, camera angle and distance. Turn the right figure 180 degrees in place. Align shoulders, waist, knees and soles horizontally. Arms relaxed at the sides, hands fully visible, feet parallel and slightly apart. Leave a small margin above the right crown and below both pairs of shoes.

CENTER (30%) — Front view. Apply a clothing-catalog mask in place: fill the head and all hair with the surrounding backdrop down to the lower neck. Leave uninterrupted background to the top edge, reserving the full head space seen on the right. Keep the natural neck base, [visible collarbones, neckline, accessories, shoulder seams and sleeves] and the entire outfit down to the soles. No chin, stray hair, mannequin or exposed cut surface. Do not raise the shoulders, zoom in or stretch the body.

RIGHT (30%) — Full back view from crown to heels, back of head square to camera, no profile. [Rear hair length, fall and which parts of the collar, shoulders and back remain visible.]

OUTFIT — [One outfit: fabric, color, fit, neckline, sleeves, hem relative to waistband, front and back construction, lower garment length, footwear materials and soles.] Keep every visible detail consistent across views, including [accessory placement].

FINISH — [Lighting, texture and perspective appropriate to the chosen medium.] No dividing lines, color blocks, borders, lettering, props, watermarks or extra views.
```

真人都市电影的 FINISH 可写（A 有四个形象，把 `three` 改为 `four`；背景颜色与模板首段写成同一种）：`All three views belong to the same live-action urban film wardrobe session on a seamless mid-gray sweep. Eye-level natural perspective, broad soft frontal light, even side fill, neutral white balance and soft contact shadows under the shoes. Preserve fine 35 mm grain, individual hair strands, [actual fabric weaves, seams, shoe textures and natural folds].` 按实际材质填，例如针织细罗纹、牛仔斜纹和帆布鞋面织纹；另按下方规则在正脸段后写分区肤质，不把摄影或示例服饰套给其他画风。

仅当用户已选用且实际接入版式参考图时，在首段后加入以下一句，按真实引用替换 `[layout]`；`and the empty space above the center figure` 只用于 B，A、C 删去。没有版式图则整句省略，不额外生成或要求第二张参考图。

```text
Use [layout] only for panel widths, framing, body scale, shoulder and floor alignment, and the empty space above the center figure. Ignore its identity, anatomy, hairstyle, outfit and colors.
```

**换装**：第一步用已绑定的父图锁定身份，按上面的分件规则写清保留和替换，只展示正面半身，不复制分栏。第二步用已确认的新造型半身照制卡，不再混入旧父图。仅当用户明确指定直接用旧照制卡时，才把替换句带入制卡提示词。A 按特写、正面、侧面和背面，C 按正面、斜侧和背面的实际遮挡写衣物与配饰，不照搬下面 B 的格位。

例如原照穿蓝格纹抹胸、要求保留项链换短袖时：`Keep the fine silver chain and pendant at the same point below the collarbones in the portrait and front view. Replace the blue plaid strapless top completely with an ivory ribbed crew-neck tee. The ivory neckline is visible in the portrait; the fabric covers both shoulders and reaches mid-upper arm in front and back.` 验收时对照原照看眼鼻口与下颌是否变形，再查左格领口、中格肩袖、背面材质和配饰落点；任何一格残留旧衣都不通过。

#### 写实肤质填写

只用于写实风格。先选一个主要皮肤状态：默认自然半哑光；出汗、淋雨、灰尘、擦伤须有剧情或已确认造型依据，不叠加多个状态。自然差异只选一两处，不加设定外的痣、疤或色斑，不写“完美无瑕”“8K 超高清皮肤”。角色卡沿用锁脸照的肤质，不重新设计。

锁脸照（第一步）在“面部清晰”一行后加入：

```text
皮肤以[自然半哑光]为主：额头纹理细，鼻翼毛孔略明显，面颊纹理疏密不一，眼下纹理细薄，唇中略润、唇缘偏干；保留[一两处轻微自然差异，如肤色轻微不匀、鼻翼微红]。小而不连片的高光只落在鼻梁、颧骨上缘和下唇中央，双颊与下颌保持低反射。
```

B 单脸三格在 LEFT 段后加入（无锁脸照时，把 `the portrait reference` 换成实际绑定的脸部参考）：

```text
SKIN — Left panel: carry over the skin of the portrait reference without smoothing it. One skin state only: [naturally semi-matte]. Fine texture on the forehead, slightly more visible pores beside the nostrils, uneven texture across the cheeks, thin, delicate skin texture under the eyes, lips slightly moist at the center and drier at the edges. Keep [one or two subtle natural variations]. Small, broken highlights only on the nose bridge, upper cheekbones and center of the lower lip; cheeks and jaw stay low in reflectivity. Center and right panels: show only the same overall skin tone and the difference in reflectance between bare skin and fabric, with no pore-level detail.
```

C 半身三视图复用上段的分区肤质，把 `Left panel` 改为 `Front and three-quarter views, wherever visible`，删去 `Center and right panels` 开始的全身说明。正脸和斜侧脸保留相同的肤质与辨识点，高光随转向自然变化；背面仅写可见颈肩肤色，不为展示脸部细节而回头。

A 特写全身三视图把同一段放在 CLOSE-UP 段后，将 `Left panel` 改为 `Close-up`，`Center and right panels` 改为 `Three full-length figures`。全身像里的脸只保持相同五官和肤色，不写毛孔级细节。

主要状态不是自然半哑光时，同步改写高光和唇部描述，例如淋雨允许额头有细小水膜，不能保留互相冲突的句子。

### 基础场景与场景变体

下面是单画面场景模板；国风赛博改用其后的四方向模板，不能把“单幅/不拼多视图”与四格要求混写。

```text
[所选画风与媒介]，[地点名称与功能]，单幅空间主视图，[时代地域]，[时段/季节/天气]。
空间骨架：[入口、窗、通道与主体区域的位置]；固定陈设：[主要物件及相对位置]。
前景[框架/遮挡]，中景[主要活动区]，后景[空间延伸]，主体结构清楚。
主光来自[真实位置与来源]，[软硬与冷暖]；[辅光、反射和阴影]。
[材料与必要的使用痕迹]；无人、无人影或人体轮廓，不拼成多视图，不加画外叠字。
```

国风赛博模板：

```text
国风赛博三维场景四方向设定，[地点功能、时代地域、中式结构与技术系统]，[统一时段/季节/天气]。
固定中心点[位置]与视点高度[已确认高度]，仅旋转观察方向；同一画面2×2：左上前方0°、右上右方90°、左下后方180°、右下左方270°。
空间骨架[门窗、通道、建筑和陈设在世界中的相对位置]；四向边界与固定地标能够对应，不改变中心点或独立缩放某一格。
主光[世界位置与来源]，赛博装置[固定位置及发光状态]，各视角的受光、投影和反射服从同一组光源。
[PBR材质、中式形制、具体科技部件与必要使用痕迹]；四向季节天气一致，无人物、人影、人体或动物轮廓，不加画外标签水印。
```

四方向变体以已绑定父图为参考，锁定四向布局、中心点、高度、建筑与装置位置，再写各方向同步发生的时段/天气等已确认变化；状态改变不等于新建另一个地点。

场景变体示例：以已绑定的“庭院·日景”父图为参考，保持院门、廊柱、石桌、植被位置与同一机位，仅改为夜景；天光减弱成冷蓝环境，门侧两盏已设灯笼亮起，石桌与地面的暖色投影服从灯笼位置；仍为同一个无人庭院。未确认下雨就不增加湿地反射。

### 基础道具与道具变体

```text
[所选画风与媒介]，[道具名/类型]独立静物，[用途对应的结构]，[形状与尺寸关系]。
[主辅材质、颜色、核心纹样、工艺]，当前状态[已确认状态与具体可见痕迹]。
[已确认的单视图或正侧背加细节布局]，结构对应、完整入画，无人、无手、无佩戴或握持动作。
[背景与承载方式]，[符合媒介的光照及投影]，关键细节清楚，不加标签水印。
```

道具变体示例：以已绑定的“旧信封”父图为参考，保留纸色、封口、折痕位置和同一静物机位，仅改为淋雨后；纸面局部吸水变深、边缘微卷、既有墨迹轻微洇开，保持可辨字形与封口结构；不擅自添加撕裂、烧焦或新文字。

### 负向约束的选择

先排除与当前任务直接冲突的内容，再加少量确有风险的缺陷词。不要把所有旧负词整段粘贴。

| 任务 | 适用的约束方向 | 不应机械加入 |
|---|---|---|
| 角色设定 | 不同人拼图、脸漂移、漏视图、裁脚、错误肢体、服装跨视图改变 | B 不加全局“禁止裁头”或“禁止头发”，否则中格会补头或右格会丢发型 |
| 场景资产 | 人物、人影、结构变形、无来源光影、覆盖空间的大字；单画面分支再排除拼贴多视图 | 禁止国风赛博已确认的四方向资料，或禁止剧情需要的路牌、书信、室内设备 |
| 独立道具 | 手/人物、悬浮结构、视图不一致、无依据改变材质 | 禁止本身确会发光的屏幕/灯，或同时要求崭新与磨损 |
| 画风 | 与所选媒介矛盾的照片/三维/二维词，具体到该分支 | 给赛璐璐加“禁止赛璐璐”，给真人电影一律禁止颗粒 |

模型不支持独立负向提示词时，将必要要求写成正向可见条件，例如“同一人物按所选版式展示，背景简洁、服装一致”（展开为实际版式）。分辨率与比例使用已确认且受支持的实际参数，“4K/8K”文字不等于实际输出尺寸。

## 生成前与回读验收

生成前核对设计卡、提示词、参考图和参数是否同一版本；沿用已确认范围，不新增未授权批次。设计稿、排队、生成中、候选、已选用须分清，不能跳过主流程的确认点。

- 基础角色及换装：第一步验正面半身照的脸、发型、肤色和可见服饰，不要求露腿或鞋；换装另查父图输入。第二步核对半身照已确认并实际绑定（不支持参考时核对获批的单次方案），角色卡的身份、年龄、肤发与半身照一致，可见服饰符合设定；仅 A、B 要求完整体型、下装和鞋履。
  - C 半身三视图：正面、朝画面左侧斜转、正背面依次排列，三格头顶完整、头部等大、肩线和胸像裁切一致。正脸和斜侧脸是同一个人，背面不露脸；核对发缝、层次、发色和上装连续性。中格去头、重复正脸、纯侧面、出现全身或多出特写均不通过。
  - A 特写全身三视图：左侧头顶到胸部的正脸特写和右侧正、侧、背三个全身齐全，头脚完整、等高且鞋底对齐，侧面是正侧面。正面和侧面全身的脸与特写是同一人；衣鞋和配饰一致，单侧配饰没有左右错位。缺视图、裁脚、人物重叠、多出人像或出现文字均不通过。
  - B 单脸三格：左格唯一正脸，发顶完整；右格后脑、发型及鞋完整，无侧脸。中格短颈上缘与画框之间须有连续背景，衣领、肩胸无残发。中格颈部顶框、长发垂到上衣、只对齐鞋底却肩腰错位都不通过；也不接受多脸、中格补头、右格去头或多出侧面。
  - 写实肤质：放大锁脸照和角色卡正脸，核对各部位纹理有别、高光小而不连片、双颊与下颌不泛油光；与已确认的脸部参考相比没有被磨平，也没有新增痣、疤或满脸粗大毛孔。全身格只核对肤色一致。
- 场景：地点布局可读且连续，没有偷偷加入人影；光源可解释，空间与材质符合风格，时段/天气变化产生了正确连带影响。国风赛博还须核对前/右/后/左排布、同中心点同高度、四向地标衔接和统一状态，不能只验收其中一格。
- 道具：轮廓、结构和关键纹样可辨，材质/状态合理，没有手或持有者；真人都市电影的单张静物有可信承载与投影。
- 变体：实际用了确认父图；只改变允许项；不变项、状态差异和适用集场均可回读。
- 通用：提示词无互斥指令，真实图片可访问；看实际结果后记录问题和选用结论，不以“工具返回成功”代替视觉验收。

通过验收并获用户选用确认后，才将真实图片引用写入资产主记录及受影响分集。修订只针对失败项，保留已确认图与候选，不默认覆盖全部资产。
