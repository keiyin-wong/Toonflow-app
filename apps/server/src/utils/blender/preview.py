# 本机 Blender 后台模式下运行：用 Workbench 渲染活动摄像机画面作为节点画面，不保存场景。
# 输出路径和最长边由环境变量传入。没有摄像机时临时放一台，从斜上方看全部物体。
import math
import os

import bpy
import mathutils

scene = bpy.context.scene
limit = int(os.environ.get("TOONFLOW_PREVIEW_LIMIT", "1280"))
camera = scene.camera
if camera is None:
    corners = [item.matrix_world @ mathutils.Vector(corner) for item in scene.objects if item.type == "MESH" for corner in item.bound_box]
    low = mathutils.Vector([min(point[axis] for point in corners) for axis in range(3)]) if corners else mathutils.Vector((-1, -1, 0))
    high = mathutils.Vector([max(point[axis] for point in corners) for axis in range(3)]) if corners else mathutils.Vector((1, 1, 1))
    center, size = (low + high) / 2, max((high - low).length, 1)
    camera = bpy.data.objects.new("toonflowPreview", bpy.data.cameras.new("toonflowPreview"))
    scene.collection.objects.link(camera)
    camera.location = center + mathutils.Vector((0.75, -1, 0.65)) * size
    camera.rotation_euler = (center - camera.location).to_track_quat("-Z", "Y").to_euler()
    camera.data.lens = 30
    scene.camera = camera

render = scene.render
width, height = render.resolution_x * render.resolution_percentage / 100, render.resolution_y * render.resolution_percentage / 100
scale = min(1, limit / max(width, height))
render.resolution_x, render.resolution_y, render.resolution_percentage = max(2, round(width * scale)), max(2, round(height * scale)), 100
render.engine = "BLENDER_WORKBENCH"
shading = scene.display.shading
shading.light, shading.color_type = "STUDIO", "MATERIAL"
shading.show_shadows = shading.show_cavity = True
shading.cavity_type = "WORLD"
render.film_transparent = False
images = render.image_settings
if getattr(images, "media_type", None) not in (None, "IMAGE"):
    images.media_type = "IMAGE"
images.file_format, images.quality = "JPEG", 88
render.use_file_extension = False
render.filepath = os.environ["TOONFLOW_PREVIEW"]
bpy.ops.render.render(write_still=True)
print("TOONFLOW_PREVIEW_DONE", math.floor(render.resolution_x), math.floor(render.resolution_y))
