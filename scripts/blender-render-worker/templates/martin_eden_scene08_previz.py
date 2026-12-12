import argparse
import json
from pathlib import Path
import sys

import bpy
from mathutils import Vector

EXPECTED = {
    'width': 720,
    'height': 1280,
    'fps': 24,
    'frames': 120,
    'engine': 'BLENDER_EEVEE_NEXT',
}


def material(name, color, roughness=0.8, metallic=0.0):
    value = bpy.data.materials.new(name)
    value.use_nodes = True
    shader = value.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*color, 1.0)
    shader.inputs['Roughness'].default_value = roughness
    shader.inputs['Metallic'].default_value = metallic
    return value


def assign(obj, value):
    obj.data.materials.append(value)
    return obj


def cylinder(name, radius, depth, location, value, vertices=12):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=location)
    obj = bpy.context.object
    obj.name = name
    return assign(obj, value)


def aim(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat('-Z', 'Y').to_euler()


def build_scene():
    grey = material('Clay | figure', (0.32, 0.34, 0.36))
    dark = material('Clay | coat', (0.16, 0.18, 0.2))
    sand = material('Clay | wet sand', (0.28, 0.29, 0.3), 0.62)
    water = material('Clay | water', (0.12, 0.2, 0.25), 0.24, 0.25)

    bpy.ops.mesh.primitive_plane_add(size=80, location=(0, 17, -0.18))
    beach = bpy.context.object
    beach.name = 'Beach | static'
    assign(beach, sand)

    bpy.ops.mesh.primitive_grid_add(x_subdivisions=70, y_subdivisions=70, size=34, location=(0, -10, 0))
    sea = bpy.context.object
    sea.name = 'Sea | animated mesh'
    assign(sea, water)
    for polygon in sea.data.polygons:
        polygon.use_smooth = True
    wave = sea.modifiers.new('Continuous waves', 'WAVE')
    wave.use_x = True
    wave.use_y = False
    wave.use_cyclic = True
    wave.use_normal = True
    wave.use_normal_x = False
    wave.use_normal_y = False
    wave.use_normal_z = True
    wave.height = 0.22
    wave.width = 1.7
    wave.narrowness = 1.4
    wave.speed = 0.16
    wave.lifetime = 0
    wave.damping_time = 0
    wave.falloff_radius = 0

    cylinder('Martin | left leg', 0.12, 0.9, (-0.17, 3.4, 0.45), grey)
    cylinder('Martin | right leg', 0.12, 0.9, (0.17, 3.4, 0.45), grey)
    bpy.ops.mesh.primitive_cone_add(vertices=12, radius1=0.48, radius2=0.3, depth=1.35, location=(0, 3.4, 1.45))
    coat = bpy.context.object
    coat.name = 'Martin | stationary coat'
    assign(coat, dark)
    cylinder('Martin | left arm', 0.1, 1.0, (-0.43, 3.4, 1.55), dark)
    cylinder('Martin | right arm', 0.1, 1.0, (0.43, 3.4, 1.55), dark)
    cylinder('Martin | neck', 0.11, 0.18, (0, 3.4, 2.18), grey)
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=0.25, location=(0, 3.4, 2.46))
    head = bpy.context.object
    head.name = 'Martin | stationary head'
    assign(head, grey)

    bpy.ops.object.light_add(type='SUN', location=(-4, 2, 8))
    sun = bpy.context.object
    sun.name = 'Overcast sun'
    sun.data.energy = 1.7
    sun.rotation_euler = (0.45, -0.35, -0.4)
    bpy.ops.object.light_add(type='AREA', location=(0, 7, 7))
    area = bpy.context.object
    area.name = 'Soft sky'
    area.data.energy = 500
    area.data.shape = 'DISK'
    area.data.size = 8
    aim(area, (0, 2, 0))

    world = bpy.data.worlds.new('Grey sky')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.22, 0.25, 0.29, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.55
    bpy.context.scene.world = world

    bpy.ops.object.camera_add(location=(0, 9.5, 3.5))
    camera = bpy.context.object
    camera.name = 'Camera | continuous dolly back'
    camera.data.lens = 43
    camera.data.clip_end = 200
    aim(camera, (0, 1.8, 1.1))
    camera.keyframe_insert(data_path='location', frame=1)
    camera.keyframe_insert(data_path='rotation_euler', frame=1)
    camera.location = (0, 17.5, 6.2)
    aim(camera, (0, 1.8, 1.1))
    camera.keyframe_insert(data_path='location', frame=120)
    camera.keyframe_insert(data_path='rotation_euler', frame=120)
    for curve in camera.animation_data.action.fcurves:
        for point in curve.keyframe_points:
            point.interpolation = 'LINEAR'
    bpy.context.scene.camera = camera


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', required=True)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    request = json.loads(Path(args.request).read_text())
    if set(request) != {*EXPECTED, 'output'}:
        raise RuntimeError('invalid_render_request')
    if any(request[key] != value for key, value in EXPECTED.items()):
        raise RuntimeError('pilot_render_request_required')
    if bpy.app.version[:3] != (4, 4, 3):
        raise RuntimeError('Blender 4.4.3 required')
    output = Path(request['output'])
    if output.name != 'result.mp4' or output.suffix != '.mp4':
        raise RuntimeError('invalid_render_output')

    bpy.ops.wm.read_factory_settings(use_empty=True)
    build_scene()
    scene = bpy.context.scene
    scene.render.engine = EXPECTED['engine']
    scene.render.resolution_x = EXPECTED['width']
    scene.render.resolution_y = EXPECTED['height']
    scene.render.resolution_percentage = 100
    scene.render.fps = EXPECTED['fps']
    scene.render.fps_base = 1.0
    scene.frame_start = 1
    scene.frame_end = EXPECTED['frames']
    scene.render.threads_mode = 'FIXED'
    scene.render.threads = 2
    scene.render.use_persistent_data = False
    scene.render.image_settings.file_format = 'FFMPEG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.ffmpeg.format = 'MPEG4'
    scene.render.ffmpeg.codec = 'H264'
    scene.render.ffmpeg.constant_rate_factor = 'MEDIUM'
    scene.render.ffmpeg.ffmpeg_preset = 'REALTIME'
    scene.render.ffmpeg.audio_codec = 'NONE'
    scene.render.ffmpeg.gopsize = EXPECTED['fps']
    scene.render.use_file_extension = False
    scene.render.filepath = str(output)
    scene.view_settings.view_transform = 'Standard'
    scene.frame_set(1)
    bpy.ops.render.render(animation=True)
    if not output.is_file() or output.stat().st_size == 0:
        raise RuntimeError('render_output_missing')


if __name__ == '__main__':
    main()
