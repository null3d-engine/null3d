//! The render graph, passes, materials and the post-processing chain.
//!
//! - `ao`: ambient occlusion, which counts each depth sample as a thin slab and darkens the ambient
//!   light of the camera's opaque pass
//! - `arrays`: meshes from arrays, with normals and tangents computed as three.js computes them
//! - `background`: what the camera's view draws behind every object: a texture, an environment, a
//!   cube map or three.js's sky
//! - `bloom`: light that spreads from the scene's brightest parts, as three.js's UnrealBloomPass
//!   spreads it: a bright pass and five blurred levels that the final pass adds
//! - `camera`: perspective and orthographic lenses with reversed depth, and view matrices
//! - `cells`: grid-cell culling, which both frame builders share: still objects in cell order, a
//!   box per cell, and the cells each view can see
//! - `compute`: compute passes, which run a sketch's WGSL into a storage texture that materials,
//!   effects and passes sample in the same frame
//! - `cpu_culled`: the WebGL2 frame builder, with culling on the job workers and an index list per
//!   view
//! - `debug_lines`: the lines that a sketch draws for one frame, and the pass that draws them
//! - `debug_view`: the debug views, which draw every mesh with one debug shading in place of its
//!   material's
//! - `dof`: depth of field, a camera lens's blur by distance from the focus, with the near and far
//!   fields apart, as three.js's BokehPass draws it in intent
//! - `exposure`: automatic exposure, which adapts the picture to the scene's brightness from a
//!   meter on the GPU, as an eye or a camera does
//! - `environment`: the scene's environment map, which standard materials reflect and take
//!   diffuse light from, and its part of each frame's uniform block
//! - `final_pass`: the pass that tone maps the HDR scene color into the canvas, and grades it
//! - `fog`: the scene's fog, by distance, height and sun glow, and its part of each frame's uniform
//!   block
//! - `frame`: what every frame builder shares: its input, the scene settings, the per-parity lists
//! - `frame_data`: the per-frame uniform block the shaders read
//! - `frame_graph`: the engine's passes on the render graph, and the recording of its plan
//! - `geometry`: generators with three.js's parameters and vertex order
//! - `grading`: color grading through a 3D lookup table, and the vignette, as three.js's LUTPass
//!   and VignetteShader draw them in the final pass
//! - `gpu_driven`: the WebGPU frame builder, with GPU culling and a prerecorded bundle per view
//! - `graph`: the render graph, which orders declared passes and plans their render passes and
//!   textures
//! - `levels`: levels of detail, simpler meshes that a mesh draws in its place where its error
//!   covers less than a threshold of pixels on the screen
//! - `light_grid`: the clusters of a view, and the point and spot lights that reach each one
//! - `materials`: the material table
//! - `meshes`: mesh storage for both GPU paths
//! - `mirror`: planar reflections: the camera's view mirrored across a plane, with the plane as its
//!   near plane
//! - `motion`: motion vectors: each pixel's surface's motion since the last frame, from the motion
//!   pass, which draws the moving objects, and the motion debug view
//! - `motion_blur`: the streaks that moving things leave while the camera's shutter is open
//! - `occlusion`: the camera's blockers for software occlusion culling on the WebGL2 path
//! - `outline`: a crisp line around the objects that the sketch outlines: a mask of the outlined
//!   objects, from which the final pass draws the line
//! - `output`: the output transform: the scene color's target, exposure and tone mapping
//! - `parallel_record`: draw lists recorded in chunks on the job workers, joined in chunk order
//! - `pipelines`: the render pipeline cache, by the key of everything that sets a pipeline apart
//! - `screen`: the screen texture that ambient occlusion, contact shadows, capsule shadows,
//!   screen-space reflections and the bounce light share
//! - `shadow_tiles`: the tiles of the point and spot lights' shadow atlas, and when each draws
//! - `shadows`: the cascades of a directional light's shadows, fitted to the camera's view
//! - `skinning`: skinned objects' bounds from their poses, the joint matrix texture, and the
//!   vertex format of skinned vertices, which both frame builders share
//! - `sorted`: the objects of the transparent pass, which blend or let light through, culled and
//!   sorted back to front
//! - `subsurface`: the subsurface blur of skin: a skin pass of the objects whose material has a
//!   scatter radius, and two separable steps that spread their diffuse light with Burley's profile
//! - `textures`: texture arrays, their samplers and bind groups, and uploads under a byte budget
//! - `transmission`: the copy of the camera's opaque color with a mip chain, which surfaces that
//!   let light through sample, as three.js's transmission does
//! - `view`: views, each a camera, a layer mask and a target, culled on its own

// Code that runs only when the page asks for it, such as a verdict's checks, builds for size.
// The pinned nightly still needs this feature named, and a newer one, where it is stable, warns that
// it does not. Drop both lines when the pin in rust-toolchain.toml moves past 1.101.
#![allow(stable_features)]
#![feature(optimize_attribute)]

pub mod accumulate;
pub mod ao;
pub mod arrays;
pub mod background;
pub mod bloom;
pub mod bounce;
pub mod camera;
mod canvas_passes;
pub mod capsule;
mod caster_shapes;
mod cells;
pub mod chunk_list;
mod cloud_history;
pub mod cloud_layers;
pub mod cloud_noise;
pub mod cloud_shadow;
pub(crate) mod cloud_stores;
mod clouded_light;
pub mod compute;
pub mod cpu_culled;
mod data_texture;
pub mod debug_lines;
pub mod debug_view;
mod depth_copy;
pub mod dfg;
pub mod dof;
mod draw_ranges;
pub mod effects;
pub mod environment;
pub mod exposure;
pub mod feature_instances;
mod final_pass;
pub mod fog;
pub mod fog_volume;
pub mod frame;
pub mod frame_data;
pub mod frame_graph;
mod frame_step;
pub(crate) mod fullscreen;
pub mod geometry;
pub mod gpu_driven;
pub mod grading;
pub mod graph;
mod id_table;
pub mod land_shadow;
pub mod levels;
pub mod light_grid;
pub mod light_tables;
pub mod local_exposure;
pub mod materials;
pub mod meshes;
pub mod mirror;
pub mod moment;
pub mod morph;
pub mod motion;
pub mod motion_blur;
pub mod object_ranges;
pub mod occlusion;
pub mod offset_alloc;
pub mod outline;
pub mod output;
pub mod overlay;
pub mod parallel_record;
pub mod particles;
pub mod patches;
pub mod physical_sky;
pub mod physical_sky_light;
pub mod pick;
pub mod piece_check;
pub mod pieces;
pub mod pipelines;
pub mod probe_grid;
pub mod probes;
pub mod queries;
pub mod readback;
pub mod scope;
mod screen;
pub mod shadow_memory;
pub mod shadow_tiles;
pub mod shadows;
mod shared_ids;
pub mod sight;
mod single_layer;
pub mod skinning;
mod sky_light;
pub mod sky_maps;
pub mod sorted;
pub mod ssr;
pub mod still;
pub mod still_shadows;
pub mod subsurface;
mod sun_reach;
mod switches;
pub mod taa;
pub mod textures;
pub mod tone_mask;
mod transmission;
mod triangle_pass;
pub mod vertex_draws;
pub mod view;
mod view_copy;
mod weighted;
