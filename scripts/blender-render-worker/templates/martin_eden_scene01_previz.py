import argparse
import json
import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector

# Martin Eden — scene 1 "A man out of place". Grey clay previz, 9:16, 9 s.
# Timing follows the Seedance brief (doc 255661):
#   0:00-0:03  wide shot from behind, Martin small against the port, slow push-in
#   0:03-0:05  camera slides around his left shoulder, revealing the profile
#   0:05-0:08  move to the three-quarter face and then the close-up
#   0:08-0:09  hold the close-up almost still (pause after the voice-over line)
EXPECTED = {
    'width': 720,
    'height': 1280,
    'fps': 24,
    'frames': 216,
    'engine': 'CYCLES',
}

FPS = 24
F_WIDE = 1
F_PUSHED = 3 * FPS + 1      # 73
F_SHOULDER = 5 * FPS + 1    # 121
F_FACE = 7 * FPS + 1        # 169
F_CLOSE = 8 * FPS + 1       # 193
F_END = 9 * FPS             # 216

HEAD = (0.0, 0.0, 2.45)  # eye level of the clay figure


AMBIENT = (0.34, 0.4, 0.56)  # cool dawn ambient, baked into every clay material as unsampled emission


def material(name, color, roughness=0.8, metallic=0.0, emission=None):
    # One sample per pixel is only grain-free when Cycles has exactly one light to sample.
    # So the ambient term is emission that is visible to the camera but never sampled as a light.
    value = bpy.data.materials.new(name)
    value.use_nodes = True
    value.cycles.emission_sampling = 'NONE'
    shader = value.node_tree.nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*color, 1.0)
    shader.inputs['Roughness'].default_value = roughness
    shader.inputs['Metallic'].default_value = metallic
    if emission is None:
        emission = (tuple(c * a for c, a in zip(color, AMBIENT)), 1.0)
    shader.inputs['Emission Color'].default_value = (*emission[0], 1.0)
    shader.inputs['Emission Strength'].default_value = emission[1]
    return value


def assign(obj, value):
    obj.data.materials.append(value)
    return obj


def named(name, value):
    obj = bpy.context.object
    obj.name = name
    return assign(obj, value)


def box(name, size, location, value, rotation=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location, rotation=rotation)
    obj = named(name, value)
    obj.scale = size
    return obj


def cylinder(name, radius, depth, location, value, vertices=12, rotation=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=location, rotation=rotation)
    return named(name, value)


def cone(name, radius1, radius2, depth, location, value, vertices=12, rotation=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cone_add(vertices=vertices, radius1=radius1, radius2=radius2, depth=depth, location=location, rotation=rotation)
    return named(name, value)


def sphere(name, radius, location, value):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=8, radius=radius, location=location)
    obj = named(name, value)
    for polygon in obj.data.polygons:
        polygon.use_smooth = True
    return obj


def aim(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat('-Z', 'Y').to_euler()


def key_location(obj, frame, location):
    obj.location = location
    obj.keyframe_insert(data_path='location', frame=frame)


def figure(prefix, location, value, coat, scale=1.0, facing=0.0):
    # A standing clay person: legs, coat, arms, neck, head, nose (so the gaze direction reads).
    x, y, z = location
    s = scale
    parts = []
    parts.append(cylinder(f'{prefix} | left leg', 0.12 * s, 0.9 * s, (x - 0.17 * s, y, z + 0.45 * s), value))
    parts.append(cylinder(f'{prefix} | right leg', 0.12 * s, 0.9 * s, (x + 0.17 * s, y, z + 0.45 * s), value))
    parts.append(cone(f'{prefix} | coat', 0.46 * s, 0.3 * s, 1.3 * s, (x, y, z + 1.5 * s), coat))
    parts.append(cylinder(f'{prefix} | left arm', 0.1 * s, 0.95 * s, (x - 0.4 * s, y, z + 1.52 * s), coat))
    parts.append(cylinder(f'{prefix} | right arm', 0.1 * s, 0.95 * s, (x + 0.4 * s, y, z + 1.52 * s), coat))
    parts.append(cylinder(f'{prefix} | neck', 0.11 * s, 0.2 * s, (x, y, z + 2.17 * s), value))
    parts.append(sphere(f'{prefix} | head', 0.25 * s, (x, y, z + 2.45 * s), value))
    parts.append(cone(f'{prefix} | nose', 0.05 * s, 0.0, 0.12 * s, (x, y + 0.26 * s, z + 2.42 * s), value,
                      vertices=8, rotation=(-1.5708, 0.0, 0.0)))
    parts.append(cone(f'{prefix} | hair', 0.27 * s, 0.14 * s, 0.22 * s, (x, y - 0.02 * s, z + 2.6 * s), coat, vertices=12))
    if facing:
        pivot = Vector((x, y, z))
        for part in parts:
            offset = part.location - pivot
            part.location = pivot + Vector((
                offset.x * math.cos(facing) - offset.y * math.sin(facing),
                offset.x * math.sin(facing) + offset.y * math.cos(facing),
                offset.z,
            ))
            part.rotation_euler.z += facing
    return parts


def build_scene():
    grey = material('Clay | figure', (0.32, 0.34, 0.36))
    dark = material('Clay | coat', (0.14, 0.16, 0.19))
    deck = material('Clay | pier deck', (0.24, 0.22, 0.2), 0.75)
    wall = material('Clay | warehouse', (0.3, 0.26, 0.24), 0.85)
    hull = material('Clay | ship hull', (0.18, 0.18, 0.19), 0.7)
    sail = material('Clay | sail', (0.55, 0.55, 0.52), 0.9)
    city = material('Clay | city', (0.2, 0.22, 0.26), 0.9)
    water = material('Clay | water', (0.1, 0.16, 0.22), 0.22, 0.3)
    sun_disc = material('Sun disc', (1.0, 0.6, 0.3), 1.0, 0.0, emission=((1.0, 0.55, 0.25), 1.0))

    # --- Bay water (animated), the pier, the dock edge ---------------------------------
    bpy.ops.mesh.primitive_grid_add(x_subdivisions=80, y_subdivisions=80, size=120, location=(-20, 30, -0.3))
    sea = bpy.context.object
    sea.name = 'Bay | animated water'
    assign(sea, water)
    for polygon in sea.data.polygons:
        polygon.use_smooth = True
    wave = sea.modifiers.new('Slow swell', 'WAVE')
    wave.use_x = True
    wave.use_y = True
    wave.use_cyclic = True
    wave.use_normal = True
    wave.use_normal_x = False
    wave.use_normal_y = False
    wave.use_normal_z = True
    wave.height = 0.12
    wave.width = 2.4
    wave.narrowness = 1.2
    wave.speed = 0.12
    wave.lifetime = 0
    wave.damping_time = 0
    wave.falloff_radius = 0

    box('Pier | deck', (7.0, 34.0, 0.4), (1.0, 5.0, -0.2), deck)
    box('Pier | edge beam', (0.3, 34.0, 0.25), (-2.4, 5.0, 0.12), deck)
    for index, y in enumerate((-4.0, 0.0, 4.0, 8.0, 12.0, 16.0)):
        cylinder(f'Pier | bollard {index}', 0.22, 0.6, (-2.1, y, 0.3), deck, vertices=10)
        cylinder(f'Pier | pile {index}', 0.3, 2.5, (-2.6, y + 2.0, -1.2), deck, vertices=10)

    # --- Cargo, crates, barrels and the dock crane on the right -------------------------
    crates = [
        ((1.2, 1.2, 1.1), (3.2, 3.5, 0.55)), ((1.0, 1.0, 1.0), (3.9, 2.4, 0.5)),
        ((1.4, 1.4, 1.2), (3.3, 7.5, 0.6)), ((1.0, 1.0, 0.9), (3.3, 7.5, 1.65)),
        ((1.1, 1.1, 1.0), (2.6, 11.0, 0.5)), ((1.3, 1.3, 1.1), (3.8, 14.5, 0.55)),
        ((0.9, 0.9, 0.9), (-1.6, -5.5, 0.45)),
    ]
    for index, (size, location) in enumerate(crates):
        box(f'Cargo | crate {index}', size, location, wall)
    for index, (x, y) in enumerate(((4.0, 5.2), (4.2, 9.8), (3.0, -3.0))):
        cylinder(f'Cargo | barrel {index}', 0.42, 0.9, (x, y, 0.45), hull, vertices=12)
    cylinder('Crane | post', 0.18, 5.5, (6.0, 9.0, 2.75), hull, vertices=10)
    cylinder('Crane | boom', 0.12, 5.0, (3.8, 9.0, 5.2), hull, vertices=10, rotation=(0.0, 1.5708, 0.0))
    cylinder('Crane | cable', 0.03, 2.4, (1.6, 9.0, 3.9), hull, vertices=6)
    cone('Crane | hook', 0.12, 0.02, 0.4, (1.6, 9.0, 2.5), hull, vertices=8)

    # --- Warehouses along the right side ----------------------------------------------
    sheds = [
        ((7.0, 9.0, 6.0), (13.0, -22.0, 3.0)), ((7.0, 11.0, 6.0), (20.0, 9.0, 3.0)),
        ((7.0, 10.0, 5.5), (20.0, 21.0, 2.75)), ((6.0, 9.0, 8.0), (27.0, 14.0, 4.0)),
    ]
    for index, (size, location) in enumerate(sheds):
        box(f'Warehouse {index}', size, location, wall)
        box(f'Warehouse {index} | roof', (size[0] + 0.8, size[1] + 0.8, 0.5), (location[0], location[1], size[2] + 0.25), wall)
    for index, (x, y, height) in enumerate(((15.0, -22.0, 6.0), (22.0, 9.0, 6.0), (22.0, 21.0, 5.5))):
        cylinder(f'Warehouse {index} | chimney', 0.3, 3.0, (x, y + 3.0, height + 1.5), wall, vertices=10)

    # --- Ships at the quay on the left ------------------------------------------------
    ships = [((-9.0, 6.0), 14.0, 3.2), ((-13.0, 20.0), 11.0, 2.8), ((-7.5, 30.0), 9.0, 2.4), ((-10.0, -18.0), 12.0, 3.0)]
    for index, ((x, y), length, beam) in enumerate(ships):
        box(f'Ship {index} | hull', (beam, length, 2.4), (x, y, 0.6), hull)
        cone(f'Ship {index} | bow', beam / 2.0, 0.05, 3.5, (x, y + length / 2.0 + 1.7, 0.6), hull,
             vertices=8, rotation=(-1.5708, 0.0, 0.0))
        box(f'Ship {index} | cabin', (beam * 0.6, 3.0, 1.4), (x, y - length * 0.25, 2.5), hull)
        for mast_index, offset in enumerate((-length * 0.25, length * 0.2)):
            height = 14.0 + 2.0 * mast_index
            cylinder(f'Ship {index} | mast {mast_index}', 0.14, height, (x, y + offset, height / 2.0 + 1.5), hull, vertices=8)
            for yard_index, z in enumerate((height * 0.45, height * 0.72, height * 0.92)):
                cylinder(f'Ship {index} | yard {mast_index}-{yard_index}', 0.07, beam * 2.2 - yard_index * 1.4,
                         (x, y + offset, z + 1.5), hull, vertices=6, rotation=(0.0, 1.5708, 0.0))
            if mast_index == 0:
                bpy.ops.mesh.primitive_plane_add(size=1.0, location=(x, y + offset - 0.2, height * 0.58 + 1.5),
                                                 rotation=(1.5708, 0.0, 0.0))
                canvas = named(f'Ship {index} | furled sail', sail)
                canvas.scale = (beam * 1.6, height * 0.2, 1.0)

    # --- City skyline on the far shore -----------------------------------------------
    blocks = [
        (-26, 2.5, 3.5), (-21, 3.0, 4.5), (-16, 2.5, 3.0), (-12, 3.5, 6.0), (-8, 2.5, 4.0),
        (-4, 3.0, 5.0), (0, 2.5, 3.5), (4, 3.5, 7.0), (8, 2.5, 4.5), (12, 3.0, 5.5),
        (16, 2.5, 3.5), (20, 3.5, 6.5), (24, 2.5, 4.0), (28, 3.0, 3.0),
    ]
    for index, (x, width, height) in enumerate(blocks):
        box(f'City | block {index}', (width, 4.0, height), (x, 70.0, height / 2.0 - 0.3), city)
        box(f'City | block {index} back', (width * 1.3, 6.0, height * 0.7), (x + 1.5, 78.0, height * 0.35), city)
    cylinder('City | clock tower', 1.2, 14.0, (6.0, 72.0, 6.7), city, vertices=10)
    cone('City | tower spire', 1.4, 0.0, 3.0, (6.0, 72.0, 15.2), city, vertices=10)
    for index, (x, height) in enumerate(((-3.0, 9.0), (14.0, 8.0), (22.0, 10.0))):
        cylinder(f'City | smokestack {index}', 0.5, height, (x, 74.0, height / 2.0 - 0.3), city, vertices=8)
    box('City | hill', (90.0, 30.0, 4.0), (0.0, 95.0, 1.0), city)
    # The bay is ringed by the town: a second, lower skyline on the southern shore behind Martin's back.
    for index, (x, width, height) in enumerate(blocks):
        box(f'City south | block {index}', (width, 4.0, height * 0.7), (x * 1.2, -75.0, height * 0.35 - 0.3), city)
    box('City south | hill', (90.0, 30.0, 3.0), (0.0, -95.0, 0.5), city)

    # --- Dock workers in the background on the right (slow, small movement) ------------
    workers = [((3.2, 5.0, 0.0), 0.0), ((2.8, 9.2, 0.0), 0.6), ((3.9, 12.5, 0.0), -0.4), ((2.4, 16.0, 0.0), 0.0)]
    for index, (location, facing) in enumerate(workers):
        parts = figure(f'Worker {index}', location, grey, dark, scale=0.9, facing=facing)
        if index in (1, 3):
            for part in parts:
                start = part.location.copy()
                key_location(part, F_WIDE, start)
                key_location(part, F_END, start + Vector((0.0, -0.9 if index == 1 else 1.2, 0.0)))
                for curve in part.animation_data.action.fcurves:
                    for point in curve.keyframe_points:
                        point.interpolation = 'LINEAR'

    # --- Martin: still, at the pier edge, facing the bay and the city ------------------
    figure('Martin', (0.0, 0.0, 0.0), grey, dark)

    # --- Lighting: low dawn sun behind the city, cool soft fill, dark blue world --------
    # The only sampled light in the scene: a low, warm dawn sun behind the city, slightly to the right.
    bpy.ops.object.light_add(type='SUN', location=(18, 40, 6))
    sun = bpy.context.object
    sun.name = 'Dawn sun'
    sun.data.energy = 3.0
    sun.data.color = (1.0, 0.72, 0.5)
    sun.data.angle = 0.0
    aim(sun, (0, 0, 1))
    sphere('Sun disc on the horizon', 3.2, (8.0, 120.0, 13.0), sun_disc)

    world = bpy.data.worlds.new('Dawn sky')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.07, 0.11, 0.21, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.0
    world.cycles.sampling_method = 'NONE'  # sky is seen by the camera but never sampled as a light
    bpy.context.scene.world = world

    # --- Camera: tracks a target empty, so the orbit around the shoulder never twists ---
    bpy.ops.object.empty_add(type='PLAIN_AXES', location=(0, 0, 1.3))
    target = bpy.context.object
    target.name = 'Camera target'
    key_location(target, F_WIDE, (0.0, 0.0, 1.5))
    key_location(target, F_PUSHED, (0.0, 0.0, 1.7))
    key_location(target, F_SHOULDER, (1.25, 2.9, 2.3))
    key_location(target, F_SHOULDER + 24, (0.3, 0.9, 2.4))
    key_location(target, F_FACE, (0.0, 0.05, 2.42))
    key_location(target, F_CLOSE, HEAD)
    key_location(target, F_END, HEAD)

    bpy.ops.object.camera_add(location=(0.4, -11.0, 2.9))
    camera = bpy.context.object
    camera.name = 'Camera | push-in, orbit left shoulder, close-up'
    camera.data.lens = 35
    camera.data.clip_end = 400
    track = camera.constraints.new('TRACK_TO')
    track.target = target
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'
    key_location(camera, F_WIDE, (0.4, -11.0, 2.9))
    key_location(camera, F_PUSHED, (0.3, -6.5, 2.3))
    key_location(camera, F_PUSHED + 24, (-0.8, -3.2, 2.45))
    key_location(camera, F_SHOULDER, (-1.1, -1.5, 2.65))
    key_location(camera, F_SHOULDER + 24, (-1.9, 0.6, 2.55))
    key_location(camera, F_FACE, (-1.5, 1.2, 2.5))
    key_location(camera, F_CLOSE, (-0.86, 0.86, 2.47))
    key_location(camera, F_END, (-0.84, 0.84, 2.47))
    for curve in camera.animation_data.action.fcurves:
        for point in curve.keyframe_points:
            point.interpolation = 'BEZIER'
            point.easing = 'AUTO'
    bpy.context.scene.camera = camera


def configure(scene, output):
    scene.render.engine = EXPECTED['engine']
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.max_bounces = 0  # direct light only: one sun, no grain, fast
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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', required=True)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    request = json.loads(Path(args.request).read_text())
    if set(request) != {*EXPECTED, 'output'}:
        raise RuntimeError('invalid_render_request')
    if any(request[key] != value for key, value in EXPECTED.items()):
        raise RuntimeError('scene01_render_request_required')
    if bpy.app.version[:3] != (4, 4, 3):
        raise RuntimeError('Blender 4.4.3 required')
    output = Path(request['output'])
    if output.name != 'result.mp4' or output.suffix != '.mp4':
        raise RuntimeError('invalid_render_output')

    bpy.ops.wm.read_factory_settings(use_empty=True)
    build_scene()
    configure(bpy.context.scene, output)
    bpy.ops.render.render(animation=True)
    if not output.is_file() or output.stat().st_size == 0:
        raise RuntimeError('render_output_missing')


if __name__ == '__main__':
    main()
