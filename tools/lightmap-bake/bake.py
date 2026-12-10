"""Bakes a tiny light map with Cycles, for the engine's test fixture.

Run it with Blender 5.3 or newer, headless:

    blender --background --python tools/lightmap-bake/bake.py -- <output folder>

It writes `radiance.exr`, a 32-bit OpenEXR of the light that falls on a white floor, and
`model.gltf`, the floor and its light map coordinates. The EXR holds scene-linear radiance, not a
display-encoded value: the script saves the bake buffer itself, so a reader that takes the file's
values as linear gets the light that the bake measured. The light stands over one corner of the floor,
so the brightest texel is at that corner's texture coordinates. That makes the fixture prove the row
order that the encoder reads: the first payload row is the row a glTF mesh samples at v = 0.

The bake uses Cycles' DIFFUSE pass with direct light only and the surface colour left out, so the
EXR holds the light rather than the light times the material. The material is a white diffuse BSDF,
the image is 32 x 32, and the bake margin is 4 texels. The encoder fills the texels outside the
chart with zero, so the engine's loader pads the chart at load.

CI has no Blender. The fixture and its encoded file are committed, and a unit test re-encodes the
committed EXR and compares the payload. Run this script again only to make a new fixture.
"""

import os
import sys

import bpy

args = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
if len(args) != 1:
    raise SystemExit("usage: blender --background --python tools/lightmap-bake/bake.py -- <output folder>")
output = os.path.abspath(args[0])
os.makedirs(output, exist_ok=True)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
scene.cycles.device = "CPU"
scene.cycles.samples = 64
scene.cycles.use_denoising = False
scene.cycles.seed = 0

# The floor: a 2 m plane in Blender's XY plane, with two UV maps. The light map reads the second
# set, as a glTF model reads TEXCOORD_1, and both sets cover the page in the same way.
bpy.ops.mesh.primitive_plane_add(size=2, location=(0, 0, 0))
floor = bpy.context.active_object
floor.name = "Floor"
mesh = floor.data
# The plane already has a UV map for its surface. The bake adds one more for the light map, so the
# glTF exporter writes them as TEXCOORD_0 and TEXCOORD_1.
render_uv = mesh.uv_layers[0] if mesh.uv_layers else mesh.uv_layers.new(name="UVMap")
light_uv = mesh.uv_layers.new(name="LightMap")
mesh.uv_layers.active = light_uv
light_uv.active_render = False
render_uv.active_render = True

# A white diffuse surface, so the bake holds the light alone.
material = bpy.data.materials.new("White")
material.use_nodes = True
nodes = material.node_tree.nodes
nodes.clear()
output_node = nodes.new("ShaderNodeOutputMaterial")
diffuse = nodes.new("ShaderNodeBsdfDiffuse")
diffuse.inputs["Color"].default_value = (1, 1, 1, 1)
material.node_tree.links.new(diffuse.outputs["BSDF"], output_node.inputs["Surface"])
floor.data.materials.append(material)

# One point light above a corner of the floor.
bpy.ops.object.light_add(type="POINT", location=(0.8, 0.8, 1.5))
light = bpy.context.active_object
light.data.energy = 200
light.data.shadow_soft_size = 0.02

# The bake's target image, 32 x 32 linear floats.
size = 32
image = bpy.data.images.new("Bake", width=size, height=size, alpha=False, float_buffer=True)
image.colorspace_settings.name = "Linear Rec.709"
texture = nodes.new("ShaderNodeTexImage")
texture.image = image
nodes.active = texture

# Cycles' DIFFUSE pass: direct light, no surface colour, so the texels hold light rather than
# light times albedo. The margin extends the island's edge into the space beside it.
bake = scene.render.bake
bake.use_selected_to_active = False
bake.margin = 4
bake.use_clear = True
bake.use_pass_direct = True
bake.use_pass_indirect = False
bake.use_pass_color = False
# The operator bakes the active, selected object in Object mode.
bpy.ops.object.select_all(action="DESELECT")
floor.select_set(True)
bpy.context.view_layer.objects.active = floor
bpy.ops.object.bake(type="DIFFUSE")

# Save the EXR at 32 bits, which keeps the light's range. The image holds linear radiance, and the
# file must hold those values as they are. Blender's plain image save runs the display transform, so
# the file would hold sRGB-encoded values that a reader takes for linear; save_render writes the
# buffer itself, and an EXR is scene-linear whatever the view transform is.
scene.render.image_settings.file_format = "OPEN_EXR"
scene.render.image_settings.color_mode = "RGB"
scene.render.image_settings.color_depth = "32"
scene.render.image_settings.exr_codec = "ZIP"
exr = os.path.join(output, "radiance.exr")
image.save_render(exr, scene=scene)

# Export the floor and both UV maps as one embedded glTF.
gltf = os.path.join(output, "model.glb")
bpy.ops.object.select_all(action="DESELECT")
floor.select_set(True)
bpy.context.view_layer.objects.active = floor
bpy.ops.export_scene.gltf(
    filepath=gltf,
    export_format="GLB",
    use_selection=False,
    export_apply=True,
    export_texcoords=True,
    export_normals=True,
    export_cameras=False,
    export_lights=True,
)

print(f"wrote {exr} and {gltf}")
