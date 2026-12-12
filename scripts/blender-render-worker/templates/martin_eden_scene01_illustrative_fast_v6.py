import argparse
import json
import math
from pathlib import Path
import sys

import bpy
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

# Martin Eden — scene 1, detailed illustrated dawn port and continuous head-tracked camera.
EXPECTED = {
    'width': 720,
    'height': 1280,
    'fps': 24,
    'frames': 216,
    'engine': 'CYCLES',
}

FPS = 24
F_WIDE = 1
F_CLOSE = 8 * FPS + 1
F_END = 9 * FPS
HEAD = (0.0, 0.0, 2.45)
AMBIENT = (0.34, 0.4, 0.56)


def material(name, color, roughness=0.8, metallic=0.0, emission=None, paper=True):
    value = bpy.data.materials.new(name)
    value.use_nodes = True
    value.cycles.emission_sampling = 'NONE'
    nodes = value.node_tree.nodes
    links = value.node_tree.links
    shader = nodes.get('Principled BSDF')
    shader.inputs['Base Color'].default_value = (*color, 1.0)
    shader.inputs['Roughness'].default_value = roughness
    shader.inputs['Metallic'].default_value = metallic
    if emission is None:
        emission = (tuple(c * a for c, a in zip(color, AMBIENT)), 1.0)
    shader.inputs['Emission Color'].default_value = (*emission[0], 1.0)
    shader.inputs['Emission Strength'].default_value = emission[1]
    if paper:
        noise = nodes.new('ShaderNodeTexNoise')
        noise.name = 'Fine crumpled-paper grain'
        noise.inputs['Scale'].default_value = 170.0
        noise.inputs['Detail'].default_value = 2.0
        bump = nodes.new('ShaderNodeBump')
        bump.inputs['Strength'].default_value = 0.11
        bump.inputs['Distance'].default_value = 0.012
        links.new(noise.outputs['Fac'], bump.inputs['Height'])
        links.new(bump.outputs['Normal'], shader.inputs['Normal'])
    return value


def emissive(name, color):
    value = bpy.data.materials.new(name)
    value.use_nodes = True
    value.cycles.emission_sampling = 'NONE'
    nodes = value.node_tree.nodes
    nodes.clear()
    output = nodes.new('ShaderNodeOutputMaterial')
    shader = nodes.new('ShaderNodeEmission')
    shader.inputs['Color'].default_value = (*color, 1.0)
    shader.inputs['Strength'].default_value = 1.0
    value.node_tree.links.new(shader.outputs[0], output.inputs['Surface'])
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


def strut(name, start, end, radius, value, vertices=8):
    start = Vector(start)
    end = Vector(end)
    direction = end - start
    obj = cylinder(name, radius, direction.length, (start + end) / 2.0, value, vertices=vertices)
    obj.rotation_euler = direction.to_track_quat('Z', 'Y').to_euler()
    return obj


def cylinder(name, radius, depth, location, value, vertices=12, rotation=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cylinder_add(vertices=vertices, radius=radius, depth=depth, location=location, rotation=rotation)
    return named(name, value)


def cone(name, radius1, radius2, depth, location, value, vertices=12, rotation=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cone_add(vertices=vertices, radius1=radius1, radius2=radius2, depth=depth, location=location, rotation=rotation)
    return named(name, value)


def sphere(name, radius, location, value, smooth=True, segments=24, rings=12):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=segments, ring_count=rings, radius=radius, location=location)
    obj = named(name, value)
    for polygon in obj.data.polygons:
        polygon.use_smooth = smooth
    return obj


def triangle(name, vertices, value):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], [(0, 1, 2)])
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return assign(obj, value)


def aim(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat('-Z', 'Y').to_euler()


def key_location(obj, frame, location):
    obj.location = location
    obj.keyframe_insert(data_path='location', frame=frame)


def smootherstep(value):
    value = min(1.0, max(0.0, value))
    return value * value * value * (value * (value * 6.0 - 15.0) + 10.0)


def camera_position(frame):
    progress = (frame - F_WIDE) / (F_CLOSE - F_WIDE)
    eased = smootherstep(progress)
    angle = -2.3 * eased
    radius = 10.8 + (3.2 - 10.8) * eased
    height = 3.0 + (2.47 - 3.0) * eased
    return (
        HEAD[0] + radius * math.sin(angle),
        HEAD[1] - radius * math.cos(angle),
        height,
    )


def figure(prefix, location, skin, coat, trousers, hair, shirt=None, coat_edge=None, scale=1.0, facing=0.0):
    x, y, z = location
    s = scale
    parts = []
    parts.append(cylinder(f'{prefix} | left leg', 0.12 * s, 0.9 * s, (x - 0.17 * s, y, z + 0.45 * s), trousers))
    parts.append(cylinder(f'{prefix} | right leg', 0.12 * s, 0.9 * s, (x + 0.17 * s, y, z + 0.45 * s), trousers))
    parts.append(box(f'{prefix} | left shoe', (0.25 * s, 0.42 * s, 0.16 * s), (x - 0.17 * s, y + 0.08 * s, z + 0.08 * s), hair))
    parts.append(box(f'{prefix} | right shoe', (0.25 * s, 0.42 * s, 0.16 * s), (x + 0.17 * s, y + 0.08 * s, z + 0.08 * s), hair))
    parts.append(cone(f'{prefix} | coat', 0.46 * s, 0.3 * s, 1.3 * s, (x, y, z + 1.5 * s), coat))
    parts.append(cylinder(f'{prefix} | left arm', 0.11 * s, 0.95 * s, (x - 0.4 * s, y, z + 1.52 * s), coat))
    parts.append(cylinder(f'{prefix} | right arm', 0.11 * s, 0.95 * s, (x + 0.4 * s, y, z + 1.52 * s), coat))
    parts.append(sphere(f'{prefix} | left hand', 0.115 * s, (x - 0.4 * s, y, z + 1.02 * s), skin, smooth=False))
    parts.append(sphere(f'{prefix} | right hand', 0.115 * s, (x + 0.4 * s, y, z + 1.02 * s), skin, smooth=False))
    parts.append(cylinder(f'{prefix} | neck', 0.11 * s, 0.25 * s, (x, y, z + 2.16 * s), skin, vertices=24))
    parts.append(sphere(f'{prefix} | head', 0.25 * s, (x, y, z + 2.45 * s), skin,
                        smooth=True, segments=48, rings=24))
    parts.append(cone(f'{prefix} | nose', 0.047 * s, 0.0, 0.13 * s, (x, y + 0.26 * s, z + 2.42 * s), skin,
                      vertices=12, rotation=(-1.5708, 0.0, 0.0)))
    parts.append(cone(f'{prefix} | hair cap', 0.27 * s, 0.14 * s, 0.22 * s, (x, y - 0.02 * s, z + 2.61 * s), hair, vertices=24))

    if prefix == 'Martin':
        eye_white = material('Martin | muted eye ivory', (0.48, 0.48, 0.42), 0.65)
        eye_dark = material('Martin | grey eyes and brows', (0.035, 0.045, 0.05), 0.85)
        mouth = material('Martin | closed lips', (0.24, 0.095, 0.055), 0.9)
        parts.append(triangle('Martin | open shirt front', [
            (x - 0.17 * s, y + 0.34 * s, z + 2.1 * s),
            (x + 0.17 * s, y + 0.34 * s, z + 2.1 * s),
            (x, y + 0.43 * s, z + 1.45 * s),
        ], shirt))
        parts.append(triangle('Martin | left coat lapel', [
            (x - 0.28 * s, y + 0.3 * s, z + 2.15 * s),
            (x - 0.03 * s, y + 0.44 * s, z + 1.65 * s),
            (x - 0.2 * s, y + 0.39 * s, z + 1.85 * s),
        ], coat_edge))
        parts.append(triangle('Martin | right coat lapel', [
            (x + 0.28 * s, y + 0.3 * s, z + 2.15 * s),
            (x + 0.03 * s, y + 0.44 * s, z + 1.65 * s),
            (x + 0.2 * s, y + 0.39 * s, z + 1.85 * s),
        ], coat_edge))
        parts.append(triangle('Martin | back coat facet', [
            (x - 0.28 * s, y - 0.28 * s, z + 2.08 * s),
            (x + 0.03 * s, y - 0.42 * s, z + 1.15 * s),
            (x - 0.36 * s, y - 0.34 * s, z + 1.35 * s),
        ], coat_edge))
        skin_shadow = material('Martin | angular facial planes', (0.4, 0.18, 0.085), 0.9)
        stitch = material('Martin | raised seams and worn edges', (0.11, 0.14, 0.17), 0.96)
        parts.append(triangle('Martin | left shirt collar', [
            (x - 0.15 * s, y + 0.31 * s, z + 2.17 * s),
            (x - 0.02 * s, y + 0.36 * s, z + 2.02 * s),
            (x - 0.18 * s, y + 0.38 * s, z + 2.02 * s),
        ], shirt))
        parts.append(triangle('Martin | right shirt collar', [
            (x + 0.15 * s, y + 0.31 * s, z + 2.17 * s),
            (x + 0.02 * s, y + 0.36 * s, z + 2.02 * s),
            (x + 0.18 * s, y + 0.38 * s, z + 2.02 * s),
        ], shirt))
        for side in (-1, 1):
            ear = sphere(f'Martin | ear {side}', 0.065 * s, (x + side * 0.235 * s, y, z + 2.43 * s), skin)
            ear.scale = (0.55, 0.75, 1.0)
            parts.append(ear)
            inner_ear = sphere(f'Martin | inner ear {side}', 0.032 * s,
                               (x + side * 0.254 * s, y + 0.026 * s, z + 2.43 * s), skin_shadow)
            inner_ear.scale = (0.45, 0.35, 1.0)
            parts.append(inner_ear)
            eye = sphere(f'Martin | eye {side}', 0.047 * s, (x + side * 0.085 * s, y + 0.232 * s, z + 2.49 * s), eye_white)
            eye.scale = (1.0, 0.2, 0.55)
            parts.append(eye)
            iris = sphere(f'Martin | iris {side}', 0.016 * s, (x + side * 0.082 * s, y + 0.243 * s, z + 2.49 * s), eye_dark)
            iris.scale = (0.8, 0.2, 1.0)
            parts.append(iris)
            parts.append(box(f'Martin | brow {side}', (0.1 * s, 0.02 * s, 0.016 * s),
                             (x + side * 0.09 * s, y + 0.218 * s, z + 2.55 * s), eye_dark,
                             rotation=(0.0, side * 0.12, 0.0)))
            parts.append(box(f'Martin | lower eyelid {side}', (0.075 * s, 0.012 * s, 0.008 * s),
                             (x + side * 0.085 * s, y + 0.241 * s, z + 2.468 * s), skin_shadow))
            parts.append(triangle(f'Martin | cheek plane {side}', [
                (x + side * 0.06 * s, y + 0.246 * s, z + 2.4 * s),
                (x + side * 0.19 * s, y + 0.17 * s, z + 2.43 * s),
                (x + side * 0.12 * s, y + 0.215 * s, z + 2.32 * s),
            ], skin_shadow))
            parts.append(cylinder(f'Martin | coat cuff {side}', 0.118 * s, 0.1 * s,
                                  (x + side * 0.4 * s, y, z + 1.1 * s), stitch, vertices=16))
            parts.append(box(f'Martin | pocket flap {side}', (0.2 * s, 0.02 * s, 0.045 * s),
                             (x + side * 0.23 * s, y + 0.405 * s, z + 1.34 * s), stitch,
                             rotation=(0.0, side * 0.12, 0.0)))
            parts.append(box(f'Martin | trouser crease {side}', (0.018 * s, 0.018 * s, 0.65 * s),
                             (x + side * 0.17 * s, y + 0.12 * s, z + 0.48 * s), coat_edge))
            parts.append(box(f'Martin | shoe sole {side}', (0.27 * s, 0.44 * s, 0.035 * s),
                             (x + side * 0.17 * s, y + 0.08 * s, z + 0.025 * s), eye_dark))
            for lace in range(3):
                parts.append(box(f'Martin | shoe lace {side}-{lace}', (0.17 * s, 0.018 * s, 0.012 * s),
                                 (x + side * 0.17 * s, y + (0.02 + lace * 0.055) * s, z + 0.166 * s), stitch))
            for finger in range(3):
                parts.append(cylinder(f'Martin | finger {side}-{finger}', 0.018 * s, 0.12 * s,
                                      (x + (side * 0.4 + (finger - 1) * 0.035) * s,
                                       y + 0.055 * s, z + 0.97 * s), skin, vertices=8))
        parts.append(box('Martin | nose bridge', (0.025 * s, 0.018 * s, 0.1 * s),
                         (x, y + 0.241 * s, z + 2.465 * s), skin_shadow))
        chin = sphere('Martin | angular chin', 0.09 * s, (x, y + 0.18 * s, z + 2.275 * s), skin, smooth=False)
        chin.scale = (1.1, 0.55, 0.5)
        parts.append(chin)
        parts.append(box('Martin | closed mouth', (0.11 * s, 0.014 * s, 0.012 * s),
                         (x, y + 0.243 * s, z + 2.335 * s), mouth))
        parts.append(box('Martin | back center seam', (0.018 * s, 0.018 * s, 0.88 * s),
                         (x, y - 0.405 * s, z + 1.47 * s), stitch))
        parts.append(box('Martin | back shoulder yoke', (0.5 * s, 0.022 * s, 0.055 * s),
                         (x, y - 0.31 * s, z + 1.98 * s), stitch))
        for index in range(4):
            button_z = 1.18 + index * 0.24
            button_y = 0.46 - 0.16 * ((button_z - 0.85) / 1.3) + 0.012
            button = sphere(f'Martin | coat button {index}', 0.025 * s,
                            (x, y + button_y * s, z + button_z * s), eye_dark)
            button.scale = (1.0, 0.35, 1.0)
            parts.append(button)
        for index, (dx, dy, dz, sx, sy, sz) in enumerate((
            (-0.16, 0.02, 2.64, 1.0, 0.8, 0.55), (0.0, 0.08, 2.69, 1.1, 0.85, 0.55),
            (0.16, 0.02, 2.64, 1.0, 0.8, 0.55), (-0.2, -0.08, 2.53, 0.55, 0.8, 1.0),
            (0.2, -0.08, 2.53, 0.55, 0.8, 1.0), (0.07, 0.19, 2.61, 0.85, 0.65, 0.45),
            (-0.09, 0.19, 2.63, 0.55, 0.55, 0.7), (0.19, 0.12, 2.6, 0.5, 0.65, 0.75),
        )):
            lock = sphere(f'Martin | hair lock {index}', 0.16 * s,
                          (x + dx * s, y + dy * s, z + dz * s), hair, smooth=False)
            lock.scale = (sx, sy, sz)
            parts.append(lock)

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


def sky_material():
    value = bpy.data.materials.new('Sky | blue paper and narrow dawn band')
    value.use_nodes = True
    value.cycles.emission_sampling = 'NONE'
    nodes = value.node_tree.nodes
    nodes.clear()
    links = value.node_tree.links
    output = nodes.new('ShaderNodeOutputMaterial')
    emission = nodes.new('ShaderNodeEmission')
    coords = nodes.new('ShaderNodeTexCoord')
    separate = nodes.new('ShaderNodeSeparateXYZ')
    ramp = nodes.new('ShaderNodeValToRGB')
    colors = [
        (0.0, (0.95, 0.31, 0.075, 1.0)),
        (0.18, (0.78, 0.22, 0.07, 1.0)),
        (0.31, (0.25, 0.18, 0.25, 1.0)),
        (0.5, (0.055, 0.12, 0.25, 1.0)),
        (1.0, (0.012, 0.035, 0.09, 1.0)),
    ]
    ramp.color_ramp.elements.remove(ramp.color_ramp.elements[1])
    ramp.color_ramp.elements[0].position = colors[0][0]
    ramp.color_ramp.elements[0].color = colors[0][1]
    for position, color in colors[1:]:
        ramp.color_ramp.elements.new(position).color = color
    links.new(coords.outputs['Generated'], separate.inputs[0])
    links.new(separate.outputs['Y'], ramp.inputs[0])
    links.new(ramp.outputs['Color'], emission.inputs['Color'])
    links.new(emission.outputs[0], output.inputs['Surface'])
    return value


def build_scene():
    skin = material('Martin | warm ochre skin', (0.58, 0.29, 0.13), 0.86)
    coat = material('Martin | worn midnight-blue wool', (0.025, 0.052, 0.095), 0.94)
    coat_edge = material('Martin | broad coat facets', (0.065, 0.09, 0.13), 0.9)
    shirt = material('Martin | ivory shirt', (0.7, 0.65, 0.52), 0.95)
    trousers = material('Martin | brown canvas trousers', (0.18, 0.105, 0.06), 0.94)
    hair = material('Martin | dark umber hair and shoes', (0.025, 0.014, 0.009), 0.9)
    worker_skin = material('Workers | muted skin', (0.32, 0.25, 0.18), 0.95)
    worker_coat = material('Workers | slate coats', (0.09, 0.13, 0.18), 0.95)
    deck = material('Pier | wet dark timber', (0.14, 0.075, 0.038), 0.3, 0.18)
    deck_line = material('Pier | plank seams', (0.035, 0.025, 0.022), 0.7)
    brick = material('Warehouse | burnt umber brick', (0.24, 0.085, 0.045), 0.9)
    roof = material('Warehouse | blue-black roof', (0.055, 0.07, 0.09), 0.82)
    hull = material('Ships | charcoal-blue hull and rigging', (0.025, 0.045, 0.07), 0.7)
    sail = material('Ships | parchment canvas', (0.48, 0.43, 0.32), 0.96)
    city = material('City | cold indigo silhouette', (0.075, 0.13, 0.22), 0.95)
    city_back = material('City | distant blue paper layer', (0.12, 0.2, 0.32), 0.95)
    water = material('Bay | deep blue water', (0.025, 0.09, 0.16), 0.2, 0.42, paper=False)
    rope = material('Pier | hemp rope', (0.3, 0.22, 0.12), 0.98)
    sun_disc = emissive('Dawn | orange sun', (1.0, 0.36, 0.07))
    cloud_dark = emissive('Sky | indigo cloud shapes', (0.025, 0.065, 0.15))
    cloud_edge = emissive('Sky | muted copper cloud edges', (0.32, 0.16, 0.13))

    bpy.ops.mesh.primitive_plane_add(size=2.0, location=(0, 130, 45), rotation=(1.5708, 0, 0))
    sky = bpy.context.object
    sky.name = 'Sky | vertical illustrated gradient'
    sky.scale = (100, 60, 1)
    assign(sky, sky_material())
    for index, (location, scale, value) in enumerate((
        ((-32, 112, 48), (22, 1.2, 3.5), cloud_dark),
        ((25, 114, 56), (28, 1.2, 4.0), cloud_dark),
        ((-8, 111, 28), (18, 1.0, 1.4), cloud_edge),
        ((35, 112, 34), (16, 1.0, 1.2), cloud_edge),
    )):
        cloud = sphere(f'Sky | broad cloud {index}', 1.0, location, value)
        cloud.scale = scale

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

    glass = material('Warehouse and ships | dusty blue glass', (0.12, 0.22, 0.28), 0.24, 0.25, paper=False)
    window_glow = emissive('City | sparse dawn windows', (0.34, 0.25, 0.13))
    water_glint = material('Bay | angular copper reflections', (0.2, 0.24, 0.25), 0.24, 0.3, paper=False)
    for index in range(28):
        x = -3.8 - (index % 7) * 2.4
        y = -13.0 + (index // 7) * 12.0 + math.sin(index * 2.1) * 2.0
        width = 0.7 + (index % 3) * 0.35
        triangle(f'Bay | faceted reflection {index}', [
            (x, y, -0.16), (x + width, y + 0.08, -0.16), (x + width * 0.25, y + 0.18, -0.16),
        ], water_glint)

    box('Pier | deck', (7.0, 34.0, 0.4), (1.0, 5.0, -0.2), deck)
    box('Pier | edge beam', (0.3, 34.0, 0.25), (-2.4, 5.0, 0.12), deck)
    for index in range(31):
        y = -11.5 + index * 1.1
        box(f'Pier | plank seam {index}', (6.8, 0.025, 0.018), (1.0, y, 0.012), deck_line)
        if index % 2 == 0:
            for side, x in enumerate((-1.85, 3.85)):
                cylinder(f'Pier | nail {index}-{side}', 0.025, 0.018, (x, y + 0.18, 0.025), hull, vertices=6)
    for index in range(7):
        box(f'Pier | long timber grain {index}', (0.018, 33.4, 0.012),
            (-1.75 + index * 0.9, 5.0, 0.02), deck_line)
    bollard_rows = (-4.0, 0.0, 4.0, 8.0, 12.0, 16.0)
    for index, y in enumerate(bollard_rows):
        cylinder(f'Pier | bollard {index}', 0.22, 0.6, (-2.1, y, 0.3), hull, vertices=10)
        cylinder(f'Pier | bollard cap {index}', 0.28, 0.08, (-2.1, y, 0.62), hull, vertices=10)
        cylinder(f'Pier | pile {index}', 0.3, 2.5, (-2.6, y + 2.0, -1.2), deck, vertices=10)
        if index:
            previous = bollard_rows[index - 1]
            middle = (previous + y) / 2.0
            strut(f'Pier | sagging rope {index}-a', (-2.1, previous, 0.57), (-2.1, middle, 0.42), 0.025, rope)
            strut(f'Pier | sagging rope {index}-b', (-2.1, middle, 0.42), (-2.1, y, 0.57), 0.025, rope)
    for index in range(3):
        bpy.ops.mesh.primitive_torus_add(major_segments=20, minor_segments=6, location=(-1.25, -4.1, 0.06 + index * 0.055),
                                        major_radius=0.48 - index * 0.07, minor_radius=0.035)
        named(f'Pier | coiled rope {index}', rope)
    strut('Pier | loose rope end', (-0.95, -4.0, 0.08), (-0.5, -3.3, 0.04), 0.03, rope)

    crates = [
        ((1.2, 1.2, 1.1), (3.2, 3.5, 0.55)), ((1.0, 1.0, 1.0), (3.9, 2.4, 0.5)),
        ((1.4, 1.4, 1.2), (3.3, 7.5, 0.6)), ((1.0, 1.0, 0.9), (3.3, 7.5, 1.65)),
        ((1.1, 1.1, 1.0), (2.6, 11.0, 0.5)), ((1.3, 1.3, 1.1), (3.8, 14.5, 0.55)),
        ((0.9, 0.9, 0.9), (-1.6, -5.5, 0.45)),
    ]
    for index, (size, location) in enumerate(crates):
        box(f'Cargo | crate {index}', size, location, deck)
        box(f'Cargo | crate band {index}', (size[0] + 0.02, 0.09, size[2] + 0.02), location, rope)
        for side in (-1, 1):
            box(f'Cargo | crate upright {index}-{side}', (0.08, size[1] + 0.025, size[2] + 0.025),
                (location[0] + side * size[0] * 0.32, location[1], location[2]), rope)
        brace_length = math.hypot(size[0], size[2])
        for side in (-1, 1):
            box(f'Cargo | diagonal brace {index}-{side}', (0.075, 0.055, brace_length),
                (location[0], location[1] - size[1] / 2.0 - 0.035, location[2]), rope,
                rotation=(0.0, side * math.atan2(size[0], size[2]), 0.0))
            for vertical in (-1, 1):
                cylinder(f'Cargo | nail {index}-{side}-{vertical}', 0.022, 0.02,
                         (location[0] + side * size[0] * 0.34,
                          location[1] - size[1] / 2.0 - 0.07,
                          location[2] + vertical * size[2] * 0.34), hull, vertices=6,
                         rotation=(1.5708, 0.0, 0.0))
        box(f'Cargo | blank shipping tag {index}', (size[0] * 0.25, 0.018, size[2] * 0.18),
            (location[0] + size[0] * 0.18, location[1] - size[1] / 2.0 - 0.075, location[2]), sail)
    for index, (x, y) in enumerate(((4.0, 5.2), (4.2, 9.8), (3.0, -3.0))):
        cylinder(f'Cargo | barrel {index}', 0.42, 0.9, (x, y, 0.45), hull, vertices=24)
        cylinder(f'Cargo | barrel lid {index}', 0.4, 0.035, (x, y, 0.91), deck, vertices=24)
        cylinder(f'Cargo | barrel bung {index}', 0.055, 0.025, (x + 0.12, y, 0.94), rope, vertices=8)
        for band_index, z in enumerate((0.18, 0.72)):
            cylinder(f'Cargo | barrel hoop {index}-{band_index}', 0.435, 0.055, (x, y, z), rope, vertices=24)
    cylinder('Crane | post', 0.18, 5.5, (6.0, 9.0, 2.75), hull, vertices=10)
    cylinder('Crane | boom', 0.12, 5.0, (3.8, 9.0, 5.2), hull, vertices=10, rotation=(0.0, 1.5708, 0.0))
    cylinder('Crane | cable', 0.03, 2.4, (1.6, 9.0, 3.9), hull, vertices=6)
    cone('Crane | hook', 0.12, 0.02, 0.4, (1.6, 9.0, 2.5), hull, vertices=8)
    strut('Crane | diagonal brace', (6.0, 9.0, 3.8), (3.0, 9.0, 5.2), 0.07, hull)
    strut('Crane | upper tension cable', (6.0, 9.0, 5.45), (1.4, 9.0, 5.2), 0.025, rope, vertices=6)
    cylinder('Crane | winch drum', 0.32, 0.55, (5.8, 8.7, 1.0), roof, vertices=16, rotation=(1.5708, 0.0, 0.0))

    sheds = [
        ((7.0, 9.0, 6.0), (13.0, -22.0, 3.0)), ((7.0, 11.0, 6.0), (20.0, 9.0, 3.0)),
        ((7.0, 10.0, 5.5), (20.0, 21.0, 2.75)), ((6.0, 9.0, 8.0), (27.0, 14.0, 4.0)),
    ]
    for index, (size, location) in enumerate(sheds):
        box(f'Warehouse {index}', size, location, brick)
        box(f'Warehouse {index} | roof', (size[0] + 0.8, size[1] + 0.8, 0.5),
            (location[0], location[1], size[2] + 0.25), roof)
        front_x = location[0] - size[0] / 2.0 - 0.025
        box(f'Warehouse {index} | sliding door', (0.05, 2.0, 2.9), (front_x, location[1], 1.45), roof)
        for side in (-1, 1):
            box(f'Warehouse {index} | door jamb {side}', (0.09, 0.12, 3.05),
                (front_x - 0.015, location[1] + side * 1.05, 1.52), rope)
            box(f'Warehouse {index} | window {side}', (0.055, 1.25, 1.0),
                (front_x - 0.01, location[1] + side * size[1] * 0.29, size[2] * 0.68), glass)
            box(f'Warehouse {index} | window mullion {side}', (0.075, 0.055, 1.05),
                (front_x - 0.025, location[1] + side * size[1] * 0.29, size[2] * 0.68), roof)
            box(f'Warehouse {index} | window crossbar {side}', (0.075, 1.3, 0.055),
                (front_x - 0.025, location[1] + side * size[1] * 0.29, size[2] * 0.68), roof)
        for band in range(1, int(size[2])):
            box(f'Warehouse {index} | brick course {band}', (0.04, size[1], 0.035),
                (front_x + 0.015, location[1], band), rope)
        for seam in range(5):
            box(f'Warehouse {index} | roof standing seam {seam}', (size[0] + 0.75, 0.045, 0.055),
                (location[0], location[1] - size[1] * 0.4 + seam * size[1] * 0.2, size[2] + 0.53), hull)
    for index, (x, y, height) in enumerate(((15.0, -22.0, 6.0), (22.0, 9.0, 6.0), (22.0, 21.0, 5.5))):
        cylinder(f'Warehouse {index} | chimney', 0.3, 3.0, (x, y + 3.0, height + 1.5), brick, vertices=10)
        cylinder(f'Warehouse {index} | chimney cap', 0.39, 0.16, (x, y + 3.0, height + 3.0), roof, vertices=10)

    ships = [((-9.0, 6.0), 14.0, 3.2), ((-13.0, 20.0), 11.0, 2.8), ((-7.5, 30.0), 9.0, 2.4), ((-10.0, -18.0), 12.0, 3.0)]
    for index, ((x, y), length, beam) in enumerate(ships):
        box(f'Ship {index} | hull', (beam, length, 2.4), (x, y, 0.6), hull)
        cone(f'Ship {index} | bow', beam / 2.0, 0.05, 3.5, (x, y + length / 2.0 + 1.7, 0.6), hull,
             vertices=8, rotation=(-1.5708, 0.0, 0.0))
        box(f'Ship {index} | cabin', (beam * 0.6, 3.0, 1.4), (x, y - length * 0.25, 2.5), roof)
        for side in (-1, 1):
            rail_x = x + side * beam * 0.47
            strut(f'Ship {index} | rail {side}', (rail_x, y - length * 0.43, 2.0),
                  (rail_x, y + length * 0.43, 2.0), 0.035, rope, vertices=6)
            for post in range(5):
                post_y = y - length * 0.4 + post * length * 0.2
                cylinder(f'Ship {index} | rail post {side}-{post}', 0.035, 0.65,
                         (rail_x, post_y, 1.7), hull, vertices=6)
            for port in range(3):
                cylinder(f'Ship {index} | porthole {side}-{port}', 0.18, 0.055,
                         (x + side * (beam / 2.0 + 0.02), y - length * 0.22 + port * length * 0.22, 0.85),
                         glass, vertices=12, rotation=(0.0, 1.5708, 0.0))
        for window in (-1, 0, 1):
            box(f'Ship {index} | cabin window {window}', (0.38, 0.045, 0.42),
                (x + window * 0.48, y - length * 0.25 - 1.52, 2.65), glass)
        for mast_index, offset in enumerate((-length * 0.25, length * 0.2)):
            height = 14.0 + 2.0 * mast_index
            cylinder(f'Ship {index} | mast {mast_index}', 0.14, height, (x, y + offset, height / 2.0 + 1.5), hull, vertices=8)
            strut(f'Ship {index} | forward stay {mast_index}', (x, y + offset, height + 1.35),
                  (x, y + length * 0.47, 1.9), 0.018, rope, vertices=6)
            strut(f'Ship {index} | aft stay {mast_index}', (x, y + offset, height + 1.35),
                  (x, y - length * 0.47, 1.9), 0.018, rope, vertices=6)
            for yard_index, z in enumerate((height * 0.45, height * 0.72, height * 0.92)):
                yard_length = beam * 2.2 - yard_index * 1.4
                cylinder(f'Ship {index} | yard {mast_index}-{yard_index}', 0.07, yard_length,
                         (x, y + offset, z + 1.5), hull, vertices=6, rotation=(0.0, 1.5708, 0.0))
                for side in (-1, 1):
                    strut(f'Ship {index} | yard lift {mast_index}-{yard_index}-{side}',
                          (x, y + offset, min(height + 1.3, z + 3.0)),
                          (x + side * yard_length * 0.48, y + offset, z + 1.5), 0.014, rope, vertices=6)
            if mast_index == 0:
                bpy.ops.mesh.primitive_plane_add(size=1.0, location=(x, y + offset - 0.2, height * 0.58 + 1.5),
                                                 rotation=(1.5708, 0.0, 0.0))
                canvas = named(f'Ship {index} | furled sail', sail)
                canvas.scale = (beam * 1.6, height * 0.2, 1.0)
                for tie in (-1, 0, 1):
                    box(f'Ship {index} | sail tie {tie}', (0.055, 0.055, height * 0.2),
                        (x + tie * beam * 0.55, y + offset - 0.24, height * 0.58 + 1.5), rope)

    blocks = [
        (-26, 2.5, 3.5), (-21, 3.0, 4.5), (-16, 2.5, 3.0), (-12, 3.5, 6.0), (-8, 2.5, 4.0),
        (-4, 3.0, 5.0), (0, 2.5, 3.5), (4, 3.5, 7.0), (8, 2.5, 4.5), (12, 3.0, 5.5),
        (16, 2.5, 3.5), (20, 3.5, 6.5), (24, 2.5, 4.0), (28, 3.0, 3.0),
    ]
    for index, (x, width, height) in enumerate(blocks):
        box(f'City | block {index}', (width, 4.0, height), (x, 70.0, height / 2.0 - 0.3), city)
        box(f'City | block {index} back', (width * 1.3, 6.0, height * 0.7), (x + 1.5, 82.0, height * 0.35), city_back)
        box(f'City | block {index} cornice', (width + 0.18, 4.15, 0.12), (x, 70.0, height - 0.25), roof)
        for floor in range(max(1, int(height / 1.8))):
            for side in (-1, 1):
                box(f'City | window {index}-{floor}-{side}', (0.32, 0.035, 0.48),
                    (x + side * width * 0.23, 67.98, 0.8 + floor * 1.55), window_glow)
    cylinder('City | clock tower', 1.2, 14.0, (6.0, 72.0, 6.7), city, vertices=10)
    cone('City | tower spire', 1.4, 0.0, 3.0, (6.0, 72.0, 15.2), city, vertices=10)
    cylinder('City | clock face', 0.65, 0.06, (6.0, 70.78, 10.8), sail, vertices=24, rotation=(1.5708, 0.0, 0.0))
    strut('City | clock hour hand', (6.0, 70.74, 10.8), (5.72, 70.74, 11.03), 0.025, hull, vertices=6)
    strut('City | clock minute hand', (6.0, 70.73, 10.8), (6.1, 70.73, 11.3), 0.018, hull, vertices=6)
    for index, (x, height) in enumerate(((-3.0, 9.0), (14.0, 8.0), (22.0, 10.0))):
        cylinder(f'City | smokestack {index}', 0.5, height, (x, 74.0, height / 2.0 - 0.3), city, vertices=8)
        cylinder(f'City | smokestack rim {index}', 0.62, 0.2, (x, 74.0, height - 0.25), roof, vertices=8)
    box('City | hill', (90.0, 30.0, 4.0), (0.0, 95.0, 1.0), city_back)
    for index, (x, width, height) in enumerate(blocks):
        box(f'City south | block {index}', (width, 4.0, height * 0.7), (x * 1.2, -75.0, height * 0.35 - 0.3), city)
    box('City south | hill', (90.0, 30.0, 3.0), (0.0, -95.0, 0.5), city_back)

    workers = [((3.2, 5.0, 0.0), 0.0), ((2.8, 9.2, 0.0), 0.6), ((3.9, 12.5, 0.0), -0.4), ((2.4, 16.0, 0.0), 0.0)]
    for index, (location, facing) in enumerate(workers):
        parts = figure(f'Worker {index}', location, worker_skin, worker_coat, trousers, hair, scale=0.9, facing=facing)
        if index in (1, 3):
            for part in parts:
                start = part.location.copy()
                key_location(part, F_WIDE, start)
                key_location(part, F_END, start + Vector((0.0, -0.9 if index == 1 else 1.2, 0.0)))
                for curve in part.animation_data.action.fcurves:
                    for point in curve.keyframe_points:
                        point.interpolation = 'LINEAR'

    martin = figure('Martin', (0.0, 0.0, 0.0), skin, coat, trousers, hair, shirt, coat_edge)
    for part in martin:
        if part.name == 'Martin | coat':
            for frame, amount in ((1, 1.0), (49, 1.006), (97, 1.0), (145, 1.006), (193, 1.0), (216, 1.0)):
                part.scale = (1.0, 1.0, amount)
                part.keyframe_insert(data_path='scale', frame=frame)

    bpy.ops.object.light_add(type='SUN', location=(18, 40, 6))
    sun = bpy.context.object
    sun.name = 'Dawn | low warm sun'
    sun.data.energy = 2.4
    sun.data.color = (1.0, 0.63, 0.36)
    sun.data.angle = 0.0
    aim(sun, (0, 0, 1))
    sphere('Dawn | sun disc on horizon', 5.0, (8.0, 120.0, 13.0), sun_disc)

    world = bpy.data.worlds.new('Dawn | cool ambient')
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.07, 0.11, 0.21, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 1.0
    world.cycles.sampling_method = 'NONE'
    bpy.context.scene.world = world

    bpy.ops.object.empty_add(type='PLAIN_AXES', location=HEAD)
    target = bpy.context.object
    target.name = 'Camera | tracked gaze target'

    bpy.ops.object.camera_add(location=(0.4, -11.0, 2.9))
    camera = bpy.context.object
    camera.name = 'Camera | push-in and left-shoulder orbit'
    camera.data.lens = 35
    camera.data.clip_end = 400
    track = camera.constraints.new('TRACK_TO')
    track.target = target
    track.track_axis = 'TRACK_NEGATIVE_Z'
    track.up_axis = 'UP_Y'
    for frame in range(F_WIDE, F_END + 1):
        key_location(camera, frame, camera_position(frame))
    for curve in camera.animation_data.action.fcurves:
        for point in curve.keyframe_points:
            point.interpolation = 'LINEAR'
    bpy.context.scene.camera = camera

    brief = bpy.data.texts.new('READ ME — Scene 01 brief')
    brief.write('Martin Eden — Scene 1 «Человек не на своём месте»\n'
                '216 frames, 24 fps, 720×1280, silent H.264.\n'
                'Detailed illustrated interpretation of CRM document 255661.\n'
                'Angular facial planes, hair locks, collars, cuffs, pockets, seams and shoe details.\n'
                'Port: timber grain, nails, ropes, cargo hardware, warehouse openings and roof seams.\n'
                'Ships: rails, portholes, cabin windows, standing rigging and sail ties.\n'
                'Camera: one smooth behind → left shoulder → face arc, then close-up hold.\n'
                'The tracked target stays on the head; all 216 frames pass a full-head framing guard.\n'
                'Cycles: 1 sample, no denoising, direct light only, two CPU threads.\n'
                'No audio, text overlays, logos or external assets.\n')


def configure(scene, output):
    scene.render.engine = EXPECTED['engine']
    scene.cycles.device = 'CPU'
    scene.cycles.samples = 1
    scene.cycles.use_denoising = False
    scene.cycles.use_adaptive_sampling = False
    scene.cycles.max_bounces = 0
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
    scene.frame_set(F_WIDE)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--request', required=True)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    request = json.loads(Path(args.request).read_text())
    if set(request) != {*EXPECTED, 'output'}:
        raise RuntimeError('invalid_render_request')
    if any(request[key] != value for key, value in EXPECTED.items()):
        raise RuntimeError('scene01_illustrative_render_request_required')
    if bpy.app.version[:3] != (4, 4, 3):
        raise RuntimeError('Blender 4.4.3 required')
    output = Path(request['output'])
    if output.name != 'result.mp4' or output.suffix != '.mp4':
        raise RuntimeError('invalid_render_output')
    preview = output.parent / 'preview.png'
    blend = output.parent / 'scene01.blend'

    bpy.ops.wm.read_factory_settings(use_empty=True)
    build_scene()
    scene = bpy.context.scene
    configure(scene, output)

    head_center = Vector(HEAD)
    head_bounds = [head_center + Vector((x, y, z))
                   for x in (-0.36, 0.36) for y in (-0.36, 0.36) for z in (-0.36, 0.36)]
    min_margin = 1.0
    min_margin_frame = 0
    for frame in range(scene.frame_start, scene.frame_end + 1):
        scene.frame_set(frame)
        for point in head_bounds:
            projected = world_to_camera_view(scene, scene.camera, point)
            margin = min(projected.x, 1.0 - projected.x, projected.y, 1.0 - projected.y)
            if margin < min_margin:
                min_margin = margin
                min_margin_frame = frame
            if projected.z <= 0 or margin < 0.08:
                raise RuntimeError(f'head_out_of_frame:{frame}:margin={margin:.4f}')
    print(f'HEAD_FRAMING_OK frames={scene.frame_end - scene.frame_start + 1} '
          f'min_margin={min_margin:.4f} frame={min_margin_frame}')

    scene.frame_set(F_CLOSE)
    scene.render.resolution_percentage = 60
    scene.cycles.samples = 1
    scene.render.image_settings.file_format = 'PNG'
    scene.render.filepath = str(preview)
    bpy.ops.render.render(write_still=True)
    if not preview.is_file() or preview.stat().st_size == 0:
        raise RuntimeError('preview_output_missing')

    configure(scene, output)
    scene.frame_set(F_CLOSE)
    scene.render.filepath = '//result.mp4'
    bpy.ops.wm.save_as_mainfile(filepath=str(blend), check_existing=False)
    if not blend.is_file() or blend.stat().st_size == 0:
        raise RuntimeError('blend_output_missing')

    scene.render.filepath = str(output)
    scene.frame_set(F_WIDE)
    bpy.ops.render.render(animation=True)
    if not output.is_file() or output.stat().st_size == 0:
        raise RuntimeError('render_output_missing')


if __name__ == '__main__':
    main()
