# 网页版 Blender 里的命令桥：页面把请求写成 /tmp/toonflow/in/*.json，这里用定时器在 Blender 主线程执行，结果写回 out/。
import contextlib
import io
import json
import os
import re
import shutil
import struct
import sys
import traceback

import bpy
from bpy.app.handlers import persistent

ROOT = "/tmp/toonflow"
SCENE = ROOT + "/scene.blend"
INBOX = ROOT + "/in"
OUTBOX = ROOT + "/out"
for folder in (INBOX, OUTBOX):
    os.makedirs(folder, exist_ok=True)
bpy.context.preferences.view.show_splash = False

state = {"ticks": 0, "changed": False, "dirty": None, "saved_by_user": False, "saving": False}


def notify(kind, value=""):
    # 命令执行期间 stdout 会被收集，通知固定走原始输出。
    sys.__stdout__.write("TOONFLOW>%s %s\n" % (kind, value))
    sys.__stdout__.flush()


def patch_sdna(data):
    """网页版是 32 位编译，Scene 等结构有隐式 8 字节对齐；新版桌面 Blender 要求结构表与实际大小一致，否则拒绝打开。
    这里把隐式对齐补成显式填充成员，不改动任何数据。"""
    if data[:8] != b"BLENDER_":
        return data
    start = 12
    while data[start:start + 4] != b"DNA1":
        if data[start:start + 4] == b"ENDB":
            raise ValueError("保存的文件缺少结构表")
        start += 20 + struct.unpack_from("<i", data, start + 4)[0]
    length, = struct.unpack_from("<i", data, start + 4)
    dna = data[start + 20:start + 20 + length]
    round4 = lambda value: (value + 3) // 4 * 4

    def read_strings(offset, count):
        values = []
        for _ in range(count):
            end = dna.index(b"\0", offset)
            values.append(dna[offset:end].decode())
            offset = end + 1
        return values, offset

    names, names_end = read_strings(12, struct.unpack_from("<I", dna, 8)[0])
    types_at = round4(names_end)
    types, offset = read_strings(types_at + 8, struct.unpack_from("<I", dna, types_at + 4)[0])
    offset = round4(offset)
    sizes = struct.unpack_from("<%dH" % len(types), dna, offset + 4)
    structs_at = round4(offset + 4 + 2 * len(types))
    structs, offset = [], structs_at + 8
    for _ in range(struct.unpack_from("<I", dna, structs_at + 4)[0]):
        kind, count = struct.unpack_from("<HH", dna, offset)
        structs.append((kind, [struct.unpack_from("<HH", dna, offset + 4 + 4 * i) for i in range(count)]))
        offset += 4 + 4 * count
    members_of, alignments = dict(structs), {}
    is_pointer = lambda name: name[0] in "*("

    def alignment(kind):
        if kind not in alignments:
            if types[kind] in {"double", "int64_t", "uint64_t"}:
                alignments[kind] = 8
            elif kind in members_of:
                alignments[kind] = max((4 if is_pointer(names[name]) else alignment(child) for child, name in members_of[kind]), default=1)
            else:
                alignments[kind] = min(sizes[kind] or 1, 4)
        return alignments[kind]

    added, char = {}, types.index("char")
    padding = lambda count: (char, added.setdefault(count, len(names) + len(added)))
    packed = bytearray()
    for kind, members in structs:
        used, result = 0, []
        for child, name in members:
            count = 1
            for size in re.findall(r"\[(\d+)\]", names[name]):
                count *= int(size)
            step, size = (4, 4) if is_pointer(names[name]) else (alignment(child), sizes[child])
            if used % step:
                result.append(padding(step - used % step))
                used += step - used % step
            result.append((child, name))
            used += count * size
        if used < sizes[kind]:
            result.append(padding(sizes[kind] - used))
        packed += struct.pack("<HH", kind, len(result)) + b"".join(struct.pack("<HH", *item) for item in result)
    if not added:
        return data
    table = bytearray(dna[:8] + struct.pack("<I", len(names) + len(added)) + dna[12:names_end])
    for count in added:
        table += b"_toonflow_pad%d[%d]\0" % (count, count)
    table += b"\0" * (-len(table) % 4)
    table += dna[types_at:structs_at + 8] + packed
    return data[:start + 4] + struct.pack("<i", len(table)) + data[start + 8:start + 20] + bytes(table) + data[start + 20 + length:]


def font_path(font):
    """Blender 实际读取字体的位置；它在非 Windows 系统上把 C:/x 当作 /c/x。"""
    path = bpy.path.abspath(font.filepath).replace("\\", "/")
    return re.sub(r"^([A-Za-z]):/", lambda match: "/%s/" % match[1].lower(), path)


def missing_fonts():
    return [font for font in bpy.data.fonts if not font.packed_file and not font.library and font.filepath != "<builtin>" and not os.path.exists(font_path(font))]


def load_fonts(files):
    """场景引用的系统字体（如 C:/Windows/Fonts/simhei.ttf）在浏览器里不存在，中文会显示成方框。
    files 是页面从 Toonflow 所在电脑取来的同名字体，没有的用自带的思源黑体。文件里仍记录原路径，桌面版照常使用。"""
    substitute = os.path.join(bpy.utils.system_resource("DATAFILES", path="fonts"), "Noto Sans CJK Regular.woff2")
    for font in missing_fonts():
        path = font_path(font)
        try:
            os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
            shutil.copyfile(files.get(font.filepath, substitute), path)
            loaded = bpy.data.fonts.load(font.filepath)
            name, loaded.use_fake_user = font.name, font.use_fake_user
            font.user_remap(loaded)
            bpy.data.fonts.remove(font)
            loaded.name = name
        except (OSError, RuntimeError) as error:
            sys.__stdout__.write("字体未能载入：%s %s\n" % (font.filepath, error))
    bpy.context.view_layer.update()
    return {}


def context():
    """定时器里没有活动区域，操作符需要指定窗口和 3D 视图。"""
    window = bpy.context.window_manager.windows[0]
    area = next((item for item in window.screen.areas if item.type == "VIEW_3D"), None)
    if not area:
        return bpy.context.temp_override(window=window)
    return bpy.context.temp_override(window=window, area=area, region=next(item for item in area.regions if item.type == "WINDOW"))


def objects_info(limit=200):
    scene = bpy.context.scene
    items = [{
        "name": item.name, "type": item.type, "parent": item.parent.name if item.parent else None,
        "location": [round(value, 4) for value in item.matrix_world.translation],
        "dimensions": [round(value, 4) for value in item.dimensions], "visible": item.visible_get(),
    } for item in list(scene.objects)[:limit]]
    return {
        "blender": bpy.app.version_string, "scene": scene.name, "objectCount": len(scene.objects), "objects": items,
        "materials": [item.name for item in bpy.data.materials][:100], "camera": scene.camera.name if scene.camera else None,
        "frames": {"start": scene.frame_start, "end": scene.frame_end, "current": scene.frame_current, "fps": scene.render.fps / scene.render.fps_base},
        "resolution": [scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage], "engine": scene.render.engine,
    }


def object_info(name):
    item = bpy.data.objects.get(name)
    if not item:
        raise ValueError("没有这个物体：" + name)
    corners = [item.matrix_world @ __import__("mathutils").Vector(corner) for corner in item.bound_box]
    info = {
        "name": item.name, "type": item.type, "location": list(item.location), "rotation": list(item.matrix_world.to_euler()), "scale": list(item.scale),
        "visible": item.visible_get(), "materials": [slot.material.name for slot in item.material_slots if slot.material],
        "modifiers": [{"name": value.name, "type": value.type} for value in item.modifiers],
        "worldBoundingBox": [[min(point[axis] for point in corners) for axis in range(3)], [max(point[axis] for point in corners) for axis in range(3)]],
        "animated": bool(item.animation_data and item.animation_data.action),
    }
    if item.type == "MESH":
        info["mesh"] = {"vertices": len(item.data.vertices), "edges": len(item.data.edges), "polygons": len(item.data.polygons)}
    if item.type == "CAMERA":
        info["camera"] = {"lens": item.data.lens, "sensorWidth": item.data.sensor_width, "clipStart": item.data.clip_start, "clipEnd": item.data.clip_end}
    return info


def execute(code):
    program = compile(code, "<toonflow>", "exec")
    output = io.StringIO()
    try:
        with contextlib.redirect_stdout(output), context():
            exec(program, {"bpy": bpy, "__name__": "__main__"})
    except SystemExit:
        output.write("脚本调用了 exit()，已在此处停止。\n")
    except Exception as error:
        # 带上脚本内的行号和出错前的输出，调用方才能定位；前面的语句已经生效。
        lines = [frame.lineno for frame in traceback.extract_tb(error.__traceback__) if frame.filename == "<toonflow>"]
        raise RuntimeError("%s: %s（脚本第 %s 行，之前的语句已执行）\n%s" % (type(error).__name__, error, lines[-1] if lines else "?", output.getvalue()[-4000:])) from error
    finally:
        state["changed"] = True
        with contextlib.suppress(RuntimeError), context():
            bpy.ops.ed.undo_push(message="Toonflow")
    return {"output": output.getvalue()[-60000:]}


def save():
    state["saving"] = True
    try:
        with context():
            # 网页里的外部贴图路径只在本次会话有效，存盘前打包进文件。
            for image in bpy.data.images:
                if image.source == "FILE" and not image.packed_file and image.filepath and os.path.exists(bpy.path.abspath(image.filepath)):
                    with contextlib.suppress(RuntimeError):
                        image.pack()
            bpy.ops.wm.save_as_mainfile(filepath=SCENE, compress=False, check_existing=False)
        with open(SCENE, "rb") as file:
            data = patch_sdna(file.read())
        with open(ROOT + "/saved.blend", "wb") as file:
            file.write(data)
    finally:
        state["saving"] = False
    state["changed"] = False
    return {"file": ROOT + "/saved.blend"}


@contextlib.contextmanager
def render_settings(width, height, kind):
    render = bpy.context.scene.render
    images = render.image_settings
    saved = (render.resolution_x, render.resolution_y, render.resolution_percentage, render.filepath, render.use_file_extension)
    media = getattr(images, "media_type", None)
    if media is not None:
        images.media_type = "IMAGE"
    format_before = images.file_format
    try:
        render.resolution_x, render.resolution_y, render.resolution_percentage = width, height, 100
        render.use_file_extension = False
        images.file_format = kind
        yield render
    finally:
        render.resolution_x, render.resolution_y, render.resolution_percentage, render.filepath, render.use_file_extension = saved
        images.file_format = format_before
        if media is not None and images.media_type != media:
            images.media_type = media


def camera_size(limit):
    render = bpy.context.scene.render
    width, height = render.resolution_x * render.resolution_percentage / 100, render.resolution_y * render.resolution_percentage / 100
    scale = min(1, limit / max(width, height))
    # H.264 需要偶数边长。
    return max(2, round(width * scale / 2) * 2), max(2, round(height * scale / 2) * 2)


def capture(view="camera", limit=1280, kind="JPEG", path=None):
    """视口画面：camera 用活动摄像机，没有摄像机时用当前视角。"""
    if not any(area.type == "VIEW_3D" for area in bpy.context.window_manager.windows[0].screen.areas):
        raise ValueError("当前工作区没有 3D 视图，请切换到 Layout 工作区")
    use_camera = view == "camera" and bpy.context.scene.camera is not None
    path = path or ROOT + ("/capture.png" if kind == "PNG" else "/capture.jpg")
    with context():
        if use_camera:
            width, height = camera_size(limit)
        else:
            region = bpy.context.region
            scale = min(1, limit / max(region.width, region.height))
            width, height = max(2, int(region.width * scale)), max(2, int(region.height * scale))
        with render_settings(width, height, kind) as render:
            render.filepath = path
            bpy.ops.render.opengl(write_still=True, view_context=not use_camera)
    return {"file": path, "width": width, "height": height, "camera": use_camera}


def frames(start, count, limit=1280):
    """连续输出若干帧，拼成一段 MJPEG；分批调用，页面能显示进度和取消。"""
    scene = bpy.context.scene
    if not scene.camera:
        raise ValueError("场景没有活动摄像机，无法输出运镜")
    current, target = scene.frame_current, ROOT + "/frames.mjpeg"
    try:
        with open(target, "wb") as output:
            for frame in range(start, start + count):
                scene.frame_set(frame)
                with open(capture("camera", limit)["file"], "rb") as image:
                    output.write(image.read())
    finally:
        scene.frame_set(current)
    return {"file": target}


def export(kind):
    path = ROOT + "/export." + kind
    exporters = {
        "glb": lambda: bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_cameras=True, export_apply=True),
        "fbx": lambda: bpy.ops.export_scene.fbx(filepath=path, path_mode="COPY", embed_textures=True),
        "obj": lambda: bpy.ops.wm.obj_export(filepath=path, export_materials=False),
        "stl": lambda: bpy.ops.wm.stl_export(filepath=path),
    }
    with context():
        exporters[kind]()
    return {"file": path}


operations = {
    "sceneInfo": objects_info, "objectInfo": object_info, "execute": execute, "save": save,
    "capture": capture, "frames": frames, "export": export, "loadFonts": load_fonts,
}


def tick():
    state["ticks"] += 1
    if state["ticks"] < 4:
        return 0.05  # 前几轮在画首帧、编译着色器，画面出来后才算就绪。
    if state["ticks"] == 4:
        # 没打开成功时 filepath 仍为空，页面据此报错，不会用空场景覆盖原文件。
        notify("ready", json.dumps({"version": bpy.app.version_string, "path": bpy.data.filepath, "fonts": [font.filepath for font in missing_fonts()]}))
    for name in sorted(os.listdir(INBOX)):
        path = os.path.join(INBOX, name)
        try:
            with open(path) as file:
                request = json.load(file)
        except ValueError:
            continue  # 页面还没写完，下一轮再读。
        os.remove(path)
        output = io.StringIO()
        try:
            with contextlib.redirect_stdout(output):
                reply = {"ok": True, "result": operations[request["name"]](**request["args"])}
        except BaseException as error:
            reply = {"ok": False, "error": str(error) or type(error).__name__}
        with open("%s/%s.json" % (OUTBOX, request["id"]), "w") as file:
            json.dump(reply, file, default=str)
        notify("reply", request["id"])
    if state["saved_by_user"]:
        state["saved_by_user"] = False
        notify("userSaved")
    dirty = bpy.data.is_dirty or state["changed"]
    if dirty != state["dirty"]:
        state["dirty"] = dirty
        notify("dirty", int(dirty))
    return 0.05


@persistent
def on_saved(*_):
    if not state["saving"]:
        state["saved_by_user"] = True


@persistent
def on_loaded(*_):
    state["changed"] = True


bpy.app.handlers.save_post.append(on_saved)
bpy.app.handlers.load_post.append(on_loaded)
bpy.app.timers.register(tick, persistent=True)
