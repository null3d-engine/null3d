# Finishes the scanned objects of the island showcase's square, lanes and harbor: the cafe's table
# and chair, a painted chair and bench, potted plants, a clay pot, a planter box, two iron lamps, the
# church's door, a wine barrel, a crate and two kinds of flowers. Each starts as a CC0 model from Poly
# Haven, whose detail suits a still picture. The script joins each model's pieces, cuts its triangles
# to what a view from two meters shows, gives it three lower levels and sizes its textures.
#
#   blender --background --factory-startup \
#     --python tools/samples/blender/island-objects.py -- <output folder> --raw <folder>
#
# `bun tools/samples/blender/island-objects.ts <folder> --raw <folder>` runs it and optimizes the file.
# The raw folder holds a folder for each model, named by its Poly Haven id, with its 1K glTF files.
#
# It writes one binary glTF file, `objects.glb`, with a node for each material of each model, such as
# `lamp-body`. Each model stands on the ground at its origin and keeps its true size.

import os
import re
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

# The shared module loads from beside this script, and leaves no bytecode cache in the repository.
sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import arguments, export, level_error, rounded  # noqa: E402

# Each model: the scan it comes from, its pieces by a pattern over their names, and its parts. A part
# is a material by a pattern over its name, with its triangles at each level and its texture's side.
MODELS = {
    'cafe-table': ('outdoor_table_chair_set_01', '_table$', {'wood': ('', (2300, 900, 260, 90), 512)}),
    'cafe-chair': ('outdoor_table_chair_set_01', 'chair_01$', {'wood': ('', (3000, 1000, 260, 90), 512)}),
    'door-chair': ('painted_wooden_chair_02', '', {'wood': ('', (1246, 620, 240, 80), 512)}),
    'bench': ('painted_wooden_bench', '', {'wood': ('', (630, 360, 140, 50), 512)}),
    'fig': ('potted_plant_01', '', {
        'pot': ('pot$', (5200, 1700, 420, 110), 512), 'leaves': ('leaves', (11000, 4200, 1200, 260), 512)}),
    'broadleaf': ('potted_plant_02', '', {
        'pot': ('pot$', (4200, 1500, 420, 110), 512), 'leaves': ('leaves', (6000, 2400, 800, 200), 512)}),
    'pot': ('planter_pot_clay', '', {'clay': ('', (1900, 700, 200, 60), 512)}),
    'box': ('planter_box_01', '', {'wood': ('', (2200, 800, 140, 44), 512)}),
    'lamp': ('street_lamp_01', '', {
        'body': ('^street_lamp_01$', (7600, 2600, 600, 150), 512), 'glass': ('glass', (400, 200, 60, 24), 256)}),
    'wall-lamp': ('street_lamp_02', '', {
        'body': ('^street_lamp_02$', (6000, 2200, 500, 130), 512), 'glass': ('glass', (400, 200, 60, 24), 256)}),
    'church-door': ('large_castle_door', '', {'wood': ('', (5000, 1800, 360), 1024)}),
    'barrel': ('wine_barrel_01', '', {'wood': ('', (3400, 1200, 280, 80), 512)}),
    'crate': ('wooden_crate_01', '', {'wood': ('', (2200, 800, 120, 44), 512)}),
    'car-cloth': ('covered_car', '^covered_car$', {'cloth': ('', (8000, 2800, 600), 1024)}),
    'car-wheels': ('covered_car', '_wheel_', {'rubber': ('', (3000, 900, 200), 256)}),
    'flowers-a': ('flower_gazania', '_[fgh]_', {'leaves': ('', (5200, 2000, 700, 160), 512)}),
    'flowers-b': ('periwinkle_plant', '_0[12]_', {'leaves': ('', (6500, 2600, 800, 180), 512)}),
}
# The materials whose texture cuts their leaves out.
CUTOUT = {'potted_plant_01_leaves', 'potted_plant_02_leaves', 'periwinkle_plant'}
# A clump's pieces stand side by side in their file, so each one moves to its place in the clump.
CLUMP = {'flowers-a': 0.16, 'flowers-b': 0.13}
# The turn about the up axis, in degrees, that points each seat's front along glTF's +z. These forms
# also move so that their middle stands over the origin.
CENTERED = {'cafe-table': 0, 'cafe-chair': 180 - 13.91, 'door-chair': 0, 'bench': 0, 'pot': 0,
            'box': 0, 'barrel': 0, 'crate': 0}
# The scans whose varnished wood goes gray and pale, as it does after some summers in the sun.
WEATHERED = ('cafe-table', 'cafe-chair')
# The scans whose dark cloth takes the pale tone of sun-bleached linen.
BLEACHED = ('car-cloth',)
# The largest side of a normal map, in texels.
NORMAL_SIDE = 512
# The most that a leaf grows when it stands for the leaves that a lower level drops.
WIDEST_LEAF = 3.0


def raw_folder():
    args = sys.argv[sys.argv.index('--') + 1:]
    if '--raw' not in args:
        raise SystemExit('Give the folder of the Poly Haven models: --raw <folder>')
    return os.path.abspath(args[args.index('--raw') + 1])


def triangles_of(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def imported(path, pieces):
    """The model's mesh objects whose names match, in the scene's own frame, with the rest removed."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path)
    bpy.context.view_layer.update()
    kept = []
    for o in [o for o in bpy.data.objects if o not in before]:
        if o.type == 'MESH' and re.search(pieces, o.name.split('.')[0]):
            kept.append(o)
        else:
            bpy.data.objects.remove(o)
    for o in kept:
        o.data = o.data.copy()
        o.data.transform(o.matrix_world)
        o.parent = None
        o.matrix_world = Matrix.Identity(4)
    return kept


def gathered(objects, spread):
    """Moves a clump's pieces from their row to a ring around the origin."""
    for k, o in enumerate(objects):
        co = np.empty(len(o.data.vertices) * 3, np.float32)
        o.data.vertices.foreach_get('co', co)
        co = co.reshape(-1, 3)
        middle = (co.min(0) + co.max(0)) / 2
        turn = 2 * np.pi * k / len(objects) + 0.4
        co[:, 0] += np.cos(turn) * spread - middle[0]
        co[:, 1] += np.sin(turn) * spread - middle[1]
        o.data.vertices.foreach_set('co', co.ravel())


def centered(objects, turn):
    """Turns a form about the up axis and moves its middle over the origin."""
    points = []
    for o in objects:
        o.data.transform(Matrix.Rotation(np.radians(turn), 4, 'Z'))
        co = np.empty(len(o.data.vertices) * 3, np.float32)
        o.data.vertices.foreach_get('co', co)
        points.append(co.reshape(-1, 3))
    points = np.concatenate(points)
    middle = (points.min(0) + points.max(0)) / 2
    size = points.max(0) - points.min(0)
    high = points[points[:, 2] > points[:, 2].max() * 0.8] - middle
    print(f'ISLAND-OBJECTS size {size[0]:.3f} by {size[1]:.3f}, {size[2]:.3f} high, '
          f'top {"behind" if high[:, 1].mean() > 0 else "before"} the middle by {abs(high[:, 1].mean()):.2f}')
    for o in objects:
        o.data.transform(Matrix.Translation((-middle[0], -middle[1], 0)))


def weathered(mat):
    """Fades the wood's orange varnish toward a gray brown, and leaves its dark iron as it is."""
    for node in mat.node_tree.nodes:
        if node.type != 'TEX_IMAGE' or not node.image or '_diff' not in node.image.name:
            continue
        image = node.image
        if image.get('weathered'):
            continue
        image['weathered'] = True
        px = np.array(image.pixels[:], np.float32).reshape(-1, 4)
        light = px[:, :3] @ np.array([0.3, 0.59, 0.11], np.float32)
        wood = np.clip((px[:, 0] - px[:, 2]) * 5, 0, 1)[:, None]
        gray = light[:, None] * np.array([1.02, 0.92, 0.78], np.float32)
        px[:, :3] = np.clip(px[:, :3] * (1 - 0.88 * wood) + gray * 0.88 * wood, 0, 1)
        image.pixels[:] = px.ravel()
        image.update()
        image.pack()


def bleached(mat):
    """Turns a dark cloth into pale linen, and keeps its folds' and stains' light and dark."""
    for node in mat.node_tree.nodes:
        if node.type != 'TEX_IMAGE' or not node.image or '_diff' not in node.image.name:
            continue
        # Other parts of the scan keep the image as it is.
        image = node.image = node.image.copy()
        px = np.array(image.pixels[:], np.float32).reshape(-1, 4)
        light = px[:, :3] @ np.array([0.3, 0.59, 0.11], np.float32)
        tone = np.clip(light / max(1e-3, float(np.median(light))), 0.3, 1.7) ** 0.45
        px[:, :3] = np.clip(tone[:, None] * np.array([0.71, 0.67, 0.58], np.float32), 0, 1)
        image.pixels[:] = px.ravel()
        image.update()
        image.pack()


def part_of(objects, wanted, name):
    """One object of the faces that wear the materials that `wanted` matches, or None."""
    copies = []
    for o in objects:
        slots = [k for k, m in enumerate(o.data.materials) if m and re.search(wanted, m.name.split('.')[0])]
        if not slots:
            continue
        copy = o.copy()
        copy.data = o.data.copy()
        bpy.context.scene.collection.objects.link(copy)
        if len(o.data.materials) > 1:
            bm = bmesh.new()
            bm.from_mesh(copy.data)
            others = [f for f in bm.faces if f.material_index not in slots]
            bmesh.ops.delete(bm, geom=others, context='FACES')
            for f in bm.faces:
                f.material_index = 0
            bm.to_mesh(copy.data)
            bm.free()
            mat = o.data.materials[slots[0]]
            copy.data.materials.clear()
            copy.data.materials.append(mat)
        if len(copy.data.polygons):
            copies.append(copy)
    if not copies:
        return None
    # The pieces share one material slot, so the part exports as one primitive.
    for copy in copies[1:]:
        copy.data.materials[0] = copies[0].data.materials[0]
    bpy.ops.object.select_all(action='DESELECT')
    for copy in copies:
        copy.select_set(True)
    bpy.context.view_layer.objects.active = copies[0]
    if len(copies) > 1:
        bpy.ops.object.join()
    made = bpy.context.view_layer.objects.active
    made.name = made.data.name = name
    return made


def reduced(obj, triangles, name):
    """A copy with at most `triangles`, which keeps its texture coordinates."""
    copy = obj.copy()
    copy.data = obj.data.copy()
    copy.name = copy.data.name = name
    bpy.context.scene.collection.objects.link(copy)
    count = triangles_of(copy)
    if count > triangles:
        mod = copy.modifiers.new('reduce', 'DECIMATE')
        mod.ratio = triangles / count
        bpy.context.view_layer.objects.active = copy
        bpy.ops.object.modifier_apply(modifier=mod.name)
    if triangles_of(copy) > triangles * 1.1:
        thinned(copy, triangles)
    return copy


def thinned(obj, triangles):
    """Keeps an even share of the loose pieces, such as leaves, and widens them to cover the rest.

    A decimation joins no loose pieces, so a crown of small leaves stops far above its count. The
    kept leaves grow about their own middle, so that the crown keeps the cover that it has from
    afar.
    """
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    seen, pieces = set(), []
    for face in bm.faces:
        if face in seen:
            continue
        piece, edge = [], [face]
        seen.add(face)
        while edge:
            f = edge.pop()
            piece.append(f)
            for v in f.verts:
                for g in v.link_faces:
                    if g not in seen:
                        seen.add(g)
                        edge.append(g)
        pieces.append(piece)
    keep = triangles / sum(len(f.verts) - 2 for f in bm.faces)
    grow = min(WIDEST_LEAF, keep ** -0.5)
    order = np.random.default_rng(3).permutation(len(pieces))
    drop, left = [], triangles
    for k in order:
        size = sum(len(f.verts) - 2 for f in pieces[k])
        if size > left:
            drop += pieces[k]
            continue
        left -= size
        verts = {v for f in pieces[k] for v in f.verts}
        middle = sum((v.co for v in verts), Vector()) / len(verts)
        for v in verts:
            v.co = middle + (v.co - middle) * grow
    bmesh.ops.delete(bm, geom=drop, context='FACES')
    bm.to_mesh(obj.data)
    bm.free()


def sized(mat, side):
    """Sizes the material's textures: roughness and metalness change slowly, so theirs are half.

    A large part, such as the church's door, is seen from farther off than a pot by a doorstep, so
    its relief stops at the size of a small part's.
    """
    for node in mat.node_tree.nodes:
        if node.type != 'TEX_IMAGE' or not node.image:
            continue
        name = node.image.name
        wide = side
        if '_arm_' in name or '_rough' in name:
            wide = min(side, NORMAL_SIDE) // 2
        elif '_nor_' in name:
            wide = min(side, NORMAL_SIDE)
        if not node.image.has_data:
            node.image.pixels[0]
        if node.image.size[0] > wide:
            node.image.scale(wide, wide)
            node.image.pack()


def main():
    out, _ = arguments('island-objects.py')
    raw = raw_folder()
    everything, levels, masked, sides = [], {}, set(), {}
    for model, (scan, pieces, parts) in MODELS.items():
        objects = imported(os.path.join(raw, scan, f'{scan}.gltf'), pieces)
        if not objects:
            raise SystemExit(f'{scan} has no piece like {pieces}')
        if model in CLUMP:
            gathered(objects, CLUMP[model])
        if model in CENTERED:
            print(f'ISLAND-OBJECTS {model}')
            centered(objects, CENTERED[model])
        for part, (wanted, counts, side) in parts.items():
            whole = part_of(objects, wanted, f'{model}-{part}-whole')
            if whole is None:
                raise SystemExit(f'{scan} has no material like {wanted}')
            mat = whole.data.materials[0]
            source = mat.name.split('.')[0]
            mat.name = f'{model}-{part}'
            if source in CUTOUT:
                masked.add(mat.name)
            sides[mat] = side
            for attribute in list(whole.data.color_attributes):
                whole.data.color_attributes.remove(attribute)
            name = f'{model}-{part}'
            made = [reduced(whole, count, name if k == 0 else f'{name}-{k}')
                    for k, count in enumerate(counts)]
            # A gap shows in a solid part's outline however small its share of the surface is, while a
            # few leaves that move far do not show.
            share = 0.95 if source in CUTOUT or model in CLUMP else None
            errors = []
            for low in made[1:]:
                found = level_error(low, made[0], share=share)
                errors.append(max(errors[-1] + 0.0005 if errors else 0.0005, found))
            levels[name] = tuple(errors)
            print(f'ISLAND-OBJECTS {name}: {triangles_of(whole)} to '
                  f'{[triangles_of(o) for o in made]}, errors {levels[name]}')
            everything += made
            bpy.data.objects.remove(whole)
        for o in objects:
            bpy.data.objects.remove(o)
    # Two models of one scan read its images again, so the images take their size last.
    for mat, side in sides.items():
        sized(mat, side)
        if mat.name.rsplit('-', 1)[0] in WEATHERED:
            weathered(mat)
        if mat.name.rsplit('-', 1)[0] in BLEACHED:
            bleached(mat)
    rounded(everything)
    export(os.path.join(out, 'objects.glb'), everything, masked, levels)
    size = os.path.getsize(os.path.join(out, 'objects.glb'))
    print(f'ISLAND-OBJECTS objects.glb: {size / 1e6:.2f} MB')


main()
