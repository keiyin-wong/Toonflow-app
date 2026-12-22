# Toonflow 白模积木：Toonflow 一键安装 MCP for Blender 时放进 Blender 的 scripts/modules，
# AI 在 execute_blender_code 里用 `from toonflow_blockout import tf` 调用，用简单几何体搭屋子、家具、人物和镜头。
# 坐标单位米，Z 向上；北 = +Y，东 = +X。朝向 facing 是指南针角度（0 朝北、90 朝东），也可以传一个点或物体名称表示面向它。
import contextlib
import math
import types

import bmesh
import bpy
import mathutils


def plain(value):
    """转成可序列化的值：向量、颜色变列表，浮点数保留 4 位。"""
    if isinstance(value, float):
        return round(value, 4)
    if isinstance(value, (bool, int, str)) or value is None:
        return value
    if hasattr(value, "name") and hasattr(value, "bl_rna"):
        return value.name
    try:
        return [plain(item) for item in value][:32]
    except TypeError:
        return str(value)


palette = {
    "wall": (0.82, 0.82, 0.8), "floor": (0.42, 0.42, 0.45), "ceiling": (0.9, 0.9, 0.9), "prop": (0.62, 0.6, 0.56),
    "door": (0.55, 0.42, 0.3), "glass": (0.55, 0.75, 0.9),
}
actor_colors = [(0.85, 0.3, 0.25), (0.25, 0.5, 0.85), (0.3, 0.7, 0.35), (0.9, 0.65, 0.2), (0.6, 0.35, 0.75), (0.2, 0.7, 0.75)]
furniture_sizes = {
    "bed": (1.8, 2.0, 0.5), "single_bed": (1.0, 2.0, 0.5), "sofa": (2.0, 0.9, 0.85), "armchair": (0.85, 0.85, 0.85),
    "coffee_table": (1.1, 0.6, 0.45), "dining_table": (1.4, 0.8, 0.75), "desk": (1.2, 0.6, 0.75), "chair": (0.45, 0.5, 0.9),
    "stool": (0.35, 0.35, 0.45), "wardrobe": (1.2, 0.6, 2.0), "cabinet": (0.8, 0.4, 0.9), "bookshelf": (0.9, 0.3, 1.9),
    "nightstand": (0.45, 0.4, 0.5), "tv_stand": (1.6, 0.4, 0.5), "tv": (1.2, 0.08, 0.7), "fridge": (0.7, 0.7, 1.8),
    "counter": (2.0, 0.6, 0.9), "stove": (0.6, 0.6, 0.9), "sink": (0.6, 0.5, 0.85), "toilet": (0.4, 0.65, 0.75),
    "bathtub": (1.7, 0.75, 0.55), "shower": (0.9, 0.9, 2.0), "car": (4.5, 1.8, 1.45), "bench": (1.5, 0.45, 0.45),
}
furniture_aliases = {
    "床": "bed", "双人床": "bed", "单人床": "single_bed", "沙发": "sofa", "单人沙发": "armchair", "扶手椅": "armchair", "茶几": "coffee_table",
    "餐桌": "dining_table", "桌子": "dining_table", "书桌": "desk", "办公桌": "desk", "椅子": "chair", "凳子": "stool", "衣柜": "wardrobe",
    "柜子": "cabinet", "书架": "bookshelf", "床头柜": "nightstand", "电视柜": "tv_stand", "电视": "tv", "冰箱": "fridge", "橱柜": "counter",
    "灶台": "stove", "洗手台": "sink", "水槽": "sink", "马桶": "toilet", "浴缸": "bathtub", "淋浴间": "shower", "汽车": "car", "长椅": "bench",
}
walls = {"n": "北", "s": "南", "e": "东", "w": "西", "north": "北", "south": "南", "east": "东", "west": "西"}


def tf_material(color):
    rgb = palette[color] if isinstance(color, str) else tuple(color)[:3]
    name = "白模·%s" % (color if isinstance(color, str) else "#%02x%02x%02x" % tuple(round(value * 255) for value in rgb))
    material = bpy.data.materials.get(name)
    if material is None:
        material = bpy.data.materials.new(name)
        material.diffuse_color = (*rgb, 1)
        with contextlib.suppress(AttributeError, TypeError):
            material.use_nodes = True
        shader = next((node for node in material.node_tree.nodes if node.type == "BSDF_PRINCIPLED"), None) if material.node_tree else None
        if shader:
            shader.inputs[0].default_value = (*rgb, 1)
            shader.inputs["Roughness"].default_value = 0.85
    return material


def tf_collection(name):
    collection = bpy.data.collections.get(name)
    if collection is None:
        collection = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(collection)
    return collection


def tf_mesh_object(name, mesh, color, collection, kind):
    existing = bpy.data.objects.get(name)
    if existing:
        bpy.data.objects.remove(existing)
    item = bpy.data.objects.new(name, mesh)
    collection.objects.link(item)
    item.data.materials.append(tf_material(color))
    item["toonflow_kind"] = kind
    return item


def tf_cube(name, width, depth, height):
    """原点在底面中心的长方体。"""
    x, y = width / 2, depth / 2
    points = [(-x, -y, 0), (x, -y, 0), (x, y, 0), (-x, y, 0), (-x, -y, height), (x, -y, height), (x, y, height), (-x, y, height)]
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], faces)
    return mesh


def tf_point(value, z=0.0):
    if isinstance(value, str):
        item = bpy.data.objects.get(value)
        if item is None:
            raise ValueError("没有这个物体：" + value)
        bpy.context.view_layer.update()
        if "toonflow_height" in item:
            return item.matrix_world.translation + mathutils.Vector((0, 0, item["toonflow_height"] * 0.93))
        corners = [item.matrix_world @ mathutils.Vector(corner) for corner in item.bound_box]
        return sum(corners, mathutils.Vector()) / 8
    values = tuple(value)
    return mathutils.Vector((values[0], values[1], values[2] if len(values) > 2 else z))


def tf_heading(origin, facing):
    """指南针角度（度）：0 北、90 东；facing 是点或物体名称时朝向它。"""
    if isinstance(facing, (int, float)):
        return float(facing)
    target = tf_point(facing)
    return math.degrees(math.atan2(target.x - origin.x, target.y - origin.y))


def tf_orient(item, heading=None, lean=None):
    """heading 是指南针角度；lean 是前倾角度（负数后仰），绕脚下的原点倾斜。没给的那一项保持原样。"""
    tilt, _, turn = item.rotation_euler
    if heading is not None:
        turn = -math.radians(heading)
    if lean is not None:
        tilt = -math.radians(lean)
    # 欧拉顺序 XYZ：先在自身坐标里倾斜，再转向，前倾始终朝人物正面。
    item.rotation_euler = (tilt, 0, turn)


def tf_place(item, location, facing):
    point = tf_point(location, item.location.z if len(tuple(location)) < 3 else 0)
    item.location = point
    if facing is not None:
        tf_orient(item, tf_heading(point, facing))


def room(name, width, depth, height=2.8, origin=(0, 0), wall=0.12, ceiling=False):
    """建一间屋子：地面在 origin 起的 width(X) × depth(Y) 范围，四面墙名为「<name>·墙北/南/东/西」。
    同名屋子会整间重建（原来的门窗要重新加），屋里的家具人物不受影响。"""
    collection = tf_collection(name)
    for item in [item for item in collection.objects if item.get("toonflow_room") == name]:
        bpy.data.objects.remove(item)
    ox, oy = origin[0], origin[1]
    parts = {
        "地面": ((width, depth, 0.02), (ox + width / 2, oy + depth / 2, -0.02), "floor"),
        "墙北": ((width + wall, wall, height), (ox + width / 2, oy + depth, 0), "wall"),
        "墙南": ((width + wall, wall, height), (ox + width / 2, oy, 0), "wall"),
        "墙东": ((wall, depth - wall, height), (ox + width, oy + depth / 2, 0), "wall"),
        "墙西": ((wall, depth - wall, height), (ox, oy + depth / 2, 0), "wall"),
    }
    if ceiling:
        parts["天花"] = ((width + wall, depth + wall, 0.02), (ox + width / 2, oy + depth / 2, height), "ceiling")
    for part, (size, location, color) in parts.items():
        item = tf_mesh_object("%s·%s" % (name, part), tf_cube("%s·%s" % (name, part), *size), color, collection, "wall" if part.startswith("墙") else part)
        item.location = location
        item["toonflow_room"] = name
    collection["toonflow_room"] = {"origin": [ox, oy], "width": width, "depth": depth, "height": height, "wall": wall}
    return collection


def opening(room_name, side, offset, width, height, sill, kind):
    side = walls.get(str(side).lower(), side)
    target = bpy.data.objects.get("%s·墙%s" % (room_name, side))
    collection = bpy.data.collections.get(room_name)
    if target is None or collection is None:
        raise ValueError("没有这面墙：%s·墙%s，先用 tf.room 建屋子；墙是 北/南/东/西" % (room_name, side))
    info = collection["toonflow_room"]
    ox, oy = info["origin"]
    # offset：北/南墙从西端量起，东/西墙从南端量起，到门窗中心的距离。
    center = (ox + offset, target.location.y) if side in ("北", "南") else (target.location.x, oy + offset)
    along_x = side in ("北", "南")
    cutter = bpy.data.objects.new("toonflowCutter", tf_cube("toonflowCutter", width if along_x else info["wall"] * 4, info["wall"] * 4 if along_x else width, height))
    collection.objects.link(cutter)
    cutter.location = (center[0], center[1], sill)
    modifier = target.modifiers.new("开洞", "BOOLEAN")
    modifier.operation = "DIFFERENCE"
    modifier.object = cutter
    with contextlib.suppress(TypeError):
        modifier.solver = "EXACT"
    bpy.context.view_layer.update()
    # 直接把开洞结果写回网格，场景里不留切割体，导出模型也干净。
    mesh = bpy.data.meshes.new_from_object(target.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    old = target.data
    target.modifiers.remove(modifier)
    target.data = mesh
    bpy.data.meshes.remove(old)
    cutter_mesh = cutter.data
    bpy.data.objects.remove(cutter)
    bpy.data.meshes.remove(cutter_mesh)
    openings = list(target.get("toonflow_openings", []))
    openings.append("%s %.2f 宽%.2f 高%.2f 离地%.2f" % (kind, offset, width, height, sill))
    target["toonflow_openings"] = openings
    return target


def door(room_name, wall, offset, width=0.9, height=2.1):
    """在墙上开门洞。offset：北/南墙从西端量起、东/西墙从南端量起，到门中心的距离（米）。"""
    return opening(room_name, wall, offset, width, height, 0, "门")


def window(room_name, wall, offset, width=1.2, height=1.2, sill=0.9):
    """在墙上开窗洞，sill 是窗台离地高度。offset 量法同 door。"""
    return opening(room_name, wall, offset, width, height, sill, "窗")


def box(name, size, location, facing=0, color="prop", room=None):
    """一个方块道具：size 为 (宽X, 深Y, 高)，location 是底面中心（二维时放在地面上），facing 是正面朝向。同名会重建。"""
    collection = tf_collection(room or "白模·道具")
    item = tf_mesh_object(name, tf_cube(name, *size), color, collection, "prop")
    tf_place(item, location, facing)
    return item


def furniture(kind, location, facing=0, name=None, room=None, size=None):
    """常见家具的方块，按真实尺寸。kind 可用中文（床、沙发、书桌、椅子、衣柜……）或英文；facing 是家具正面（人坐、躺时脸的方向）。"""
    key = furniture_aliases.get(kind, kind)
    if key not in furniture_sizes and size is None:
        raise ValueError("没有这种家具：%s；可用：%s，或传 size=(宽, 深, 高)" % (kind, "、".join(furniture_aliases)))
    return box(name or kind, size or furniture_sizes[key], location, facing, "prop", room)


def actor(name, location, facing=0, height=1.7, color=None):
    """人物替身：圆柱身体、球体头部和标出正面的小尖，每人一种纯色，原点在脚下。已有同名人物时只移动、转向，保留它的动画。"""
    existing = bpy.data.objects.get(name)
    if existing and existing.get("toonflow_kind") == "actor":
        tf_place(existing, location, facing)
        return existing
    shape = bmesh.new()
    radius, head = 0.17 * height / 1.7, 0.11 * height / 1.7
    bmesh.ops.create_cone(shape, cap_ends=True, segments=16, radius1=radius, radius2=radius * 0.85, depth=height - head * 2.2, matrix=mathutils.Matrix.Translation((0, 0, (height - head * 2.2) / 2)))
    bmesh.ops.create_uvsphere(shape, u_segments=16, v_segments=8, radius=head, matrix=mathutils.Matrix.Translation((0, 0, height - head)))
    bmesh.ops.create_cone(shape, cap_ends=True, segments=8, radius1=head * 0.35, radius2=0, depth=head * 0.8, matrix=mathutils.Matrix.Translation((0, head * 1.2, height - head)) @ mathutils.Matrix.Rotation(-math.pi / 2, 4, "X"))
    mesh = bpy.data.meshes.new(name)
    shape.to_mesh(mesh)
    shape.free()
    count = sum(1 for item in bpy.data.objects if item.get("toonflow_kind") == "actor")
    item = tf_mesh_object(name, mesh, color or actor_colors[count % len(actor_colors)], tf_collection("白模·人物"), "actor")
    item["toonflow_height"] = height
    tf_place(item, location, facing)
    return item


def camera(name, location, target, lens=35, active=True):
    """摄像机：location 三维（二维时高 1.6 米），target 是点或物体名称（人物时对准眼睛高度）。已有同名摄像机时只改位置、朝向和焦距，保留动画。"""
    item = bpy.data.objects.get(name)
    if item is None or item.type != "CAMERA":
        item = bpy.data.objects.new(name, bpy.data.cameras.new(name))
        tf_collection("白模·镜头").objects.link(item)
        item["toonflow_kind"] = "camera"
    item.location = tf_point(location, 1.6)
    aim(item, target)
    item.data.lens = lens
    if active:
        bpy.context.scene.camera = item
    return item


def aim(item, target):
    item = bpy.data.objects[item] if isinstance(item, str) else item
    # 刚新建或刚移动的物体，matrix_world 要刷新后才是新位置（tf_point 读目标物体时也会刷新）。
    bpy.context.view_layer.update()
    direction = tf_point(target) - item.matrix_world.translation
    item.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()


def key(name, frame, location=None, facing=None, target=None, lean=None):
    """给人物、道具或摄像机打关键帧：location 位置，facing 朝向（人物、道具），target 对准的点或物体（摄像机），
    lean 人物前倾角度（负数后仰，如弯腰 30、扑倒 80）。白模人物只靠位移、倾斜和转向表达姿态，坐下就把 location 的高度降低。"""
    item = bpy.data.objects.get(name)
    if item is None:
        raise ValueError("没有这个物体：" + name)
    if location is not None:
        item.location = tf_point(location, 1.6 if item.type == "CAMERA" else item.location.z)
    if target is not None:
        aim(item, target)
    elif facing is not None or lean is not None:
        tf_orient(item, None if facing is None else tf_heading(item.location, facing), lean)
    item.keyframe_insert("location", frame=frame)
    if facing is not None or target is not None or lean is not None:
        item.keyframe_insert("rotation_euler", frame=frame)
    return item


def remove(name):
    """删除一个白模物体，或整间屋子（连同其中的墙、地面和家具）。"""
    collection = bpy.data.collections.get(name)
    if collection is not None:
        for item in list(collection.objects):
            bpy.data.objects.remove(item)
        bpy.data.collections.remove(collection)
        return
    item = bpy.data.objects.get(name)
    if item is None:
        raise ValueError("没有这个物体或屋子：" + name)
    bpy.data.objects.remove(item)


def layout():
    """列出白模里的屋子、门窗、家具、人物和摄像机，用来核对位置。"""
    rooms = [{"name": item.name, **item["toonflow_room"].to_dict()} for item in bpy.data.collections if "toonflow_room" in item]
    objects = []
    for item in bpy.context.scene.objects:
        kind = item.get("toonflow_kind")
        if kind is None:
            continue
        entry = {"name": item.name, "kind": kind, "location": plain(item.location), "facing": round(-math.degrees(item.rotation_euler.z), 1) % 360}
        if kind in ("prop", "wall"):
            entry["size"] = plain(item.dimensions)
        if "toonflow_openings" in item:
            entry["openings"] = list(item["toonflow_openings"])
        if item.type == "CAMERA":
            entry["lens"] = item.data.lens
        objects.append(entry)
    return {"rooms": rooms, "objects": objects}


tf = types.SimpleNamespace(room=room, door=door, window=window, box=box, furniture=furniture, actor=actor, camera=camera,
                           aim=aim, key=key, remove=remove, layout=layout, sizes=furniture_sizes)
