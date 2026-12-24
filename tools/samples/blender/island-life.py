# Finishes the island's people and vehicles from the raw Tripo3D models in the sample-assets
# repository. The raw files are the downloaded Tripo3D outputs; every change here is made again from
# them, so a rebuild gives the same files:
#
#   blender --background --factory-startup --python tools/samples/blender/island-life.py -- \
#     <output folder> --raw <folder of the raw files> [--preview <folder>]
#
# `bun tools/samples/blender/island-life.ts <folder> --raw <folder>` runs it and optimizes the file.
#
# It writes one binary glTF file, `life.glb`, holding:
#   villager      the rigged villager with its walk clip, split into body, hair, shirt, trousers
#                 and shoes, each a skinned mesh that shares the skeleton and the clip
#   woman         the woman in her dress, rigged and split the same way
#   youngman      the young man in his T-shirt and shorts, rigged and split the same way
#   *-far         each person's standing parts, with two lower levels of detail, for the copies that
#                 a scene draws too far off to walk; all but the villager's come from the rest pose
#                 that the rig was fitted to
#   hatchback     the small car that vehicles.py builds from its measures, split into hull, glass,
#                 trim and its four wheels, each with two lower levels of detail
#   minibus       the bus, split into hull, band, glass, trim and its four wheels, each with two
#                 lower levels. A wheel's origin stands on its axle, so a scene turns it by the
#                 distance travelled over its radius; the script prints each radius.
#
# Every part keeps the raw model's texture, except the clothing and the vehicle bodies: those carry
# a plain white base, so a scene multiplies each copy's own colour into them exactly and one
# material draws a blue shirt and a cream one. Skin, hair, glass, wheels and trim keep the texture.
# The vehicles have no texture: vertex colors hold their dust, their rims and their lamps.
# The villager is about 1.75 m tall, the woman 1.70 m and the young man 1.80 m; the hatchback is
# about 3.7 m long and the minibus about 4.9 m. Origins stand at the feet or the tyres' base, and
# every model faces the engine's forward axis: Blender's -y, which the glTF export turns into +z.
# Tripo3D's raw models face +x, so each is turned -90 degrees about the vertical axis.
#
# The parts are cut by the colour that each face samples from its own texture atlas, checked against
# the face's height. The raw meshes are too fragmented for their loose parts to stand for a part of
# the body or the vehicle: the villager alone is 59 islands. Along a border between two parts the
# faces are cut finer, and a level cut parts a shirt from what is worn under it, so no border runs
# along the raw mesh's large triangles.
#
# A skinned mesh cannot take MSFT_lod levels: the engine refuses levels on a mesh with joints. So
# each walking person has one level, and the standing parts are the lower-detail proxy that a scene
# draws far away. The engine builds one skeleton and one clip set for a whole file and refuses two
# clips of one name, so each person's rig and clip carry the person's name.

import hashlib
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import close_up, export, preview  # noqa: E402
from vehicles import minibus, small_car  # noqa: E402

# The most texels along a side of a model's color map. A person or a car passes the camera at a few
# meters, where this many show the weave of the clothing.
TEXTURE_SIDE = 1024

# The parts, the colour rules that cut them, and the sizes the finished models stand at.
VILLAGER_HEIGHT = 1.75
# Between which heights the villager's shirt folds under at its hem, as shares of his height.
VILLAGER_HEM = (0.438, 0.482)
# The box around the coarse side of the villager's collar, in meters.
VILLAGER_COLLAR = ((-0.125, -0.3, 1.34), (-0.012, -0.03, 1.436))
# Each lower level keeps this share of its part's triangles.
LOD_SHARES = (0.4, 0.12)
# The parts of a person, in the order that the raw models' texels name them.
VILLAGER_PARTS = ('body', 'hair', 'shirt', 'trousers', 'shoes')
# The raw files, as the sample-assets manifest records them, so a swapped input fails the build.
RAW_SHA256 = {
    'villager/model.glb': '66477dc89da1baecc482d895d45384c4f190daadc91f7723d59271e9fd4eb7a8',
    'villager-walk/model.glb': 'eab971a7831ce759d49ea1fd2737bb5ac8744a54f11e803b2009788e82ae6591',
    'woman/model.glb': 'e5e9f97708d0a3cca3b7ba9925f75962378b41dbc9607a9274557fa3d1762b64',
    'youngman/model.glb': 'e3f13ec5da8954150eadce086c17403341fce6eb3f76b0dab0485f3c8b7ffc56',
}


def check_raw(raw):
    """Refuses a raw folder whose files are not the ones the sample-assets manifest records."""
    for name, expected in RAW_SHA256.items():
        path = os.path.join(raw, name)
        with open(path, 'rb') as f:
            found = hashlib.sha256(f.read()).hexdigest()
        if found != expected:
            raise SystemExit(f'{path}: SHA-256 {found}, not {expected}')
        print(f'LIFE raw {name}: {found}')

def clear():
    bpy.ops.object.select_all(action='DESELECT')
    for object in list(bpy.data.objects):
        bpy.data.objects.remove(object, do_unlink=True)
    for mesh in list(bpy.data.meshes):
        bpy.data.meshes.remove(mesh)
    for arm in list(bpy.data.armatures):
        bpy.data.armatures.remove(arm)


def import_glb(path):
    """Imports a binary glTF file into the empty scene, and returns its mesh objects."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    return [o for o in bpy.data.objects if o not in before]


def remove_helpers(objects):
    """Deletes the loose helper meshes that carry no material, such as the rig's bounding sphere."""
    kept, removed = [], []
    for object in objects:
        if object.type == 'MESH' and not object.data.materials:
            removed.append(object.name)
            bpy.data.objects.remove(object, do_unlink=True)
        else:
            kept.append(object)
    return kept, removed


def image_of(mesh_object):
    for slot in mesh_object.data.materials:
        if slot and slot.use_nodes:
            for node in slot.node_tree.nodes:
                if node.type == 'TEX_IMAGE' and node.image:
                    return node.image
    raise SystemExit(f'{mesh_object.name} has no texture')


def pixels(img):
    return np.array(img.pixels[:], np.float32).reshape(img.size[1], img.size[0], 4)


def face_colours(me, texels):
    """Each face's colour: the median of samples spread across its two triangles' texture space."""
    uv = me.uv_layers[0].data
    out = np.zeros((len(me.polygons), 3), np.float32)
    weights = (
        (1 / 3, 1 / 3, 1 / 3), (0.6, 0.2, 0.2), (0.2, 0.6, 0.2), (0.2, 0.2, 0.6),
        (0.5, 0.5, 0.0), (0.0, 0.5, 0.5), (0.5, 0.0, 0.5),
    )
    height, width = texels.shape[:2]
    for index, face in enumerate(me.polygons):
        loops = [uv[i].uv.copy() for i in face.loop_indices]
        triangles = [(0, 1, 2)]
        if len(loops) == 4:
            triangles.append((0, 2, 3))
        found = []
        for a, b, c in triangles:
            for wa, wb, wc in weights:
                p = loops[a] * wa + loops[b] * wb + loops[c] * wc
                x = int((p.x % 1.0) * (width - 1))
                y = int((p.y % 1.0) * (height - 1))
                found.append(texels[y, x, :3])
        out[index] = np.median(np.array(found), axis=0)
    return out


def luminance(rgb):
    return float(0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2])


def blue(rgb):
    return rgb[2] - rgb[0] > 0.02


def warm(rgb):
    return rgb[0] - rgb[2] > 0.02


def neutral(rgb):
    return max(rgb) - min(rgb) < 0.09


def villager_part(rgb, z, height):
    """A villager face's part, from its texture colour and its height above the feet."""
    h = z / height if height else 0.0
    if h < 0.07 and warm(rgb):
        return 'shoes'
    if h > 0.87 and neutral(rgb) and luminance(rgb) < 0.62:
        return 'hair'
    # The collar's inside and the hem's underside are so dark that they hold no hue of their own.
    shaded = luminance(rgb) < 0.2 and rgb[0] - rgb[2] < 0.05 and h < 0.87
    if blue(rgb) or shaded:
        if h > 0.59:
            return 'shirt'
        if h < 0.52:
            return 'trousers'
        return 'shirt' if luminance(rgb) > 0.30 else 'trousers'
    return 'body'


# The height of the woman's neck, as a share of her own. The red over it is her lips, not her dress.
WOMAN_NECK = 0.865


def woman_part(rgb, z, height):
    """A woman face's part: her terracotta dress holds red where her skin holds green.

    Her dress is red through its highlights and its shadowed folds, where its green stays far below
    its red; her skin keeps green well above half its red. The dress runs from her shoulders to
    below her knees, so it fills both clothing parts: its upper share is the shirt, its lower share
    the trousers.
    """
    h = z / height if height else 0.0
    light = luminance(rgb)
    red = rgb[0] - rgb[1]
    green = rgb[1] / max(rgb[0], 1e-4)
    if h < 0.08:
        return 'shoes'
    dressed = red > 0.30 or (rgb[0] > 0.10 and green < 0.40) or (red > 0.19 and rgb[1] - rgb[2] < 0.085)
    if dressed and h < WOMAN_NECK:
        return 'shirt' if h > 0.53 else 'trousers'
    if h > 0.78 and light < 0.32 and red < 0.15:
        return 'hair'
    return 'body'


def youngman_part(rgb, z, height):
    """A young man face's part: a white T-shirt, khaki shorts, white trainers and dark hair."""
    h = z / height if height else 0.0
    light = luminance(rgb)
    spread = max(rgb) - min(rgb)
    if h < 0.09:
        return 'shoes'
    if h > 0.78 and light < 0.32:
        return 'hair'
    if h > 0.40 and light > 0.62 and spread < 0.14:
        return 'shirt'
    if 0.28 < h < 0.62 and rgb[0] - rgb[1] < 0.14 and rgb[0] - rgb[2] > 0.10 and light > 0.34:
        return 'trousers'
    # Khaki in a fold's shade is as dark as skin, but its green stays close to its red.
    if 0.28 < h < 0.56 and light < 0.4 and rgb[1] > 0.78 * rgb[0]:
        return 'trousers'
    return 'body'


def part_material(name, texture, roughness=0.8, metallic=0.0, base=(1.0, 1.0, 1.0)):
    """A metal-rough material for the part's own region of the model's texture.

    A part with no texture is plain, at `base`: a light colour that a scene multiplies by each
    copy's own colour, so one material draws a blue shirt and a cream one.
    """
    mat = bpy.data.materials.new(name)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    bsdf.inputs['Metallic'].default_value = metallic
    bsdf.inputs['Roughness'].default_value = roughness
    bsdf.inputs['Base Color'].default_value = (*base, 1.0)
    if texture is not None:
        tex = nodes.new('ShaderNodeTexImage')
        tex.image = texture
        links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    mat.use_backface_culling = True
    return mat


def colored_material(name, roughness):
    """A plain material whose color is the mesh's own vertex colors."""
    mat = bpy.data.materials.new(name)
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    bsdf = nodes.get('Principled BSDF')
    bsdf.inputs['Metallic'].default_value = 0.0
    bsdf.inputs['Roughness'].default_value = roughness
    colors = nodes.new('ShaderNodeVertexColor')
    colors.layer_name = 'Color'
    links.new(colors.outputs['Color'], bsdf.inputs['Base Color'])
    mat.use_backface_culling = True
    return mat


# The vehicles' surfaces: glossy paint, glass, and duller plastic and rubber.
VEHICLE_ROUGHNESS = {'hull': 0.3, 'band': 0.3, 'glass': 0.04, 'trim': 0.5}
# The look of each part: the raw texture keeps the model's colour, and the finish sets its surfaces.
ROUGHNESS = {
    'body': 0.72, 'hair': 0.62, 'shirt': 0.86, 'trousers': 0.88, 'shoes': 0.7,
}
# The parts that a scene tints: clothing on a person, and a vehicle's body. Each keeps a plain white
# base, which the copy's own colour multiplies exactly. Skin, hair, glass, tyres and trim keep the
# texture.
CLOTHING = ('shirt', 'trousers', 'shoes')
PLAIN_BASE = (1.0, 1.0, 1.0)


def median(values):
    ordered = sorted(values)
    return ordered[len(ordered) // 2]


def face_centres(me, world):
    """Each face's world centre."""
    out = []
    for face in me.polygons:
        verts = face.vertices
        count = len(verts)
        out.append(Vector((
            sum(world[v].x for v in verts) / count,
            sum(world[v].y for v in verts) / count,
            sum(world[v].z for v in verts) / count,
        )))
    return out


def smooth_labels(me, labels, rounds=2):
    """Gives a face the part that most of its neighbours have, where a strict majority agrees.

    A cloth's shadowed fold can sample darker than skin and so take the skin's part; its neighbours
    are cloth, and two rounds fold the stray face back into the garment it lies on.
    """
    shared = {}
    for face in me.polygons:
        for key in face.edge_keys:
            shared.setdefault(key, []).append(face.index)
    neighbours = [[] for _ in me.polygons]
    for pair in shared.values():
        if len(pair) == 2:
            neighbours[pair[0]].append(pair[1])
            neighbours[pair[1]].append(pair[0])
    for _ in range(rounds):
        changed = 0
        moved = list(labels)
        for index, near in enumerate(neighbours):
            if not near:
                continue
            votes = {}
            for other in near:
                votes[labels[other]] = votes.get(labels[other], 0) + 1
            best = max(votes, key=votes.get)
            if labels[index] != best and votes[best] * 2 > len(near):
                moved[index] = best
                changed += 1
        labels = moved
        if not changed:
            break
    return labels


# The largest patch of one part that counts as stray inside another, in square meters.
STRAY_AREA = 0.004


def fold_strays(object, labels):
    """Gives each small patch that lies inside another part to the part around it.

    Faces join where their corners share a place, since the texture's seams split the mesh.
    """
    me = object.data
    matrix = object.matrix_world
    size = abs(matrix.to_3x3().determinant()) ** (2 / 3)
    spots = {}
    for face in me.polygons:
        for v in face.vertices:
            spots.setdefault(tuple(round(c, 5) for c in me.vertices[v].co), []).append(face.index)
    near = [set() for _ in me.polygons]
    for faces in spots.values():
        for index in faces:
            near[index].update(faces)
    seen = [False] * len(labels)
    out = list(labels)
    for start in range(len(labels)):
        if seen[start]:
            continue
        seen[start] = True
        patch, votes, area = [start], {}, 0.0
        for index in patch:
            area += me.polygons[index].area * size
            for other in near[index]:
                if labels[other] != labels[start]:
                    votes[labels[other]] = votes.get(labels[other], 0) + 1
                elif not seen[other]:
                    seen[other] = True
                    patch.append(other)
        if area < STRAY_AREA and votes:
            around = max(votes, key=votes.get)
            for index in patch:
                out[index] = around
    return out


def raw_labels(object, classify, smooth=False):
    """Each face's part from its texture colour and height, and the faces' world centres."""
    me = object.data
    texture = image_of(object)
    colours = face_colours(me, pixels(texture))
    matrix = object.matrix_world
    world = [matrix @ v.co for v in me.vertices]
    low = min(p.z for p in world)
    high = max(p.z for p in world)
    height = high - low
    labels = []
    for index, face in enumerate(me.polygons):
        centre = sum((world[v].z for v in face.vertices), 0.0) / len(face.vertices)
        labels.append(classify(colours[index], centre, height))
    if smooth:
        labels = fold_strays(object, smooth_labels(me, labels))
    return labels, world


# How far down a hem's fold a face must point, as the height of its normal.
HEM_FOLD = -0.3
# Into how many directions around the body the hem's height divides.
HEM_WAYS = 24
# How far under the fold's own height its cloth may reach, as a share of the person's height.
HEM_SLACK = 0.006


def part_at_hem(object, labels, hem):
    """Ends the shirt at the fold of its own hem, and gives the trousers the cloth past it.

    `hem` holds the lowest and the highest place of the fold, as shares of the person's height. The
    shirt runs from its chest over every joined face of cloth, and stops at the faces that turn under.
    Where the fold has a gap, it goes no lower than the fold on either side.
    """
    me = object.data
    matrix = object.matrix_world
    turn = matrix.to_3x3().inverted().transposed()
    world = [(matrix @ v.co).z for v in me.vertices]
    low, height = min(world), max(world) - min(world)
    places = [matrix @ f.center for f in me.polygons]
    centres = [(p.z - low) / height for p in places]
    cloth = [name in ('shirt', 'trousers') for name in labels]
    folds = [hem[0] < h < hem[1] and (turn @ f.normal).normalized().z < HEM_FOLD
             for h, f in zip(centres, me.polygons)]
    waist = [p for p, h, worn in zip(places, centres, cloth) if worn and hem[0] < h < hem[1]]
    middle = sum(waist, Vector()) / len(waist)

    def way(p):
        return int((math.atan2(p.y - middle.y, p.x - middle.x) / math.tau % 1.0) * HEM_WAYS) % HEM_WAYS

    rows = [[] for _ in range(HEM_WAYS)]
    for place, h, fold, worn in zip(places, centres, folds, cloth):
        if fold and worn:
            rows[way(place)].append(h)
    around = [rows[k - 1] + rows[k] + rows[(k + 1) % HEM_WAYS] for k in range(HEM_WAYS)]
    lowest = [median(row) - HEM_SLACK if row else hem[0] for row in around]
    spots = [tuple(round(c, 5) for c in v.co) for v in me.vertices]
    sides = {}
    for face in me.polygons:
        for a, b in face.edge_keys:
            sides.setdefault(frozenset((spots[a], spots[b])), []).append(face.index)
    open_faces = [i for i, h in enumerate(centres) if cloth[i] and h > hem[1]]
    shirt = set(open_faces)
    while open_faces:
        for a, b in me.polygons[open_faces.pop()].edge_keys:
            for other in sides[frozenset((spots[a], spots[b]))]:
                if (other not in shirt and cloth[other] and not folds[other]
                        and centres[other] > lowest[way(places[other])]):
                    shirt.add(other)
                    open_faces.append(other)
    return fold_strays(object, [
        ('shirt' if i in shirt else 'trousers') if cloth[i] else name for i, name in enumerate(labels)])


def cut_borders(object, classify, rounds=2, hem=None):
    """Cuts the mesh finer along the borders of its parts, and gives each face its part.

    A shirt ends at the fold of its own hem where `hem` says at which heights to look for it. Without
    one it ends on a level line, at the middle of the border that the texture's colors give it. The
    mesh's own normals and weights carry over to the new corners.
    """
    me = object.data
    me.attributes.new('kept_normal', 'FLOAT_VECTOR', 'CORNER').data.foreach_set(
        'vector', np.array([tuple(n.vector) for n in me.corner_normals], np.float32).ravel())
    labels, world = raw_labels(object, classify, smooth=True)
    centres = face_centres(me, world)
    shared = {}
    for face in me.polygons:
        for key in face.edge_keys:
            shared.setdefault(key, set()).add(labels[face.index])
    waists = [(world[a].z + world[b].z) / 2 for (a, b), names in shared.items() if {'shirt', 'trousers'} <= names]
    if not waists:
        waists = [(min(c.z for c, n in zip(centres, labels) if n == 'shirt')
                   + max(c.z for c, n in zip(centres, labels) if n == 'trousers')) / 2]
    waist = median(waists)

    def parted(rgb, z, height):
        name = classify(rgb, z, height)
        return ('shirt' if z > waist else 'trousers') if name in ('shirt', 'trousers') else name

    to_mesh = object.matrix_world.inverted()
    up = (object.matrix_world.to_3x3().transposed() @ Vector((0, 0, 1))).normalized()
    bm = bmesh.new()
    bm.from_mesh(me)
    if not hem:
        bmesh.ops.bisect_plane(bm, geom=[*bm.verts, *bm.edges, *bm.faces], dist=1e-5,
                               plane_co=to_mesh @ Vector((0, 0, waist)), plane_no=up)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.to_mesh(me)
    labels, _ = raw_labels(object, parted, smooth=True)
    for _ in range(rounds):
        bm.faces.ensure_lookup_table()
        spots = {}
        for face in bm.faces:
            for v in face.verts:
                spots.setdefault(tuple(round(c, 5) for c in v.co), set()).add(labels[face.index])
        rim = [f for f in bm.faces if any(
            len(spots[tuple(round(c, 5) for c in v.co)] - {'shirt', 'trousers'}) + bool(
                spots[tuple(round(c, 5) for c in v.co)] & {'shirt', 'trousers'}) > 1 for v in f.verts)]
        bmesh.ops.subdivide_edges(bm, edges=list({e for f in rim for e in f.edges}), cuts=1, use_grid_fill=True)
        bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
        bm.to_mesh(me)
        labels, _ = raw_labels(object, parted, smooth=True)
    bm.free()
    kept = np.empty(len(me.loops) * 3, np.float32)
    me.attributes['kept_normal'].data.foreach_get('vector', kept)
    kept = kept.reshape(-1, 3)
    kept /= np.maximum(np.linalg.norm(kept, axis=1, keepdims=True), 1e-6)
    me.attributes.remove(me.attributes['kept_normal'])
    me.normals_split_custom_set([tuple(n) for n in kept])
    if hem:
        return part_at_hem(object, labels, hem)
    # The labels' smoothing may carry a part a face past the level line, which the line takes back.
    matrix = object.matrix_world
    for face in me.polygons:
        if labels[face.index] in ('shirt', 'trousers'):
            labels[face.index] = 'shirt' if (matrix @ face.center).z > waist else 'trousers'
    return labels


def assign_parts(object, parts, labels, plain=()):
    """Adds one material a part to the object and gives each face the part in `labels`."""
    me = object.data
    texture = image_of(object)
    me.materials.clear()
    slots = {}
    for name in parts:
        made = part_material(
            f'life-{parts.prefix}-{name}',
            None if name in plain else texture,
            ROUGHNESS.get(name, 0.8),
            0.0,
            PLAIN_BASE,
        )
        slots[name] = len(me.materials)
        me.materials.append(made)
    counts = {name: 0 for name in parts}
    for index, face in enumerate(me.polygons):
        name = labels[index]
        face.material_index = slots[name]
        counts[name] += 1
    return counts


class NamedParts(tuple):
    """The part names with the model's prefix, which materials and objects share."""

    def __new__(cls, prefix, names):
        made = super().__new__(cls, names)
        made.prefix = prefix
        return made


def split(object, parts):
    """Splits the object into one object a part, by the material of each face, and names them."""
    before = set(bpy.data.objects)
    bpy.context.view_layer.objects.active = object
    bpy.ops.object.select_all(action='DESELECT')
    object.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.separate(type='MATERIAL')
    bpy.ops.object.mode_set(mode='OBJECT')
    made = [object] + [o for o in bpy.data.objects if o not in before]
    named = {}
    for piece in made:
        if not piece.data.materials or not piece.data.polygons:
            continue
        used = {face.material_index for face in piece.data.polygons}
        if len(used) != 1:
            raise SystemExit(f'{piece.name} kept {len(used)} materials after the split')
        chosen = piece.data.materials[used.pop()]
        prefix = f'life-{parts.prefix}-'
        part = chosen.name[len(prefix):] if chosen.name.startswith(prefix) else chosen.name
        if part not in parts:
            continue
        piece.data.materials.clear()
        piece.data.materials.append(bpy.data.materials[chosen.name])
        for face in piece.data.polygons:
            face.material_index = 0
        piece.name = f'{parts.prefix}-{part}'
        named[part] = piece
    missing = [name for name in parts if name not in named]
    if missing:
        raise SystemExit(f'{parts.prefix}: no faces for {missing}')
    return named


def measure_surface(source, lower):
    """The lower mesh's surface error: the farthest of its vertices from the source's surface."""
    me = source.data
    tree = BVHTree.FromPolygons([tuple(v.co) for v in me.vertices], [tuple(p.vertices) for p in me.polygons])
    worst = 0.0
    for vertex in lower.data.vertices:
        _, _, _, distance = tree.find_nearest(vertex.co, 10.0)
        if distance is not None:
            worst = max(worst, distance)
    return worst


def lower_level(object, share, name, source):
    """A copy of the object cut to `share` of its triangles, and its measured surface error."""
    lower = object.copy()
    lower.data = object.data.copy()
    lower.name = name
    lower.data.name = name
    bpy.context.scene.collection.objects.link(lower)
    decimate = lower.modifiers.new('decimate', 'DECIMATE')
    decimate.ratio = share
    decimate.use_collapse_triangulate = True
    bpy.context.view_layer.objects.active = lower
    bpy.ops.object.select_all(action='DESELECT')
    lower.select_set(True)
    bpy.ops.object.modifier_apply(modifier=decimate.name)
    return lower, measure_surface(source, lower)


def triangles(object):
    return sum(len(p.vertices) - 2 for p in object.data.polygons)


def bounds(objects):
    points = [o.matrix_world @ Vector(c) for o in objects for c in o.bound_box]
    low = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    high = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    return low, high


def bake(object, turn, scale, ground):
    """Bakes the object's place into its mesh, turns and scales it, and stands it on `ground`."""
    me = object.data
    me.transform(object.matrix_world)
    object.matrix_world = Matrix.Identity(4)
    matrix = Matrix.Scale(scale, 4) @ Matrix.Rotation(turn, 4, 'Z')
    me.transform(matrix)
    low = min(v.co.z for v in me.vertices)
    me.transform(Matrix.Translation((0.0, 0.0, ground - low)))


def report_model(model, parts, levels=()):
    entries = []
    for name, object in parts.items():
        low, high = bounds([object])
        entries.append(
            dict(
                name=object.name,
                part=name,
                triangles=triangles(object),
                size=tuple(round(float(v), 3) for v in (high - low)),
            )
        )
    # The rest pose, which a skinned part's evaluated box does not show.
    zs = [(o.matrix_world @ v.co).z for o in parts.values() for v in o.data.vertices]
    xs = [(o.matrix_world @ v.co).x for o in parts.values() for v in o.data.vertices]
    ys = [(o.matrix_world @ v.co).y for o in parts.values() for v in o.data.vertices]
    rest = dict(
        height=round(max(zs) - min(zs), 3),
        width=round(max(xs) - min(xs), 3),
        depth=round(max(ys) - min(ys), 3),
        foot=round(min(zs), 3),
    )
    return dict(model=model, parts=entries, levels=list(levels), rest=rest)


def parts_view(objects, path, colours, view=(1.6, -3.6, 1.3)):
    """Renders the objects with one flat colour a part, so the split can be judged."""
    scene = bpy.context.scene
    saved = [(o, o.color[:]) for o in objects]
    for object in objects:
        colour = next((value for key, value in colours.items() if object.name.endswith(f'-{key}')),
                      (0.8, 0.8, 0.8))
        object.color = (*colour, 1.0)
    for object in scene.objects:
        if object.type == 'MESH':
            object.hide_render = object not in objects
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'OBJECT'
    scene.display.shading.show_shadows = True
    scene.render.resolution_x, scene.render.resolution_y = (720, 540)
    scene.render.film_transparent = False
    points = [o.matrix_world @ Vector(c) for o in objects for c in o.bound_box]
    low = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    high = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    middle = (low + high) / 2
    reach = (high - low).length
    cam = bpy.data.objects.get('parts-camera') or bpy.data.objects.new(
        'parts-camera', bpy.data.cameras.new('parts-camera'))
    if cam.name not in scene.collection.objects:
        scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.type = 'PERSP'
    cam.data.lens = 50
    direction = Vector(view).normalized()
    cam.location = middle + direction * reach * 2.0
    cam.rotation_euler = (middle - cam.location).to_track_quat('-Z', 'Y').to_euler()
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    for object, colour in saved:
        object.color = colour


def static_proxy(source, name):
    """A standing copy of a skinned mesh in its rest pose, detached from its rig.

    The rest pose is the pose that the rig was fitted to, which is the standing shape that the
    model was generated in, so it serves for the copies that a scene draws too far off to walk.
    """
    proxy = source.copy()
    proxy.data = source.data.copy()
    proxy.name = name
    proxy.data.name = name
    bpy.context.scene.collection.objects.link(proxy)
    for modifier in list(proxy.modifiers):
        proxy.modifiers.remove(modifier)
    bpy.context.view_layer.objects.active = proxy
    bpy.ops.object.select_all(action='DESELECT')
    proxy.select_set(True)
    if proxy.parent is not None:
        bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
    bpy.context.view_layer.update()
    bake(proxy, 0.0, 1.0, 0.0)
    return proxy


def smooth_patch(object, classify, box, rounds=4):
    """Evens out the coarse teeth of a person's shirt inside `box`, a low and a high corner in meters.

    Corners that touch another part stay where they are, so the shirt keeps its line on the skin.
    Corners that share a place move as one, so the texture's seams stay closed.
    """
    me = object.data
    matrix = object.matrix_world
    back = matrix.inverted()
    spots = [tuple(round(c, 5) for c in v.co) for v in me.vertices]
    place = {spot: matrix @ v.co for spot, v in zip(spots, me.vertices)}
    near = {spot: set() for spot in place}
    for edge in me.edges:
        a, b = (spots[v] for v in edge.vertices)
        if a != b:
            near[a].add(b)
            near[b].add(a)
    labels, _ = raw_labels(object, classify, smooth=True)
    edge = {spots[v] for f in me.polygons if labels[f.index] != 'shirt' for v in f.vertices}
    low, high = box
    inside = [spot for spot, p in place.items() if spot not in edge and near[spot]
              and all(l < c < h for l, c, h in zip(low, p, high))]
    for _ in range(rounds):
        moved = {spot: place[spot].lerp(sum((place[n] for n in near[spot]), Vector()) / len(near[spot]), 0.5)
                 for spot in inside}
        place.update(moved)
    for spot, v in zip(spots, me.vertices):
        v.co = back @ place[spot]


def build_person(prefix, walk, classify, height=None, far_static=None, far_texture=None, hem=None, rough=None):
    """One person's walking parts and the standing parts that a scene draws far off.

    `height` scales the model to that height, or leaves its own when it is None. `far_static` names
    a standing raw model for the far parts; without one they come from the walk model's rest pose.
    The clothing parts are plain, so a scene multiplies each copy's own colour into them.
    """
    imported = import_glb(walk)
    imported, removed = remove_helpers(imported)
    meshes = [o for o in imported if o.type == 'MESH']
    if len(meshes) != 1:
        raise SystemExit(f'{walk} has {len(meshes)} meshes, not one')
    body = meshes[0]
    arm = next(o for o in imported if o.type == 'ARMATURE')
    # The engine builds one skeleton and one set of clips for a whole file, and refuses two clips
    # of one name, so each person's rig and clip carry the person's name.
    arm.name = f'{prefix}-rig'
    arm.data.name = f'{prefix}-rig'
    if arm.animation_data and arm.animation_data.action:
        arm.animation_data.action.name = f'walk-{prefix}'
    low = min(v.co.z for v in body.data.vertices)
    high = max(v.co.z for v in body.data.vertices)
    scale = 1.0 if height is None else height / (high - low)
    # The rig turns as one: the armature node carries the turn and the scale, so the clip's own keys
    # stay in the rig's frame.
    arm.matrix_world = Matrix.Scale(scale, 4) @ Matrix.Rotation(-math.pi / 2, 4, 'Z') @ arm.matrix_world
    bpy.context.view_layer.update()
    actual = round((high - low) * scale, 3)
    rest = None if far_static else static_proxy(body, f'{prefix}-rest')

    parts = NamedParts(prefix, VILLAGER_PARTS)
    if rough:
        smooth_patch(body, classify, rough)
    labels = cut_borders(body, classify, hem=hem)
    counts = assign_parts(body, parts, labels, CLOTHING)
    pieces = split(body, parts)

    if far_static:
        imported = import_glb(far_static)
        imported, _ = remove_helpers(imported)
        proxy = next(o for o in imported if o.type == 'MESH')
        if far_texture:
            image_of(proxy).scale(far_texture, far_texture)
        low = min((proxy.matrix_world @ v.co).z for v in proxy.data.vertices)
        high = max((proxy.matrix_world @ v.co).z for v in proxy.data.vertices)
        bake(proxy, -math.pi / 2, (height or high - low) / (high - low), 0.0)
    else:
        proxy = rest

    far_parts = NamedParts(f'{prefix}-far', VILLAGER_PARTS)
    far_labels, _ = raw_labels(proxy, classify, smooth=True)
    if hem:
        far_labels = part_at_hem(proxy, far_labels, hem)
    far_counts = assign_parts(proxy, far_parts, far_labels, CLOTHING)
    far_pieces = split(proxy, far_parts)
    far_objects, errors = [], [0.0, 0.0]
    for piece in far_pieces.values():
        far_objects.append(piece)
        for k, share in enumerate(LOD_SHARES, start=1):
            lower, error = lower_level(piece, share, f'{piece.name}-{k}', piece)
            far_objects.append(lower)
            errors[k - 1] = max(errors[k - 1], error)
    return dict(
        prefix=prefix, pieces=pieces, far=far_pieces, far_objects=far_objects,
        counts=counts, far_counts=far_counts, errors=errors, height=actual, removed=removed,
    )


def tint_view(objects, path, palette, view=(1.6, -3.6, 1.3)):
    """Renders the objects with a sample colour in every plain part, as a scene's tint makes them."""
    plain = []
    for object in objects:
        for material in object.data.materials:
            if not material or not material.use_nodes:
                continue
            nodes = material.node_tree.nodes
            if any(node.type == 'TEX_IMAGE' for node in nodes):
                continue
            part = material.name.rsplit('-', 1)[-1]
            colour = palette.get(part)
            if colour is None:
                continue
            bsdf = nodes.get('Principled BSDF')
            plain.append((bsdf, tuple(bsdf.inputs['Base Color'].default_value)))
            bsdf.inputs['Base Color'].default_value = (*colour, 1.0)
    preview(objects, path, view, samples=20)
    for bsdf, colour in plain:
        bsdf.inputs['Base Color'].default_value = colour


def clamp_uvs(object):
    """Clamps every texture coordinate to the atlas's square, on every mesh the file draws.

    A decimated level can interpolate a coordinate just outside the square. The asset tool stores
    a stream whose values all lie in the square as normalized integers and leaves any other as
    floats, so a base and its level would take different types and the engine would refuse the
    level. Clamping every mesh keeps each stream the same type in every level.
    """
    for layer in object.data.uv_layers:
        for datum in layer.data:
            uv = datum.uv
            datum.uv = (min(1.0, max(0.0, uv.x)), min(1.0, max(0.0, uv.y)))


def main():
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    if not args:
        raise SystemExit('island-life.py: give the output folder and --raw <folder>')
    out = os.path.abspath(args[0])
    raw = os.path.abspath(args[args.index('--raw') + 1]) if '--raw' in args else None
    shots = os.path.abspath(args[args.index('--preview') + 1]) if '--preview' in args else None
    if not raw:
        raise SystemExit('island-life.py: --raw names the folder of the raw Tripo3D files')
    check_raw(raw)
    os.makedirs(out, exist_ok=True)
    if shots:
        os.makedirs(shots, exist_ok=True)

    everything, near, reports = [], {}, []
    clear()

    # The three people: the villager, the woman and the young man. Each walks with its own clip and
    # has standing parts for the copies that a scene draws far off.
    for prefix, walk, classify, height, far_static, far_texture, hem, rough in (
        ('villager', os.path.join(raw, 'villager-walk', 'model.glb'), villager_part, VILLAGER_HEIGHT,
         os.path.join(raw, 'villager', 'model.glb'), 512, VILLAGER_HEM, VILLAGER_COLLAR),
        ('woman', os.path.join(raw, 'woman', 'model.glb'), woman_part, None, None, None, None, None),
        ('youngman', os.path.join(raw, 'youngman', 'model.glb'), youngman_part, None, None, None, None, None),
    ):
        made = build_person(prefix, walk, classify, height, far_static, far_texture, hem, rough)
        near[prefix] = made['pieces']
        near[f'{prefix}-far'] = made['far']
        everything += list(made['pieces'].values()) + made['far_objects']
        reports.append(report_model(prefix, made['pieces']))
        reports.append(report_model(f'{prefix}-far', made['far'], made['errors']))
        print(f'LIFE {prefix}: {made["height"]} m tall, faces per part {made["counts"]}, '
              f'removed helpers {made["removed"]}; far faces {made["far_counts"]}, '
              f'level errors {[round(e, 4) for e in made["errors"]]}')

    # The vehicles: three levels each.
    def vehicle_look(model):
        return lambda part: colored_material(f'life-{model}-{part}', VEHICLE_ROUGHNESS.get(part, 0.8))

    for model, (pieces, wheels) in (
        ('hatchback', small_car('hatchback', vehicle_look('hatchback'))),
        ('minibus', minibus('minibus', vehicle_look('minibus'))),
    ):
        models = []
        errors = [0.0, 0.0]
        lowered = {}
        for name, piece in pieces.items():
            models.append(piece)
            for k, share in enumerate(LOD_SHARES, start=1):
                shared = lowered.get((piece.data.name, k))
                if shared:
                    lower = bpy.data.objects.new(f'{piece.name}-{k}', shared)
                    lower.location = piece.location
                    bpy.context.scene.collection.objects.link(lower)
                    models.append(lower)
                    continue
                lower, error = lower_level(piece, share, f'{piece.name}-{k}', piece)
                lowered[piece.data.name, k] = lower.data
                models.append(lower)
                errors[k - 1] = max(errors[k - 1], error)
        near[model] = pieces
        everything += models
        reports.append(report_model(model, pieces, errors))
        print(f'LIFE {model}: measured level errors {[round(e, 4) for e in errors]}')
        for wheel in sorted(wheels, key=lambda w: w['name']):
            print(f'LIFE {model} {wheel["name"]}: radius {wheel["radius"]:.3f} m, '
                  f'axle ({wheel["cx"]:.3f}, {wheel["cy"]:.3f}, {wheel["cz"]:.3f})')

    # One error list serves every node with lower levels: the worst measurement across the file.
    levels = [max(r['levels'][k] for r in reports if r['levels']) for k in range(len(LOD_SHARES))]
    path = os.path.join(out, 'life.glb')
    for object in everything:
        clamp_uvs(object)
    for texture in bpy.data.images:
        if texture.size[0] > TEXTURE_SIDE:
            texture.scale(TEXTURE_SIDE, TEXTURE_SIDE)
    rigs = [o for o in bpy.context.scene.objects if o.type == 'ARMATURE']
    found = export(path, everything + rigs, set(), levels, animations=True)
    for name, count in sorted(found.items()):
        print(f'LIFE {name}: {count} triangles')
    size = os.path.getsize(path)
    print(f'LIFE life.glb: {size / 1e6:.2f} MB')
    for r in reports:
        print(f'LIFE {r["model"]}: rest height {r["rest"]["height"]} m, width {r["rest"]["width"]} m, '
              f'depth {r["rest"]["depth"]} m, foot {r["rest"]["foot"]} m')
        for p in r['parts']:
            print(f'LIFE {r["model"]} {p["part"]}: {p["triangles"]} triangles, '
                  f'size {p["size"]} m')
    print(f'LIFE level errors: {[round(e, 4) for e in levels]}')

    if shots:
        colours = {
            'body': (0.85, 0.7, 0.55), 'hair': (0.2, 0.2, 0.22), 'shirt': (0.25, 0.5, 0.95),
            'trousers': (0.1, 0.12, 0.35), 'shoes': (0.55, 0.3, 0.15),
            'hull': (0.92, 0.92, 0.92), 'band': (0.15, 0.4, 0.85), 'glass': (0.1, 0.5, 0.55),
            'trim': (0.55, 0.55, 0.55), 'wheel-fl': (0.9, 0.15, 0.15),
            'wheel-fr': (0.15, 0.45, 0.9), 'wheel-bl': (0.9, 0.6, 0.15),
            'wheel-br': (0.2, 0.8, 0.3),
        }
        # A sample colour for each plain part, linear, as a scene's own colours multiply them.
        tints = {
            'villager': {'shirt': (0.16, 0.28, 0.45), 'trousers': (0.10, 0.12, 0.20),
                         'shoes': (0.28, 0.18, 0.12)},
            'woman': {'shirt': (0.55, 0.22, 0.14), 'trousers': (0.55, 0.22, 0.14),
                      'shoes': (0.15, 0.12, 0.10)},
            'youngman': {'shirt': (0.75, 0.78, 0.72), 'trousers': (0.45, 0.40, 0.26),
                         'shoes': (0.85, 0.85, 0.83)},
            'hatchback': {'hull': (0.45, 0.50, 0.40)},
            'minibus': {'hull': (0.82, 0.82, 0.78), 'band': (0.55, 0.12, 0.10)},
        }
        for model, pieces in near.items():
            objects = list(pieces.values())
            preview(objects, os.path.join(shots, f'{model}.png'), (1.6, -3.6, 1.3), samples=20)
            close_up(objects, os.path.join(shots, f'{model}-close.png'), (1.4, -3.2, 1.0))
            parts_view(objects, os.path.join(shots, f'{model}-parts.png'), colours)
            base = model[:-4] if model.endswith('-far') else model
            if base in tints:
                tint_view(objects, os.path.join(shots, f'{model}-tinted.png'), tints[base])


main()
