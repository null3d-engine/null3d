# Builds the old shade tree of the island showcase's square from Poly Haven's CC0 scan of an old
# coast tree. The scan's trunk and limbs keep their shape and their bark at a share of their
# triangles. Its crown holds millions of triangles, so the script pictures sprays of the scan's own
# leaves and twigs, and stands those pictures as cards where the scan's leaves grow.
#
#   blender --background --factory-startup \
#     --python tools/samples/blender/island-shade-tree.py -- <output folder> --raw <folder>
#
# `bun tools/samples/blender/island-shade-tree.ts <folder> --raw <folder>` runs it and optimizes the
# file. The raw folder holds the scan's 1K glTF files in a folder named by its Poly Haven id, and the
# 2K picture of the trunk's color beside their textures.
#
# It writes `shade-tree.glb` with three parts, `shade-tree-trunk`, `shade-tree-limbs` and
# `shade-tree-leaves`, with lower levels of each. The second texture coordinates hold the sway.

import math
import os
import sys
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Vector

# The shared module loads from beside this script, and leaves no bytecode cache in the repository.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import Builder, arguments, card, export, level_error, material, rounded, spread_edges  # noqa: E402

SCAN = 'island_tree_01'
SEED = 7411
# How much lighter an old olive's dry bark is than the scan's.
BARK_LIGHT = 2.1
# How much of the scan's own hue the bark keeps, and the warm gray, in linear light, that takes its place.
BARK_HUE = 0.12
BARK_GRAY = (1.05, 1.0, 0.86)
# The lightness of bark, in the scan's linear light, over which it nears the palest that wood may be.
BARK_PALE = (0.15, 0.2)
# The side of the scan's picture that the bark's measures in texels count on.
BARK_SIDE = 1024
# The lightness that the scan's smooth, pale soil takes at the trunk's foot, and the piece of clear
# bark, in texels from the lower left corner, whose grain it takes.
FOOT_LIGHT = 0.1
FOOT_GRAIN = ((640, 880), (640, 830))
# The steepest slope that a groove's side nears. A steeper one turns whole texels away from the sun
# on a trunk of this few triangles, and they show as black steps.
GROOVE = 0.7
# The triangles of the trunk and of the limbs at each level.
TRUNK = (15000, 4500, 900)
LIMBS = (12000, 5300)
# A card's side, in meters, and the side of the cells that spread the cards over the crown.
CARD = 0.72
CELL = 0.235
# Each level's share of the cards, and how much larger its cards grow to fill the crown.
CARDS = ((1.0, 1.0), (0.42, 1.45), (0.16, 2.3))
LEAF_ERRORS = (0.03, 0.09)
# The atlas's side, in texels. It holds four sprays.
ATLAS = 2048
# The largest side of each map that the eye reads less than the leaves' own shapes, in texels, by a
# part of the image's name: the sprays' normals, the twigs' maps and the trunk's roughness.
SIDES = {'leaves-normal': 1024, '_branches_nor': 512, '_branches_diff': 512, '_arm': 512,
         '_rough': 512}


def positions(mesh):
    co = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get('co', co)
    return co.reshape(-1, 3)


def slot_of(obj, ending):
    return next(k for k, m in enumerate(obj.data.materials) if m.name.split('.')[0].endswith(ending))


def faces_of(obj, slot, name, keep=None):
    """A copy that holds the faces of one material, less those that `keep` turns down by their middle."""
    copy = obj.copy()
    copy.data = obj.data.copy()
    copy.name = copy.data.name = name
    bpy.context.scene.collection.objects.link(copy)
    bm = bmesh.new()
    bm.from_mesh(copy.data)
    drop = [f for f in bm.faces if f.material_index != slot or (keep and not keep(f.calc_center_median()))]
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    for f in bm.faces:
        f.material_index = 0
    bm.to_mesh(copy.data)
    bm.free()
    mat = obj.data.materials[slot]
    copy.data.materials.clear()
    copy.data.materials.append(mat)
    return copy


def reduced(obj, triangles, name):
    copy = obj.copy()
    copy.data = obj.data.copy()
    copy.name = copy.data.name = name
    bpy.context.scene.collection.objects.link(copy)
    count = sum(len(p.vertices) - 2 for p in copy.data.polygons)
    mod = copy.modifiers.new('reduce', 'DECIMATE')
    mod.ratio = min(1.0, triangles / count)
    bpy.context.view_layer.objects.active = copy
    bpy.ops.object.modifier_apply(modifier=mod.name)
    return copy


def sway_of(p, top, reach):
    """How far a point bends in the wind, from 0 at the trunk's foot to 1 at the crown's rim, and its phase."""
    bend = 0.7 * max(0.0, p[2] / top - 0.3) + 0.35 * max(0.0, math.hypot(p[0], p[1]) / reach - 0.15)
    return min(1.0, bend), (math.atan2(p[1], p[0]) / math.tau * 3) % 1.0


def add_sway(obj, top, reach):
    mesh = obj.data
    layer = mesh.uv_layers.new(name='Sway')
    values = np.array([sway_of(p, top, reach) for p in positions(mesh)], np.float32)
    loops = np.empty(len(mesh.loops), np.int32)
    mesh.loops.foreach_get('vertex_index', loops)
    layer.data.foreach_set('uv', values[loops].ravel())
    mesh.uv_layers.active = mesh.uv_layers[0]
    # White, so the wood has the same vertex layout as the leaves.
    white = mesh.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    white.data.foreach_set('color', np.ones(len(mesh.vertices) * 4, np.float32))
    mesh.color_attributes.active_color = white


def picture_material(source, normals):
    """A material that shows the source's own color, or its facing as the camera sees it, unlit."""
    mat = bpy.data.materials.new('picture')
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    images = [n.image for n in source.node_tree.nodes if n.type == 'TEX_IMAGE' and n.image]
    color = next(i for i in images if 'diff' in i.name)
    out = nodes.new('ShaderNodeOutputMaterial')
    glow = nodes.new('ShaderNodeEmission')
    clear = nodes.new('ShaderNodeBsdfTransparent')
    mix = nodes.new('ShaderNodeMixShader')
    tex = nodes.new('ShaderNodeTexImage')
    tex.image = color
    bsdf = source.node_tree.nodes.get('Principled BSDF')
    cut = bsdf.inputs['Alpha'].is_linked or 'leaves' in source.name
    if cut:
        links.new(tex.outputs['Alpha'], mix.inputs[0])
    else:
        mix.inputs[0].default_value = 1.0
    if normals:
        geometry = nodes.new('ShaderNodeNewGeometry')
        turn = nodes.new('ShaderNodeVectorTransform')
        turn.vector_type = 'NORMAL'
        turn.convert_from, turn.convert_to = 'WORLD', 'CAMERA'
        scale = nodes.new('ShaderNodeVectorMath')
        scale.operation = 'MULTIPLY_ADD'
        # The camera looks down its own far axis, so a face turned to it points back along it.
        scale.inputs[1].default_value = (0.5, 0.5, -0.5)
        scale.inputs[2].default_value = (0.5, 0.5, 0.5)
        links.new(geometry.outputs['Normal'], turn.inputs[0])
        links.new(turn.outputs[0], scale.inputs[0])
        links.new(scale.outputs[0], glow.inputs['Color'])
    else:
        links.new(tex.outputs['Color'], glow.inputs['Color'])
    links.new(clear.outputs[0], mix.inputs[1])
    links.new(glow.outputs[0], mix.inputs[2])
    links.new(mix.outputs[0], out.inputs['Surface'])
    return mat


def sprays(tree, slots, centers, radius):
    """The atlas of four sprays, each the leaves and twigs near one center, seen from outside the crown."""
    scene = bpy.context.scene
    size = ATLAS // 2
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 24
    scene.cycles.use_denoising = False
    scene.cycles.transparent_max_bounces = 24
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.image_settings.color_depth = '8'
    lens = bpy.data.cameras.new('spray')
    lens.type = 'ORTHO'
    lens.ortho_scale = radius * 2.1
    eye = bpy.data.objects.new('spray', lens)
    scene.collection.objects.link(eye)
    scene.camera = eye
    for o in bpy.data.objects:
        o.hide_render = True
    atlases = {False: np.zeros((ATLAS, ATLAS, 4), np.float32), True: np.zeros((ATLAS, ATLAS, 4), np.float32)}
    heart = Vector((0, 0, 2.6))
    for k, center in enumerate(centers):
        middle = Vector(center)
        out = (middle - heart).normalized()
        near = [faces_of(tree, slot, f'spray-{k}-{n}', lambda c: (c - middle).length < radius)
                for n, slot in enumerate(slots)]
        eye.location = middle + out * 3
        eye.rotation_euler = out.to_track_quat('Z', 'Y').to_euler()
        for normals in (False, True):
            scene.view_settings.view_transform = 'Raw' if normals else 'Standard'
            for o, slot in zip(near, slots):
                o.hide_render = False
                o.data.materials[0] = picture_material(tree.data.materials[slot], normals)
            path = os.path.join(tempfile.gettempdir(), f'spray-{os.getpid()}.png')
            scene.render.filepath = path
            bpy.ops.render.render(write_still=True)
            shot = bpy.data.images.load(path, check_existing=False)
            shot.colorspace_settings.name = 'Non-Color'
            pixels = np.empty(size * size * 4, np.float32)
            shot.pixels.foreach_get(pixels)
            bpy.data.images.remove(shot)
            os.remove(path)
            x, y = (k % 2) * size, (k // 2) * size
            atlases[normals][y:y + size, x:x + size] = spread_edges(pixels.reshape(size, size, 4))
        for o in near:
            bpy.data.objects.remove(o)
    return atlases[False], atlases[True]


def olive(pixels):
    """The scan's yellow green turned toward the gray green of an olive's leaves, in linear light."""
    srgb = pixels[..., :3]
    linear = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)
    light = linear @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    toned = 0.3 * linear + 0.7 * light[..., None] * np.array([0.84, 1.04, 0.66], np.float32)
    out = pixels.copy()
    out[..., :3] = np.where(toned <= 0.0031308, toned * 12.92, 1.055 * np.maximum(toned, 1e-6) ** (1 / 2.4) - 0.055)
    return out


def blurred(values, reach):
    """The mean of the texels up to `reach` away along each axis, across the picture's borders."""
    for axis in (0, 1):
        around = [(0, 0)] * values.ndim
        around[axis] = (reach + 1, reach)
        sums = np.cumsum(np.pad(values, around, 'wrap'), axis, dtype=np.float64)
        count, wide = values.shape[axis], 2 * reach + 1
        ends, starts = np.take(sums, range(wide, count + wide), axis), np.take(sums, range(count), axis)
        values = ((ends - starts) / wide).astype(np.float32)
    return values


def ramp(low, high, values):
    t = np.clip((values - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def read_pixels(image):
    pixels = np.empty(image.size[0] * image.size[1] * 4, np.float32)
    image.pixels.foreach_get(pixels)
    return pixels.reshape(image.size[1], image.size[0], 4)


def barked(light):
    """Gives the pale, smooth soil at the scan's foot the tone and the grain of its bark."""
    scale = light.shape[0] // BARK_SIDE
    wide = blurred(light, 10 * scale)
    uneven = np.sqrt(np.maximum(blurred(light * light, 10 * scale) - wide * wide, 0)) / wide
    soil = blurred(ramp(0.13, 0.19, wide) * (1 - ramp(0.25, 0.45, uneven)), 6 * scale)
    grain = (light / wide)[tuple(slice(low * scale, high * scale) for low, high in FOOT_GRAIN)]
    # The piece repeats mirrored, so it has no seams.
    row = np.concatenate((grain, grain[:, ::-1]), 1)
    tile = np.concatenate((row, row[::-1]), 0)
    rows, columns = (np.arange(side) % tile.shape[k] for k, side in enumerate(light.shape))
    bark = np.minimum(wide, FOOT_LIGHT) * np.clip(tile[np.ix_(rows, columns)], 0.35, 1.9)
    return light * (1 - soil) + bark * soil


def weathered(image):
    """Turns the scan's dark, damp bark into the dry gray bark of an old olive, in linear light."""
    pixels = read_pixels(image)
    srgb = pixels[..., :3]
    linear = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)
    scanned = np.maximum(linear @ np.array([0.2126, 0.7152, 0.0722], np.float32), 1e-4)
    light = barked(scanned)
    knee, palest = BARK_PALE
    light = np.where(light > knee, knee + (palest - knee) * (1 - np.exp((knee - light) / (palest - knee))), light)
    hue = BARK_HUE * linear / scanned[..., None] + (1 - BARK_HUE) * np.array(BARK_GRAY, np.float32)
    dry = np.clip(light[..., None] * hue * BARK_LIGHT, 0, 1)
    pixels[..., :3] = np.where(dry <= 0.0031308, dry * 12.92, 1.055 * np.maximum(dry, 1e-6) ** (1 / 2.4) - 0.055)
    image.pixels.foreach_set(pixels.ravel())
    image.pack()


def worn(image):
    """Flattens the steepest sides of the bark's grooves in a normal map, and keeps the gentle relief."""
    pixels = read_pixels(image)
    normal = pixels[..., :3] * 2 - 1
    slope = normal[..., :2] / np.maximum(normal[..., 2:], 0.05)
    slope /= np.sqrt(1 + (slope * slope).sum(-1, keepdims=True) / GROOVE**2)
    up = 1 / np.sqrt(1 + (slope * slope).sum(-1, keepdims=True))
    pixels[..., :3] = np.concatenate((slope * up, up), -1) * 0.5 + 0.5
    image.pixels.foreach_set(pixels.ravel())
    image.pack()


def atlas_image(name, pixels, data):
    made = bpy.data.images.new(name, ATLAS, ATLAS, alpha=True)
    made.colorspace_settings.name = 'Non-Color' if data else 'sRGB'
    made.pixels.foreach_set(pixels.astype(np.float32).ravel())
    made.file_format = 'PNG'
    made.pack()
    return made


def crown(leaf_points, top, reach, rng):
    """The cards' places: one in each cell of the crown that holds leaves, with its share of them."""
    cells = np.floor(leaf_points / CELL).astype(np.int32)
    keys, index, counts = np.unique(cells, axis=0, return_inverse=True, return_counts=True)
    index = index.ravel()
    sums = np.zeros((len(keys), 3))
    np.add.at(sums, index, leaf_points)
    middles = sums / counts[:, None]
    busy = counts > np.quantile(counts, 0.12)
    middles = middles[busy]
    return middles[rng.permutation(len(middles))]


def leaves(places, share, grow, mat, name, top, reach, seed):
    rng = np.random.default_rng(seed)
    b = Builder()
    heart = Vector(places.mean(axis=0))
    spread = np.linalg.norm(places - np.array(heart), axis=1).max()
    for place in places[: max(8, round(len(places) * share))]:
        p = Vector(place)
        out = p - heart
        rim = out.length / spread
        out = out.normalized() if out.length > 1e-3 else Vector((0, 0, 1))
        facing = (out + Vector((0, 0, 0.12)) + Vector(rng.normal(0, 0.3, 3))).normalized()
        along = Vector(rng.normal(0, 1, 3)) + out * 0.8
        along = (along - facing * along.dot(facing)).normalized()
        size = CARD * grow * (0.8 + 0.4 * rng.random())
        cell = int(rng.integers(4))
        u, v = (cell % 2) * 0.5, (cell // 2) * 0.5
        # Young leaves at the rim are lighter and yellower than the old ones inside.
        young = rim * rng.random()
        light = 0.5 + 0.22 * rng.random()
        # A share of the sprays shows its leaves' pale undersides.
        silver = 0.35 if rng.random() < 0.22 else 0.0
        # At most one, so the colors fit in bytes.
        color = tuple(min(1.0, light * tone) for tone in (
            0.85 + 0.2 * young + silver, 0.97 + 0.08 * young + silver, 1.0 - 0.2 * young + silver * 1.4))
        card(b, p - along * size * 0.5, along, facing, size, (u, v, u + 0.5, v + 0.5), color, heart,
             sway_of(place, top, reach), fold=0.14, bend=0.6)
    return b.build(name, mat)


def fitted(objects):
    """Brings the materials' images down to their largest sides."""
    images = {node.image for o in objects for m in o.data.materials if m
              for node in m.node_tree.nodes if node.type == 'TEX_IMAGE' and node.image}
    for image in images:
        side = next((s for part, s in SIDES.items() if part in image.name), image.size[0])
        if not image.has_data:
            image.pixels[0]
        if image.size[0] > side:
            image.scale(side, side)
            image.pack()


def main():
    out, _ = arguments('island-shade-tree.py')
    raw = os.path.abspath(sys.argv[sys.argv.index('--raw') + 1])
    rng = np.random.default_rng(SEED)
    bpy.ops.import_scene.gltf(filepath=os.path.join(raw, SCAN, f'{SCAN}.gltf'))
    tree = next(o for o in bpy.data.objects if o.type == 'MESH')
    tree.data.transform(tree.matrix_world)
    tree.parent = None
    tree.matrix_world.identity()
    for node in tree.data.materials[slot_of(tree, SCAN)].node_tree.nodes:
        if node.type == 'TEX_IMAGE' and 'diff' in node.image.name:
            # A visitor stands an arm's length from the trunk, so its color takes the larger picture.
            node.image = bpy.data.images.load(os.path.join(raw, SCAN, 'textures', f'{SCAN}_diff_2k.jpg'))
            weathered(node.image)
        elif node.type == 'TEX_IMAGE' and '_nor' in node.image.name:
            worn(node.image)
    trunk_slot, leaf_slot, twig_slot = slot_of(tree, SCAN), slot_of(tree, '_leaves'), slot_of(tree, '_branches')
    co = positions(tree.data)
    top, reach = float(co[:, 2].max()), float(np.hypot(co[:, 0], co[:, 1]).max())

    foliage = faces_of(tree, leaf_slot, 'foliage')
    points = positions(foliage.data).copy()
    bpy.data.objects.remove(foliage)
    places = crown(points, top, reach, rng)

    # The sprays come from four full parts of the crown's rim, far from one another.
    heart = places.mean(axis=0)
    centers = []
    for turn in range(4):
        way = np.array([math.cos(turn * math.pi / 2 + 0.5), math.sin(turn * math.pi / 2 + 0.5), 0.35])
        lie = (places - heart) @ (way / np.linalg.norm(way))
        rim = places[np.argsort(lie)[-40:]]
        near = [int((np.linalg.norm(points[::7] - p, axis=1) < CARD / 2).sum()) for p in rim]
        centers.append(rim[int(np.argmax(near))])
    color, facing = sprays(tree, (leaf_slot, twig_slot), centers, CARD / 2)
    leaf_mat = material('shade-tree-leaves', atlas_image('shade-tree-leaves-color', olive(color), False),
                        atlas_image('shade-tree-leaves-normal', facing, True), cutout=True, roughness=0.62)

    everything, levels = [], {'shade-tree-leaves': LEAF_ERRORS}
    for part, slot, counts in (('trunk', trunk_slot, TRUNK), ('limbs', twig_slot, LIMBS)):
        name = f'shade-tree-{part}'
        whole = faces_of(tree, slot, f'{name}-whole')
        made = [reduced(whole, count, name if k == 0 else f'{name}-{k}') for k, count in enumerate(counts)]
        levels[name] = tuple(level_error(low, made[0]) for low in made[1:])
        print(f'SHADE-TREE {name}: {len(whole.data.polygons)} faces to {counts}, errors {levels[name]}')
        bpy.data.objects.remove(whole)
        for o in made:
            add_sway(o, top, reach)
        everything += made
    for k, (share, grow) in enumerate(CARDS):
        name = 'shade-tree-leaves' if k == 0 else f'shade-tree-leaves-{k}'
        everything.append(leaves(places, share, grow, leaf_mat, name, top, reach, SEED + k))
    bpy.data.objects.remove(tree)
    print(f'SHADE-TREE cards: {len(places)}, height {top:.2f}, reach {reach:.2f}')
    rounded(everything)
    fitted(everything)
    export(os.path.join(out, 'shade-tree.glb'), everything, {'shade-tree-leaves'}, levels)


main()
