# Blender 白模预演（可选）

用 Blender 节点（本机 Blender + MCP for Blender 插件）为确认的分镜做灰模走位与运镜视频，作为视频生成的动作、站位和镜头参考。不是 v1.1.8 原有流程，2026-12-19 用户加入。

## 何时执行

- **只在用户明确要做白模、白模视频、Blender 预演时执行。** 不主动建议，不在其他阶段顺手建 Blender 节点，也不把它当作视频生成的前置条件。
- 进入条件：本集分镜表已确认（第 10 步）；通常在制作单元落点（第 11 步）之后、视频准备（第 13 步）之前。分镜未确认时先回分镜表。
- 读取 [镜头知识](knowledge/shotCraft.md) 的空间、视轴与连续性；白模用于 HappyWan 时，另按 [happywanPe](knowledge/happywanPe.md) 的“白模、姿态与参考素材准备”写后续提示词。

## 节点与工具

- `getCanvas({ include: ["nodeTypes"] })` 取 Blender 节点的真实类型，`addNode` 新建。节点函数只在 Toonflow 与浏览器同一台电脑、装有 Blender，且节点上的 AI 开关打开时出现；`getNodeTools` 查不到时如实告诉用户原因。
- 节点函数：`openBlender`（用本机 Blender 打开本节点场景，返回场景绝对路径 `scene`、视频目录 `videoDirectory`、`pluginReady`）、`refreshImage`、`setVideo`、`loadScene`。
- 场景操作用 MCP for Blender 的工具：`execute_blender_code` 执行 Python，`look` 看画面，`get_scene_info` 读场景。`pluginReady` 为 false 或这些工具不存在时，请用户在节点上点“一键安装”，装好后新开对话。
- 打开后先执行 `print(bpy.data.filepath)`，必须等于 `scene` 才动手：插件同一时间只连一个 Blender，开着别的 Blender 时请用户关掉再 `openBlender`。第一次调用报 “Connection to Blender lost” 时重试一次。
- Python 约定：Z 轴向上、单位米，分小步执行，每步后用 `look` 看画面。改完执行 `bpy.ops.wm.save_mainfile()`，节点画面会自动更新；**不保存节点就看不到改动**。
- 一次只操作一个 Blender 节点：换节点前先保存，再对新节点 `openBlender`。

### 白模积木

插件安装时附带 `toonflow_blockout` 模块，在 `execute_blender_code` 里 `from toonflow_blockout import tf`。坐标单位米，北 = +Y、东 = +X；`facing` 是指南针角度（0 北、90 东），也可以传点或物体名表示面向它。

| 函数 | 作用 |
| --- | --- |
| `tf.room(名, 宽X, 深Y, height=2.8, origin=(0,0), ceiling=False)` | 地面和四面墙（「名·墙北/南/东/西」），同名整间重建 |
| `tf.door(屋, 墙, offset, width=.9, height=2.1)`、`tf.window(..., sill=.9)` | 墙上开洞；北/南墙从西端、东/西墙从南端量到中心 |
| `tf.furniture(种类, 位置, facing, size=None)` | 真实尺寸的家具方块，种类可写中文（床、沙发、书桌、椅子、衣柜…），`tf.sizes` 查全部 |
| `tf.box(名, (宽, 深, 高), 位置, facing)` | 任意方块道具 |
| `tf.actor(名, 位置, facing, height=1.7, color=None)` | 人物替身：球体头部 + 圆柱身体，头前一个小尖标出正面，每人自动一种纯色；同名只移动 |
| `tf.camera(名, 位置, 目标, lens=35)` | 摄像机对准点或物体（人物对准眼睛）并设为活动摄像机 |
| `tf.key(名, 帧, location, facing, target, lean)` | 打位置/朝向/倾斜关键帧（摄像机用 target；`lean` 为人物前倾角度，负数后仰） |
| `tf.layout()`、`tf.remove(名)` | 列出屋子、门窗、家具、人物、镜头的位置；删除物体或整间屋子 |

### 白模精细度

动手前先按下面的精细度定好，并在阶段记录里写明：

- **基础体块。** 人物默认一个球体头部加一个圆柱身体（即 `tf.actor`），用不同纯色区分角色。
- **必要轮廓。** 只用基础体块的位移、倾斜和转向表达必要姿态：坐下降低高度、弯腰或扑倒用 `lean`、转身用 `facing`。不做四肢、关节和分层人偶，也不为近景增加人物细节。
- **场景。** 用墙体、地面、门洞及通道体块，只表达能被当前镜头看见或影响遮挡的空间。
- **统一低精度。** 人物、建筑、家具、设备、道具和绿植都只用简单几何体，细节、贴图和装饰不做。
- **位置关系。** 位置、尺度和关系清楚即可，尺寸按真实米数；不按面数、零件数或模型逼真程度验收。

## 一、白模基础场景

一个拍摄场景（地点）做一份基础场景，全剧复用，放在**资产画布**，标签如「白模场景·<场景名>」，在资产索引登记节点 ID、场景文件路径（节点 `data.blender.path`）和对应场景资产。已有同一场景的基础白模就沿用，不重建。

内容按上文「白模精细度」只做走位需要的低精度白模：

1. 按场景资产的已采用图片与设定，用墙体、地面、门洞和通道体块搭出分镜镜头看得见或影响遮挡的空间，再放影响走位与遮挡的家具、设备、道具和绿植体块，尺寸按真实米数。镜头看不到、也不挡视线的部分不搭。
2. 每个出场角色一个 `tf.actor`：球体头部 + 圆柱身体，身高按角色设定，物体名用角色规范名（如「人偶_林夏」）。
3. 每个角色一种纯色，彼此明显不同；场景体块保持浅灰、深灰等中性色，不和角色撞色。简单灯光即可。
4. 设定帧率（默认 24，或项目已确认的值）和分辨率，画幅与项目一致。此时不放分镜摄像机，只保留一个总览摄像机供 `look` 查看。

`look` 输出总览画面，在资产画布的阶段记录写明场景、代理清单与尺寸依据，**停点：确认基础场景**。

## 二、每个片段一份白模

白模按分镜表的**片段**做，一个片段一个 Blender 节点，放在当前集画布，标签如「白模·片段3（镜12–15）」。

1. 新建 Blender 节点后，确认来源节点的 Blender 已保存，再用 `getCanvasNodes({ nodeIds: [来源节点ID], fields: ["data"], path: ["data", "blender", "path"] })` 读出来源场景路径，对新节点调用 `loadScene({ path })` 复制场景。
   - 来源默认是该地点的基础场景。
   - 与上一片段同场且人物位置、道具状态要接续时，改为复制**上一片段的白模节点**，并在本片段开头沿用其结束状态。
   - 复制得到的是独立文件，之后修改互不影响；不要直接改基础场景来做某一段。
2. 按分镜表镜头时长计算帧：本片段从第 1 帧开始，每镜帧数 = 秒数 × 帧率（取整），`frame_end` 为最后一镜结束帧。
3. 每个镜头一台摄像机，命名为「镜<镜号>」，按分镜的景别、角度、焦段和运镜设置位置与关键帧；在该镜起始帧放时间线标记并绑定摄像机（`marker.camera = cam`），由标记切换镜头。
4. 按分镜描述给人偶做位置、朝向和倾斜关键帧（`tf.key`）：起止状态、移动路线、视线方向与原分镜一致，同场站位和视轴连续。只做分镜里写到的动作，不加戏。
5. 每个镜头加镜头标识（见下一节）。
6. 每镜起始帧和关键动作帧切到该帧 `look`（camera），核对景别、构图、出画与走位；在本集画布记录每镜帧范围、摄像机、标识文字和来源场景。

**停点：确认本片段走位与镜头。** 用户也可在节点里打开 Blender 拖动时间线查看。

### 镜头标识

每个镜头在画面左下角显示一条标识，格式参考：`镜35 近景（腰部以上）｜机位完全固定，画左留空给悬浮讯息`，即镜号 + 景别 + 机位/运镜或构图要点，内容取自分镜表。**标识不写台词、OS/VO 或字幕。**

标识只在本镜帧范围内可见，全部放进「镜头标识」集合，以便导出时整体隐藏。可按需改写下面的脚本：

```python
import bpy, os

scene = bpy.context.scene

def label_font():
    font = bpy.data.fonts.get("镜头标识字体")
    if not font:
        # Blender 自带的中文字体；打包进文件，换电脑打开也能显示。
        font = bpy.data.fonts.load(os.path.join(bpy.utils.system_resource("DATAFILES", path="fonts"), "Noto Sans CJK Regular.woff2"))
        font.name = "镜头标识字体"
        font.pack()
    return font

def flat_material(name, color):
    mat = bpy.data.materials.get(name)
    if not mat:
        mat = bpy.data.materials.new(name)
        if mat.node_tree is None:
            mat.use_nodes = True
        nodes = mat.node_tree.nodes
        nodes.clear()
        emit = nodes.new("ShaderNodeEmission")
        emit.inputs[0].default_value = color
        mat.node_tree.links.new(emit.outputs[0], nodes.new("ShaderNodeOutputMaterial").inputs[0])
    mat.diffuse_color = color
    return mat

def label_collection():
    col = bpy.data.collections.get("镜头标识") or bpy.data.collections.new("镜头标识")
    if col.name not in scene.collection.children:
        scene.collection.children.link(col)
    return col

def add_label(cam, text, start, end):
    """在摄像机 cam 画面左下角加标识，只在 start..end 帧可见。"""
    depth = cam.data.clip_start * 1.5 + 0.01
    corners = cam.data.view_frame(scene=scene)
    xs, ys = [c.x for c in corners], [c.y for c in corners]
    k = 1 if cam.data.type == "ORTHO" else depth / -corners[0].z
    x0, y0, w, h = min(xs) * k, min(ys) * k, (max(xs) - min(xs)) * k, (max(ys) - min(ys)) * k
    col = label_collection()
    curve = bpy.data.curves.new("标识_" + cam.name, "FONT")
    curve.body, curve.font, curve.size = text, label_font(), h * 0.045
    words = bpy.data.objects.new("标识_" + cam.name, curve)
    words.data.materials.append(flat_material("标识文字", (1, 1, 1, 1)))
    col.objects.link(words)
    words.parent = cam
    pad = h * 0.012
    words.location = (x0 + w * 0.025, y0 + h * 0.05, -depth)
    bpy.context.view_layer.update()
    width, height = words.dimensions.x, curve.size
    mesh = bpy.data.meshes.new("标识底_" + cam.name)
    mesh.from_pydata([(-pad, -pad * 1.5, 0), (width + pad, -pad * 1.5, 0), (width + pad, height + pad, 0), (-pad, height + pad, 0)], [], [(0, 1, 2, 3)])
    bar = bpy.data.objects.new("标识底_" + cam.name, mesh)
    bar.data.materials.append(flat_material("标识底", (0.02, 0.02, 0.02, 1)))
    col.objects.link(bar)
    bar.parent = cam
    bar.location = (words.location.x, words.location.y, -depth - 0.001)
    # 用缩放的常量关键帧控制可见范围，视口输出与渲染都生效。
    prefs = bpy.context.preferences.edit
    interpolation, prefs.keyframe_new_interpolation_type = prefs.keyframe_new_interpolation_type, "CONSTANT"
    try:
        for obj in (words, bar):
            for frame, size in ((scene.frame_start, 0), (start, 1), (end + 1, 0)):
                obj.scale = (size, size, size)
                obj.keyframe_insert("scale", frame=frame)
    finally:
        prefs.keyframe_new_interpolation_type = interpolation
```

改了镜头时长或摄像机后，删掉旧的「标识_镜N」「标识底_镜N」再重新添加。

## 三、导出白模视频

用户确认走位后再导出；导出的视频**不带镜头标识和任何字幕**：

1. `execute_blender_code`：`bpy.data.collections["镜头标识"].hide_viewport = True` 与 `hide_render = True`。
2. 在本机 Blender 用视口渲染输出 MP4 到 `openBlender` 返回的 `videoDirectory`（文件名自定，如 `运镜.mp4`）：

   ```python
   import bpy
   scene = bpy.context.scene
   render, images = scene.render, scene.render.image_settings
   images.media_type = "VIDEO"
   render.ffmpeg.format, render.ffmpeg.codec, render.ffmpeg.constant_rate_factor = "MPEG4", "H264", "HIGH"
   render.filepath, render.use_file_extension = r"<videoDirectory>\运镜.mp4", False
   win = bpy.context.window_manager.windows[0]
   area = next(a for a in win.screen.areas if a.type == "VIEW_3D")
   with bpy.context.temp_override(window=win, area=area, region=next(r for r in area.regions if r.type == "WINDOW")):
       bpy.ops.render.opengl(animation=True)
   ```

3. 调用节点的 `setVideo({ path: "assets/<节点ID>/运镜.mp4" })` 把视频接到「运镜视频」端口。
4. 恢复标识集合的 `hide_viewport`、`hide_render` 为 `False` 并保存，场景里保留标识供之后查看。
5. 打开视频核对时长、镜头切换和走位；在本集画布记录片段、节点 ID、视频路径、帧率与总帧数。

用户另要带标识的审阅版时，不隐藏集合再导出一次，并在记录里注明“标注版，不可作为生成参考”。

## 四、接入视频生成

- 白模节点的「运镜视频」输出连到该片段视频生成节点的视频参考输入，按 [画布执行](canvasOperations.md#连线与参考顺序) 核对参考顺序。
- 提示词写清白模用途（沿用走位、站位、运镜和切镜），并逐个说明哪种颜色的人偶对应哪个角色、几何体对应哪个场景或道具，写明白模只是低精度占位，成片按参考图补全外观和细节；外观仍以资产画布的已采用图片为准。白模没有声音，台词与音效照分镜表写。
- 白模改动后，引用它的视频标为待复核，不自动重新生成。
