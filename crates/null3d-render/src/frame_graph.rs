//! The engine's passes on the render graph, which both frame builders declare the same way, and
//! the recording of a compiled plan: the canvas size, the plan's textures, and its render and
//! compute passes.
//!
//! # The passes
//!
//! Each view has an opaque pass, a scene pass that draws the view's objects. The camera's opaque
//! pass draws into the scene color and depth, and another view's into color and depth targets of
//! its own. On WebGPU each view also has a culling pass, a compute pass that fills the view's
//! compacted instances and indirect draws, which its opaque pass reads. On WebGL2 the job workers
//! cull each view before the frame records, so that graph has no culling passes.
//!
//! With two-phase occlusion culling on WebGPU, each camera view culls twice before its opaque pass
//! (see [`crate::gpu_driven`]). Its culling pass keeps the objects that drew in the view's last
//! frame, and its occluders' pass draws their depth alone into a depth target of its own. A compute
//! pass builds the view's depth pyramid from that depth, and the late culling pass tests every
//! object in view against the pyramid. The opaque pass then draws what the late pass kept, as it
//! does without occlusion culling, so its targets never leave tile memory between passes. The
//! occluders' pass reads the compacted instances as the first culling pass leaves them, before the
//! late pass writes them again. With the depth prepass too, the prepass reads what the late pass
//! kept, so it runs after it.
//!
//! With the depth prepass, a depth prepass comes before each view's opaque pass. It creates the
//! view's depth and draws the opaque objects' depth into it, and the opaque pass then writes into
//! that depth (see [`crate::pipelines`]). Both draw in one render pass, which has the color from
//! the start. The prepass is fixed when the builder starts.
//!
//! A builder that binds a shadow map keeps one texture array for it (see [`crate::shadows`]),
//! which every opaque pass samples. While a directional light casts shadows, each cascade has a
//! shadow pass that draws the casters' depth into its layer of the array, and on WebGPU a culling
//! pass of its own before it. Without shadows the array is one texel of one layer, which no pass
//! draws, so the scene's bindings stay the same.
//!
//! The same builder keeps a second texture array, the shadow atlas of point and spot lights (see
//! [`crate::shadow_tiles`]), which every opaque pass samples too. Each layer of the atlas is a
//! tile, with a shadow pass and on WebGPU a culling pass of its own. A tile keeps its depth from
//! frame to frame, and draws only in frames that need it: the recording skips the render pass of
//! each other tile, and the graph does not compile again.
//!
//! The debug lines pass draws the lines that the sketch drew (see [`crate::debug_lines`]) into the
//! scene color and depth, after the camera's opaque pass and in its render pass. It is on only in
//! frames with lines, so the plan of a frame without them has no such pass.
//!
//! Each view has a transparent pass too, which draws the view's blended objects back to front
//! (see [`crate::sorted`]) over its opaque objects and the debug lines, in the same render pass.
//! The transparent passes are on only while some object blends or lets light through.
//!
//! While some object lets light through, the transmission copy pass comes between the camera's
//! opaque pass and its transparent pass (see [`crate::transmission`]). It reads the scene color as
//! the opaque pass and the debug lines leave it, and draws it into the first level of a target
//! with a whole chain of mip levels. After its render pass the frame makes the other levels, and
//! the camera's transparent pass reads the target. The opaque pass and the transparent pass then
//! draw in two render passes, so the scene's targets leave tile memory between them, and a
//! multisampled scene color resolves at the end of each. Nothing of it runs while no object lets
//! light through.
//!
//! While some object is a decal, the decal pass comes right after the camera's opaque pass (see
//! [`crate::sorted`]). It reads the scene depth as the opaque pass leaves it, so it draws in a
//! render pass of its own, with the scene color as its only target, before the debug lines, the
//! transmission copy and the transparent pass. Each decal shades the opaque surfaces inside its
//! box and blends over them. While some layers take no decals, the decal redraw pass then draws the
//! camera's opaque objects on those layers again, over their own pixels. Nothing of it runs while
//! no object is a decal.
//!
//! Two passes can take the scene color to the canvas, and the scene color's format and the
//! anti-aliasing mode pick one (see [`crate::output`]). On the HDR path the final pass samples the
//! scene color, which holds exposed color, and draws the canvas: it applies the tone mapping, and
//! encodes the color. On the 8-bit path the scene shaders did that already. With MSAA the resolve pass runs
//! instead: the render pass that draws the scene resolves its multisampled color straight into
//! the canvas, with no pass, copy or target of its own. With one sample, or while the render scale
//! can drop below the whole canvas, the final pass copies the scene color into the canvas. In the
//! FXAA mode the final pass smooths edges on either path.
//!
//! On the HDR path, the sketch's custom effects come after the transparent passes (see
//! [`crate::effects`]): one full-screen pass each, in the sketch's order, each reading the color
//! that the pass before it left and creating a target of its own. Bloom's first step and the final
//! pass then read the last effect's target in place of the scene color. An effect that reads the
//! scene's depth reads it after every pass that draws it. The passes are declared again when the
//! number of effects or their depth reads change.
//!
//! On the HDR path, bloom's passes come between the transparent passes and the final pass (see
//! [`crate::bloom`]): a step down into each level of its mip chain, the first from the scene
//! color, then a step up into each level but the last, which blends the level below into it. The
//! final pass then runs in its bloom build, which reads the base level too. They are declared only
//! while bloom draws, so a frame without bloom has none of their targets. The governor's step
//! leaves the plan as it is: the recording skips the render passes of the levels that the frame
//! drops. The 8-bit path has no bloom: its scene color holds display color, which no longer knows
//! how bright a pixel was.
//!
//! While the sketch turns outlines on and some object is outlined, the outline passes come after
//! the transparent passes (see [`crate::outline`]). On WebGPU a culling pass culls the outlined
//! objects for the outline view. The mask pass draws them into the outline mask, with the scene's
//! depth as its depth target, so the scene's render pass stores the depth for it. The final pass
//! then runs in a declaration that reads the mask too, and draws the line from it. There is one
//! such declaration for each build of the final pass, and the frame switches on the one that it
//! needs. The outline passes and the mask are off while nothing is outlined, and on every path the
//! final pass then runs as it did.
//!
//! While some object's material has a scatter radius and the quality setting gives the subsurface
//! blur taps, on the HDR path, the subsurface passes come after the outline's (see
//! [`crate::subsurface`]). On WebGPU a culling pass culls those objects for the subsurface view.
//! The skin pass draws them into a target and a depth of their own, of one sample, with the
//! camera's lights. The across step blurs that target into one of its own, and the down step adds
//! the blurred light less the sharp light to a copy of the scene color, which the custom effects,
//! depth of field, bloom and the final pass then read in its place. They are declared only while
//! the blur draws, once its steps' pipelines are built.
//!
//! While the sketch turns ambient occlusion on, the camera's view has three ambient occlusion
//! passes between its depth prepass and its opaque pass (see [`crate::ao`] and, for the features that
//! share its target, [`crate::screen`]), and the prepass runs
//! for every view even where the builder started without it. The first reads the scene depth as
//! the prepass leaves it, before the opaque pass draws into it again, so the prepass and the
//! opaque pass draw in two render passes. Each step draws into a target of its own at half the
//! render size, and the camera's opaque pass reads the last one. They are declared only while
//! ambient occlusion is on, on either path, since it needs no HDR color.
//!
//! While a pass reads the motion target, which in development builds the motion debug view does,
//! the motion passes come after the transparent passes (see [`crate::motion`]). On WebGPU a culling
//! pass culls the moving objects for the motion view. The motion pass draws them into the motion
//! target, at the scene's samples, with the scene's depth as its depth target, so the scene's
//! render pass stores the depth for it. The motion debug view's step then reads the target, which
//! resolves into one sample, and the scene depth, and draws over the scene color. Where the device
//! cannot draw the motion target, the step reads a blank texture in its place, and shows the
//! camera's motion alone.
//!
//! While the sketch turns automatic exposure on, on the HDR path, the meter's steps run just
//! before the final pass's render pass (see [`crate::exposure`]). They read the color that the
//! final pass reads and write the exposure's texel, which the final pass then multiplies the color
//! by. They are no passes of the graph: the meter owns its small targets, which keep its state
//! from frame to frame, and the frame records its steps itself, as it records the transmission
//! copy's mip levels. Until the meter's pipelines are built, the final pass keeps the camera's
//! exposure.
//!
//! The final pass also grades the canvas color with a color grading table and the vignette (see
//! [`crate::grading`]). Both work on display color, so they draw on the 8-bit path too: while the
//! sketch sets either, the final pass runs there in place of the resolve pass, as it does while
//! the render scale can drop.
//!
//! # Render scale
//!
//! Passes of a relative size draw into the top-left corner of their targets at the render scale,
//! through the viewport and the scissor. The targets keep the canvas's size, so a new scale makes
//! no texture. Below the whole canvas the final pass draws in two steps: the first draws the
//! corner's display color into the same corner of its own target, and the second scales that up
//! to the whole canvas.
//!
//! Targets that live within one render pass, such as the multisampled color and the depth, take
//! the transient attachment usage where the device offers it, so a tile-based GPU can keep them in
//! tile memory. Every target that no later pass reads is discarded at the end of its render pass.
//!
//! # Recording
//!
//! The graph compiles only after its passes change, and walking its plan allocates nothing. A
//! frame records its uploads first, the final pass's settings among them. [`FrameGraph::record`]
//! then begins each render or compute pass of the plan, records the final pass, lets the builder
//! record the commands of each other declared pass in it, and ends it. A compute pass whose passes
//! record nothing is left out.
//!
//! A pass draws into one layer of an array target through a view of that layer. The draw lists
//! make a view of each layer beside each such texture of the plan, with ids of their own after the
//! textures' ids.

use std::borrow::Cow;
use std::ops::Range;

use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, format, layout as bind_layout, pass_flags, permutation, resource_kind,
    texture_usage, view,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::accumulate::{self, StillView};
use crate::bloom::{BLOOM_LEVELS, BloomFrame, declared_levels};
use crate::camera::Mat4;
use crate::canvas_passes::{
    CanvasIds, CanvasInputs, CanvasPasses, CanvasStep, OUTPUT_COLOR, Outputs,
};
use crate::capsule::Capsules;
use crate::cloud_history::{CloudFrame, CloudPasses, CloudSteps, HISTORIES, MIRRORS, MirrorClouds};
use crate::compute::{ComputePassIds, ComputePasses};
use crate::depth_copy::DEPTH_COPY;
use crate::dof::DOF_COLOR;
use crate::effects::{
    Effect, EffectBloom, EffectChain, EffectIds, EffectJoins, MAX_EFFECTS, PostInput,
};
use crate::final_pass::{FinalInputs, FoldInputs, OutlineInputs};
use crate::fog_volume::FOG_COLOR;
use crate::frame::{CanvasOutput, RecordError, SceneSettings, UploadArena};
use crate::frame_data::FrameUniform;
use crate::frame_step::{
    FinalStep, FrameStep, PlanStamp, StepDevice, StepId, StepIds, StepInput, StepSlot, StepView,
    Steps,
};
use crate::fullscreen::{FallbackStates, FullscreenIds, FullscreenPasses, PassInputs};
use crate::grading::Grading;
use crate::graph::{
    CANVAS, GraphError, LoadOp, Pass, PassId, PassKind, Plan, PlannedTexture, RenderGraph,
    RenderScale, ResourceId, Size, Step, StepKind, StoreOp, Surface, Target,
};
use crate::id_table::IdRow;
use crate::moment::{self, MOMENT_RESOLVED};
use crate::motion::{self, JumpTest, MotionFrame, MotionIds, MotionView, MotionViewTargets};
use crate::motion_blur::{self, Areas};
use crate::outline::{self, Outline, OutlineMask};
use crate::output::{Output, SceneColor};
use crate::pick;
use crate::pipelines::{BuildsAhead, PassTargets, PipelineCache, Prepass};
use crate::scope;
use crate::screen::{self, Screen, ScreenFrame, ScreenIds, ScreenInput, ScreenPlan, ScreenStep};
use crate::shadow_tiles;
use crate::shadows::{CascadeDepth, MAX_CASCADES, ShadowFrame};
use crate::single_layer;
use crate::subsurface;
use crate::switches::Builds;
use crate::taa;
use crate::transmission::{self, TransmissionCopy, TransmissionIds};
use crate::triangle_pass::set_corner;
use crate::view::{
    CanvasRect, Compute, Fullscreen, MAX_VIEWS, PassSource, View, ViewId, ViewNames,
    views_before_scene,
};
use crate::view_copy::{ViewCopies, ViewCopyIds};
use crate::weighted;

/// A texture of the plan as the draw lists made it: its plan, the size it was made at, and for a
/// multisampled target, whether it resolved into the canvas.
pub(crate) type MadeTexture = (PlannedTexture, (u32, u32), bool);

/// The format of the scene's depth targets.
pub(crate) const DEPTH_FORMAT: u32 = format::DEPTH32_FLOAT;
/// The format of the bounce light's surface term, which the depth prepass writes.
pub(crate) const MASK_FORMAT: u32 = format::R8_UNORM;

/// The GPU object ids that a frame builder gives its graph: its textures take ids from
/// `first_texture` on, and the final pass has its own.
#[derive(Clone, Copy, Debug)]
pub(crate) struct GraphIds {
    pub(crate) first_texture: u32,
    /// The passes that take the scene color to the canvas.
    pub(crate) canvas: CanvasIds,
    /// The objects of the features that share the screen texture.
    pub(crate) screen: ScreenIds,
    pub(crate) effects: EffectIds,
    pub(crate) fullscreen: FullscreenIds,
    /// The GPU objects of the compute passes.
    pub(crate) compute: ComputePassIds,
    /// The objects of each feature that the graph records through [`FrameStep`].
    pub(crate) steps: StepIds,
    /// The copies of views' images into their targets, which only WebGPU makes.
    pub(crate) view_copy: ViewCopyIds,
    /// The copy of the camera's opaque color that surfaces which let light through sample.
    pub(crate) transmission: TransmissionIds,
    /// The motion debug view's step.
    pub(crate) motion: MotionIds,
    /// The first of two bind groups for custom materials that read the scene's depth: the blank
    /// texel, then the copy of the camera's opaque depth.
    pub(crate) material_scene: u32,
    /// The texel that a material's scene group binds in place of the copy while the frame makes
    /// none.
    pub(crate) blank_scene_depth: u32,
}

impl GraphIds {
    /// Takes the ids of the graph's objects and of every pass that it records from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            first_texture: ids.textures(PLAN_TEXTURE_IDS),
            canvas: CanvasIds::take(ids),
            screen: ScreenIds::take(ids),
            effects: EffectIds::take(ids),
            fullscreen: FullscreenIds::take(ids),
            compute: ComputePassIds::take(ids),
            steps: StepIds::take(ids),
            view_copy: ViewCopyIds::take(ids),
            transmission: TransmissionIds::take(ids),
            motion: MotionIds::take(ids),
            material_scene: ids.groups(2),
            blank_scene_depth: ids.textures(1),
        }
    }
}

/// The buffers that the culling passes read: the world matrices and the bucket tables, which the
/// frame uploads before its passes run.
pub(crate) const OBJECTS: &str = "objects";
/// The camera's point and spot lights, which the frame uploads before its passes run.
const LIGHTS: &str = "lights";
/// The camera's light grid, which the light clustering pass fills on WebGPU.
const LIGHT_GRID: &str = "lightGrid";
/// The depth reduction that the next frame's light clustering fits its slices to.
const LIGHT_REDUCTION: &str = "lightReduction";
/// The camera's color target, which reaches the canvas.
pub(crate) const SCENE_COLOR: &str = "sceneColor";
/// The camera's depth target.
pub(crate) const SCENE_DEPTH: &str = "sceneDepth";
/// The most word ranges a frame's list marks for the still comparison: the accumulation's blend,
/// the two-step pass's first step and the final pass's commands, with room to spare.
const WORD_MARKS: usize = 8;

/// The shadow map: a depth texture array with one layer per cascade, kept between frames.
const SHADOW_MAP: &str = "shadowMap";
/// The still map: the shadow map's cascades with the casters that never move alone, whose layers
/// the cascades copy before they draw the others ([`crate::still_shadows`]).
const SHADOW_STILL: &str = "shadowStill";
/// The buffer of skinned vertices, which the skinning pass writes and the passes that draw skinned
/// meshes read.
const SKINNED: &str = "skinnedVertices";
/// Each cascade's culling pass, the buffer of its compacted instances and indirect draws, and its
/// shadow pass.
const SHADOW_CULLING: [&str; MAX_CASCADES] = [
    "ShadowCulling0",
    "ShadowCulling1",
    "ShadowCulling2",
    "ShadowCulling3",
];
const SHADOW_VISIBLE: [&str; MAX_CASCADES] = [
    "shadowVisible0",
    "shadowVisible1",
    "shadowVisible2",
    "shadowVisible3",
];
const SHADOW_CASCADES: [&str; MAX_CASCADES] = [
    "ShadowCascade0",
    "ShadowCascade1",
    "ShadowCascade2",
    "ShadowCascade3",
];
/// Each cascade's pass over its layer of the still map.
const STILL_CASCADES: [&str; MAX_CASCADES] = [
    "StillCascade0",
    "StillCascade1",
    "StillCascade2",
    "StillCascade3",
];
/// The outline view's culling pass on WebGPU, and the buffer of its compacted instances and
/// indirect draws.
const OUTLINE_CULLING: &str = "OutlineCulling";
const OUTLINE_VISIBLE: &str = "outlineVisible";
/// The outline mask, which the mask pass creates and the final pass reads. The tone mask marks its
/// blue channel.
const OUTLINE_MASK: &str = "outlineMask";
/// The tone view's culling pass on WebGPU, and the buffer of its compacted instances and indirect
/// draws.
const TONE_CULLING: &str = "ToneCulling";
const TONE_VISIBLE: &str = "toneVisible";
/// The pick's id pass, which draws the camera's opaque objects where the scene's depth leaves
/// them, and the target it creates, which the device resolves into one sample per pixel.
const PICK_PASS: &str = "Pick";
const PICK_IDS: &str = "pickIds";
/// The pass that copies the resolved ids whole, and the target that a copy reads into a buffer.
const PICK_RESOLVE_PASS: &str = "PickResolve";
const PICK_RESOLVED: &str = "pickResolved";
/// The motion view's culling pass on WebGPU, and the buffer of its compacted instances and
/// indirect draws.
const MOTION_CULLING: &str = "MotionCulling";
const MOTION_VISIBLE: &str = "motionVisible";
/// The motion pass, and the motion target that it draws into.
pub(crate) const MOTION_PASS: &str = "Motion";
pub(crate) const MOTION_TARGET: &str = "motionVectors";
/// The motion debug view's step.
const MOTION_VIEW_PASS: &str = "MotionView";
/// The pass that draws decals over the camera's opaque objects, from the scene's depth so far.
const DECALS_PASS: &str = "Decals";
/// The pass that draws the overlays over the finished picture, on the canvas.
const OVERLAYS_PASS: &str = "Overlays";
/// The pass that draws the objects that decals skip again, after the decal pass.
const DECAL_REDRAW_PASS: &str = "DecalRedraw";
/// The color target of the camera's depth prepass while ambient occlusion splits it from the
/// opaque pass, where [`PrepassColor::None`] does not leave it out. No pass reads it: it gives the
/// prepass's render pass the formats that its pipelines draw into, so each render pass ends without
/// storing it, and it can share a texture with the scene color, whose life starts after it.
const PREPASS_COLOR: &str = "prepassColor";
/// The depth prepass's surface term for the camera: the diffuse share of the surface at each lit
/// pixel, which the depth prepass writes beside its depth and the bounce light's gather reads. Each
/// other view writes its own, named after the view.
pub(crate) const SURFACE_MASK: &str = "surfaceMask";

/// How the depth prepass starts the stand-in color that it draws into and never writes, while a
/// screen step splits it from the opaque pass. A framebuffer that holds such a color and invalidates
/// it costs Safari's WebGL2 path time that follows the texture's size (WebKit bug 328158). All three
/// ways draw the same image, and the device run chose the depth-only framebuffer: keeping the color
/// and clearing it paid the whole charge, while no attachment at all paid a fifth of a millisecond
/// (D-269).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PrepassColor {
    /// Keeps the color attachment and starts it from what the texture holds, then invalidates it.
    /// The engine started this way before the device run, and a benchmark page measures it.
    Load,
    /// Keeps the color attachment and clears it. The run shows that the clear does not remove the
    /// charge, so the engine does not draw this way.
    Clear,
    /// Gives the prepass a depth-only framebuffer, with no color attachment at all.
    #[default]
    None,
}

impl PrepassColor {
    /// The way of the core's code, for the switch that a benchmark page sets. An unknown code
    /// takes the default.
    pub const fn from_code(code: u32) -> Self {
        match code {
            0 => PrepassColor::Load,
            1 => PrepassColor::Clear,
            _ => PrepassColor::None,
        }
    }
}

/// The shadow atlas of point and spot lights: a depth texture array with one layer per tile,
/// kept between frames.
const SHADOW_ATLAS: &str = "shadowAtlas";
/// The shadow tint map: a color texture array with one layer per cascade and per shadow tile,
/// kept between frames. Its layers hold the color that each shadow caster lets through.
const SHADOW_TINT: &str = "shadowTint";
/// The most texels on a side of a layer of the shadow tint map, whichever shadow maps the preset
/// gives.
const SHADOW_TINT_MAX: u32 = 1024;
/// Ids after the first texture's that the views of layers take: the plan's textures take the ones
/// below. It is also the most textures of a plan, and the most layers that its passes draw into. It
/// covers every view of a scene, each of a size of its own and with every texture that a view can
/// ask for: a view that shares no size shares no texture. An id that no texture takes costs a few
/// bytes in the tables of the thread that draws.
const LAYER_VIEWS: u32 = 512;
/// The ids of the textures' table that a graph may take from its first texture on: the plan's
/// textures, then the views of their layers.
pub(crate) const PLAN_TEXTURE_IDS: u32 = 2 * LAYER_VIEWS;
/// No views of layers: a texture that no pass draws into by layer.
const NO_VIEWS: u32 = u32::MAX;
/// The slot of no texture: a view whose target the draw lists have not made.
const NO_SLOT: u32 = u32::MAX;

/// The shadow passes of a directional light: its cascades, the texels on each side of each
/// cascade's layer, and the light's layer mask, which selects the casters.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct ShadowPasses {
    pub(crate) cascades: u32,
    pub(crate) map_size: u32,
    pub(crate) layers: u32,
    /// True while the cascades may keep their still casters in the still map. The shadow map then
    /// takes copies, also while no cascade has a layer, so the map stays when the layers come and go.
    pub(crate) keeps_still: bool,
    /// The cascades that have a layer in the still map, one bit each, whose layers follow one another
    /// there.
    pub(crate) kept: u32,
    /// The cascades that copy their layer of the still map in this frame, one bit each.
    pub(crate) copied: u32,
}

impl ShadowPasses {
    /// The passes of `shadow`'s frame.
    pub(crate) fn of(shadow: &ShadowFrame) -> Self {
        Self {
            cascades: shadow.cascades.count as u32,
            map_size: shadow.settings.map_size,
            layers: shadow.layers,
            keeps_still: shadow.keeps_still,
            kept: shadow.settings.kept,
            copied: shadow.still.copied,
        }
    }

    /// The layer of the still map that holds cascade `cascade`'s still casters, or `None` for a
    /// cascade that keeps none.
    fn still_layer(&self, cascade: u32) -> Option<u32> {
        let bit = 1 << cascade;
        (self.kept & bit != 0).then(|| (self.kept & (bit - 1)).count_ones())
    }
}

/// The tile passes of the shadow atlas: its tiles, and the texels on each side of each.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct TilePasses {
    pub(crate) tiles: u32,
    pub(crate) size: u32,
    /// The atlas's last tile while the sun names a hero, whose pass labels itself as the hero's.
    pub(crate) hero: Option<u32>,
}

/// The pass targets that the objects of the shadow, motion and pick passes sample, each as a mask
/// of view places. A material's vertex offset or surface function may read a texture that a
/// compute pass wrote in the same frame, and each pass that draws that material must run after the
/// pass that writes it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct DrawnViews {
    /// The targets that the shadow casters' materials sample.
    pub(crate) casters: u32,
    /// The targets that the moving objects' materials sample.
    pub(crate) motion: u32,
    /// The targets that the pickable objects' materials sample.
    pub(crate) pick: u32,
}

/// What a declared pass records.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Role {
    /// Lists the lights of each cluster of the camera's light grid on the GPU.
    LightClusters,
    /// Reduces the camera view's depth for the light clusters' fitted slices.
    LightDepth,
    /// Skins the skinned meshes that some view draws, on the GPU, into the skinned vertex buffer
    /// that the shadow and scene passes draw.
    Skin,
    /// Culls a view on the GPU into its compacted instances and indirect draws.
    Cull(ViewId),
    /// Draws the depth of a view's opaque objects, before its opaque pass shades them.
    Prepass(ViewId),
    /// Draws a view's opaque objects.
    Opaque(ViewId),
    /// Draws the depth of the objects that a camera view's first culling phase kept, for occlusion
    /// culling.
    Occluders(ViewId),
    /// Builds a camera view's depth pyramid from its occluders' depth, for occlusion culling.
    Pyramid(ViewId),
    /// Culls a camera view against its depth pyramid, for its opaque pass.
    LateCull(ViewId),
    /// Draws the depth of a shadow cascade's or a shadow tile's casters, by its view.
    Shadow(ViewId),
    /// Draws the color that a shadow cascade's or a shadow tile's casters let through, by its
    /// view.
    ShadowTint(ViewId),
    /// Keeps the highest casters of the shadow cascades that drew, a bit for each. The graph declares
    /// no pass of it: the builder records it once the frame's last cascade has drawn, in render
    /// passes of its own.
    SunReach(u32),
    /// Draws the depth of a shadow cascade's still casters into the still map, by its view.
    StillShadow(ViewId),
    /// Draws the frame's debug lines into the camera's view.
    DebugLines,
    /// Draws a view's blended objects, back to front, over its opaque ones.
    Transparent(ViewId),
    /// Draws the decals over the camera's opaque objects, from the scene's depth.
    Decals,
    /// Draws the camera's opaque objects on the layers that decals skip again, over the decals.
    DecalRedraw,
    /// Draws the camera's opaque objects into GPU picking's id target, from the scene's depth.
    Pick,
    /// Copies GPU picking's id target, which the device resolved, into the target that a copy
    /// reads.
    PickResolve,
    /// Resolves the scene color into the canvas on the 8-bit path. It records nothing: the color
    /// attachment of its render pass resolves.
    Resolve,
    /// Draws the outlined objects into the outline mask, from the outline view, and the objects
    /// whose material keeps its display color into its blue channel, from the tone view.
    OutlineMask,
    /// Draws the objects whose material has a scatter radius into the skin pass's target, from the
    /// subsurface view.
    SkinLight,
    /// A step of the features that share the screen texture. The graph records it itself.
    Screen(ScreenStep),
    /// A pass of the custom effects, a lone effect or a group, by its place among the effects'
    /// passes. The graph records it itself.
    Effect(u8),
    /// A pass of a feature that the graph records through [`FrameStep`], by its place. The builder
    /// records the binding of the camera's frame group for the passes that read it.
    Step(StepId, u8),
    /// A view's cloud step into one of its two histories: twice the place of the view among those
    /// that keep histories, the camera's first, plus the history from 0. The builder
    /// records. A frame draws the step of one history and leaves out the other.
    Clouds(u8),
    /// Copies a view's image into its target with its rows turned around, on WebGPU. The graph
    /// records it itself.
    ViewCopy(ViewId),
    /// Draws a full-screen pass of the sketch's WGSL into its view's target, by its view. The
    /// graph records it itself.
    Fullscreen(ViewId),
    /// Runs a compute pass of the sketch's WGSL into its view's target, by its view. The graph
    /// records it itself.
    Compute(ViewId),
    /// Copies the camera's opaque color into the first level of the target that surfaces which
    /// let light through sample. The graph records it, and the mip levels after its render pass.
    TransmissionCopy,
    /// Draws the moving objects into the motion target, from the motion view.
    Motion,
    /// Draws each pixel's motion as a color over the scene color, for the motion debug view. The
    /// graph records it itself.
    MotionView,
    /// A pass that takes the scene color to the canvas, beside the resolve pass. The graph records
    /// it itself.
    Canvas(CanvasStep),
    /// Draws the overlays over the finished picture, in the render pass that the final pass opened
    /// on the canvas, or in one of their own after a resolve.
    Overlays,
}

/// A name for a view's pass or resource: `camera` for the camera's view, and `other` followed by
/// the view's number for any other.
fn view_name(view: usize, camera: &'static str, other: &str) -> Cow<'static, str> {
    if view == ViewId::CAMERA.index() {
        return Cow::Borrowed(camera);
    }
    numbered(other, view)
}

/// `name` followed by `number`. It writes the digits itself, which keeps the text formatting code
/// out of the WebAssembly file.
fn numbered(name: &str, number: usize) -> Cow<'static, str> {
    let mut digits = [0u8; 20];
    let mut count = 0;
    let mut rest = number;
    loop {
        digits[count] = b'0' + (rest % 10) as u8;
        count += 1;
        rest /= 10;
        if rest == 0 {
            break;
        }
    }
    let mut text = String::from(name);
    for &digit in digits[..count].iter().rev() {
        text.push(char::from(digit));
    }
    Cow::Owned(text)
}

impl Role {
    /// True for a pass whose targets start from zeros: the outline mask, the skin pass's light and
    /// the pick's id target, whose 0 names no object, among them.
    fn starts_empty(self) -> bool {
        match self {
            Role::Step(step, pass) => step.starts_empty(pass),
            _ => matches!(
                self,
                Role::OutlineMask
                    | Role::SkinLight
                    | Role::Motion
                    | Role::Pick
                    | Role::ShadowTint(_)
            ),
        }
    }
}

/// The render graph of a frame builder's passes, the textures its draw lists made for the compiled
/// plan, and the final pass.
#[derive(Debug)]
pub(crate) struct FrameGraph {
    graph: RenderGraph,
    /// What each declared pass records, by the pass's place in the order of declaration.
    roles: Vec<Role>,
    /// Each view's opaque pass, with the view's place.
    opaque: Vec<(u16, PassId)>,
    /// True when each view has a depth prepass.
    prepass: bool,
    /// True when the mirror views have none beside the others' prepasses.
    mirrors_alone: bool,
    /// The builds that the objects draw with while a switch to other ones waits.
    held: Option<Builds>,
    /// How a prepass that a screen step splits from the opaque pass starts the stand-in color it
    /// never draws. WebGPU keeps a clear, which is cheap there.
    prepass_color: PrepassColor,
    /// True when a skinning pass skins meshes before the passes that draw them.
    skinning: bool,
    /// Each view's depth prepass, with the view's place, with the depth prepass.
    prepasses: Vec<(u16, PassId)>,
    /// True when each camera view culls in two phases against its depth pyramid, on WebGPU.
    occlusion: bool,
    /// Each view's occluders' pass, and the depth that its depth pyramid reads, by view, with
    /// occlusion culling.
    occluder_passes: Vec<(u16, PassId)>,
    pyramid_depths: Vec<Option<ResourceId>>,
    /// Every pass of each view, with the view's place: its culling pass, depth prepass, opaque
    /// pass and transparent pass.
    view_passes: Vec<(u16, PassId)>,
    /// True for each view that is switched on, by view. A view switched off that has been on in a
    /// frame keeps its passes in the plan (see [`crate::view::ViewTarget::was_on`]), so a switch
    /// changes no plan, makes no target and binds nothing again.
    view_on: Vec<bool>,
    /// True for each pass whose view rests this frame. The plan holds it, and the frame skips it.
    resting: Vec<bool>,
    /// The target of each view other than the camera's, by view: `None` for the camera's.
    view_colors: Vec<Option<ResourceId>>,
    /// The image that each view other than the camera's draws, and the pass that copies it into
    /// the view's target, by view, where the graph copies them: on WebGPU.
    view_images: Vec<Option<(ResourceId, PassId)>>,
    /// The copies of the views' images, on WebGPU.
    view_copies: Option<ViewCopies>,
    /// True when the graph compiled outside a frame, so the next frame makes the plan's textures.
    compiled_early: bool,
    /// The views and their names that the declarations cover.
    declared_views: Vec<View>,
    declared_names: Vec<ViewNames>,
    /// MSAA samples of the scene's color and depth targets.
    samples: u32,
    /// True when the GPU culls each view in a culling pass.
    gpu_culling: bool,
    /// True when the camera's grid lists a light, so the frame reduces its depth for the slices.
    light_depth: bool,
    /// The format of the scene's color targets.
    scene_color: SceneColor,
    /// True while a pick waits for a frame: the next declared graph holds the pick's passes.
    picking_wanted: bool,
    /// True once the graph has declared the pick's passes. They stay declared, so the plan keeps
    /// their targets and never remakes one while a copy may still read it.
    pick_declared: bool,
    /// The pick's id pass, once declared.
    pick_pass: Option<PassId>,
    /// The pass that resolves the pick's ids into the target a copy reads, once declared.
    pick_resolve_pass: Option<PassId>,
    /// The render scale of the frame being recorded.
    scale: RenderScale,
    /// The two-step answers of the last recorded frame, for the development probe that asks why a
    /// browser skipped the pass: wanted, declared, built and drawn, then the scale in thousandths.
    two_step_report: [u32; 5],
    /// The words of the frame's list that differ between a frame that blends a still view and one
    /// that does not, in order, which the still comparison leaves out.
    word_marks: Vec<Range<usize>>,
    /// The words of the overlays' uploads before those, which join them.
    upload_marks: Vec<Range<usize>>,
    /// The custom effects that the sketch runs, with their passes.
    effects: EffectChain,
    /// The full-screen passes' GPU objects.
    fullscreen_ids: FullscreenIds,
    fullscreen: FullscreenPasses,
    /// The compute passes' GPU objects and states.
    compute: ComputePasses,
    /// The states that the fragment forms of the compute passes keep.
    fallbacks: FallbackStates,
    /// The views that are compute passes, as a mask of their places.
    compute_views: u32,
    /// The views whose targets a material of a scene draw may sample, as a mask of their places:
    /// compute passes, and the fragment forms that run in their place on WebGL2. A pass that draws
    /// such a material runs after each of these that its material samples.
    material_views: u32,
    /// The views whose pass targets the objects of the shadow, motion and pick passes sample, as
    /// masks of view places, which the builder's layouts give.
    drawn_views: DrawnViews,
    /// The sketch time and the seconds since the frame before, which the sketch's own passes read.
    clock: [f32; 2],
    /// The inverse of the camera's projection, which effects that read depth use, or `None`
    /// without a camera.
    inverse_projection: Option<Mat4>,
    /// The features that the graph records through [`FrameStep`].
    steps: Steps,
    /// The cloud steps of the camera's view and of the mirrors that keep a history of their clouds.
    clouds: CloudPasses,
    /// The features that share the screen texture, which the camera's opaque pass reads.
    screen: Screen,
    /// The number of views the declarations cover.
    views: usize,
    /// The debug lines pass, once the passes are declared.
    debug_lines: Option<PassId>,
    /// Each view's transparent pass, with the view's place.
    transparent: Vec<(u16, PassId)>,
    /// The views that are full-screen passes, as a mask of their places.
    fullscreen_views: u32,
    /// True when a declared full-screen pass reads the scene color.
    fullscreen_reads_color: bool,
    /// True while the transparent passes are on.
    transparent_on: bool,
    /// The copy of the camera's opaque color for surfaces that let light through.
    transmission: TransmissionCopy,
    /// Whether the device draws the motion target with one sample, and with MSAA's samples.
    motion_allowed: (bool, bool),
    /// The motion debug view's step.
    motion_view: MotionView,
    /// True when the declared passes hold the motion debug view's step.
    motion_declared: bool,
    /// True when the device draws into one-sample targets of 16-bit floats, which the blended layers
    /// need.
    float16_targets: bool,
    /// True while an overlay exists, shown or hidden, so the graph declares the overlays' pass.
    overlays_wanted: bool,
    /// True in a frame with an overlay that draws something.
    overlays_draw: bool,
    /// True while some object is a decal.
    decals_wanted: bool,
    /// True while objects on the layers that decals skip draw again after them.
    redraws_wanted: bool,
    /// True when the declared passes hold the decal pass.
    decals_declared: bool,
    /// The first of the two bind groups that custom materials which read the scene's depth bind,
    /// and the texture id of the blank texel that stands in for the copy.
    material_scene: u32,
    blank_scene_depth: u32,
    /// The scene groups of custom materials that read the depth: the copy the camera group binds,
    /// or 0 before the groups exist, and whether the blank texel exists.
    material_scene_bound: u32,
    material_scene_has_blank: bool,
    /// True while a custom material reads the scene's depth.
    material_scene_wanted: bool,
    /// True once the frame made the groups that materials bind for their scene inputs.
    material_scene_ready: bool,
    /// The words of the frame's reflection probe filter, which runs after the capture views'
    /// passes and before the camera's first render pass, or `None` in a frame that captures no
    /// probe (see [`crate::probes`]).
    probe_filter: Option<[u32; 11]>,
    /// The id of the texture in the draw lists' first slot. The other slots follow it.
    first_texture: u32,
    /// The texture that the draw lists made in each slot, with the size it was made at and, for a
    /// multisampled target, whether it resolved into the canvas, or `None` for a free slot.
    made: Vec<Option<MadeTexture>>,
    /// The slot that holds each texture of the plan, by the plan's index. A view's target keeps
    /// its slot while its shape and size stay, wherever a new plan lists it, so a view keeps its
    /// image when targets before it come and go, as a preset change makes them.
    slots: Vec<u32>,
    /// The slot that each view's target held after the textures were last made, by view place,
    /// or [`NO_SLOT`].
    view_slots: Vec<u32>,
    /// The slots that the textures being made take, and the slots made anew among them.
    slot_taken: Vec<bool>,
    slot_new: Vec<bool>,
    /// For each texture of the plan, the slot that it took in the make before, which the views of
    /// its layers were made for.
    layer_slots: Vec<u32>,
    /// How many makes of the plan's textures made, released or moved any: the second half of
    /// the [`PlanStamp`] that values found in the plan hold for.
    moves: u32,
    /// The views, as a mask of places, whose target the frame made anew at the size it had,
    /// after the view was on in a frame: a new format or usage leaves the texture empty. Each draws into it in
    /// this frame, even while it is switched off or waits for its turn. A full-screen pass whose
    /// pipeline for the new format is still building draws again in each frame until it is built.
    refill: u32,
    /// The views of `refill` that draw with built pipelines in this frame, which the next frame
    /// leaves out.
    refill_served: u32,
    /// The views whose pass targets this frame clears, for a page that started the pass again.
    cleared: u32,
    /// The views whose targets this frame made anew, at their old size or a new one, or gave another
    /// texture. A new target holds no image until a pass draws one.
    remade: u32,
    /// The views, as a mask of places, whose compute pass runs in this frame for a turn that came
    /// before its pipeline was built, while its own turn has not come.
    owed_runs: u32,
    /// True when the frame being recorded draws. A frame that loads only runs no draw or dispatch,
    /// so it serves no refill, moves no pass's state on, and leaves the exposure meter and the
    /// volumetric fog to start again in the next frame that draws.
    frame_draws: bool,
    /// The views, as a mask of places, whose full-screen pass has its pipeline built.
    fullscreen_built: u32,
    /// True when the frame being recorded made, released or moved a texture of the plan. A
    /// texture that moved to another slot holds the image that the slot held, not its own, so
    /// its readers bind it again and those that keep state start again, as with a new texture.
    textures_made: bool,
    /// True while the plan or its sizes changed and the plan's textures are not made for it yet.
    textures_due: bool,
    /// The canvas size the draw lists set last, or `(0, 0)` before any.
    canvas: (u32, u32),
    /// True when the builder's scene passes bind a shadow map.
    shadow_map: bool,
    /// The depth format of the cascades' shadow map.
    cascade_format: u32,
    /// The directional light's shadow passes, or `None` without shadows.
    shadows: Option<ShadowPasses>,
    /// Each cascade's shadow pass, once the passes are declared.
    shadow_passes: Vec<PassId>,
    /// True when the frame keeps the shadow tint map and declares its passes.
    shadow_tint: bool,
    /// The shadow atlas's tile passes, or `None` while no light casts shadows into it.
    tiles: Option<TilePasses>,
    /// True once the passes are declared for the views, the shadows and the shadow map.
    declared: bool,
    /// For each texture of the plan, the first of the views of its layers, counted from the views'
    /// first id, or [`NO_VIEWS`].
    layer_views: Vec<u32>,
    /// The views of layers that the draw lists made.
    made_views: u32,
    /// The passes that take the scene color to the canvas.
    canvas_passes: CanvasPasses,
    /// What draws into the outline mask.
    mask: OutlineMask,
}

impl FrameGraph {
    /// A graph with no passes yet. The first [`FrameGraph::sync_views`] declares them. Scene
    /// passes draw color in the format of the canvas output's scene color, and the scene's color
    /// and depth targets have the samples of its anti-aliasing mode. Targets that live within one
    /// render pass are transient when `transient_attachments` says the device has them.
    #[optimize(size)]
    pub(crate) fn new(
        gpu_culling: bool,
        canvas: CanvasOutput,
        transient_attachments: bool,
        ids: GraphIds,
    ) -> Self {
        let CanvasOutput {
            scene_color,
            antialias,
            ..
        } = canvas;
        let mut graph = RenderGraph::new();
        graph.set_transient_attachments(transient_attachments);
        Self {
            graph,
            roles: Vec::new(),
            opaque: Vec::new(),
            prepass: false,
            mirrors_alone: false,
            held: None,
            prepass_color: PrepassColor::default(),
            skinning: false,
            prepasses: Vec::new(),
            occlusion: false,
            occluder_passes: Vec::new(),
            pyramid_depths: Vec::new(),
            view_passes: Vec::new(),
            fullscreen_views: 0,
            fullscreen_reads_color: false,
            view_on: Vec::new(),
            resting: Vec::new(),
            view_colors: Vec::new(),
            view_images: Vec::new(),
            view_copies: gpu_culling.then(|| ViewCopies::new(ids.view_copy)),
            compiled_early: false,
            declared_views: Vec::new(),
            declared_names: Vec::new(),
            samples: antialias.samples(),
            gpu_culling,
            light_depth: false,
            scene_color,
            picking_wanted: false,
            pick_declared: false,
            pick_pass: None,
            pick_resolve_pass: None,
            scale: RenderScale::FULL,
            two_step_report: [0; 5],
            word_marks: Vec::with_capacity(WORD_MARKS),
            upload_marks: Vec::new(),
            effects: EffectChain::new(
                ids.effects,
                scene_color.is_hdr(),
                gpu_culling && antialias.samples() > 1,
            ),
            fullscreen_ids: ids.fullscreen,
            fullscreen: FullscreenPasses::new(
                ids.fullscreen,
                fullscreen_target_format(scene_color),
                gpu_culling && antialias.samples() > 1,
            ),
            compute: ComputePasses::new(ids.compute),
            fallbacks: FallbackStates::default(),
            compute_views: 0,
            material_views: 0,
            drawn_views: DrawnViews::default(),
            clock: [0.0; 2],
            inverse_projection: None,
            steps: Steps::new(ids.steps),
            clouds: CloudPasses::default(),
            screen: Screen::new(ids.screen),
            views: 0,
            debug_lines: None,
            transparent: Vec::new(),
            transparent_on: false,
            transmission: TransmissionCopy::new(ids.transmission),
            motion_allowed: (true, true),
            motion_view: MotionView::new(ids.motion),
            motion_declared: false,
            float16_targets: true,
            overlays_wanted: false,
            overlays_draw: false,
            decals_wanted: false,
            redraws_wanted: false,
            decals_declared: false,
            material_scene: ids.material_scene,
            blank_scene_depth: ids.blank_scene_depth,
            material_scene_bound: 0,
            material_scene_has_blank: false,
            material_scene_wanted: false,
            material_scene_ready: false,
            probe_filter: None,
            first_texture: ids.first_texture,
            made: Vec::new(),
            textures_made: false,
            textures_due: false,
            canvas: (0, 0),
            layer_views: Vec::new(),
            made_views: 0,
            slots: Vec::new(),
            view_slots: Vec::new(),
            slot_taken: Vec::new(),
            slot_new: Vec::new(),
            layer_slots: Vec::new(),
            moves: 0,
            refill: 0,
            refill_served: 0,
            remade: 0,
            cleared: 0,
            owed_runs: 0,
            frame_draws: true,
            fullscreen_built: 0,
            shadow_map: false,
            cascade_format: CascadeDepth::default().format(),
            shadows: None,
            shadow_passes: Vec::new(),
            shadow_tint: false,
            tiles: None,
            declared: false,
            canvas_passes: CanvasPasses::new(ids.canvas, canvas),
            mask: OutlineMask::new(scene_color.is_hdr()),
        }
    }

    /// Draws the scene into a target of `canvas`'s scene color, with the samples of its
    /// anti-aliasing mode, from the next frame on. The passes are declared again, and the plan's
    /// targets made again where they changed. The final pass takes the new mode.
    #[optimize(size)]
    pub(crate) fn set_canvas(&mut self, canvas: CanvasOutput) {
        let CanvasOutput {
            scene_color,
            antialias,
            ..
        } = canvas;
        self.scene_color = scene_color;
        self.samples = antialias.samples();
        self.canvas_passes.set_canvas(canvas);
        self.mask.set_hdr(scene_color.is_hdr());
        // Effects run on HDR color only, and read the depth's samples, which the new mode may
        // change.
        let multisampled = self.scene_depth_multisampled();
        self.effects = EffectChain::new(self.effects.ids(), scene_color.is_hdr(), multisampled);
        // The full-screen passes draw into targets of the view targets' format, which the new mode
        // may change, and read the depth's samples.
        self.fullscreen = FullscreenPasses::new(
            self.fullscreen_ids,
            fullscreen_target_format(scene_color),
            multisampled,
        );
        // The compute passes keep their objects and states: they draw into textures of their own
        // format, which the scene color does not choose, so a pass with history goes on from the
        // state that its last run wrote.
        // The screen texture's depth copy reads the depth's samples, which the new mode may change,
        // as depth of field's steps do.
        self.screen.restart();
        self.steps.restart();
        // The copy's target takes the scene color's format, which its pipeline draws into, and the
        // depth copy reads the depth's samples.
        self.transmission.restart();
        self.declared = false;
    }

    /// Makes the scene passes sample a shadow map whose cascades store `depth`, which the builder
    /// binds with every view's objects. Without shadows the map is one texel of one layer.
    pub(crate) fn bind_shadow_map(&mut self, depth: CascadeDepth) {
        self.shadow_map = true;
        self.cascade_format = depth.format();
        self.declared = false;
    }

    /// Gives each view a depth prepass before its opaque pass, or none. The passes are declared
    /// again when it changes.
    pub(crate) fn set_depth_prepass(&mut self, on: bool) {
        if on != self.prepass {
            self.prepass = on;
            self.declared = false;
        }
    }

    /// Leaves the depth prepass out of the mirror views, or draws it in them as in the others. The
    /// passes are declared again when it changes.
    pub(crate) fn set_mirrors_alone(&mut self, on: bool) {
        if on != self.mirrors_alone {
            self.mirrors_alone = on;
            self.declared = false;
        }
    }

    /// Sets how a prepass that a screen step splits from the opaque pass starts the stand-in color
    /// it never draws. The passes are declared again when it changes.
    pub(crate) fn set_prepass_color(&mut self, color: PrepassColor) {
        if color != self.prepass_color {
            self.prepass_color = color;
            self.declared = false;
        }
    }

    /// Switches the skinning pass on while the scene draws skinned meshes that a compute pass
    /// skins, and off otherwise. The passes are declared again when it changes.
    pub(crate) fn set_skinning(&mut self, on: bool) {
        if on != self.skinning {
            self.skinning = on;
            self.declared = false;
        }
    }

    /// Culls each camera view in two phases against its depth pyramid, or in one. It takes effect
    /// on WebGPU, with or without the depth prepass.
    pub(crate) fn set_occlusion(&mut self, on: bool) {
        if on != self.occlusion {
            self.occlusion = on;
            self.declared = false;
        }
    }

    /// How the opaque objects' depth draws before the pass that shades them: in the depth prepass,
    /// the way that the builder's `prepass` names, or not at all. The occluders' pass of occlusion
    /// culling draws with pipelines of its own beside it ([`Self::occlusion`]).
    pub(crate) fn depth_pass(&self, prepass: Prepass) -> Prepass {
        prepass.if_on(self.depth_prepass())
    }

    /// True when each camera view culls in two phases against its depth pyramid. With the depth
    /// prepass, the prepass draws the objects that the second phase kept, after it.
    pub(crate) fn occlusion(&self) -> bool {
        self.occlusion && self.gpu_culling
    }

    /// True when each view has a depth prepass: while one is wanted, or while the objects still
    /// draw with the builds of one.
    pub(crate) fn depth_prepass(&self) -> bool {
        self.held
            .map_or(self.wants_prepass(), |builds| builds.prepass)
    }

    /// True when the settings ask for a depth prepass: the prepass's own setting, or ambient
    /// occlusion's steps, which capsule shadows run too, or screen-space reflections, as they read
    /// the prepass's depth.
    pub(crate) fn wants_prepass(&self) -> bool {
        let wanted = self.screen.wanted();
        self.prepass || wanted.ao || wanted.ssr
    }

    /// True when the settings ask the depth prepass for the surface term that the bounce light's
    /// gather reads.
    pub(crate) fn wants_surface_mask(&self) -> bool {
        self.screen.wanted().bounce
    }

    /// Keeps the prepass and its surface term as `builds` has them while the objects wait for the
    /// pipelines of a switch, or follows the settings with `None`. The screen's steps draw only over
    /// a prepass that holds what they read. The passes are declared again when it changes.
    pub(crate) fn hold_builds(&mut self, builds: Option<Builds>) {
        if builds != self.held {
            self.held = builds;
            self.declared = false;
        }
    }

    /// Sets what the features that share the screen texture draw with in the next frame, from the
    /// scene's `settings`.
    #[optimize(size)]
    pub(crate) fn set_screen(&mut self, settings: &SceneSettings, input: &ScreenInput<'_>) {
        let still = self.canvas_passes.still.accumulates();
        self.change_screen(|graph| graph.screen.set(settings, input, still));
    }

    /// Changes the screen texture's features or the color copy. The passes are declared again only
    /// when a feature turns on or off, or starts or stops drawing.
    pub(crate) fn change_screen(&mut self, change: impl FnOnce(&mut Self)) {
        let state = |graph: &Self| {
            let (wanted, plan) = (graph.screen.wanted(), graph.screen_plan());
            (wanted, plan, graph.transmission.draws())
        };
        let was = state(self);
        change(self);
        if state(self) != was {
            self.declared = false;
        }
    }

    /// The frame that the screen texture's features draw in.
    #[inline(never)]
    pub(crate) fn screen_frame(&self) -> ScreenFrame {
        ScreenFrame {
            canvas: self.canvas,
            scale: self.scale,
            prepass: self.depth_prepass(),
            mask: self.draws_surface_mask(),
        }
    }

    /// The features that draw on the screen texture.
    #[inline(never)]
    pub(crate) fn screen_plan(&self) -> ScreenPlan {
        self.screen.plan(self.screen_frame())
    }

    /// True while capsule shadows' pass draws: the scene gives capsules, the screen texture's
    /// steps draw, and the pass's pipeline is built.
    pub(crate) fn capsule_draws(&self) -> bool {
        self.screen.capsule_draws(self.screen_frame())
    }

    /// The draw list's id of the screen texture that the camera's opaque pass reads ambient
    /// occlusion, contact shadows and screen-space reflections from: the last target of ambient
    /// occlusion's steps while they draw, else the trace's target while reflections draw, else
    /// `None`. Valid once the frame's
    /// [`FrameGraph::prepare`] made the plan's textures.
    pub(crate) fn ao_texture(&self) -> Option<u32> {
        let target = self.screen_plan().target()?;
        self.sampled_id(target)
    }

    /// True while the page asks for the bounce light's measure in a frame that asks for the light:
    /// the frame may still move between HDR color and the 8-bit path, so a still view does not
    /// count it as finished.
    pub(crate) fn bounce_measuring(&self) -> bool {
        self.screen.measuring()
    }

    /// True while a count of the bounce light's measure is on its way back.
    pub(crate) fn bounce_measure_pending(&self) -> bool {
        self.screen.measure_pending()
    }

    /// Takes the count of the bounce light's measure that came back, once the page saw its control
    /// slot rise: the texels that the light changes and the texels read, or nothing when no count
    /// was on its way or it belongs to an earlier run.
    pub(crate) fn take_bounce_measure(&mut self) -> Option<(u32, u32)> {
        self.screen.take_measure()
    }

    /// True while the frame copies the camera's opaque color: for surfaces that let light through,
    /// or for screen-space reflections and bounce light, which read it in the next frame.
    fn copy_wanted(&self) -> bool {
        let screen = self.screen.wanted();
        self.transmission.wanted() || screen.reads_last_copy() || screen.estimate
    }

    /// Writes the screen texture's grid and screen-space reflections' values into the camera's
    /// frame values: the reflections read the copy that the frame before made, through its view.
    /// `eye` is this frame's camera position in the world. It then keeps this frame's view, whose
    /// copy the next frame reads. Call it once a frame, after [`FrameGraph::prepare`].
    #[optimize(size)]
    pub(crate) fn write_screen_values(&mut self, uniform: &mut FrameUniform, eye: [f64; 3]) {
        let (frame, copy) = (self.screen_frame(), self.copy_texture());
        self.screen.write_values(uniform, eye, frame, copy);
    }

    /// The color copy's texture as the draw lists made it, while the plan has the copy.
    fn copy_texture(&self) -> Option<MadeTexture> {
        if !self.transmission.declared() {
            return None;
        }
        let id = self.sampled_id(transmission::COLOR)?;
        self.made
            .get(id.checked_sub(self.first_texture)? as usize)
            .copied()
            .flatten()
    }

    /// Sets the directional light's shadow passes for the next frames, or none. A new cascade count
    /// or map size declares the passes again, which makes the shadow map again. A new layer mask
    /// only changes the passes' masks, and new cascades to draw change only which passes run. A
    /// builder that binds no shadow map draws no shadows.
    pub(crate) fn set_shadows(&mut self, shadows: Option<ShadowPasses>) {
        let shadows = shadows.filter(|_| self.shadow_map).map(|s| ShadowPasses {
            cascades: s.cascades.clamp(1, MAX_CASCADES as u32),
            map_size: s.map_size.max(1),
            ..s
        });
        let shape =
            |s: Option<ShadowPasses>| s.map(|s| (s.cascades, s.map_size, s.keeps_still, s.kept));
        if shape(shadows) != shape(self.shadows) {
            self.declared = false;
        } else if let Some(shadows) = shadows {
            for &pass in &self.shadow_passes {
                self.graph.set_layers(pass, shadows.layers);
            }
        }
        self.shadows = shadows;
    }

    /// Turns the shadow tint map and its passes on while some material casts a tinted shadow, for
    /// the next frames. The passes are declared again only when it changes.
    pub(crate) fn set_shadow_tint(&mut self, on: bool) {
        let on = on && self.shadow_map;
        if on != self.shadow_tint {
            self.shadow_tint = on;
            self.declared = false;
        }
    }

    /// The shape of the shadow tint map: its layers, the cascades then the tiles, and the texels
    /// on each side of a layer, while the map is on and some light casts shadows.
    fn tint_shape(&self) -> Option<(u32, u32)> {
        if !self.shadow_map || !self.shadow_tint {
            return None;
        }
        let cascades = self.shadows.map_or(0, |s| s.cascades);
        let tiles = self.tiles.map_or(0, |t| t.tiles);
        if cascades + tiles == 0 {
            return None;
        }
        let mut size = 1u32;
        if let Some(s) = self.shadows {
            size = size.max(s.map_size.min(SHADOW_TINT_MAX));
        }
        if let Some(t) = self.tiles {
            size = size.max(t.size.min(SHADOW_TINT_MAX));
        }
        Some(((cascades + tiles).max(1), size.max(1)))
    }

    /// Sets the shadow atlas's tile passes for the next frames, or none. A new tile count or size
    /// declares the passes again, which makes the atlas again. A builder that binds no shadow map
    /// draws no tiles.
    pub(crate) fn set_tiles(&mut self, tiles: Option<TilePasses>) {
        let tiles = tiles.filter(|t| self.shadow_map && t.tiles > 0);
        let shape = |tiles: Option<TilePasses>| tiles.map(|t| (t.tiles, t.size));
        if shape(tiles) != shape(self.tiles) {
            self.declared = false;
        }
        self.tiles = tiles;
    }

    /// Sets the pass targets that the shadow, motion and pick passes' materials sample, from the
    /// builder's layouts, so each of those passes reads them and runs after the pass that writes
    /// them.
    pub(crate) fn set_drawn_views(&mut self, views: DrawnViews) {
        if views != self.drawn_views {
            self.drawn_views = views;
            self.declared = false;
        }
    }

    /// The render graph.
    pub(crate) fn graph(&self) -> &RenderGraph {
        &self.graph
    }

    /// Declares the passes for `views` and their `names` where they changed, and compiles the
    /// graph outside a frame, so a sketch learns at once whether its passes fit together. The next
    /// frame makes the plan's textures.
    pub(crate) fn check(&mut self, views: &[View], names: &[ViewNames]) -> Result<(), GraphError> {
        self.sync_views(views, names);
        let compiled = self.graph.compile()?;
        self.compiled_early |= compiled;
        Ok(())
    }

    /// The graph as Graphviz DOT text, compiled first (see [`RenderGraph::dot`]).
    pub(crate) fn dot(&mut self) -> String {
        let compiles = self.graph.compiles();
        let text = self.graph.dot();
        self.compiled_early |= self.graph.compiles() != compiles;
        text
    }

    /// What the outline mask's pipelines and bundles draw into: the mask's format, the depth format
    /// and the scene's sample count.
    pub(crate) fn outline_targets(&self) -> PassTargets {
        PassTargets {
            color_format: outline::MASK_FORMAT,
            depth_format: DEPTH_FORMAT,
            samples: self.samples,
            permutation: 0,
            mask_format: format::NONE,
        }
    }

    /// What the scene's render pipelines and bundles draw into: the scene color's format, the depth
    /// format and the sample count, with the permutation bits that the scene color sets. While the
    /// bounce light draws, the depth prepass also writes the surface term into an `R8` target, so
    /// `mask_format` names it.
    pub(crate) fn scene_targets(&self) -> PassTargets {
        PassTargets {
            color_format: self.scene_color.format(),
            depth_format: DEPTH_FORMAT,
            samples: self.samples,
            permutation: self.scene_color.permutation(),
            mask_format: self.surface_mask(),
        }
    }

    /// The format of the depth prepass's surface term, which the bounce light's gather reads, or
    /// [`format::NONE`] while no prepass writes one. It draws wherever the bounce light draws, so
    /// the mask matches the depth copy that the gather reads.
    pub(crate) fn surface_mask(&self) -> u32 {
        let mask = self
            .held
            .map_or(self.wants_surface_mask(), |builds| builds.mask);
        if mask { MASK_FORMAT } else { format::NONE }
    }

    /// True while the depth prepass writes the bounce light's surface term.
    pub(crate) fn draws_surface_mask(&self) -> bool {
        self.surface_mask() != format::NONE
    }

    /// What the decal pass's pipelines draw into: the scene color alone, as the scene's pipelines
    /// draw it, and on WebGPU the bit that reads sample 0 of a multisampled depth. WebGL2 reads a
    /// copy of one sample.
    pub(crate) fn decal_targets(&self) -> PassTargets {
        let scene = self.scene_targets();
        let multisampled = if self.decal_depth_multisampled() {
            permutation::DEPTH_MULTISAMPLED
        } else {
            0
        };
        PassTargets {
            depth_format: format::NONE,
            permutation: scene.permutation | multisampled,
            mask_format: format::NONE,
            ..scene
        }
    }

    /// True when the decal pass reads a multisampled depth texture: on WebGPU with MSAA.
    pub(crate) fn decal_depth_multisampled(&self) -> bool {
        self.gpu_culling && self.samples > 1
    }

    /// Turns the decal pass on while some object is a decal, and off otherwise, for the next
    /// frames, with its redraw of the objects on the layers that decals skip while `redraws`. The
    /// passes are declared again only when either changes.
    pub(crate) fn set_decals(&mut self, on: bool, redraws: bool) {
        let redraws = on && redraws;
        if on != self.decals_wanted || redraws != self.redraws_wanted {
            self.decals_wanted = on;
            self.redraws_wanted = redraws;
            self.declared = false;
        }
    }

    /// What the overlays' pipelines draw into: the canvas alone, with one sample and no depth. Each
    /// build writes the display's color itself, so the pass sets no bit for it.
    pub(crate) const fn overlay_targets() -> PassTargets {
        PassTargets {
            color_format: format::CANVAS,
            depth_format: format::NONE,
            samples: 1,
            permutation: 0,
            mask_format: format::NONE,
        }
    }

    /// Turns the overlays' pass on while an overlay exists (`on`), and says whether one draws
    /// something in the frame that comes (`draws`). The passes are declared again only when `on`
    /// changes, so a menu that opens and closes keeps the plan.
    pub(crate) fn set_overlays(&mut self, on: bool, draws: bool) {
        if on != self.overlays_wanted {
            self.overlays_wanted = on;
            self.declared = false;
        }
        self.overlays_draw = on && draws;
    }

    /// Turns the light depth reduction on while the camera's grid lists a light, for the next
    /// frames. Its read keeps the scene depth out of transient memory, so a frame without local
    /// lights declares it not at all.
    pub(crate) fn set_light_depth(&mut self, on: bool) {
        if on != self.light_depth {
            self.light_depth = on;
            self.declared = false;
        }
    }

    /// The draw list's id of the scene depth that the decal pass reads, or `None` while it does
    /// not run. Valid once the frame's [`FrameGraph::prepare`] made the plan's textures.
    pub(crate) fn decal_depth(&self) -> Option<u32> {
        self.decals_declared
            .then(|| self.sampled_id(SCENE_DEPTH))
            .flatten()
    }

    /// The draw list's id of the scene depth that the light clusters' depth reduction reads, or
    /// `None` while the graph declares no reduction. A frame without it never binds the depth, so
    /// the depth keeps the usage that the graph planned.
    pub(crate) fn scene_depth(&self) -> Option<u32> {
        self.light_depth
            .then(|| self.sampled_id(SCENE_DEPTH))
            .flatten()
    }

    /// True when the scene depth target is multisampled, so the depth reduction reads its first
    /// sample.
    pub(crate) fn scene_depth_multisampled(&self) -> bool {
        self.gpu_culling && self.samples > 1
    }

    /// Bytes that one frame may copy into its arena for the graph's own passes.
    pub(crate) fn upload_bound(&self) -> usize {
        let fullscreen = if self.fullscreen_views != 0 {
            FullscreenPasses::UPLOAD_BYTES + self.fullscreen.upload_bound(&self.declared_views)
        } else {
            0
        };
        let compute = if self.compute_views != 0 {
            ComputePasses::UPLOAD_BYTES
        } else {
            0
        };
        self.canvas_passes.upload_bound()
            + self.screen.upload_bound(self.screen_frame())
            + self.effects.upload_bound()
            + self.steps.upload_bound()
            + self.motion_view.upload_bound()
            + fullscreen
            + compute
    }

    /// True when the final pass takes the scene color to the canvas, and false when the resolve
    /// pass does. The resolve pass resolves the scene color into the canvas alone, so the copy
    /// for surfaces that let light through, which reads it before the transparent pass, needs the
    /// final pass, and so does a full-screen pass that reads the scene color.
    fn final_runs(&self) -> bool {
        self.canvas_passes.needs_final()
            || self.fullscreen_reads_color
            || self.mask.draws()
            || self.transmission.declared()
            || self.steps.moment.declared()
            || self.steps.depth_copy.declared()
    }

    /// Says whether the render scale may drop below the whole canvas, and the scale `asked` that
    /// the frame being recorded asks for. Where the scene could resolve into the canvas, the
    /// first switches the final pass on in place of the resolve pass, and the graph compiles
    /// again. The declarations hold the two-step pass only while the render scale can drop, so a
    /// change declares the passes again. This is a sketch setting, so it changes rarely, never in a
    /// frame loop.
    pub(crate) fn set_scaling(&mut self, scales: bool, asked: RenderScale) {
        if self.canvas_passes.set_scaling(scales, asked) {
            self.redeclare();
        }
        self.enable_outputs();
    }

    /// The render scale that the next frame draws at when it asks for `asked` (see
    /// [`CanvasPasses::drawn_scale`]). Everything that a frame works out from its render size reads
    /// this scale, which [`FrameGraph::prepare`] then draws at.
    pub(crate) fn drawn_scale(
        &self,
        asked: RenderScale,
        scales: bool,
        sharpens: bool,
        pipelines: &PipelineCache,
        pipelines_built: u32,
    ) -> RenderScale {
        self.canvas_passes
            .drawn_scale(asked, scales, sharpens, pipelines, pipelines_built)
    }

    /// Says whether the sketch sharpens the canvas color, at the whole canvas's render scale too.
    /// The two-step pass draws at the whole canvas's scale while the sketch sharpens, so turning it
    /// on or off declares the passes again, as a change of the render scale's range does. The
    /// strength comes with the frame's grading, and a new one declares nothing.
    pub(crate) fn set_sharpens(&mut self, sharpens: bool) {
        if self.canvas_passes.set_sharpens(sharpens) {
            self.redeclare();
        }
        self.enable_outputs();
    }

    /// Declares the passes again from the last views, for a change that only the declarations
    /// follow, such as the render scale's range changing. It allocates, so it stays off the frame
    /// loop: a frames' render scale changing must not declare anything again.
    #[optimize(size)]
    fn redeclare(&mut self) {
        if self.declared_views.is_empty() {
            self.declared = false;
        } else {
            let views = self.declared_views.clone();
            let names = self.declared_names.clone();
            self.declare(&views, &names);
        }
    }

    /// True when the frame draws the final pass in two steps.
    fn two_step_runs(&self) -> bool {
        self.canvas_passes.two_step_runs(self.scale)
    }

    /// Says whether the sketch sets a color grading table or the vignette. Where the scene could
    /// resolve into the canvas, a change switches the final pass on or off in place of the
    /// resolve pass, and the graph compiles again.
    pub(crate) fn set_grading(&mut self, grades: bool) {
        if self.canvas_passes.set_grades(grades) {
            self.enable_outputs();
        }
    }

    /// Switches on the pass that takes the scene color to the canvas, and off the others, with the
    /// mask's passes while the mask draws.
    #[optimize(size)]
    fn enable_outputs(&mut self) {
        let (runs, masks) = (self.final_runs(), self.mask.draws());
        self.canvas_passes.enable(&mut self.graph, runs, masks);
        for &pass in &self.mask.passes {
            self.graph.set_enabled(pass, masks);
        }
    }

    /// Turns outlines on with their settings, or off with `None`, for the next frames, while
    /// `outlined` says that some object is outlined.
    pub(crate) fn set_outline(&mut self, outline: Option<Outline>, outlined: bool) {
        self.change_mask(|mask| mask.set_outline(outline, outlined));
    }

    /// Changes what draws into the outline mask. The graph compiles again only when the mask starts
    /// or stops drawing.
    fn change_mask(&mut self, change: impl FnOnce(&mut OutlineMask)) {
        let was = self.mask.draws();
        change(&mut self.mask);
        if self.mask.draws() != was {
            self.enable_outputs();
        }
        // A full-screen pass reads the mask only while it is drawn, and the two-step pass's first
        // step reads its tone marks, so the passes are declared again when that changes. The
        // change comes from a sketch's material or outline setting, not from a frame loop, so the
        // declarations may be made again here.
        if (self.fullscreen_views != 0 || self.canvas_passes.two_step_declared())
            && self.mask.draws() != self.mask.read
        {
            self.redeclare();
        }
    }

    /// True while outlines draw: the sketch turned them on, and some object is outlined.
    pub(crate) fn outline_draws(&self) -> bool {
        self.mask.outlines()
    }

    /// Says whether some material keeps its color as the display shows it, so the HDR path's final
    /// pass must read the tone mask. The mask costs nothing on the 8-bit path, which applies the
    /// flag in each material's shader.
    pub(crate) fn set_tone_mask(&mut self, tone: bool) {
        self.change_mask(|mask| mask.set_tone(tone));
    }

    /// True while the tone mask draws: some material keeps its display color, and the path draws
    /// HDR color.
    pub(crate) fn tone_mask_draws(&self) -> bool {
        self.mask.tones()
    }

    /// True when the scene color holds HDR color, so the final pass applies the tone curve.
    pub(crate) fn hdr_color(&self) -> bool {
        self.scene_color.is_hdr()
    }

    /// Sets the custom effects that run, in order, from the next frame on, joined by `joins`, with
    /// the sketch time and the seconds since the frame before, and the camera's projection and its
    /// inverse. The passes are declared again only when they change (see [`EffectChain::set`]).
    pub(crate) fn set_effects(
        &mut self,
        effects: &[Effect],
        joins: &EffectJoins,
        clock: [f32; 2],
        projection: Option<(Mat4, Mat4)>,
    ) {
        if self.effects.set(effects, joins) {
            self.declared = false;
        }
        self.clock = clock;
        self.inverse_projection = projection.map(|(_, inverse)| inverse);
    }

    /// Takes the values of the custom effects of `effects`, and of the full-screen and the compute
    /// passes of `views`, for the frame's uploads, as the frame's texture work left their textures'
    /// layers. The passes themselves stay as they were declared.
    pub(crate) fn set_post_values(&mut self, effects: &[Effect], views: &[View]) {
        self.effects.set_values(effects);
        for (own, given) in self.declared_views.iter_mut().zip(views) {
            if let (Some(own), Some(given)) = (own.fullscreen_pass_mut(), given.fullscreen_pass()) {
                own.values = given.values;
            } else if let (Some(own), Some(given)) = (own.compute_pass_mut(), given.compute_pass())
            {
                own.values = given.values;
            }
        }
    }

    /// Makes the final pass draw with the custom tone curve whose pipelines take the templates from
    /// `template` on, or with its own curves with `None`, from the next frame on.
    pub(crate) fn set_tone_curve(&mut self, template: Option<u32>) {
        self.canvas_passes.set_tone_curve(template);
    }

    /// The generation of the plan's texture list, which changes when a pass change makes the frame
    /// make some targets again. A draw list recorded under an older generation names textures that
    /// the frame after replaced, so the thread that draws must not replay it.
    pub(crate) fn plan_epoch(&self) -> u32 {
        self.graph.plan().map_or(0, |plan| plan.memory_generation())
    }

    /// The resource that temporal anti-aliasing reads the scene's color from: the subsurface blur's
    /// copy while its passes are declared, or else the scene color.
    fn unresolved_output(&self) -> &'static str {
        if self.steps.subsurface.declared() {
            subsurface::COLOR
        } else {
            SCENE_COLOR
        }
    }

    /// The resource that holds the scene's lit color: the target of temporal anti-aliasing's resolve
    /// while its passes are declared, or else the color that it would read. The volumetric fog's
    /// apply step reads it.
    fn lit_output(&self) -> &'static str {
        if self.steps.taa.declared() && !self.upscales() {
            taa::COLOR
        } else {
            self.unresolved_output()
        }
    }

    /// The resource that holds the scene's color before the custom effects: the volumetric fog's
    /// target while its steps are declared, or else the lit color. The custom effects read it.
    pub(crate) fn scene_output(&self) -> &'static str {
        if self.steps.fog.declared() {
            FOG_COLOR
        } else {
            self.lit_output()
        }
    }

    /// The resource that holds the scene's color after the custom effects' passes: the last unit's
    /// target, or the scene's output without one. Depth of field reads it.
    pub(crate) fn effects_output(&self) -> &'static str {
        self.effects.output(self.scene_output())
    }

    /// Gives the frame the camera's cloud step, or none with `None`. The histories hold the
    /// clouds' light in targets of their own, and the camera's draw tone maps what it reads from
    /// them as it tone maps the sky, so the 8-bit path keeps them as HDR color does. The passes are
    /// declared again only when the step starts or stops.
    pub(crate) fn set_clouds(&mut self, clouds: Option<CloudFrame>) {
        if self.clouds.set_camera(clouds) {
            self.declared = false;
        }
    }

    /// Gives the frame the mirrors that keep a history of their clouds, with their steps (see
    /// [`CloudPasses::set_mirrors`]). Call it after [`Self::set_clouds`], and before the views are
    /// synced.
    pub(crate) fn set_mirror_clouds(&mut self, mirrors: [Option<MirrorClouds>; MIRRORS]) {
        if self.clouds.set_mirrors(mirrors) {
            self.declared = false;
        }
    }

    /// The view of each cloud history, by the history's place: the camera, then the mirrors.
    pub(crate) fn cloud_views(&self) -> [Option<ViewId>; HISTORIES] {
        self.clouds.views()
    }

    /// True while the frame keeps the camera's cloud histories.
    pub(crate) fn clouds_on(&self) -> bool {
        self.clouds.on()
    }

    /// True when this frame made the cloud histories' textures again, so the step marched with no
    /// history and the history starts again from it.
    pub(crate) fn clouds_restarted(&self) -> bool {
        self.clouds.restarted()
    }

    /// What each view's cloud step draws with in this frame, once the frame's textures are made.
    pub(crate) fn cloud_steps(&mut self) -> [CloudSteps; HISTORIES] {
        let textures = self
            .clouds
            .find(self.plan_stamp(), |name| self.sampled_id(name));
        self.clouds
            .steps(textures, self.canvas, self.scale, self.textures_made)
    }

    /// True while the graph holds the temporal upscale's steps.
    fn upscale_declared(&self) -> bool {
        self.steps.taa.declared() && self.upscales()
    }

    /// The resource that the second step of the two-step final pass reads: the whole canvas's picture
    /// while the graph holds the temporal upscale, which rebuilds it from the first step's target, or
    /// else that target.
    fn shown_output(&self) -> &'static str {
        if self.upscale_declared() {
            taa::COLOR
        } else {
            OUTPUT_COLOR
        }
    }

    /// True while the temporal upscale takes the resolve's place.
    fn upscales(&self) -> bool {
        (self.steps.taa.frame()).is_some_and(|frame| frame.upscales())
    }

    /// The resource that holds the scene's color before bloom and the final pass: the image of the
    /// moment layer's anti-aliasing while the layer is declared, or else the color that it would
    /// read. Bloom and the final pass read it, and the effects that fold into the final pass.
    pub(crate) fn color_output(&self) -> &'static str {
        if self.steps.moment.declared() {
            MOMENT_RESOLVED
        } else {
            self.unsmoothed_output()
        }
    }

    /// The resource that holds the scene's color before the moment layer's anti-aliasing: motion
    /// blur's target while its steps are declared, or else the color that they would read.
    fn unsmoothed_output(&self) -> &'static str {
        if self.steps.motion_blur.declared() {
            motion_blur::COLOR
        } else {
            self.focused_output()
        }
    }

    /// The resource that holds the scene's color as the lens leaves it: depth of field's target
    /// while its steps are declared, or else the custom effects' output.
    pub(crate) fn focused_output(&self) -> &'static str {
        if self.steps.dof.declared() {
            DOF_COLOR
        } else {
            self.effects_output()
        }
    }

    /// Sets what each feature of [`Steps`] draws with in the next frame, from the scene's settings.
    /// The 8-bit path draws none of them.
    #[optimize(size)]
    pub(crate) fn set_steps(&mut self, settings: &SceneSettings, view: &StepView<'_>) {
        let device = self.step_device();
        if self.steps.set_frames(settings, view, device) {
            self.declared = false;
        }
    }

    /// The motion pass's test for objects that jumped, which only motion blur asks for.
    pub(crate) fn jump_test(&self) -> JumpTest {
        (self.steps.motion_blur.frame()).map_or(JumpTest::default(), |frame| frame.jump)
    }

    /// Records the creation of the compute pipelines that the features before the final pass need, in
    /// the list of `frame`. Call it before [`FrameGraph::request_pipelines`]. Returns true when it
    /// recorded any.
    pub(crate) fn create_step_pipelines(
        &mut self,
        list: &mut DrawList,
        frame: u32,
        builds: BuildsAhead,
        pipelines_built: u32,
    ) -> Result<bool, RecordError> {
        let device = self.step_device();
        self.steps
            .create_compute_pipelines(device, list, frame, builds, pipelines_built)
    }

    /// What the features' pipelines follow while the scene's targets stand.
    fn step_device(&self) -> StepDevice {
        StepDevice {
            color: self.scene_color,
            scene_samples: self.samples,
            compute: self.gpu_culling,
            draws_motion: self.motion_supported(),
        }
    }

    /// Asks for the pipelines of the feature that `of` gives.
    #[optimize(size)]
    fn request_step<T: FrameStep>(
        &mut self,
        of: impl Fn(&mut Steps) -> &mut StepSlot<T>,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
    ) {
        let device = self.step_device();
        if of(&mut self.steps).request_pipelines(device, pipelines, pipelines_built, true) {
            self.declared = false;
        }
    }

    /// Declares the passes of the feature that `of` gives for the frame's `views`, while it draws.
    #[optimize(size)]
    fn declare_step<T: FrameStep>(
        &mut self,
        of: impl Fn(&mut Steps) -> &mut StepSlot<T>,
        (views, named): (&[View], &[ViewPassNames]),
    ) {
        let frame = of(&mut self.steps).drawn();
        let passes = frame.as_ref().map_or(0, |frame| {
            let mut declare = Declare {
                graph: self,
                views,
                named,
                step: T::ID,
                passes: 0,
            };
            T::declare(frame, &mut declare);
            declare.passes
        });
        of(&mut self.steps).note_declared(frame.as_ref(), passes);
    }

    /// Declares the later passes of the feature that `of` gives, while the graph holds its first
    /// (see [`FrameStep::declare_after`]).
    #[optimize(size)]
    fn declare_step_after<T: FrameStep>(
        &mut self,
        of: impl Fn(&mut Steps) -> &mut StepSlot<T>,
        (views, named): (&[View], &[ViewPassNames]),
    ) {
        if let Some((frame, passes)) = of(&mut self.steps).declared_for() {
            let mut declare = Declare {
                graph: self,
                views,
                named,
                step: T::ID,
                passes,
            };
            T::declare_after(&frame, &mut declare);
        }
    }

    /// Declares the passes of the feature that `of` gives that read the display color of the two-step
    /// final pass's first step (see [`FrameStep::declare_shown`]).
    #[optimize(size)]
    fn declare_step_shown<T: FrameStep>(
        &mut self,
        of: impl Fn(&mut Steps) -> &mut StepSlot<T>,
        (views, named): (&[View], &[ViewPassNames]),
    ) {
        if let Some((frame, passes)) = of(&mut self.steps).declared_for() {
            let mut declare = Declare {
                graph: self,
                views,
                named,
                step: T::ID,
                passes,
            };
            T::declare_shown(&frame, &mut declare);
        }
    }

    /// Adds the passes of the screen texture's features that `declare` gives.
    fn declare_screen(
        &mut self,
        declare: impl FnOnce(ScreenPlan, &mut dyn FnMut(Pass, ScreenStep)),
    ) {
        let plan = self.screen_plan();
        declare(plan, &mut |pass, step| {
            self.add(pass, Role::Screen(step));
        });
    }

    /// The textures that the declared passes of the feature that `of` gives read, found once for each
    /// compile of the graph.
    #[optimize(size)]
    pub(crate) fn step_sources<T: FrameStep>(
        &mut self,
        of: impl Fn(&mut Steps) -> &mut StepSlot<T>,
    ) -> T::Sources {
        let mut found = of(&mut self.steps).found();
        let sources = found.get_or(self.plan_stamp(), || T::sources(&Planned { graph: self }));
        of(&mut self.steps).keep_sources(found);
        sources
    }

    /// Uploads the blocks of the feature that `of` gives, and binds its passes to the textures that
    /// they read, while the graph holds its passes.
    #[optimize(size)]
    fn upload_step<T: FrameStep>(
        &mut self,
        of: impl Fn(&mut Steps) -> &mut StepSlot<T>,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        let Some((frame, _)) = of(&mut self.steps).declared_for() else {
            return Ok(());
        };
        let sources = self.step_sources(&of);
        let input = self.step_input();
        of(&mut self.steps).upload(list, arena, input, &frame, sources)
    }

    /// Uploads for the feature before the final pass that `of` gives while it draws and the final
    /// pass runs. It rests in every other frame, and in one that loads only.
    #[optimize(size)]
    fn upload_final_step<T: FinalStep>(
        &mut self,
        of: impl Fn(&mut Steps) -> &mut StepSlot<T>,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        let Some(frame) = of(&mut self.steps).drawn().filter(|_| self.final_runs()) else {
            of(&mut self.steps).rest();
            return Ok(());
        };
        let sources = T::sources(&Planned { graph: self });
        let input = self.step_input();
        let step = of(&mut self.steps);
        step.upload(list, arena, input, &frame, sources)?;
        if !input.draws {
            step.rest();
        }
        Ok(())
    }

    /// What the features' uploads take from the frame.
    fn step_input(&self) -> StepInput {
        StepInput {
            canvas: self.canvas,
            scale: self.scale,
            textures_made: self.textures_made,
            draws: self.frame_draws,
            two_step: self.two_step_runs(),
        }
    }

    /// The texel of automatic exposure, while its meter runs for the final pass.
    fn exposure_texel(&self) -> Option<u32> {
        let meter = &self.steps.exposure;
        (meter.draws() && self.final_runs()).then(|| meter.pass().texel())
    }

    /// True while the subsurface blur draws, so the frame builder draws the skin pass.
    pub(crate) fn subsurface_draws(&self) -> bool {
        self.steps.subsurface.draws()
    }

    /// What the skin pass's pipelines draw into: its light's format and its own depth, of one
    /// sample.
    pub(crate) fn skin_targets(&self) -> PassTargets {
        PassTargets {
            color_format: subsurface::SKIN_FORMAT,
            depth_format: DEPTH_FORMAT,
            samples: 1,
            permutation: 0,
            mask_format: format::NONE,
        }
    }

    /// True when the effects from `first` on can fold into the final pass now: no bloom or FXAA
    /// reads the image between them, the frame draws at the whole canvas, so the final pass reads
    /// high dynamic range color, and the render scale cannot drop, so the two-step pass is not
    /// declared and the plan does not change when the frame's scale does. Local exposure measures
    /// the picture after the effects, so they draw before its steps and do not fold.
    ///
    /// The sketch's joins run at every render scale: a joined group draws one pass, and the two
    /// steps read its target as the one final pass reads it. Folding is another matter. The
    /// declarations hold the two-step pass for the whole time the render scale can drop, so a fold
    /// would declare the passes again at each crossing of the whole canvas's scale. A crossing
    /// allocates nothing, so a sketch whose scale can drop does not fold.
    pub(crate) fn may_fold(&self) -> bool {
        !self.steps.bloom.wanted()
            && !self.steps.dof.wanted()
            && !self.steps.motion_blur.wanted()
            && !self.steps.local_exposure.wanted()
            && !self.canvas_passes.fxaa()
            && !self.canvas_passes.two_step_declared()
            && Size::Full.viewport(self.canvas, self.scale) == self.canvas
    }

    /// Declares the passes again when the views or their names changed in a way that changes the
    /// passes: a view added or removed, a new target size, another kind of pass at the place, a
    /// texture that starts or stops showing a target, or new reads. A view switched on or off
    /// switches its passes, and new layers go to each view's opaque pass, depth prepass and
    /// occluders' pass, which change no plan.
    #[optimize(size)]
    pub(crate) fn sync_views(&mut self, views: &[View], names: &[ViewNames]) {
        let declares = |view: &View| {
            let target = view.target();
            let size = (target.size, target.halvings);
            (
                view.is_removed(),
                size,
                target.shown,
                target.reads,
                target.rect.is_some(),
                view.fullscreen_pass()
                    .map(|pass| (pass.template, pass.fallback, pass.history, pass.layers)),
                view.compute_pass()
                    .map(|pass| (pass.template, pass.format, pass.history, pass.layers)),
            )
        };
        let same = self.declared
            && views.len() == self.declared_views.len()
            && names == self.declared_names.as_slice()
            && views
                .iter()
                .zip(&self.declared_views)
                .all(|(view, declared)| declares(view) == declares(declared));
        if !same {
            self.declared_views.clear();
            self.declared_views.extend_from_slice(views);
            self.declared_names.clear();
            self.declared_names.extend_from_slice(names);
            self.declare(views, names);
        }
        self.declared_views.copy_from_slice(views);
        // The graph keeps a view's pass while the view is switched on, whatever its cadence: a
        // cadence skips the pass's recording in the frames that are not its turn, so the plan does
        // not depend on it and no frame compiles when the turn comes round.
        if views
            .iter()
            .zip(&self.view_on)
            .any(|(view, &on)| view.target().enabled != on)
        {
            self.view_on.clear();
            self.view_on
                .extend(views.iter().map(|view| view.target().enabled));
            self.enable_views();
        }
        for &(index, pass) in self.opaque.iter().chain(&self.prepasses) {
            self.graph
                .set_layers(pass, views[usize::from(index)].layers());
        }
        for &(index, pass) in &self.occluder_passes {
            self.graph
                .set_layers(pass, views[usize::from(index)].layers());
        }
    }

    /// Switches the debug lines pass on for a frame with lines, and off for one without. The
    /// graph compiles again only when that changes.
    pub(crate) fn set_debug_lines(&mut self, on: bool) {
        if let Some(pass) = self.debug_lines {
            self.graph.set_enabled(pass, on);
        }
    }

    /// Switches the views' transparent passes on while some object blends or lets light through,
    /// and off otherwise. The graph compiles again only when that changes.
    pub(crate) fn set_transparent(&mut self, on: bool) {
        if self.transparent_on == on {
            return;
        }
        self.transparent_on = on;
        self.enable_views();
    }

    /// Turns the copy of the camera's opaque color on while some object lets light through, and
    /// off otherwise, for the next frames. The passes are declared again only when it starts or
    /// stops drawing. Call it before [`FrameGraph::request_pipelines`], which asks for the copy's
    /// pipeline, so the frame that first wants the copy declares it once the pipeline is built.
    pub(crate) fn set_transmission(&mut self, on: bool) {
        self.change_screen(|graph| graph.transmission.set_wanted(on));
    }

    /// True while the frame copies the camera's opaque color for surfaces that let light through,
    /// which the camera's frame values then say.
    pub(crate) fn transmission_copied(&self) -> bool {
        self.transmission.declared()
    }

    /// The draw list's id of the texture that the camera's frame group binds for surfaces that
    /// let light through: the copy's target while it draws, else a blank texel. Valid once the
    /// frame's [`FrameGraph::prepare`] made the plan's textures.
    pub(crate) fn transmission_texture(&self) -> u32 {
        self.transmission
            .declared()
            .then(|| self.sampled_id(transmission::COLOR))
            .flatten()
            .unwrap_or_else(|| self.transmission.blank())
    }

    /// Says whether the device draws the motion target with one sample, and with MSAA's samples.
    /// Where it does not draw it at the scene's samples, the motion debug view shows the camera's
    /// motion alone, and no motion pass runs.
    pub(crate) fn allow_motion(&mut self, one_sample: bool, multisampled: bool) {
        if (one_sample, multisampled) != self.motion_allowed {
            self.motion_allowed = (one_sample, multisampled);
            self.declared = false;
        }
    }

    /// Says whether the device draws into one-sample targets of 16-bit floats, which the camera's
    /// blended layers need. Without them, the layers' surfaces draw back to front in the transparent
    /// pass, as surfaces of normal blending. The one-sample layer needs them on the HDR path alone.
    pub(crate) fn set_float16_targets(&mut self, supported: bool) {
        self.float16_targets = supported;
    }

    /// The targets of the camera's moment layer, for the pipelines of a pass whose targets are
    /// `scene`, or `None` where the device cannot draw the layer.
    pub(crate) fn moment_targets(&self, scene: PassTargets) -> Option<PassTargets> {
        self.float16_targets.then(|| moment::targets(scene))
    }

    /// The same for the camera's weighted layer.
    pub(crate) fn weighted_targets(&self, scene: PassTargets) -> Option<PassTargets> {
        self.float16_targets.then(|| weighted::targets(scene))
    }

    /// The same for the camera's one-sample layer, which a scene of one sample does not draw.
    pub(crate) fn single_targets(&self, scene: PassTargets) -> Option<PassTargets> {
        single_layer::targets(scene, self.scene_color, self.float16_targets)
    }

    /// Says whether a live custom material reads the copy of the camera's opaque depth, which makes
    /// the groups that those materials bind.
    pub(crate) fn set_material_scene(&mut self, wanted: bool) {
        self.material_scene_wanted = wanted;
    }

    /// True when the device draws the motion target at the scene's samples.
    fn motion_supported(&self) -> bool {
        if self.samples > 1 {
            self.motion_allowed.1
        } else {
            self.motion_allowed.0
        }
    }

    /// Shows the motion debug view or not, for the next frames, with the camera's move of the
    /// frame being recorded. The passes are declared again only when the view starts or stops
    /// drawing. Call it before [`FrameGraph::request_pipelines`], which asks for the step's
    /// pipeline, so the view draws from the frame in which the pipeline is built.
    pub(crate) fn set_motion(&mut self, view: bool, frame: Option<MotionFrame>) {
        if self.motion_view.set(view, frame) {
            self.declared = false;
        }
    }

    /// The motion target's texture, or `None` where the device draws none.
    fn motion_target_id(&self) -> Option<u32> {
        if self.motion_supported() {
            self.sampled_id(MOTION_TARGET)
        } else {
            None
        }
    }

    /// True while the motion pass runs: a pass reads the motion target, and the device draws it.
    pub(crate) fn motion_draws(&self) -> bool {
        self.motion_declared && self.motion_supported()
    }

    /// What the motion pass's pipelines and bundles draw into: the motion target's format, the
    /// depth format and the scene's sample count.
    pub(crate) fn motion_targets(&self) -> PassTargets {
        PassTargets {
            color_format: motion::FORMAT,
            depth_format: DEPTH_FORMAT,
            samples: self.samples,
            permutation: 0,
            mask_format: format::NONE,
        }
    }

    /// True when the declared passes hold the camera's weighted or moment layer, so the camera's
    /// transparent pass leaves their buckets to the layer.
    pub(crate) fn blended_layer(&self) -> bool {
        self.steps.weighted.declared() || self.steps.moment.declared()
    }

    /// True when the declared passes hold the camera's one-sample layer, so the camera's
    /// transparent pass leaves its buckets to the layer's pass.
    pub(crate) fn single_layer(&self) -> bool {
        self.steps.single.declared()
    }

    /// The moment store's texture while the layer is declared, which the colour pass's frame
    /// groups bind.
    pub(crate) fn moment_store(&mut self) -> Option<u32> {
        let declared = self.steps.moment.declared();
        declared.then(|| self.step_sources(|steps| &mut steps.moment).store)
    }

    /// The draw list's id of the copy of the camera's opaque depth while it draws, which the
    /// camera's particle systems bind. Valid once the frame's [`FrameGraph::prepare`] made the
    /// plan's textures.
    pub(crate) fn depth_copy_texture(&self) -> Option<u32> {
        let copy = &self.steps.depth_copy;
        let textures = copy.declared().then(|| copy.found().last())??;
        textures.map(|textures| textures.copy)
    }

    /// The bind group that a draw in `view` binds for a custom material that reads the scene's
    /// depth: the copy of the camera's opaque depth in the camera's view, or the blank texel in
    /// another view. 0 while no material reads the depth.
    pub(crate) fn material_scene_group(&self, view: ViewId) -> u32 {
        if !self.material_scene_ready {
            return 0;
        }
        let first = self.material_scene;
        if view == ViewId::CAMERA {
            first + 1
        } else {
            first
        }
    }

    /// The bind group that a draw binds for its material's scene inputs before the copy exists:
    /// one texel at the far plane. 0 while no material reads the depth.
    pub(crate) fn material_scene_blank(&self) -> u32 {
        if self.material_scene_ready {
            self.material_scene
        } else {
            0
        }
    }

    /// Keeps each view's passes in the plan once the view has drawn, and marks them resting while it
    /// does not draw. Its transparent pass stays only while some object blends too.
    ///
    /// Only a view with a target of its own may rest. One that draws into the scene color must
    /// leave the plan instead: the frame would skip its pass, and with it the scene color's last
    /// resolve, so the final pass would show an earlier picture.
    #[optimize(size)]
    fn enable_views(&mut self) {
        for place in 0..self.view_passes.len() {
            let (index, pass) = self.view_passes[place];
            let (planned, on) = self.view_state(index);
            self.graph.set_enabled(pass, planned);
            self.set_resting(pass, !on);
        }
        for place in 0..self.transparent.len() {
            let (index, pass) = self.transparent[place];
            let (planned, on) = self.view_state(index);
            self.graph.set_enabled(pass, planned && self.transparent_on);
            self.set_resting(pass, !on);
        }
    }

    /// Whether a view's passes stay in the plan, and whether they draw this frame.
    fn view_state(&self, index: u16) -> (bool, bool) {
        let index = usize::from(index);
        let on = self.view_on.get(index).copied().unwrap_or(true);
        (on || self.view_was_on(index), on)
    }

    /// True when the view at `place` has been switched on in a frame (see
    /// [`crate::view::ViewTarget::was_on`]).
    fn view_was_on(&self, place: usize) -> bool {
        self.declared_views
            .get(place)
            .is_some_and(|view| view.target().was_on)
    }

    /// Marks a pass as resting, or as drawing, from this frame on.
    fn set_resting(&mut self, pass: PassId, resting: bool) {
        if self.resting.len() <= pass.index() {
            self.resting.resize(pass.index() + 1, false);
        }
        self.resting[pass.index()] = resting;
    }

    /// True when the frame skips a pass that the plan holds, because its view rests. A view that
    /// refills a texture made anew draws in this frame all the same.
    fn rests(&self, pass: PassId) -> bool {
        self.resting.get(pass.index()).copied().unwrap_or(false)
            && !role_view_of(self.roles[pass.index()])
                .is_some_and(|view| self.refills(view.index()) || self.runs_owed(view.index()))
    }

    /// True when the compute pass of the view at `place` runs in this frame for a turn that came
    /// before its pipeline was built.
    fn runs_owed(&self, place: usize) -> bool {
        place < MAX_VIEWS && self.owed_runs & (1 << place) != 0
    }

    /// True when the view at `place` draws in this frame only to refill its target, which the
    /// frame made anew after the view was on in a frame (see [`FrameGraph::refill`]).
    fn refills(&self, place: usize) -> bool {
        place < MAX_VIEWS && self.refill & (1 << place) != 0
    }

    /// True when the view at `place` draws in this frame only to refill its target, and its own
    /// turn has not come. A pass with history then runs no step: on WebGPU it copies the states
    /// that it holds into the new target, and on WebGL2 its states, which the old target held,
    /// start again from empty.
    fn refills_only(&self, place: usize) -> bool {
        self.refills(place)
            && self
                .declared_views
                .get(place)
                .is_some_and(|view| !view.target().draws())
    }

    /// True when the view at `place` draws in this frame: its turn has come, it refills its target,
    /// or its compute pass runs for an earlier turn.
    fn view_draws(&self, place: usize) -> bool {
        self.refills(place)
            || self.runs_owed(place)
            || self
                .declared_views
                .get(place)
                .is_none_or(|view| view.target().draws())
    }

    /// True when a view culls in two phases against its depth pyramid: with occlusion culling,
    /// for a view that draws at the render size. A view with a target size of its own, a mirror
    /// view, or a view that draws into a rectangle of the canvas culls once, since its depth
    /// covers part of a target only.
    fn view_occludes(&self, view: &View, index: usize) -> bool {
        let full = view.target().graph_size() == Size::Full
            && view.mirrored().is_none()
            && view.canvas_rect().is_none();
        self.occlusion() && (index == ViewId::CAMERA.index() || full)
    }

    /// True when a view draws straight into the texture that materials sample, so no copy turns its
    /// rows: a reflection view on the HDR WebGPU path. The copy stays where a view's target needs
    /// it, as on the 8-bit path, whose copy also decodes the display color.
    fn view_direct(&self, view: &View) -> bool {
        self.view_copies.is_some() && self.scene_color.is_hdr() && view.mirrored().is_some()
    }

    /// The draw list's id of the texture that materials sample a view's target from, or `None`
    /// for the camera's view, or a target that the plan gives no texture. Valid once the frame's
    /// [`FrameGraph::prepare`] made the plan's textures.
    pub(crate) fn view_target(&self, view: ViewId) -> Option<u32> {
        let passes = (self.fullscreen_views | self.compute_views) & (1 << view.index()) != 0;
        let direct = self
            .declared_views
            .get(view.index())
            .is_some_and(|view| self.view_direct(view));
        if !direct
            && self
                .view_copies
                .as_ref()
                .is_some_and(|copies| !copies.built())
            && !passes
        {
            // The target holds no image until the copies draw.
            return None;
        }
        let target = (*self.view_colors.get(view.index())?)?;
        let surface = self.graph.plan()?.sampled_texture_of(target)?;
        Some(self.texture_id(surface))
    }

    /// The texture of the view at `place` and its size, for a read of its region. `None` while the
    /// plan gives the view no texture, as a pass that nothing reads.
    pub(crate) fn read_target(&self, place: usize) -> Option<(u32, (u32, u32))> {
        let view = *self.declared_views.get(place)?;
        let texture = self.view_target(ViewId::from_index(place))?;
        Some((texture, view_size(&view).made(self.canvas, self.scale)))
    }

    /// The layer that a read of the view at `place` copies: the layer it names, or the first layer
    /// of the state that the pass wrote last when it names the largest number.
    pub(crate) fn read_layer(&self, place: usize, layer: u32) -> u32 {
        if layer != u32::MAX {
            layer
        } else {
            self.reader_layer(place)
        }
    }

    /// The first layer of the state that the view's pass wrote last, or 0 for a pass without one.
    fn reader_layer(&self, place: usize) -> u32 {
        let Some(view) = self.declared_views.get(place) else {
            return 0;
        };
        if let Some(pass) = view.compute_pass() {
            return self.compute.reader_layer(place, pass);
        }
        if let Some(pass) = view.fullscreen_pass().filter(|pass| pass.fallback) {
            return self.fallbacks.reader_layer(place, pass);
        }
        0
    }

    /// True when the view culls in two phases against its depth pyramid.
    pub(crate) fn occludes(&self, view: ViewId) -> bool {
        self.pyramid_depths
            .get(view.index())
            .is_some_and(Option::is_some)
    }

    /// The view whose objects a render pass draws, the camera's for a pass of no view.
    fn view_of(&self, passes: &[PassId]) -> ViewId {
        passes
            .iter()
            .find_map(|&pass| role_view(self.roles[pass.index()]))
            .unwrap_or(ViewId::CAMERA)
    }

    /// True when the skinning pass runs: with skinned meshes, where the GPU culls.
    fn skins(&self) -> bool {
        self.skinning && self.gpu_culling
    }

    /// Adds a pass and its role. It stays one function, as [`Pass`] says of its uses.
    #[inline(never)]
    fn add(&mut self, pass: Pass, role: Role) -> PassId {
        self.roles.push(role);
        self.graph.add_pass(pass)
    }

    /// Declares the engine's passes for `views`: each view's culling pass on WebGPU, each shadow
    /// cascade's and each shadow tile's culling and shadow passes, each view's depth prepass with
    /// the prepass and its opaque pass, the debug lines pass, which is off, each view's
    /// transparent pass, then the resolve pass and the final pass, of which one runs.
    #[optimize(size)]
    fn declare(&mut self, views: &[View], names: &[ViewNames]) {
        self.graph.clear();
        self.roles.clear();
        self.opaque.clear();
        self.prepasses.clear();
        self.occluder_passes.clear();
        self.pyramid_depths.clear();
        self.view_passes.clear();
        self.resting.clear();
        self.transparent.clear();
        self.shadow_passes.clear();
        self.mask.passes.clear();
        let prepass = self.depth_prepass();
        let color = Target::color(self.scene_color.format()).samples(self.samples);
        let depth = Target::depth(DEPTH_FORMAT).samples(self.samples);
        if self.shadow_map {
            let (layers, size) = self.shadows.map_or((1, 1), |s| (s.cascades, s.map_size));
            let map = Target::depth(self.cascade_format).layers(layers).array();
            let size = Size::Fixed {
                width: size,
                height: size,
            };
            if self.shadows.is_some_and(|s| s.keeps_still) {
                self.graph.keep(SHADOW_MAP, map.copy_target(), size);
            } else {
                self.graph.keep(SHADOW_MAP, map, size);
            }
            let kept = self.shadows.map_or(0, |s| s.kept.count_ones());
            if kept > 0 {
                let still = map.layers(kept).copy_source();
                self.graph.keep(SHADOW_STILL, still, size);
            }
            let (tiles, size) = self.tiles.map_or((1, 1), |t| (t.tiles, t.size));
            let atlas = Target::depth(shadow_tiles::TARGETS.depth_format)
                .layers(tiles)
                .array();
            let size = Size::Fixed {
                width: size,
                height: size,
            };
            self.graph.keep(SHADOW_ATLAS, atlas, size);
            if let Some((layers, size)) = self.tint_shape() {
                let tint = Target::color(format::RGBA8_UNORM).layers(layers).array();
                let size = Size::Fixed {
                    width: size,
                    height: size,
                };
                self.graph.keep(SHADOW_TINT, tint, size);
            }
        }
        if self.screen_plan().reads_last_copy() && !views.is_empty() {
            // Screen-space reflections and bounce light read the color copy that the frame before
            // made.
            let target = Target::color(self.copy_format()).mipmapped();
            let size = view_size(&views[ViewId::CAMERA.index()]);
            self.graph.keep(transmission::COLOR, target, size);
        }
        let named: Vec<ViewPassNames> = views
            .iter()
            .zip(names)
            .enumerate()
            .map(|(index, (view, names))| ViewPassNames::of(index, view, names))
            .collect();
        // Where a pass copies each view's image into its target, the target has one sample. A
        // reflection view on the HDR WebGPU path draws into its target instead, which then takes
        // the scene's samples, as it does on WebGL2.
        let copies = self.view_copies.is_some();
        let kept = if copies {
            Target::color(self.view_target_format()).array()
        } else {
            color.array()
        };
        self.view_colors.clear();
        self.view_colors.push(None);
        self.view_images.clear();
        self.view_images.push(None);
        // A full-screen pass draws its target whole, with one sample, on both paths.
        let one_sample = Target::color(fullscreen_target_format(self.scene_color))
            .array()
            .shown();
        self.fullscreen_views = 0;
        self.compute_views = 0;
        // A material's vertex offset or surface function may sample the target of a compute pass, or
        // of the fragment form that runs in its place on WebGL2. A pass that fills its texture
        // before the scene draws has no order that a later pass can break. One that reads the
        // scene, or the color that the scene draws, does not: a scene pass cannot run after it
        // without a cycle.
        self.material_views = views_before_scene(views);
        for (index, view) in views.iter().enumerate().skip(1) {
            let size = view_size(view);
            let fullscreen = view.fullscreen_pass().is_some() && !view.is_removed();
            let compute = view.compute_pass().is_some() && !view.is_removed();
            let direct = self.view_direct(view);
            self.fullscreen_views |= u32::from(fullscreen) << index;
            self.compute_views |= u32::from(compute) << index;
            if view.canvas_rect().is_some() {
                // The view draws into the camera's scene color, so it has no target to sample.
                self.view_colors.push(None);
                continue;
            }
            // A compute pass fills a storage texture of the format that it writes. It takes one
            // sample, and shaders sample it as an array of one layer, as they sample any pass's
            // target. A pass that fills an instance draw's buffers has no texture, and its 1 by 1
            // target needs a valid format all the same.
            let shape = if compute {
                let code = view.compute_pass().map_or(0, |pass| pass.format);
                let layers = view.compute_pass().map_or(1, |pass| pass.target_layers());
                Target::color(if code == 0 {
                    format::RGBA16_FLOAT
                } else {
                    code
                })
                .layers(layers)
                .array()
                .shown()
                .clearable()
                .copy_source()
            } else if fullscreen {
                match view.fullscreen_pass() {
                    // The fragment form of a compute pass keeps the states in the same layers that
                    // the compute pass's target holds, so a page reads its images on both paths.
                    // It keeps the compute pass's own format too: an 8-bit scene color rounds the
                    // small values a compute pass writes, and clamps their sign away. It keeps the
                    // one sample's array and shown texture: a material samples the image outside
                    // the graph's passes, as it does for the passes that draw a target whole.
                    Some(pass) if pass.fallback => Target::color(if pass.format == 0 {
                        fullscreen_target_format(self.scene_color)
                    } else {
                        pass.format
                    })
                    .array()
                    .shown()
                    .layers(pass.layers.max(1) * if pass.history { 2 } else { 1 })
                    .clearable()
                    .copy_source(),
                    _ => one_sample,
                }
            } else if direct {
                color.array()
            } else {
                kept
            };
            let target = self.graph.keep(named[index].color.clone(), shape, size);
            self.view_colors.push(Some(target));
        }
        self.mask.read = self.mask.draws();
        self.fullscreen_reads_color = views.iter().enumerate().any(|(index, view)| {
            self.fullscreen_views & (1 << index) != 0
                && view
                    .fullscreen_pass()
                    .is_some_and(|pass| pass.source == PassSource::SceneColor)
        });
        if self.gpu_culling {
            self.graph.import_buffer(LIGHTS);
            let mut clusters = Pass::new("LightClusters", PassKind::Compute).reads(LIGHTS);
            if self.light_depth {
                self.graph.import_buffer(LIGHT_REDUCTION);
                clusters = clusters.reads_so_far(LIGHT_REDUCTION);
            }
            let clusters = clusters.creates_buffer(LIGHT_GRID);
            self.add(clusters, Role::LightClusters);
            // The depth reduction reads the depth that the camera view's opaque pass leaves, and
            // fills what the next frame's clustering fits its slices to.
            if self.light_depth {
                let light_depth = Pass::new("LightDepth", PassKind::Compute)
                    .reads(SCENE_DEPTH)
                    .writes(LIGHT_REDUCTION);
                self.add(light_depth, Role::LightDepth);
            }
            self.graph.import_buffer(OBJECTS);
            for (index, names) in named.iter().enumerate() {
                if (self.fullscreen_views | self.compute_views) & (1 << index) != 0 {
                    continue;
                }
                let pass = Pass::new(names.culling.clone(), PassKind::Compute)
                    .reads(OBJECTS)
                    .creates_buffer(names.visible.clone());
                let pass = optional_beyond_camera(pass, index);
                let pass = self.add(pass, Role::Cull(ViewId::from_index(index)));
                self.view_passes.push((index as u16, pass));
            }
            if self.skinning {
                let skin = Pass::new("Skinning", PassKind::Compute).creates_buffer(SKINNED);
                self.add(skin, Role::Skin);
            }
        }
        if let Some(shadows) = self.shadows {
            self.declare_shadows(shadows);
        }
        if let Some(tiles) = self.tiles {
            self.declare_tiles(tiles);
        }
        self.clouds.declare(!views.is_empty());
        self.declare_clouds();
        // The opaque passes of views that draw into rectangles of the canvas, added after the
        // camera's passes so that each image lies over the camera's.
        let mut canvas_views = Vec::new();
        for (index, view) in views.iter().enumerate() {
            let id = ViewId::from_index(index);
            let names = &named[index];
            let size = view_size(view);
            let camera = id == ViewId::CAMERA;
            if let Some(fullscreen) = view
                .fullscreen_pass()
                .filter(|_| self.fullscreen_views & (1 << index) != 0)
            {
                self.pyramid_depths.push(None);
                self.declare_fullscreen(view, fullscreen, names, index);
                continue;
            }
            if let Some(compute) = view
                .compute_pass()
                .filter(|_| self.compute_views & (1 << index) != 0)
            {
                self.pyramid_depths.push(None);
                self.declare_compute(view, compute, names, index);
                continue;
            }
            let canvas = view.canvas_rect().is_some() && !view.is_removed();
            let mut pass = Pass::new(names.opaque.clone(), PassKind::Scene)
                .size(size)
                .layers(view.layers());
            pass = if camera {
                pass.creates(SCENE_COLOR, color)
            } else if canvas {
                pass.writes(SCENE_COLOR)
            } else if copies && !self.view_direct(view) {
                pass.creates(names.image.clone(), color)
            } else {
                pass.writes(names.color.clone())
            };
            if prepass && !(self.mirrors_alone && view.mirrored().is_some()) {
                let mut prepass = Pass::new(names.prepass.clone(), PassKind::Scene)
                    .size(size)
                    .layers(view.layers())
                    .creates(names.depth.clone(), depth);
                if self.gpu_culling {
                    prepass = prepass.reads(names.visible.clone());
                }
                if self.skins() {
                    prepass = prepass.reads(SKINNED);
                }
                let plan = if camera {
                    self.screen_plan()
                } else {
                    ScreenPlan::default()
                };
                let screen = plan.target();
                if self.draws_surface_mask() {
                    // The prepass writes the bounce light's surface term into this view's target:
                    // one byte of the surface's diffuse share at each lit pixel, so the gather's
                    // sampled surface matches the depth copy it reads. Each view writes its own,
                    // and its pipelines name this format; the camera's resolves at the scene's
                    // samples for the gather to read.
                    prepass = prepass.creates(
                        names.mask.clone(),
                        Target::color(self.surface_mask()).samples(self.samples),
                    );
                } else {
                    if screen.is_some() {
                        // The screen's steps give the prepass a render pass of its own, and none of
                        // them reads this color: it gives the pass the formats that its pipelines
                        // draw into, and the pass ends without storing it. WebGPU clears it, which
                        // is cheap there.
                        prepass = if self.gpu_culling {
                            prepass.creates(PREPASS_COLOR, color)
                        } else {
                            match self.prepass_color {
                                PrepassColor::Load => {
                                    prepass.creates_overwriting(PREPASS_COLOR, color)
                                }
                                PrepassColor::Clear => prepass.creates(PREPASS_COLOR, color),
                                PrepassColor::None => prepass,
                            }
                        };
                    }
                    // A view that shares the canvas draws after the screen's steps, which split its
                    // prepass from its opaque pass too. WebGPU's prepass pipelines name a color, so
                    // it takes a stand-in color of its own.
                    if !camera
                        && canvas
                        && self.gpu_culling
                        && self.screen_plan().target().is_some()
                    {
                        prepass = prepass.creates(format!("{}Color", names.prepass), color);
                    }
                }
                prepass = reads_targets(prepass, views, &named, index);
                let prepass = if canvas {
                    prepass
                } else {
                    optional_beyond_camera(prepass, index)
                };
                let prepass = self.add(prepass, Role::Prepass(id));
                self.prepasses.push((index as u16, prepass));
                self.view_passes.push((index as u16, prepass));
                if let Some(target) = screen {
                    let no_clear = !self.gpu_culling;
                    self.declare_screen(|plan, add| plan.declare(no_clear, add));
                    pass = pass.reads(target);
                }
                if plan.ssr {
                    // The opaque pass reads the color copy as the frame before left it.
                    pass = pass.reads_so_far(transmission::COLOR);
                }
                pass = pass.writes(names.depth.clone());
            } else {
                pass = pass.creates(names.depth.clone(), depth);
            }
            if self.view_occludes(view, index) {
                self.declare_occluders(view, index);
            } else {
                self.pyramid_depths.push(None);
            }
            if self.gpu_culling {
                pass = pass.reads(names.visible.clone());
                if camera {
                    pass = pass.reads(LIGHT_GRID);
                }
            }
            if self.skins() {
                pass = pass.reads(SKINNED);
            }
            if self.shadow_map {
                pass = pass.reads(SHADOW_MAP).reads(SHADOW_ATLAS);
            }
            if self.tint_shape().is_some() {
                pass = pass.reads(SHADOW_TINT);
            }
            if let Some([first, second]) = self.clouds.read_by(id) {
                // The view draws its clouds from the history that its cloud step left.
                pass = pass.reads(first).reads(second);
            }
            pass = reads_targets(pass, views, &named, index);
            if canvas {
                canvas_views.push((index, pass));
                continue;
            }
            let pass = optional_beyond_camera(pass, index);
            let pass = self.add(pass, Role::Opaque(id));
            self.opaque.push((index as u16, pass));
            self.view_passes.push((index as u16, pass));
        }
        self.declare_pick(views);
        self.decals_declared = self.decals_wanted && !views.is_empty();
        if self.decals_declared {
            // Decals read the depth that the camera's opaque pass leaves, and draw over its color
            // before the debug lines and the passes that copy or blend over it.
            let decals = Pass::new(DECALS_PASS, PassKind::Scene)
                .size(view_size(&views[ViewId::CAMERA.index()]))
                .reads_so_far(SCENE_DEPTH)
                .writes(SCENE_COLOR);
            self.add(decals, Role::Decals);
            if self.redraws_wanted {
                // The objects that decals skip draw again over their own pixels, with the depth
                // test, in the render pass of the debug lines and the transparent pass.
                let redraw = Pass::new(DECAL_REDRAW_PASS, PassKind::Scene)
                    .size(view_size(&views[ViewId::CAMERA.index()]))
                    .writes(SCENE_COLOR)
                    .writes(SCENE_DEPTH);
                self.add(redraw, Role::DecalRedraw);
            }
        }
        let lines = Pass::new("DebugLines", PassKind::Scene)
            .writes(SCENE_COLOR)
            .writes(SCENE_DEPTH);
        let lines = self.add(lines, Role::DebugLines);
        self.graph.set_enabled(lines, false);
        self.debug_lines = Some(lines);
        let scene = (views, named.as_slice());
        self.declare_step(|steps| &mut steps.taa, scene);
        let screen = self.screen_plan();
        let copied = self.transmission.draws() || screen.reads_last_copy() || screen.estimate;
        self.transmission.note_declared(copied && !views.is_empty());
        if self.transmission.declared() {
            // The copy reads the scene color and depth as the opaque pass and the debug lines
            // leave them, before the transparent pass draws into them. For screen-space
            // reflections, which the next frame's opaque pass reads from it, it is kept from frame
            // to frame.
            let target = Target::color(self.copy_format()).mipmapped();
            let size = view_size(&views[ViewId::CAMERA.index()]);
            let copy = Pass::new(transmission::PASS, PassKind::Fullscreen)
                .size(size)
                .reads_so_far(SCENE_COLOR)
                .reads_so_far(SCENE_DEPTH);
            let copy = if screen.reads_last_copy() {
                copy.writes(transmission::COLOR)
            } else {
                copy.optional().creates(transmission::COLOR, target)
            };
            self.add(copy, Role::TransmissionCopy);
            if screen.estimate {
                let no_clear = !self.gpu_culling;
                self.declare_screen(|plan, add| plan.declare_estimate(no_clear, add));
            }
        }
        self.declare_step(|steps| &mut steps.depth_copy, scene);
        self.declare_step(|steps| &mut steps.single, scene);
        for (index, view) in views.iter().enumerate() {
            if (self.fullscreen_views | self.compute_views) & (1 << index) != 0
                || view.canvas_rect().is_some()
            {
                continue;
            }
            let names = &named[index];
            let drawn = if copies && index != ViewId::CAMERA.index() && !self.view_direct(view) {
                &names.image
            } else {
                &names.color
            };
            let mut pass = Pass::new(names.transparent.clone(), PassKind::Scene)
                .size(view_size(view))
                .writes(drawn.clone())
                .writes(names.depth.clone());
            if self.transmission.declared() && index == ViewId::CAMERA.index() {
                pass = pass.reads(transmission::COLOR);
            }
            if self.steps.depth_copy.declared() && index == ViewId::CAMERA.index() {
                pass = pass.reads(DEPTH_COPY);
            }
            let pass = reads_targets(pass, views, &named, index);
            let pass = optional_beyond_camera(pass, index);
            let pass = self.add(pass, Role::Transparent(ViewId::from_index(index)));
            self.transparent.push((index as u16, pass));
        }
        self.declare_step_after(|steps| &mut steps.single, scene);
        self.declare_step(|steps| &mut steps.weighted, scene);
        self.declare_step(|steps| &mut steps.moment, scene);
        if copies {
            for (index, view) in views.iter().enumerate().skip(1) {
                if (self.fullscreen_views | self.compute_views) & (1 << index) != 0
                    || view.canvas_rect().is_some()
                    || self.view_direct(view)
                {
                    // The view draws into its target, or has no image to copy.
                    self.view_images.push(None);
                    continue;
                }
                let names = &named[index];
                let pass = Pass::new(names.copy.clone(), PassKind::Fullscreen)
                    .optional()
                    .size(view_size(view))
                    .reads(names.image.clone())
                    .writes(names.color.clone());
                let pass = self.add(pass, Role::ViewCopy(ViewId::from_index(index)));
                self.view_passes.push((index as u16, pass));
                let image = self
                    .graph
                    .find_resource(&names.image)
                    .expect("the view's opaque pass creates its image");
                self.view_images.push(Some((image, pass)));
            }
        }
        // Each view that draws into a rectangle of the canvas draws after the camera's passes,
        // into the camera's scene color and a depth of its own. The rectangle's viewport limits
        // its image to the rectangle, which covers the camera's there.
        for (index, opaque) in canvas_views.drain(..) {
            let id = ViewId::from_index(index);
            let names = &named[index];
            let opaque = self.add(opaque, Role::Opaque(id));
            self.opaque.push((index as u16, opaque));
            self.view_passes.push((index as u16, opaque));
            let mut pass = Pass::new(names.transparent.clone(), PassKind::Scene)
                .size(Size::Full)
                .writes(SCENE_COLOR)
                .writes(names.depth.clone());
            pass = reads_targets(pass, views, &named, index);
            let pass = self.add(pass, Role::Transparent(id));
            self.transparent.push((index as u16, pass));
        }
        // The motion target is drawn while the debug view shows it, and while the temporal resolve
        // or motion blur reads it.
        self.motion_declared =
            (self.motion_view.draws() || self.steps.taa.draws() || self.steps.motion_blur.draws())
                && !views.is_empty();
        if self.motion_declared {
            self.declare_motion(color.samples);
        }
        self.view_on.clear();
        self.view_on
            .extend(views.iter().map(|view| view.target().enabled));
        self.enable_views();
        self.declare_outline(color.samples);
        self.declare_step(|steps| &mut steps.subsurface, scene);
        self.declare_step_after(|steps| &mut steps.taa, scene);
        self.declare_step(|steps| &mut steps.fog, scene);
        self.declare_effects();
        self.declare_step(|steps| &mut steps.dof, scene);
        self.declare_step(|steps| &mut steps.motion_blur, scene);
        self.declare_step_after(|steps| &mut steps.moment, scene);
        // The still accumulation blends the color that the final pass would show, so it follows
        // every step that writes that color, the moment layer's anti-aliasing among them.
        let still = self.declare_accumulate();
        let resolve = Pass::new("Resolve", PassKind::Resolve)
            .reads(SCENE_COLOR)
            .writes(CANVAS);
        let resolve = self.add(resolve, Role::Resolve);
        self.declare_step(|steps| &mut steps.bloom, scene);
        let bloom = self.bloom_base();
        // At the whole canvas's scale the final pass reads the scene's color, and below it the
        // first step's target, or the canvas that the temporal upscale rebuilt from that target.
        let two_step = self.canvas_passes.declare();
        let output = two_step.then(|| {
            let (mut pass, step) = CanvasPasses::first_pass(self.color_output(), bloom);
            // The first step applies the tone curve, so it reads the mask that says which surfaces
            // skip it, while the mask draws.
            if self.mask.draws() {
                pass = pass.reads(OUTLINE_MASK);
            }
            self.add(pass, Role::Canvas(step))
        });
        if two_step {
            self.declare_step_shown(|steps| &mut steps.taa, scene);
        }
        // The still build comes right before the final pass, after the first of the two steps, so
        // that they share the one render pass that draws on the canvas.
        if let Some(still) = still {
            self.add(still, Role::Canvas(CanvasStep::FinalStill));
        }
        let shown = two_step.then(|| self.shown_output());
        let (mut final_pass, outlined, step) =
            CanvasPasses::final_pass(self.color_output(), bloom, shown);
        if (self.effects.folded()).is_some_and(|first| self.effects.reads_depth(first)) {
            final_pass = final_pass.reads(SCENE_DEPTH);
        }
        let final_outline = final_pass.clone().reads(OUTLINE_MASK).named(outlined);
        let finals = [final_pass, final_outline].map(|pass| self.add(pass, Role::Canvas(step)));
        self.canvas_passes.set_outputs(Outputs {
            resolve,
            finals,
            output,
        });
        self.enable_outputs();
        if self.overlays_wanted {
            // The pass reads the target of every view that a texture shows, as the camera's
            // passes do, so a panel can show one. It writes the canvas alone, as the final pass
            // does, so it joins that pass's render pass.
            let mut pass = Pass::new(OVERLAYS_PASS, PassKind::Scene).size(Size::Canvas);
            for (index, view) in views.iter().enumerate().skip(1) {
                if !view.is_removed() && view.target().shown {
                    pass = pass.reads(named[index].color.clone());
                }
            }
            self.add(pass.writes(CANVAS), Role::Overlays);
        }
        self.views = views.len();
        self.declared = true;
    }

    /// Declares a full-screen pass: one triangle over its whole target, which reads the input
    /// image, the scene's depth and the targets that its textures show. A pass that reads what the
    /// camera's view draws runs after the camera's passes; while a texture shows it and nothing
    /// else reads it, it still runs, so a material shows its image of the frame before. Any other
    /// pass runs only while something reads its target, before the camera's passes that show it.
    fn declare_fullscreen(
        &mut self,
        view: &View,
        fullscreen: &Fullscreen,
        names: &ViewPassNames,
        index: usize,
    ) {
        // The fragment form of a compute pass draws outside a render step, like a compute pass, so
        // the graph orders it among the compute passes: its runs happen before its readers.
        let kind = match fullscreen.fallback {
            true => PassKind::Compute,
            false => PassKind::Fullscreen,
        };
        let mut pass = Pass::new(names.opaque.clone(), kind)
            .size(view_size(view))
            .writes(names.color.clone());
        match fullscreen.source {
            PassSource::SceneColor => pass = pass.reads(SCENE_COLOR),
            PassSource::OutlineMask if self.mask.read => pass = pass.reads(OUTLINE_MASK),
            _ => {}
        }
        if fullscreen.depth {
            pass = pass.reads(SCENE_DEPTH);
        }
        pass = self.reads_views(pass, fullscreen.maps.views);
        if !(fullscreen.reads_scene() && view.target().shown) {
            pass = pass.optional();
        }
        let pass = self.add(pass, Role::Fullscreen(ViewId::from_index(index)));
        self.view_passes.push((index as u16, pass));
    }

    /// Declares a compute pass, which fills the target of its view as a storage texture: it reads
    /// the textures of its own, and every pass that samples its target runs after it.
    fn declare_compute(
        &mut self,
        view: &View,
        compute: &Compute,
        names: &ViewPassNames,
        index: usize,
    ) {
        let mut pass = Pass::new(names.opaque.clone(), PassKind::Compute)
            .size(view_size(view))
            .writes(names.color.clone());
        if compute.after_scene {
            // A pass at the resolve or post point reads the scene color, so it runs after the
            // camera's passes.
            pass = pass.reads(SCENE_COLOR);
        }
        pass = self.reads_views(pass, compute.maps.views);
        // A pass that fills an instance draw's buffers feeds the draw through buffers that the
        // graph does not model, so nothing reads its view's target and it must still run. A pass
        // that fills a texture runs while a pass reads that texture.
        let pass = if compute.buffers.is_some() {
            pass
        } else {
            optional_beyond_camera(pass, index)
        };
        let pass = self.add(pass, Role::Compute(ViewId::from_index(index)));
        self.view_passes.push((index as u16, pass));
    }

    /// Declares a camera view's occlusion culling before its opaque pass: the occluders' pass,
    /// which draws the depth of the objects that its first culling phase kept into a depth target
    /// of its own, of one sample; the compute pass that builds the view's depth pyramid from that
    /// depth; and the late culling pass, which tests every object against the pyramid and writes
    /// the compacted instances that the opaque pass draws.
    fn declare_occluders(&mut self, view: &View, index: usize) {
        let id = ViewId::from_index(index);
        let visible = view_name(index, "visible", "visible");
        let occluders = view_name(index, "occluderDepth", "occluderDepth");
        let pyramid = view_name(index, "depthPyramid", "depthPyramid");
        let mut pass = Pass::new(view_name(index, "Occluders", "Occluders"), PassKind::Scene)
            .layers(view.layers())
            .creates(occluders.clone(), Target::depth(DEPTH_FORMAT))
            .reads_so_far(visible.clone());
        if self.skins() {
            pass = pass.reads(SKINNED);
        }
        let pass = self.add(pass, Role::Occluders(id));
        self.occluder_passes.push((index as u16, pass));
        let build = Pass::new(
            view_name(index, "DepthPyramid", "DepthPyramid"),
            PassKind::Compute,
        )
        .reads(occluders.clone())
        .creates_buffer(pyramid.clone());
        self.add(build, Role::Pyramid(id));
        let late = Pass::new(
            view_name(index, "LateCulling", "LateCulling"),
            PassKind::Compute,
        )
        .reads(OBJECTS)
        .reads(pyramid)
        .writes(visible);
        self.add(late, Role::LateCull(id));
        let occluders = self
            .graph
            .find_resource(&occluders)
            .expect("the occluders' pass creates its depth");
        self.pyramid_depths.push(Some(occluders));
    }

    /// The draw list's id of the occluders' depth of a view that culls in two phases, which its
    /// depth pyramid reads. Valid once the frame's [`FrameGraph::prepare`] made the plan's
    /// textures.
    pub(crate) fn depth_texture(&self, view: ViewId) -> Option<u32> {
        let depth = (*self.pyramid_depths.get(view.index())?)?;
        let surface = self.graph.plan()?.sampled_texture_of(depth)?;
        Some(self.texture_id(surface))
    }

    /// The render size of the frame being recorded: the part of the full-size targets that scene
    /// passes draw into, in pixels.
    pub(crate) fn render_size(&self) -> (u32, u32) {
        Size::Full.viewport(self.canvas, self.scale)
    }

    /// Declares the pick's passes while a pick waits: the id pass, which reads the scene's depth
    /// as the camera's opaque pass leaves it and draws the opaque objects into an id target of the
    /// scene's samples, then the resolve pass, which copies the ids that the device resolved into
    /// a target of one sample that the frame copies into a buffer. The id pass runs before the
    /// decal and transparent passes, whose draws write the depth it tests.
    fn declare_pick(&mut self, views: &[View]) {
        self.pick_pass = None;
        self.pick_resolve_pass = None;
        if views.is_empty() || (!self.picking_wanted && !self.pick_declared) {
            return;
        }
        self.pick_declared = true;
        let size = view_size(&views[ViewId::CAMERA.index()]);
        let ids = Target::color(pick::FORMAT).samples(self.samples);
        let pass = Pass::new(PICK_PASS, PassKind::Scene)
            .size(size)
            .reads_so_far(SCENE_DEPTH)
            .writes(SCENE_DEPTH)
            .creates(PICK_IDS, ids);
        let pass = self.reads_views(pass, self.drawn_views.pick & self.material_views);
        self.pick_pass = Some(self.add(pass, Role::Pick));
        let resolve = Pass::new(PICK_RESOLVE_PASS, PassKind::Fullscreen)
            .size(size)
            .reads(PICK_IDS)
            .creates(PICK_RESOLVED, Target::color(pick::FORMAT).copy_source());
        self.pick_resolve_pass = Some(self.add(resolve, Role::PickResolve));
    }

    /// Declares the pick's passes when the first pick waits, and leaves them declared afterwards.
    /// Their targets stay in every plan, so no plan releases one while a copy may still read it. A
    /// frame without a pick skips their step and draws nothing.
    pub(crate) fn set_picking(&mut self, on: bool) {
        self.picking_wanted = on;
        if on && !self.pick_declared {
            self.declared = false;
        }
    }

    /// Says whether the frame about to be recorded draws (see [`crate::frame::FrameInput::draws`]).
    pub(crate) fn set_frame_draws(&mut self, draws: bool) {
        self.frame_draws = draws;
    }

    /// Says what the compute passes of frame `frame` may take for built (see
    /// [`ComputePasses::set_builds`]).
    pub(crate) fn set_compute_builds(
        &mut self,
        frame: u32,
        builds: BuildsAhead,
        pipelines_built: u32,
    ) {
        self.compute.set_builds(frame, builds, pipelines_built);
    }

    /// Records the pipeline of each pass of `views` that fills the buffers of an instance draw, and
    /// returns true when the frame created one. A pass that is off but owes a run needs its pipeline
    /// too, as on a new device that took the place of a lost one. The frame records them among its
    /// first commands, so they build in the background while the frames go on. A pass that writes a
    /// texture creates its own in [`FrameGraph::prepare`], so that a pass which a sketch switches on
    /// shows its image at once.
    pub(crate) fn request_buffer_passes(
        &mut self,
        list: &mut DrawList,
        views: &[View],
    ) -> Result<bool, RecordError> {
        let mut created = false;
        for (place, view) in views.iter().enumerate().skip(1) {
            let pass = view.compute_pass().filter(|pass| pass.buffers.is_some());
            let wanted = view.target().enabled || self.compute.owes(place);
            if let Some(pass) = pass.filter(|_| wanted) {
                created |= self.compute.request_pipeline(list, place, pass)?;
            }
        }
        Ok(created)
    }

    /// Switches the pick's passes on once they are declared. A frame without a pick leaves them on:
    /// the plan keeps their targets, and the frame's skip of their step draws nothing.
    pub(crate) fn set_picking_draws(&mut self, on: bool) {
        if !on {
            return;
        }
        for pass in [self.pick_pass, self.pick_resolve_pass]
            .into_iter()
            .flatten()
        {
            self.graph.set_enabled(pass, true);
        }
    }

    /// What the pick's pipelines draw into: the id format, the scene depth's format and samples,
    /// and the draw index where WebGL2 reads it.
    pub(crate) fn pick_targets(&self) -> PassTargets {
        pick::targets(DEPTH_FORMAT, self.samples, 0)
    }

    /// The draw list's id of the target that holds the pick's resolved ids, or `None` while the
    /// pick passes are not declared. Valid once the frame's [`FrameGraph::prepare`] made the
    /// plan's textures.
    pub(crate) fn pick_result_texture(&self) -> Option<u32> {
        let resource = self.graph.find_resource(PICK_RESOLVED)?;
        let surface = self.graph.plan()?.texture_of(resource)?;
        Some(self.texture_id(surface))
    }

    /// The draw list's id of the id target that the pick pass drew, which the resolve pass and the
    /// bind group read, or `None` while the pick passes are not declared.
    pub(crate) fn pick_sample_texture(&self) -> Option<u32> {
        self.sampled_id(PICK_IDS)
    }

    /// Declares the mask's passes: on WebGPU the outline view's and the tone view's culling passes,
    /// then the mask pass, which draws into a mask of the scene's `samples` with the scene's depth.
    fn declare_outline(&mut self, samples: u32) {
        let mask = Target::color(outline::MASK_FORMAT).samples(samples);
        let mut pass = Pass::new("OutlineMask", PassKind::Scene)
            .creates(OUTLINE_MASK, mask)
            .writes(SCENE_DEPTH);
        if self.gpu_culling {
            let culling = Pass::new(OUTLINE_CULLING, PassKind::Compute)
                .reads(OBJECTS)
                .creates_buffer(OUTLINE_VISIBLE);
            let culling = self.add(culling, Role::Cull(ViewId::OUTLINE));
            self.mask.passes.push(culling);
            pass = pass.reads(OUTLINE_VISIBLE);
            let culling = Pass::new(TONE_CULLING, PassKind::Compute)
                .reads(OBJECTS)
                .creates_buffer(TONE_VISIBLE);
            let culling = self.add(culling, Role::Cull(ViewId::TONE));
            self.mask.passes.push(culling);
            pass = pass.reads(TONE_VISIBLE);
        }
        if self.skins() {
            pass = pass.reads(SKINNED);
        }
        let pass = self.add(pass, Role::OutlineMask);
        self.mask.passes.push(pass);
    }

    /// Declares the motion passes, after the transparent passes: where the device draws the motion
    /// target, on WebGPU the motion view's culling pass, then the motion pass, which draws into a
    /// target of the scene's `samples` with the scene's depth; then the motion debug view's step,
    /// which reads the target and the depth, and draws over the scene color. The motion passes are
    /// optional: they run while a running pass reads the target.
    fn declare_motion(&mut self, samples: u32) {
        if self.motion_supported() {
            let target = Target::color(motion::FORMAT).samples(samples);
            let mut pass = Pass::new(MOTION_PASS, PassKind::Scene)
                .optional()
                .creates(MOTION_TARGET, target)
                .writes(SCENE_DEPTH);
            if self.gpu_culling {
                let culling = Pass::new(MOTION_CULLING, PassKind::Compute)
                    .optional()
                    .reads(OBJECTS)
                    .creates_buffer(MOTION_VISIBLE);
                self.add(culling, Role::Cull(ViewId::MOTION));
                pass = pass.reads(MOTION_VISIBLE);
            }
            if self.skins() {
                pass = pass.reads(SKINNED);
            }
            pass = self.reads_views(pass, self.drawn_views.motion & self.material_views);
            self.add(pass, Role::Motion);
        }
        if self.motion_view.draws() {
            let mut step = Pass::new(MOTION_VIEW_PASS, PassKind::Fullscreen)
                .reads(SCENE_DEPTH)
                .writes(SCENE_COLOR);
            if self.motion_supported() {
                step = step.reads(MOTION_TARGET);
            }
            self.add(step, Role::MotionView);
        }
    }

    /// Declares the custom effects' passes, in order (see [`EffectChain::pass`]).
    fn declare_effects(&mut self) {
        let input = self.scene_output();
        let levels =
            (self.steps.bloom.drawn()).map_or(0, |bloom| declared_levels(bloom.chain.size));
        for index in 0..self.effects.passes() {
            let (pass, views) = self.effects.pass(index, input, &BLOOM_LEVELS[..levels]);
            let pass = self.reads_views(pass, views);
            self.add(pass, Role::Effect(index as u8));
        }
    }

    /// Declares the cloud step of the camera's view and of each mirror that keeps a history (see
    /// [`CloudPasses::passes`]).
    fn declare_clouds(&mut self) {
        for place in 0..HISTORIES {
            let Some((names, target, size)) = self.clouds.histories(place) else {
                continue;
            };
            for name in names {
                self.graph.keep(name, target, size);
            }
            for (parity, pass) in CloudPasses::passes(place, size).into_iter().enumerate() {
                self.add(pass, Role::Clouds((2 * place + parity) as u8));
            }
        }
    }

    /// The pass, reading the target of each view in the mask `views` that the graph declares.
    fn reads_views(&self, mut pass: Pass, views: u32) -> Pass {
        for (index, target) in self.view_colors.iter().enumerate() {
            if let Some(target) = *target
                && views & (1 << index) != 0
            {
                pass = pass.reads(self.graph.resource_name(target).to_owned());
            }
        }
        pass
    }

    /// Bloom's base level, which the final pass reads while the graph holds bloom's passes.
    fn bloom_base(&self) -> Option<&'static str> {
        self.steps.bloom.declared().then_some(BLOOM_LEVELS[0])
    }

    /// Keeps the still-camera accumulation's history and declares its blend while the page lets a
    /// view accumulate (see [`StillView`]). Returns the final pass's still build, to declare before
    /// the final pass.
    fn declare_accumulate(&mut self) -> Option<Pass> {
        let target = self.canvas_passes.still.declare()?;
        self.graph.keep(accumulate::HISTORY, target, Size::Full);
        let [blend, still] = StillView::passes(self.color_output());
        self.add(blend, Role::Canvas(CanvasStep::Accumulate));
        Some(still)
    }

    /// Says whether the page lets a still view accumulate its frames. Hold mode and the image tests
    /// turn it off, so a captured frame is the frame the sketch drew once; the passes are declared
    /// again without the accumulation's steps.
    pub(crate) fn set_still_enabled(&mut self, enabled: bool) {
        if self.canvas_passes.still.set_enabled(enabled) {
            self.redeclare();
        }
    }

    /// True when a still view of this frame may accumulate: the accumulation's steps are declared
    /// and built, the final pass takes the color to the canvas, and nothing between them changes
    /// from frame to frame on the GPU alone or draws over the color. Bloom, outlines, effects that
    /// fold into the final pass, automatic and local exposure, the volumetric fog, screen-space
    /// reflections, the sharpening, which the second step applies to a moving frame, and a canvas
    /// that keeps the scene's alpha each rule it out: the blend averages color alone.
    pub(crate) fn still_eligible(&self) -> bool {
        self.canvas_passes.still.ready()
            && self.final_runs()
            && !self.canvas_passes.sharpens()
            && !self.steps.bloom.declared()
            && !self.mask.draws()
            && self.effects.folded().is_none()
            && !self.steps.exposure.wanted()
            && !self.steps.local_exposure.wanted()
            && !self.steps.fog.declared()
            && !self.screen.wanted().ssr
    }

    /// Says how still the camera's view is, for the frame about to be recorded: while it
    /// accumulates and [`FrameGraph::still_eligible`] holds, the frame blends its color into the
    /// history with the state's weight and draws the still build in place of the final pass.
    pub(crate) fn set_still(&mut self, still: crate::still::Still) {
        let eligible = self.still_eligible();
        self.canvas_passes.still.set(still, eligible);
    }

    /// Gives the words that the frame's list holds already and that only overlays read, in order,
    /// so the still comparison leaves them out too. Call it before [`FrameGraph::record`].
    pub(crate) fn set_upload_marks(&mut self, marks: &[Range<usize>]) {
        self.upload_marks.clear();
        self.upload_marks.extend_from_slice(marks);
    }

    /// The words of the last recorded frame's list that differ between a frame that blends a still
    /// view and one that does not, and those that only overlays read, in order.
    pub(crate) fn word_marks(&self) -> &[Range<usize>] {
        &self.word_marks
    }

    /// The upload arena's offset of the blend's weight, in a frame that blends a still view.
    pub(crate) fn weight_at(&self) -> Option<usize> {
        self.canvas_passes.still.weight_at()
    }

    /// The resource that bloom's first step reads: the scene's color while an effect reads the
    /// chain, since that effect draws after the chain, or the color that the effects leave while
    /// none of them reads it. The passes declare this source and the step that draws binds it, so
    /// the two cannot drift apart.
    fn bloom_source(&self) -> &'static str {
        if self.effects.levels().iter().any(Option::is_some) {
            self.scene_output()
        } else {
            self.color_output()
        }
    }

    /// Declares each cascade's culling pass on WebGPU, its pass over the still map where the
    /// cascade has a layer there, and its shadow pass, which draws into the cascade's layer of the shadow
    /// map. The culling pass serves both.
    fn declare_shadows(&mut self, shadows: ShadowPasses) {
        let size = Size::Fixed {
            width: shadows.map_size,
            height: shadows.map_size,
        };
        for cascade in 0..shadows.cascades as usize {
            let view = ViewId::cascade(cascade);
            let mut pass = Pass::new(SHADOW_CASCADES[cascade], PassKind::Shadow)
                .size(size)
                .layers(shadows.layers)
                .writes_layer(SHADOW_MAP, cascade as u32);
            let mut still = shadows.still_layer(cascade as u32).map(|layer| {
                Pass::new(STILL_CASCADES[cascade], PassKind::Shadow)
                    .size(size)
                    .layers(shadows.layers)
                    .writes_layer(SHADOW_STILL, layer)
            });
            if self.gpu_culling {
                let culling = Pass::new(SHADOW_CULLING[cascade], PassKind::Compute)
                    .reads(OBJECTS)
                    .creates_buffer(SHADOW_VISIBLE[cascade]);
                self.add(culling, Role::Cull(view));
                pass = pass.reads(SHADOW_VISIBLE[cascade]);
                still = still.map(|still| still.reads(SHADOW_VISIBLE[cascade]));
            }
            if self.skins() {
                pass = pass.reads(SKINNED);
            }
            // A caster whose material samples a compute pass's output draws the same movement as
            // the material's surface, so that pass runs first.
            let sampled = self.drawn_views.casters & self.material_views;
            pass = self.reads_views(pass, sampled);
            if let Some(still) = still {
                let still = self.reads_views(still, sampled);
                let still = self.add(still, Role::StillShadow(view));
                self.shadow_passes.push(still);
                // The copy reads this cascade's layer, so its pass runs first.
                pass = pass.reads_so_far(SHADOW_STILL);
            }
            let pass = self.add(pass, Role::Shadow(view));
            self.shadow_passes.push(pass);
            if let Some((_, tint_size)) = self.tint_shape() {
                let mut tint = Pass::new(numbered("ShadowTint", cascade), PassKind::Shadow)
                    .size(Size::Fixed {
                        width: tint_size,
                        height: tint_size,
                    })
                    .layers(shadows.layers)
                    .creates(
                        numbered("ShadowTintDepth", cascade),
                        Target::depth(format::DEPTH32_FLOAT),
                    )
                    .writes_layer(SHADOW_TINT, cascade as u32);
                if self.gpu_culling {
                    tint = tint.reads(SHADOW_VISIBLE[cascade]);
                }
                if self.skins() {
                    tint = tint.reads(SKINNED);
                }
                tint = self.reads_views(tint, self.drawn_views.casters & self.material_views);
                self.add(tint, Role::ShadowTint(view));
            }
        }
    }

    /// Declares each tile's culling pass on WebGPU, and its shadow pass, which draws into the
    /// tile's layer of the shadow atlas.
    fn declare_tiles(&mut self, tiles: TilePasses) {
        let size = Size::Fixed {
            width: tiles.size,
            height: tiles.size,
        };
        for tile in 0..tiles.tiles as usize {
            let view = ViewId::tile(tile);
            let mut pass = Pass::new(numbered("ShadowTile", tile), PassKind::Shadow)
                .size(size)
                .writes_layer(SHADOW_ATLAS, tile as u32);
            if self.gpu_culling {
                let visible = numbered("tileVisible", tile);
                let culling = Pass::new(numbered("TileCulling", tile), PassKind::Compute)
                    .reads(OBJECTS)
                    .creates_buffer(visible.clone());
                self.add(culling, Role::Cull(view));
                pass = pass.reads(visible);
            }
            if self.skins() {
                pass = pass.reads(SKINNED);
            }
            pass = self.reads_views(pass, self.drawn_views.casters & self.material_views);
            self.add(pass, Role::Shadow(view));
            if let Some((_, tint_size)) = self.tint_shape() {
                let first = self.shadows.map_or(0, |s| s.cascades);
                let mut tint = Pass::new(numbered("ShadowTintTile", tile), PassKind::Shadow)
                    .size(Size::Fixed {
                        width: tint_size,
                        height: tint_size,
                    })
                    .creates(
                        numbered("ShadowTintDepthTile", tile),
                        Target::depth(format::DEPTH32_FLOAT),
                    )
                    .writes_layer(SHADOW_TINT, first + tile as u32);
                if self.gpu_culling {
                    tint = tint.reads(numbered("tileVisible", tile));
                }
                if self.skins() {
                    tint = tint.reads(SKINNED);
                }
                tint = self.reads_views(tint, self.drawn_views.casters & self.material_views);
                self.add(tint, Role::ShadowTint(view));
            }
        }
    }

    /// Compiles the graph if its passes changed, then sets the canvas size and makes the plan's
    /// textures where the canvas or the plan changed, so the frame's targets match the canvas. The
    /// frame draws at render scale `scale`. A new render scale makes again only the textures whose
    /// size follows it ([`Size::Scaled`]).
    #[optimize(size)]
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        canvas: (u32, u32),
        scale: RenderScale,
    ) -> Result<(), RecordError> {
        let previous = self.scale;
        // Only the second step's build scales the image up, so the frame keeps the whole canvas's
        // scale until that build is built. A device's first frame counts every pipeline as built
        // and waits for them, so a page that starts below the whole scale draws there from its
        // first frame.
        self.scale = if self.final_runs() && self.canvas_passes.two_step_built() {
            scale
        } else {
            RenderScale::FULL
        };
        // The two-step pass runs below the whole canvas's scale; the declarations hold it whenever
        // the render scale can drop, so a crossing changes what the frame draws without declaring
        // anything again.
        let rescaled = self.scale != previous;
        let compiled = self.graph.compile().map_err(RecordError::Graph)?
            | std::mem::take(&mut self.compiled_early);
        let canvas = (canvas.0.max(1), canvas.1.max(1));
        let resized = canvas != self.canvas;
        if resized {
            list.push(Op::ResizeCanvas, &[canvas.0, canvas.1])?;
            self.canvas = canvas;
        }
        self.refill &= !std::mem::take(&mut self.refill_served);
        self.remade = 0;
        // The need lasts until the textures are made. A plan that is refused here stays compiled, so
        // the next frame would otherwise draw with textures that no list made.
        self.textures_due |= compiled || resized || rescaled;
        self.textures_made = self.textures_due && self.make_textures(list)?;
        self.textures_due = false;
        if self.textures_made {
            self.forget_sources();
            self.clouds.restart();
        }
        self.refill_served = if self.frame_draws {
            self.refill & !(self.fullscreen_views & !self.fullscreen_built)
        } else {
            0
        };
        self.begin_compute_frame(list)?;
        Ok(())
    }

    /// Makes every pass forget the textures that its bind groups name, once the frame made the
    /// plan's textures again. A pass can sit out this frame, and its groups would then outlive the
    /// textures that they name.
    fn forget_sources(&mut self) {
        self.canvas_passes.forget_sources();
        self.screen.forget_sources();
        self.fullscreen.forget_sources();
        self.compute.forget_sources();
        self.transmission.forget_sources();
        self.motion_view.forget_sources();
        self.steps.forget_sources();
        self.material_scene_bound = 0;
        self.effects.forget_sources();
        if let Some(copies) = self.view_copies.as_mut() {
            copies.forget_sources();
        }
    }

    /// Starts each compute pass's frame: the state that its first run writes, and the state that
    /// its last run leaves for the frame's readers. A pass that does not run this frame keeps the
    /// state that the frame before left, and a frame that made the plan's textures again starts
    /// from the first, empty state. A page that asked the pass to start again clears both states
    /// here, before the frame's passes read them.
    fn begin_compute_frame(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        self.owed_runs = 0;
        self.cleared = 0;
        if self.frame_draws {
            self.compute.note_drawn();
        }
        // The graph frees a pass's target, and a pass that has gone leaves its two states here. A
        // pass that is only switched off keeps them.
        for place in 1..MAX_VIEWS {
            let pass = (self.declared_views.get(place)).and_then(View::compute_pass);
            if pass.is_none_or(|pass| !pass.history) {
                self.compute.free_states(list, place)?;
            }
        }
        for place in 1..self.declared_views.len() {
            if self.compute_views & (1 << place) == 0 {
                self.compute.forget_run(place);
                continue;
            }
            let view = self.declared_views[place];
            let Some(pass) = view.compute_pass() else {
                continue;
            };
            let target = self.view_target(ViewId::from_index(place));
            if pass.buffers.is_some() && self.frame_draws {
                let ready = target.is_some() && (!pass.maps.any() || pass.maps.group != 0);
                let turn = view.target().draws();
                self.owed_runs |=
                    u32::from(self.compute.take_turn(place, pass, turn, ready)) << place;
            }
            if self.compute.take_reset(place, pass)
                && let Some(target) = target
            {
                list.push(Op::ClearTexture, &[target, 0, pass.target_layers()])?;
                self.cleared |= 1 << place;
            }
            let ready = !pass.maps.any() || pass.maps.group != 0;
            let runs = ready && target.is_some() && self.pass_runs(place);
            let drawn = view_size(&self.declared_views[place]).made(self.canvas, self.scale);
            let steps = runs && self.frame_draws && !(pass.history && self.refills_only(place));
            self.compute.begin_frame(place, pass, steps, drawn);
            // A target made anew holds no state, so the states that the pass holds reach it.
            if runs && pass.history && self.refills(place) {
                self.compute.refill(place, pass, drawn);
            }
        }
        // The fragment form of a compute pass on WebGL2 keeps its states in the full-screen pass.
        for place in 1..self.declared_views.len() {
            if self.fullscreen_views & (1 << place) == 0 {
                continue;
            }
            let view = self.declared_views[place];
            let Some(pass) = view.fullscreen_pass().filter(|pass| pass.fallback) else {
                continue;
            };
            let target = self.view_target(ViewId::from_index(place));
            if self.fallbacks.take_reset(place, pass)
                && let Some(target) = target
            {
                let states = pass.layers.max(1) * if pass.history { 2 } else { 1 };
                list.push(Op::ClearTexture, &[target, 0, states])?;
                self.cleared |= 1 << place;
            }
            let ready = !pass.maps.any() || pass.maps.group != 0;
            let runs = ready
                && self.frame_draws
                && target.is_some()
                && self.pass_runs(place)
                && !(pass.history && self.refills_only(place));
            let drawn = view_size(&view).made(self.canvas, self.scale);
            let anew = self.refills(place);
            self.fallbacks.begin_frame(place, pass, runs, drawn, anew);
        }
        Ok(())
    }

    /// Gives the texture that shows each compute pass its layer of the state that the frame's
    /// last run wrote, so a material or effect that samples the pass sees the newest state.
    pub(crate) fn apply_compute_layers(&self, textures: &mut crate::textures::TextureStore) {
        for place in 1..self.declared_views.len() {
            let view = self.declared_views[place];
            let compute = self.compute_views & (1 << place) != 0 && view.compute_pass().is_some();
            let fallback = self.fullscreen_views & (1 << place) != 0
                && view.fullscreen_pass().is_some_and(|pass| pass.fallback);
            if compute || fallback {
                textures.set_pass_layer(place as u32, self.reader_layer(place));
            }
        }
    }

    /// The views of `wanted`, a mask of view places, whose targets the frame changes: a pass of the
    /// view draws or runs, or the frame clears the target or makes it anew, which leaves it empty.
    /// A pass may write its target and leave its readers on the same layer, so
    /// [`FrameGraph::apply_compute_layers`] cannot tell. A pass whose steps are 0 writes nothing.
    /// Valid once the frame's [`FrameGraph::prepare`] ran.
    pub(crate) fn written(&self, wanted: u32) -> u32 {
        let mut written = wanted & (self.cleared | self.remade);
        if wanted == written || !self.frame_draws {
            return written;
        }
        let Some(plan) = self.graph.plan() else {
            return written;
        };
        for &(index, pass) in &self.view_passes {
            let place = usize::from(index);
            if wanted & (1 << place) != 0
                && self.view_draws(place)
                && self.steps(place)
                && plan.step_of(pass).is_some()
            {
                written |= 1 << place;
            }
        }
        written
    }

    /// False for a view whose pass keeps its states and takes no step in this frame.
    fn steps(&self, place: usize) -> bool {
        let view = &self.declared_views[place];
        let compute = view.compute_pass().filter(|pass| pass.history);
        let fallback = view.fullscreen_pass().filter(|pass| pass.history);
        compute.is_none_or(|pass| pass.steps > 0) && fallback.is_none_or(|pass| pass.steps > 0)
    }

    /// Asks `pipelines` for the pipelines of the graph's own passes: the final pass's, and those of
    /// bloom and ambient occlusion while the sketch turns them on. A builder asks before it records
    /// the pipelines that its frame creates. Frames that resolve into the canvas ask too, so the
    /// pipeline is ready once the render scale can drop. Bloom's and ambient occlusion's passes
    /// draw once their pipelines are built, by `pipelines_built`, the newest frame that the thread
    /// that draws drew with every pipeline built. Until then the frame keeps its passes without
    /// them: a pass whose pipeline still builds, or waits for its shader file, draws nothing, and a
    /// final pass that draws nothing leaves the canvas without its frame. The joined effects go by
    /// `joins_built` instead (see [`crate::frame::FrameInput::joins_built`]).
    #[optimize(size)]
    pub(crate) fn request_pipelines(
        &mut self,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
        joins_built: u32,
    ) {
        let wanted = self.steps.bloom.wanted();
        let final_bloom =
            (self.canvas_passes).request_pipelines(pipelines, pipelines_built, wanted);
        self.effects.request_pipelines(pipelines, joins_built);
        self.request_effect_joins(pipelines, joins_built);
        // The final pass must not draw nothing, so bloom waits for the build that reads its glow.
        let final_built = final_bloom.is_some_and(|id| pipelines.built(id, pipelines_built));
        let device = self.step_device();
        if self
            .steps
            .bloom
            .request_pipelines(device, pipelines, pipelines_built, final_built)
        {
            self.declared = false;
        }
        self.request_step(|steps| &mut steps.dof, pipelines, pipelines_built);
        self.request_step(|steps| &mut steps.motion_blur, pipelines, pipelines_built);
        self.request_step(|steps| &mut steps.subsurface, pipelines, pipelines_built);
        let device = self.step_device();
        self.steps
            .exposure
            .request_pipelines(device, pipelines, pipelines_built, true);
        self.steps
            .local_exposure
            .request_pipelines(device, pipelines, pipelines_built, true);
        self.request_step(|steps| &mut steps.taa, pipelines, pipelines_built);
        self.request_step(|steps| &mut steps.fog, pipelines, pipelines_built);
        let permutation = self.scene_color.permutation();
        let copy_built = self.copy_wanted() && {
            // WebGL2 has no multisampled textures: its backend gives the copy a copy of one sample.
            let multisampled = self.gpu_culling && self.samples > 1;
            let id = self.transmission.request_pipeline(
                pipelines,
                self.copy_format(),
                permutation,
                multisampled,
            );
            pipelines.built(id, pipelines_built)
        };
        let samples = self.step_device().depth_samples();
        self.change_screen(|graph| {
            graph.transmission.note_built(copy_built);
            (graph.screen).request_pipelines(samples, copy_built, pipelines, pipelines_built);
        });
        let targets = MotionViewTargets {
            color_format: self.scene_color.format(),
            samples: self.samples,
            tone_map: !self.scene_color.is_hdr(),
            multisampled: self.scene_depth_multisampled(),
        };
        if (self.motion_view).request(pipelines, targets, pipelines_built) {
            self.declared = false;
        }
        self.request_step(|steps| &mut steps.weighted, pipelines, pipelines_built);
        self.request_step(|steps| &mut steps.single, pipelines, pipelines_built);
        self.request_step(|steps| &mut steps.moment, pipelines, pipelines_built);
        self.request_step(|steps| &mut steps.depth_copy, pipelines, pipelines_built);
    }

    /// The format of the targets that the copies fill on WebGPU: the scene color's, or on the
    /// 8-bit path an sRGB texture, which the copy fills with the display color decoded, so that
    /// materials which sample a view's texture read linear color on both paths.
    fn view_target_format(&self) -> u32 {
        view_target_format(self.scene_color)
    }

    /// The format of the copy of the camera's opaque color: the format of views' targets, or
    /// 16-bit floats while surfaces that let light through want the copy and the scene color's
    /// packed small floats have no alpha for the opaque depth's code. A copy that only screen-space
    /// reflections read keeps the packed format, as they read its color alone.
    fn copy_format(&self) -> u32 {
        match self.view_target_format() {
            format::RG11B10_UFLOAT if self.transmission.wanted() => format::RGBA16_FLOAT,
            other => other,
        }
    }

    /// Asks `pipelines` for the pipeline of each full-screen pass of `views`. A builder asks with
    /// the views of the frame it records, so a new pass's pipeline builds before its first frame.
    pub(crate) fn request_fullscreen_pipelines(
        &mut self,
        pipelines: &mut PipelineCache,
        pipelines_built: u32,
        views: &[View],
    ) {
        self.fullscreen_built = 0;
        for (place, view) in views.iter().enumerate() {
            if let Some(pass) = view.fullscreen_pass().filter(|_| !view.is_removed()) {
                self.fullscreen.request_pipeline(pipelines, place, pass);
                let built = self
                    .fullscreen
                    .pipeline(place)
                    .is_some_and(|id| pipelines.built(id, pipelines_built));
                if place < MAX_VIEWS {
                    self.fullscreen_built |= u32::from(built) << place;
                }
            }
        }
        // The views that this frame declares, not the ones declared last frame: a view that appears
        // first in this frame, such as a reflection probe's capture views, asks for its copy now.
        let (format, permutation) = (self.view_target_format(), self.scene_color.permutation());
        if let Some(copies) = self.view_copies.as_mut() {
            copies.request_pipeline(
                pipelines,
                (format, permutation),
                pipelines_built,
                views.len() > 1,
            );
        }
    }

    /// Asks for the pipeline of the final pass's fold build while the sketch folds effects and the
    /// fold may draw, once the folded effects draw alone, as a group waits (see
    /// [`EffectPass::request_pipelines`]). A fold that may not draw, beside bloom for one, builds
    /// nothing until it may. It then plans the effects' passes with each group and the fold whose
    /// pipeline is built.
    fn request_effect_joins(&mut self, pipelines: &mut PipelineCache, pipelines_built: u32) {
        let fold = match self.effects.wanted_fold(pipelines, pipelines_built) {
            Some((first, template)) if self.may_fold() => {
                let multisampled =
                    self.scene_depth_multisampled() && self.effects.reads_depth(first);
                let id = self
                    .canvas_passes
                    .request_fold(pipelines, template, multisampled);
                pipelines.built(id, pipelines_built).then_some(first)
            }
            _ => None,
        };
        if self.effects.plan_built(pipelines, pipelines_built, fold) {
            self.declared = false;
        }
    }

    /// Records what the graph's own passes need before the frame's passes, from copies in the
    /// frame's arena: when the final pass runs, its objects, its settings when they changed, and
    /// its binding of the scene color when the frame made the plan's textures. The final pass
    /// grades with `grading`. Call it after [`FrameGraph::prepare`], and after the frame's texture
    /// uploads, so a color grading table whose last texels this frame uploads grades it.
    #[allow(clippy::too_many_arguments)]
    #[optimize(size)]
    pub(crate) fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        output: Output,
        grading: Grading,
        capsules: Capsules<'_>,
        eye: Option<[f64; 3]>,
        buffer_bytes: u32,
    ) -> Result<(), RecordError> {
        let frame = self.screen_frame();
        let sources = (self.screen).sources(self.screen_plan(), &Planned { graph: self });
        let made = self.textures_made;
        self.screen.upload(
            list,
            arena,
            frame,
            &sources,
            capsules,
            eye,
            buffer_bytes,
            made,
        )?;
        self.upload_step(|steps| &mut steps.subsurface, list, arena)?;
        self.upload_effects(list, arena)?;
        self.upload_fullscreen(list, arena)?;
        self.upload_compute(list, arena)?;
        self.upload_step(|steps| &mut steps.dof, list, arena)?;
        self.upload_motion_blur(list, arena)?;
        self.upload_step(|steps| &mut steps.taa, list, arena)?;
        self.upload_still_blend(list, arena)?;
        self.upload_final_step(|steps| &mut steps.exposure, list, arena)?;
        self.upload_final_step(|steps| &mut steps.local_exposure, list, arena)?;
        self.upload_step(|steps| &mut steps.fog, list, arena)?;
        self.bind_view_copies(list)?;
        self.bind_transmission(list)?;
        self.prepare_motion_view(list, arena)?;
        self.upload_step(|steps| &mut steps.weighted, list, arena)?;
        self.upload_step(|steps| &mut steps.single, list, arena)?;
        self.upload_step(|steps| &mut steps.moment, list, arena)?;
        self.upload_step(|steps| &mut steps.depth_copy, list, arena)?;
        self.bind_material_scene(list)?;
        if !self.final_runs() {
            return Ok(());
        }
        let scene_color = self
            .sampled_id(self.color_output())
            .expect("the final pass samples the scene color");
        let render_size = Size::Full.viewport(self.canvas, self.scale);
        self.upload_step(|steps| &mut steps.bloom, list, arena)?;
        let bloom = &self.steps.bloom;
        let bloom = bloom.declared().then(|| bloom.pass().final_inputs());
        let mask = self.mask.draws().then(|| {
            self.sampled_id(OUTLINE_MASK)
                .expect("the final pass reads the mask while it draws")
        });
        let outline = mask.map(|mask| OutlineInputs {
            mask,
            outline: self.mask.settings(),
        });
        let tone_mask = mask.filter(|_| self.mask.tones());
        let depth = || {
            self.sampled_id(SCENE_DEPTH)
                .expect("an effect that reads depth reads the scene depth")
        };
        let fold = (self.effects.fold_sources(depth)).map(|(buffer, depth, reads)| FoldInputs {
            buffer,
            depth,
            multisampled: self.scene_depth_multisampled() && reads,
        });
        let whole = FinalInputs {
            tone_mapping: output.tone_mapping,
            render_size,
            color: scene_color,
            bloom,
            grading,
            outline,
            tone_mask,
            fold,
            exposure: self.exposure_texel(),
            local: self
                .steps
                .local_exposure
                .drawn()
                .map(|settings| (settings, self.steps.local_exposure.pass().atlas())),
        };
        let shown = self.canvas_passes.two_step_declared().then(|| {
            let shown = self
                .sampled_id(self.shown_output())
                .expect("the two-step pass reads the first step's target");
            // The temporal upscale hands the second step the whole canvas's picture, which it then
            // only sharpens and grades.
            let upscaled = self.upscale_declared();
            (shown, if upscaled { self.canvas } else { render_size })
        });
        let inputs = CanvasInputs {
            whole,
            shown,
            // The first step reads the mask only once the declared graph holds that read.
            first_mask: tone_mask.filter(|_| self.mask.read),
            textures_made: self.textures_made,
            two_step: self.two_step_runs(),
        };
        self.canvas_passes.upload(list, arena, &inputs)
    }

    /// Uploads the still-camera accumulation's blend while it is declared (see
    /// [`StillView::upload_blend`]).
    fn upload_still_blend(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        let still = &self.canvas_passes.still;
        let textures = still.declared().then(|| {
            still.find(self.plan_stamp(), self.color_output(), |name| {
                self.sampled_id(name)
            })
        });
        let made = self.textures_made;
        (self.canvas_passes.still).upload_blend(list, arena, textures, made)
    }

    /// Records the custom effects' objects and blocks while effects run, and binds each effect to
    /// the textures it reads.
    #[inline(never)]
    #[optimize(size)]
    fn upload_effects(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        if !self.effects.run() {
            return Ok(());
        }
        let mut found = self.effects.found();
        let sources = found.get_or(self.plan_stamp(), || {
            self.effects
                .find(self.scene_output(), &Planned { graph: self })
        });
        self.effects.keep_sources(found);
        let blooms = self.effect_blooms();
        let input = self.post_input();
        self.effects.upload(list, arena, &sources, &blooms, input)
    }

    /// What the sketch's own WGSL reads of the frame.
    fn post_input(&self) -> PostInput {
        PostInput {
            frame: (self.canvas, self.scale),
            clock: self.clock,
            inverse_projection: self.inverse_projection,
            textures_made: self.textures_made,
        }
    }

    /// What each effect reads of bloom's chain: the two drawn levels between which its level lies,
    /// or no texture while the frame does not draw them.
    pub(crate) fn effect_blooms(&self) -> [EffectBloom; MAX_EFFECTS] {
        let mut found = [EffectBloom::default(); MAX_EFFECTS];
        let Some((BloomFrame { bloom, chain }, _)) = self.steps.bloom.declared_for() else {
            return found;
        };
        let rows_from_bottom = !self.gpu_culling;
        for (level, found) in self.effects.levels().into_iter().zip(&mut found) {
            let Some(read) = level.and_then(|level| {
                chain.level_read(
                    level as usize,
                    &bloom,
                    self.canvas,
                    self.scale,
                    rows_from_bottom,
                )
            }) else {
                continue;
            };
            let texture = |level: usize| self.sampled_id(BLOOM_LEVELS[level]).unwrap_or(0);
            *found = EffectBloom {
                textures: (texture(read.levels.0), texture(read.levels.1)),
                next: read.next,
                map: read.map,
            };
        }
        found
    }

    /// Records what the motion debug view's step reads while it draws: its objects, its block and
    /// its bind group, with the motion target's texture, or a blank one where the device draws
    /// none, and the scene depth's.
    #[optimize(size)]
    fn prepare_motion_view(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        if !self.motion_view.draws() {
            return Ok(());
        }
        let motion = self.motion_target_id();
        let depth = self
            .sampled_id(SCENE_DEPTH)
            .expect("the motion debug view reads the scene depth");
        let multisampled = self.scene_depth_multisampled();
        let render = self.render_size();
        self.motion_view.prepare(
            list,
            arena,
            motion,
            depth,
            multisampled,
            render,
            self.canvas,
        )
    }

    /// Records the full-screen passes' objects and the block of each pass that runs in the plan,
    /// and binds each to the textures that it reads.
    #[inline(never)]
    #[optimize(size)]
    pub(crate) fn upload_fullscreen(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        if self.fullscreen_views == 0 {
            return Ok(());
        }
        let PostInput {
            frame,
            clock,
            inverse_projection: inverse,
            textures_made: made,
        } = self.post_input();
        for place in 1..self.declared_views.len() {
            if self.fullscreen_views & (1 << place) == 0 || !self.pass_runs(place) {
                continue;
            }
            let view = self.declared_views[place];
            let Some(pass) = view.fullscreen_pass() else {
                continue;
            };
            let drawn = view_size(&view).made(self.canvas, self.scale);
            let color = match pass.source {
                PassSource::SceneColor => self.sampled_id(SCENE_COLOR),
                PassSource::OutlineMask if self.mask.read => self.sampled_id(OUTLINE_MASK),
                _ => None,
            };
            let depth = if pass.depth {
                self.sampled_id(SCENE_DEPTH)
            } else {
                None
            };
            let inputs = PassInputs {
                color: color.unwrap_or(0),
                depth: depth.unwrap_or(0),
            };
            if pass.fallback {
                // The fragment form reads the state before from its own scratch texture, which a
                // step fills from the state that it is not writing.
                let Some(target) = self.view_target(ViewId::from_index(place)) else {
                    continue;
                };
                self.fullscreen.prepare_fallback(
                    list,
                    arena,
                    (place, pass, target, inputs),
                    drawn,
                    frame,
                    clock,
                    inverse,
                    made,
                )?;
                continue;
            }
            self.fullscreen.prepare(
                list,
                arena,
                (place, pass, inputs),
                drawn,
                frame,
                clock,
                inverse,
                made,
            )?;
        }
        Ok(())
    }

    /// True when the full-screen or the compute pass of the view at `place` runs in the compiled
    /// plan.
    fn pass_runs(&self, place: usize) -> bool {
        // A cadence skips the frames between its turns, and the pass records and advances its
        // history state only in the frames that it draws.
        if !self.view_draws(place) {
            return false;
        }
        let Some(plan) = self.graph.plan() else {
            return false;
        };
        self.view_passes
            .iter()
            .filter(|&&(index, _)| usize::from(index) == place)
            .any(|&(_, pass)| {
                matches!(
                    self.roles[pass.index()],
                    Role::Fullscreen(_) | Role::Compute(_)
                ) && plan.step_of(pass).is_some()
                    && !self.rests(pass)
            })
    }

    /// Records the compute passes' objects and the block of each pass that runs in the plan, and
    /// binds each to its target.
    #[optimize(size)]
    fn upload_compute(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        if self.compute_views == 0 {
            return Ok(());
        }
        let upscale = (self.steps.taa.frame()).and_then(|frame| frame.taa.upscale);
        let counted = taa::counted_scale(upscale, self.scale);
        let frame = (self.canvas, self.scale, counted);
        let PostInput {
            clock,
            inverse_projection: inverse,
            textures_made: made,
            ..
        } = self.post_input();
        for place in 1..self.declared_views.len() {
            if self.compute_views & (1 << place) == 0 || !self.pass_runs(place) {
                continue;
            }
            let mut view = self.declared_views[place];
            let owed = self
                .runs_owed(place)
                .then(|| self.compute.settle(place))
                .flatten();
            if let (Some(values), Some(pass)) = (owed, view.compute_pass_mut()) {
                pass.values = values;
            }
            let Some(pass) = view.compute_pass() else {
                continue;
            };
            let Some(target) = self.view_target(ViewId::from_index(place)) else {
                continue;
            };
            let drawn = view_size(&view).made(self.canvas, self.scale);
            self.compute.prepare(
                list,
                arena,
                (place, pass, target),
                drawn,
                frame,
                clock,
                inverse,
                made,
            )?;
        }
        Ok(())
    }

    /// Uploads motion blur's blocks as [`Self::upload_step`] does, with what its setup takes from the
    /// graph: the blank motion texture where the device draws no motion, and the areas of the
    /// camera's image that other views cover.
    #[optimize(size)]
    fn upload_motion_blur(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
    ) -> Result<(), RecordError> {
        if !self.steps.motion_blur.declared() {
            return Ok(());
        }
        if !self.motion_supported() {
            self.motion_view.make_blank(list)?;
        }
        let areas = self.canvas_areas();
        self.steps.motion_blur.pass_mut().cover(areas);
        self.upload_step(|steps| &mut steps.motion_blur, list, arena)
    }

    /// Binds the copy of the camera's opaque color to the scene color and depth that it reads
    /// while it is declared, and finds the texture of its target, once for each compile of the
    /// graph.
    pub(crate) fn bind_transmission(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        if !self.transmission.declared() {
            return Ok(());
        }
        let mut found = self.transmission.found();
        let (color, depth, _) = found.get_or(self.plan_stamp(), || {
            let id = |name: &str| {
                self.sampled_id(name)
                    .expect("the transmission copy reads and writes planned textures")
            };
            let color = self
                .sampled_so_far_id(SCENE_COLOR)
                .expect("the transmission copy reads the scene color before the blended surfaces");
            (color, id(SCENE_DEPTH), id(transmission::COLOR))
        });
        self.transmission.keep(found);
        self.transmission
            .prepare(list, color, depth, self.textures_made)
    }

    /// Makes the bind groups that custom materials that read the scene's depth bind: one for the
    /// blank texel, which a draw before the copy exists or in another view binds, and one for the
    /// copy of the camera's opaque depth. The groups exist from the frame that first wants the
    /// copy, so a material whose pipeline is ready draws with the blank until the copy draws.
    fn bind_material_scene(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        self.material_scene_ready = self.material_scene_wanted && self.views > 0;
        if !self.material_scene_ready {
            return Ok(());
        }
        if !self.material_scene_has_blank {
            crate::effects::create_texel(list, self.blank_scene_depth, format::R32_FLOAT)?;
            self.material_scene_has_blank = true;
        }
        let blank = self.blank_scene_depth;
        let camera = self.depth_copy_texture().unwrap_or(blank);
        if self.material_scene_bound == camera && !self.textures_made {
            return Ok(());
        }
        let group = |list: &mut DrawList, id: u32, texture: u32| {
            list.push(
                Op::CreateBindGroup,
                &[
                    id,
                    bind_layout::MATERIAL_SCENE,
                    1,
                    0,
                    resource_kind::TEXTURE,
                    texture,
                    0,
                    0,
                ],
            )
        };
        group(list, self.material_scene, blank)?;
        group(list, self.material_scene + 1, camera)?;
        self.material_scene_bound = camera;
        Ok(())
    }

    /// Records the making of the mip levels of the copy of the camera's opaque color, after the
    /// render pass of `passes` when the copy drew in it.
    pub(crate) fn make_transmission_levels(
        &self,
        list: &mut DrawList,
        passes: &[PassId],
    ) -> Result<(), RecordError> {
        let copied = passes
            .iter()
            .any(|&pass| self.roles[pass.index()] == Role::TransmissionCopy);
        // Bounce light reads the copy's first level alone.
        let copied = copied && (self.transmission.draws() || self.screen_plan().ssr);
        if let (true, Some((.., target))) = (copied, self.transmission.found().last()) {
            list.push(Op::GenerateMipmaps, &[target, 0])?;
        }
        Ok(())
    }

    /// Makes each texture of the plan whose shape or size differs from what the draw lists made,
    /// with the views of its layers where passes draw into it by layer, and releases the textures
    /// and views the plan no longer has. Returns true when it made or released any, or moved a
    /// texture to another slot, which changes its id.
    ///
    /// A multisampled target is made again when the pass that takes the scene to the canvas
    /// changes, between the resolve pass and the final pass. On the Galaxy S25 (Adreno 830), a
    /// multisampled color texture whose first resolve went into the canvas resolves nothing into
    /// any other texture later.
    fn make_textures(&mut self, list: &mut DrawList) -> Result<bool, RecordError> {
        let start = list.len();
        let into_canvas = !self.final_runs();
        let plan = self
            .graph
            .plan()
            .expect("the graph compiled before its textures are made");
        let textures = plan.textures();
        let (canvas, scale) = (self.canvas, self.scale);
        let wanted = |index: usize| -> MadeTexture {
            let texture = textures[index];
            (
                texture,
                texture.size.made(canvas, scale),
                into_canvas && texture.target.samples > 1,
            )
        };
        let count = textures.len();
        // A pass that draws into one layer of an array needs a view of that layer. The targets of
        // compute passes need none: a dispatch binds the whole texture, a clear covers it, and the
        // fragment form makes views of its own.
        let by_layer = |texture: &PlannedTexture| {
            let target = texture.target;
            target.is_array()
                && !target.clearable
                && texture.usage & texture_usage::RENDER_ATTACHMENT != 0
        };
        // The textures and the views each have a run of ids, and an id past its run belongs to
        // another texture of the renderer.
        let layers = textures.iter().filter(|texture| by_layer(texture));
        let layers = layers.map(|texture| texture.target.layers).sum::<u32>();
        if (count as u32).max(layers) > LAYER_VIEWS {
            return Err(RecordError::GraphTexturesFull { limit: LAYER_VIEWS });
        }
        let capacity = count.max(self.made.len());
        self.slots.clear();
        self.slots.resize(count, NO_SLOT);
        self.slot_taken.clear();
        self.slot_taken.resize(capacity, false);
        self.slot_new.clear();
        self.slot_new.resize(capacity, false);
        // A view's target keeps the slot that it held while its texture stays as it was, so the
        // image it drew survives a plan that lists it elsewhere. One made anew at its old size
        // holds no image, and a view that has drawn draws into it once.
        let views = self.view_colors.len().min(MAX_VIEWS);
        for place in 1..views {
            let Some(resource) = self.view_colors[place] else {
                continue;
            };
            let Some(Surface::Texture(index)) = plan.texture_of(resource) else {
                continue;
            };
            let index = usize::from(index);
            let held = self.view_slots.get(place).copied().unwrap_or(NO_SLOT);
            let Some(old) = self.made.get(held as usize).copied().flatten() else {
                continue;
            };
            let new = wanted(index);
            if old == new && self.slots[index] == NO_SLOT && !self.slot_taken[held as usize] {
                self.slots[index] = held;
                self.slot_taken[held as usize] = true;
            } else if old.1 == new.1 && self.view_was_on(place) {
                self.refill |= 1 << place;
            }
        }
        // Every other texture keeps its own place where the slot there holds what it needs, and
        // then any free slot that holds it: one that a view's target moved keeps the slot that it
        // took, so the next make does not make it again.
        for index in 0..count {
            if self.slots[index] == NO_SLOT
                && !self.slot_taken[index]
                && self.made.get(index).copied().flatten() == Some(wanted(index))
            {
                self.slots[index] = index as u32;
                self.slot_taken[index] = true;
            }
        }
        for index in 0..count {
            if self.slots[index] != NO_SLOT {
                continue;
            }
            let new = Some(wanted(index));
            if let Some(slot) =
                (0..self.made.len()).find(|&slot| !self.slot_taken[slot] && self.made[slot] == new)
            {
                self.slots[index] = slot as u32;
                self.slot_taken[slot] = true;
            }
        }
        // The rest are made in a free slot: their own place where it is free, or the first free.
        let mut free = 0;
        for index in 0..count {
            if self.slots[index] != NO_SLOT {
                continue;
            }
            let slot = if self.slot_taken[index] {
                while self.slot_taken[free] {
                    free += 1;
                }
                free
            } else {
                index
            };
            self.slots[index] = slot as u32;
            self.slot_taken[slot] = true;
            self.slot_new[slot] = true;
            let made = wanted(index);
            create_texture(list, self.first_texture + slot as u32, (made.0, made.1))?;
            if self.made.len() <= slot {
                self.made.resize(slot + 1, None);
            }
            self.made[slot] = Some(made);
        }
        let mut layers = 0;
        let mut slots_moved = false;
        for index in 0..count {
            let target = textures[index].target;
            let slot = self.slots[index];
            let by_layer = by_layer(&textures[index]);
            let first_view = if by_layer { layers } else { NO_VIEWS };
            if by_layer {
                layers += target.layers;
            }
            let slot_moved = self.layer_slots.get(index) != Some(&slot);
            slots_moved |= slot_moved;
            let moved = self.layer_views.get(index) != Some(&first_view) || slot_moved;
            match self.layer_views.get_mut(index) {
                Some(views) => *views = first_view,
                None => self.layer_views.push(first_view),
            }
            match self.layer_slots.get_mut(index) {
                Some(held) => *held = slot,
                None => self.layer_slots.push(slot),
            }
            if by_layer && (self.slot_new[slot as usize] || moved) {
                let texture_id = self.first_texture + slot;
                for layer in 0..target.layers {
                    let view_id = self.first_texture + LAYER_VIEWS + first_view + layer;
                    list.push(Op::CreateTextureView, &[view_id, texture_id, 0, layer])?;
                }
            }
        }
        for view in layers..self.made_views {
            list.push(Op::DestroyTexture, &[self.view_id(view, 0)])?;
        }
        self.made_views = layers;
        self.layer_views.truncate(count);
        self.layer_slots.truncate(count);
        for slot in 0..self.made.len() {
            if !self.slot_taken[slot] && self.made[slot].take().is_some() {
                list.push(Op::DestroyTexture, &[self.first_texture + slot as u32])?;
            }
        }
        while self.made.last() == Some(&None) {
            self.made.pop();
        }
        let mut held = [NO_SLOT; MAX_VIEWS];
        for (held, &slot) in held.iter_mut().zip(&self.view_slots) {
            *held = slot;
        }
        self.view_slots.clear();
        self.view_slots.resize(views, NO_SLOT);
        for place in 1..views {
            if let Some(resource) = self.view_colors[place]
                && let Some(Surface::Texture(index)) = plan.texture_of(resource)
            {
                let slot = self.slots[usize::from(index)];
                if self.slot_new[slot as usize] || held.get(place) != Some(&slot) {
                    self.remade |= 1 << place;
                }
                self.view_slots[place] = slot;
            }
        }
        let changed = list.len() != start || slots_moved;
        self.moves = self.moves.wrapping_add(u32::from(changed));
        Ok(changed)
    }

    /// The stamp that values found in the plan hold for: the graph's compile and the last make
    /// that changed the plan's textures.
    pub(crate) fn plan_stamp(&self) -> PlanStamp {
        (self.graph.compiles(), self.moves)
    }

    /// The id of the view of `layer` of a texture whose views start at `first_view`.
    fn view_id(&self, first_view: u32, layer: u32) -> u32 {
        self.first_texture + LAYER_VIEWS + first_view + layer
    }

    /// Sets the frame's reflection probe filter, which [`Self::record`] records, and fills its last
    /// word, how the capture views' targets hold their light: 0 as it is on HDR color, and on the
    /// 8-bit path encoded, 1 in sRGB textures where a copy fills each target and 2 as the sRGB
    /// code where a view draws into its target directly.
    pub(crate) fn set_probe_filter(&mut self, filter: Option<[u32; 11]>) {
        let encoded =
            u32::from(self.scene_color.encodes_captures()) << u32::from(self.view_copies.is_none());
        self.probe_filter = filter.map(|mut words| {
            words[10] = encoded;
            words
        });
    }

    /// Records the plan's render and compute passes, then `finish`'s commands after them, such as
    /// copies, then submits them all. The graph records the final pass, and `record` the commands
    /// of each other declared pass. Each render pass clears its color targets to `clear`, except
    /// the passes of the outline mask, the skin pass and the motion target, which clear to zero: no
    /// object covers the mask there, no skin drew there, and still surfaces add no motion. A render
    /// pass whose passes all have roles that `skips` names is left out, so its targets keep what
    /// earlier frames drew. The words that differ between a frame that blends a still view and one
    /// that does not are noted for [`FrameGraph::word_marks`]: the accumulation's steps, the
    /// two-step pass's first step and the commands of the final pass or its still build.
    ///
    /// `after_compute` records commands after each compute step, and `after_all_compute` records
    /// them once, when the plan leaves its compute steps for the first render step. That is the
    /// place for a buffer that every compute pass may write and every render pass reads.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn record(
        &mut self,
        list: &mut DrawList,
        clear: impl Fn(ViewId) -> [f32; 4],
        skips: impl Fn(Role) -> bool,
        mut record: impl FnMut(&mut DrawList, Role) -> Result<(), RecordError>,
        mut after_compute: impl FnMut(&mut DrawList) -> Result<(), RecordError>,
        mut after_all_compute: impl FnMut(&mut DrawList) -> Result<(), RecordError>,
        finish: impl FnOnce(&mut DrawList) -> Result<(), RecordError>,
    ) -> Result<(), RecordError> {
        let mut marks = std::mem::take(&mut self.word_marks);
        marks.clear();
        marks.append(&mut self.upload_marks);
        let recorded = self.record_steps(
            list,
            clear,
            skips,
            &mut record,
            &mut after_compute,
            &mut after_all_compute,
            finish,
            &mut marks,
        );
        self.word_marks = marks;
        self.two_step_report = self.canvas_passes.two_step_report(self.scale);
        recorded
    }

    /// The two-step answers of the last recorded frame, for the development probe: whether the
    /// frame wanted the two-step pass, declared it, had its second step built and drew it, and the
    /// render scale in thousandths.
    pub(crate) fn two_step_report(&self) -> [u32; 5] {
        self.two_step_report
    }

    /// True when every pass of the step is the fragment form of a compute pass. WebGL2 records
    /// those draws itself, because its path runs no compute pass.
    fn is_fallback_step(&self, plan: &Plan, step: &Step) -> bool {
        let passes = plan.passes(step);
        !passes.is_empty()
            && passes.iter().all(|&pass| {
                matches!(
                    self.roles[pass.index()],
                    Role::Fullscreen(view)
                        if self.declared_views[view.index()]
                            .fullscreen_pass()
                            .is_some_and(|content| content.fallback)
                )
            })
    }

    /// Records the plan's passes for [`FrameGraph::record`], and notes the words that a still view
    /// changes in `marks`.
    #[allow(clippy::too_many_arguments)]
    fn record_steps(
        &mut self,
        list: &mut DrawList,
        clear: impl Fn(ViewId) -> [f32; 4],
        skips: impl Fn(Role) -> bool,
        record: &mut impl FnMut(&mut DrawList, Role) -> Result<(), RecordError>,
        after_compute: &mut impl FnMut(&mut DrawList) -> Result<(), RecordError>,
        after_all_compute: &mut impl FnMut(&mut DrawList) -> Result<(), RecordError>,
        finish: impl FnOnce(&mut DrawList) -> Result<(), RecordError>,
        marks: &mut Vec<Range<usize>>,
    ) -> Result<(), RecordError> {
        let plan = self
            .graph
            .plan()
            .expect("the graph compiled before the frame records");
        // The camera's passes read the capture views' targets, so the plan orders every capture
        // pass before them, and the probe's filter runs between.
        let mut filter = self.probe_filter;
        let mut all_compute_done = false;
        // The cascades that drew and whose parts of the map of the highest casters wait, a bit each.
        // The parts share passes, so they draw once the last cascade has.
        let mut casters = 0u32;
        for step in plan.steps() {
            let cascade = plan.passes(step).iter().any(|&pass| {
                match self.roles[pass.index()] {
                    // The still casters of the next cascade draw between two cascades.
                    Role::StillShadow(_) => true,
                    Role::Shadow(view) | Role::ShadowTint(view) => view.cascade_index().is_some(),
                    _ => false,
                }
            });
            if casters != 0 && !cascade {
                record(list, Role::SunReach(casters))?;
                casters = 0;
            }
            match step.kind {
                StepKind::Compute => {
                    // The fragment form of a compute pass on WebGL2 draws in render passes of its
                    // own, not in a compute pass that its path cannot run.
                    if self.is_fallback_step(plan, step) {
                        for &pass in plan.passes(step) {
                            // A view records nothing in a frame that is not its turn, by
                            // either the cadence's turn or the view's own switch.
                            if !self.draws(self.roles[pass.index()]) || self.rests(pass) {
                                continue;
                            }
                            let Role::Fullscreen(view) = self.roles[pass.index()] else {
                                continue;
                            };
                            let place = view.index();
                            let Some(content) = self.declared_views[place].fullscreen_pass() else {
                                continue;
                            };
                            if !content.fallback || (content.history && self.refills_only(place)) {
                                continue;
                            }
                            if let Some(target) = self.view_target(view) {
                                self.fullscreen.record_fallback(
                                    list,
                                    place,
                                    content,
                                    target,
                                    self.fallbacks.drawn(place),
                                )?;
                            }
                        }
                        continue;
                    }
                    let start = list.len();
                    let label = self.step_label(plan, step, false);
                    let code = plan
                        .passes(step)
                        .first()
                        .map_or(scope::NONE, |&pass| role_scope(self.roles[pass.index()]));
                    let mut began = false;
                    let mut wrote = false;
                    for &pass in plan.passes(step) {
                        // A view records nothing in a frame that is not its turn, by
                        // either the cadence's turn or the view's own switch.
                        if !self.draws(self.roles[pass.index()]) || self.rests(pass) {
                            continue;
                        }
                        // A sketch's compute pass is the graph's to record. Every other compute
                        // pass of the step belongs to the builder.
                        match self.roles[pass.index()] {
                            Role::Compute(view) => {
                                let place = view.index();
                                if let Some(pass) = self.declared_views[place].compute_pass() {
                                    if !began {
                                        list.push(Op::BeginComputePass, &[label, code])?;
                                        began = true;
                                    }
                                    let before = list.len();
                                    let drawn = view_size(&self.declared_views[place])
                                        .made(self.canvas, self.scale);
                                    if !(pass.history && self.refills_only(place)) {
                                        self.compute.record(list, place, pass, drawn)?;
                                    }
                                    wrote |= list.len() > before;
                                    if pass.history {
                                        // A reader later in this step samples the target, so the
                                        // pass ends and its states reach the target before the
                                        // reader records.
                                        if began {
                                            list.push(Op::EndComputePass, &[])?;
                                            began = false;
                                        }
                                        let before = list.len();
                                        self.compute.copy_states(list, place, pass)?;
                                        wrote |= list.len() > before;
                                    }
                                }
                            }
                            role => {
                                if !began {
                                    list.push(Op::BeginComputePass, &[label, code])?;
                                    began = true;
                                }
                                let before = list.len();
                                record(list, role)?;
                                wrote |= list.len() > before;
                            }
                        }
                    }
                    if began {
                        list.push(Op::EndComputePass, &[])?;
                    }
                    if wrote {
                        // A buffer that a compute pass writes reaches the commands that read it
                        // after the pass, not inside one: a copy between buffers needs its own
                        // place outside every pass.
                        after_compute(list)?;
                    } else {
                        list.truncate(start);
                    }
                }
                StepKind::Render { size, .. } => {
                    // Every compute write is final here, and no render pass has begun: the frame
                    // records a buffer's conversion once, before the first pass that reads it.
                    if !all_compute_done {
                        after_all_compute(list)?;
                        all_compute_done = true;
                    }
                    let passes = plan.passes(step);
                    if passes.iter().all(|&pass| {
                        let role = self.roles[pass.index()];
                        skips(role) || !self.draws(role) || self.rests(pass)
                    }) {
                        continue;
                    }
                    let camera = passes.iter().any(|&pass| {
                        matches!(
                            self.roles[pass.index()],
                            Role::Prepass(ViewId::CAMERA) | Role::Opaque(ViewId::CAMERA)
                        )
                    });
                    if camera && let Some(words) = filter.take() {
                        list.push(Op::ProbeFilter, &words)?;
                    }
                    // A step of passes that a still view's frame swaps for others is left out of the
                    // still comparison whole: its render pass's load operations may differ too.
                    let swapped_step = passes
                        .iter()
                        .all(|&pass| on_canvas(self.roles[pass.index()]));
                    let step_start = list.len();
                    // The two-step pass reads the meter's texel in its first step, so the meter
                    // records before that step.
                    let two_step = self.two_step_runs();
                    let finals = passes.iter().any(|&pass| {
                        let role = self.roles[pass.index()];
                        matches!(role, Role::Canvas(step) if step.tone_maps(two_step))
                    });
                    if finals {
                        self.steps.record_before_final(list)?;
                    }
                    // The bounce light's measure counts the screen texture that the camera's
                    // opaque pass is about to read, once the denoise has written it.
                    let opaque = passes.iter().any(|&pass| {
                        matches!(self.roles[pass.index()], Role::Opaque(ViewId::CAMERA))
                    });
                    if opaque && !self.screen_plan().estimate {
                        self.screen.record_measure(list)?;
                    }
                    let masks =
                        (passes.iter()).any(|&pass| self.roles[pass.index()].starts_empty());
                    let clear = if masks {
                        [0.0; 4]
                    } else if self.draws_surface_mask()
                        && passes
                            .iter()
                            .any(|&pass| matches!(self.roles[pass.index()], Role::Prepass(_)))
                    {
                        // The depth prepass's color is the bounce light's surface term: a pixel
                        // that no opaque surface covered is diffuse, so the gather that reads it
                        // falls back to the surface it cannot name.
                        [1.0; 4]
                    } else {
                        clear(self.view_of(passes))
                    };
                    if let Some(cascade) = self.copied_cascade(passes) {
                        self.copy_still_casters(list, cascade)?;
                    }
                    self.begin_render_pass(list, plan, step, clear)?;
                    self.set_render_area(list, size, self.step_rect(plan, step))?;
                    for &pass in plan.passes(step) {
                        let role = self.roles[pass.index()];
                        // Where the final pass and its still build share a step with other passes,
                        // the frame records one of them, and the still comparison leaves out which.
                        let swapped = on_canvas(role);
                        if swapped && !self.draws(role) {
                            continue;
                        }
                        let pass_start = list.len();
                        match role {
                            Role::Canvas(step) => {
                                self.canvas_passes.record(list, step, two_step)?
                            }
                            Role::Screen(step) => {
                                self.screen.record(list, step, self.screen_frame())?
                            }
                            Role::Effect(index) => self.effects.record(list, index)?,
                            Role::Step(step, pass) => {
                                let role = Role::Step(step, pass);
                                self.steps
                                    .record(list, (step, pass), &mut |list| record(list, role))?;
                            }
                            Role::ViewCopy(view) => {
                                if let Some(copies) = self.view_copies.as_ref() {
                                    copies.record(list, view.index())?;
                                }
                            }
                            Role::Fullscreen(view) => {
                                let place = view.index();
                                if let Some(pass) = self.declared_views[place].fullscreen_pass() {
                                    self.fullscreen.record(list, place, pass)?;
                                }
                            }
                            Role::TransmissionCopy => self.transmission.record(list)?,
                            Role::MotionView => self.motion_view.record(list)?,
                            role => record(list, role)?,
                        }
                        if swapped && !swapped_step {
                            marks.push(pass_start..list.len());
                        }
                    }
                    list.push(Op::EndRenderPass, &[])?;
                    // What the soft edges read of a cascade changes with the cascade's layer.
                    for &pass in passes {
                        if let Role::Shadow(view) = self.roles[pass.index()]
                            && let Some(cascade) = view.cascade_index()
                        {
                            casters |= 1 << cascade;
                        }
                    }
                    self.make_transmission_levels(list, passes)?;
                    // The estimate's measure counts the target that its last denoise just wrote.
                    let last = Role::Screen(ScreenStep::LAST_BOUNCE);
                    if self.screen_plan().estimate
                        && passes.iter().any(|&pass| self.roles[pass.index()] == last)
                    {
                        self.screen.record_measure(list)?;
                    }
                    if swapped_step {
                        marks.push(step_start..list.len());
                    }
                }
            }
        }
        if casters != 0 {
            record(list, Role::SunReach(casters))?;
        }
        finish(list)?;
        list.push(Op::Submit, &[])?;
        Ok(())
    }

    /// False for a feature's pass that the frame drops, and for the passes that a still view's frame
    /// draws in place of others, or others in place of them. Every other pass draws.
    pub(crate) fn draws(&self, role: Role) -> bool {
        // A view records its work only in a frame that is its turn: a cadence waits out the frames
        // between its turns, and the graph keeps its passes in the plan throughout.
        if let Some(view) = role_view_of(role)
            && !self.view_draws(view.index())
        {
            return false;
        }
        match role {
            Role::Canvas(step) => self.canvas_passes.draws(step, self.two_step_runs()),
            Role::Step(step, pass) => self.steps.draws(step, pass),
            Role::Clouds(step) => self.clouds.draws(step),
            Role::Overlays => self.overlays_draw,
            Role::Screen(step) => self.screen.draws(step, self.screen_frame()),
            // A resting bounce light needs no copy of its own.
            Role::TransmissionCopy => {
                self.screen.bounce_runs() || self.transmission.draws() || self.screen_plan().ssr
            }
            _ => true,
        }
    }

    /// What the frame records for a declared pass: the pass's role and its place among the passes
    /// of that role, packed into the label that the draw list carries.
    fn role_label(&self, role: Role) -> u32 {
        use PassRole as P;
        let view = |view: ViewId| view.index() as u32;
        let (code, place) = match role {
            Role::LightClusters => (P::LightClusters, 0),
            Role::LightDepth => (P::LightDepth, 0),
            Role::Skin => (P::Skin, 0),
            Role::Cull(view_id) => (P::Cull, view(view_id)),
            Role::Prepass(view_id) => (P::Prepass, view(view_id)),
            Role::Opaque(view_id) => (P::Opaque, view(view_id)),
            Role::Occluders(view_id) => (P::Occluders, view(view_id)),
            Role::Pyramid(view_id) => (P::Pyramid, view(view_id)),
            Role::LateCull(view_id) => (P::LateCull, view(view_id)),
            Role::Shadow(view_id) | Role::ShadowTint(view_id) => match view_id.cascade_index() {
                Some(cascade) => (P::ShadowCascade, cascade as u32),
                None => {
                    let tile = view_id.tile_index().unwrap_or_default() as u32;
                    let hero = self.tiles.and_then(|tiles| tiles.hero);
                    if hero == Some(tile) {
                        (P::ShadowHero, 0)
                    } else {
                        (P::ShadowTile, tile)
                    }
                }
            },
            Role::SunReach(cascades) => (P::SunReach, cascades.trailing_zeros()),
            Role::StillShadow(view_id) => (
                P::StillCascade,
                view_id.cascade_index().unwrap_or_default() as u32,
            ),
            Role::DebugLines => (P::DebugLines, 0),
            Role::Transparent(view_id) => (P::Transparent, view(view_id)),
            Role::Decals => (P::Decals, 0),
            Role::DecalRedraw => (P::DecalRedraw, 0),
            Role::Pick => (P::Pick, 0),
            Role::PickResolve => (P::PickResolve, 0),
            Role::Resolve => (P::Resolve, 0),
            Role::OutlineMask => (P::OutlineMask, 0),
            Role::SkinLight => (P::SkinLight, 0),
            Role::Screen(step) => step.label(),
            Role::Effect(step) => (P::Effect, u32::from(step)),
            Role::Step(step, pass) => step.label(pass),
            Role::Clouds(step) => (P::Clouds, u32::from(step)),
            Role::ViewCopy(view_id) => (P::ViewCopy, view(view_id)),
            Role::Fullscreen(view_id) => (P::Fullscreen, view(view_id)),
            Role::Compute(view_id) => (P::Compute, view(view_id)),
            Role::TransmissionCopy => (P::TransmissionCopy, 0),
            Role::Motion => (P::Motion, 0),
            Role::MotionView => (P::MotionView, 0),
            Role::Canvas(step) => (step.label(), 0),
            Role::Overlays => (P::Overlays, 0),
        };
        pass_role::label(code, place)
    }

    /// The label of a GPU pass: a render pass draws for the first of its declared passes, and a
    /// compute pass takes the role that all of its dispatches share, or [`PassRole::Compute`] when
    /// they differ, since one pass times them together.
    fn step_label(&self, plan: &Plan, step: &Step, render: bool) -> u32 {
        let mut label = 0;
        for (index, &pass) in plan.passes(step).iter().enumerate() {
            let each = self.role_label(self.roles[pass.index()]);
            if index == 0 {
                label = each;
            } else if !render && each != label {
                return pass_role::label(PassRole::Compute, 0);
            }
        }
        label
    }

    /// Begins a render pass with the step's attachments and their load and store operations.
    /// Depth clears to 0, the far plane of reversed depth.
    fn begin_render_pass(
        &self,
        list: &mut DrawList,
        plan: &Plan,
        step: &Step,
        clear: [f32; 4],
    ) -> Result<(), RecordError> {
        let (mut color, mut resolve, mut depth) = (NO_TARGET, NO_TARGET, NO_TARGET);
        let mut second = NO_TARGET;
        let mut flags = 0;
        for attachment in plan.attachments(step) {
            let (clears, stores) = if attachment.depth {
                depth = self.attachment_id(attachment.texture, attachment.layer);
                (pass_flags::CLEAR_DEPTH, pass_flags::STORE_DEPTH)
            } else if color != NO_TARGET {
                // Only the weighted layer draws into a second color target: its two sums, which
                // both clear and both store.
                debug_assert!(
                    second == NO_TARGET && attachment.resolve.is_none(),
                    "a render pass draws into at most two color targets, the second of one sample"
                );
                second = self.attachment_id(attachment.texture, attachment.layer);
                (pass_flags::CLEAR_COLOR, pass_flags::STORE_COLOR)
            } else {
                color = self.attachment_id(attachment.texture, attachment.layer);
                resolve = attachment
                    .resolve
                    .map_or(NO_TARGET, |into| self.texture_id(into));
                (pass_flags::CLEAR_COLOR, pass_flags::STORE_COLOR)
            };
            if attachment.load == LoadOp::Clear {
                flags |= clears;
            }
            if attachment.store == StoreOp::Store {
                flags |= stores;
            }
        }
        // The copy of the still casters' depth takes the place of the clear.
        if self.copied_cascade(plan.passes(step)).is_some() {
            flags &= !pass_flags::CLEAR_DEPTH;
        }
        let [r, g, b, a] = clear;
        let label = self.step_label(plan, step, true);
        // The step is one render pass, timed as one scope: the role of its first pass names it.
        let code = plan
            .passes(step)
            .first()
            .map_or(scope::NONE, |&pass| role_scope(self.roles[pass.index()]));
        let mut operands = [
            color,
            resolve,
            depth,
            r.to_bits(),
            g.to_bits(),
            b.to_bits(),
            a.to_bits(),
            0f32.to_bits(),
            flags,
            second,
            label,
            code,
        ];
        // The second color target's word is left out when the pass has none, so no reader takes a
        // sentinel there. The command's length names the form.
        let count = if second == NO_TARGET {
            operands[9] = label;
            operands[10] = code;
            11
        } else {
            12
        };
        list.push(Op::BeginRenderPass, &operands[..count])?;
        Ok(())
    }

    /// The cascade that `passes`, a step's, draw over a copy of its still casters' depth in this
    /// frame, or `None` for any other step.
    fn copied_cascade(&self, passes: &[PassId]) -> Option<u32> {
        let copied = self.shadows.map_or(0, |shadows| shadows.copied);
        let cascade = passes
            .iter()
            .find_map(|&pass| match self.roles[pass.index()] {
                Role::Shadow(view) => view.cascade_index(),
                _ => None,
            })? as u32;
        (copied & (1 << cascade) != 0).then_some(cascade)
    }

    /// Records the copy of cascade `cascade`'s layer of the still map into the shadow map. WebGPU
    /// copies depth a whole layer at a time.
    fn copy_still_casters(&self, list: &mut DrawList, cascade: u32) -> Result<(), RecordError> {
        let from = self.made_id(SHADOW_STILL);
        let to = self.made_id(SHADOW_MAP);
        let (Some(from), Some(to), Some(shadows)) = (from, to, self.shadows) else {
            return Ok(());
        };
        let size = shadows.map_size;
        let Some(layer) = shadows.still_layer(cascade) else {
            return Ok(());
        };
        list.push(
            Op::CopyTextureToTexture,
            &[from, 0, 0, 0, layer, to, 0, 0, 0, cascade, size, size, 1],
        )?;
        Ok(())
    }

    /// The draw list's id of the texture of the kept target `name`, once the graph compiled.
    fn made_id(&self, name: &str) -> Option<u32> {
        let plan = self.graph.plan()?;
        let surface = plan.texture_of(self.graph.find_resource(name)?)?;
        Some(self.texture_id(surface))
    }

    /// The rectangle of the canvas that a step draws into, for a step of a view that draws into
    /// one: its passes all belong to that view. `None` for any other step.
    fn step_rect(&self, plan: &Plan, step: &Step) -> Option<CanvasRect> {
        plan.passes(step)
            .iter()
            .find_map(|&pass| role_view(self.roles[pass.index()]))
            .and_then(|view| self.declared_views.get(view.index())?.canvas_rect())
    }

    /// The areas of the camera's image that other views cover: those that draw into rectangles of
    /// the canvas in the frame.
    #[optimize(size)]
    fn canvas_areas(&self) -> Areas {
        let (mut areas, mut count) = ([[0; 4]; MAX_VIEWS], 0);
        let drawn = self
            .declared_views
            .iter()
            .zip(&self.view_on)
            .filter(|(_, on)| **on)
            .filter_map(|(view, _)| view.canvas_rect());
        for (area, rect) in areas.iter_mut().zip(drawn) {
            *area = rect.area(self.canvas, self.scale).into();
            count += 1;
        }
        (areas, count)
    }

    /// Limits the render pass to the rectangle of the canvas that a view draws into, or to the
    /// corner of its targets that a step of `size` draws into at the frame's render scale. A
    /// render pass starts with its whole targets, so a step that draws into all of them records
    /// nothing.
    fn set_render_area(
        &self,
        list: &mut DrawList,
        size: Size,
        rect: Option<CanvasRect>,
    ) -> Result<(), RecordError> {
        if let Some(rect) = rect {
            let (x, y, width, height) = rect.area(self.canvas, self.scale);
            list.push(
                Op::SetViewport,
                &[x, y, width, height, 0f32.to_bits(), 1f32.to_bits()],
            )?;
            list.push(Op::SetScissor, &[x, y, width, height])?;
            return Ok(());
        }
        let (width, height) = size.viewport(self.canvas, self.scale);
        if (width, height) == size.made(self.canvas, self.scale) {
            return Ok(());
        }
        set_corner(list, (width, height))?;
        Ok(())
    }

    /// The draw list's id of the texture that passes sample for the resource of `name`, once the
    /// graph compiled, or `None` for a resource that the plan does not sample.
    pub(crate) fn sampled_id(&self, name: &str) -> Option<u32> {
        let plan = self.graph.plan()?;
        let surface = plan.sampled_texture_of(self.graph.find_resource(name)?)?;
        Some(self.texture_id(surface))
    }

    /// The draw list's id of the texture that the passes before a target's last draw sample for
    /// the resource of `name`, as [`FrameGraph::sampled_id`] gives it for the passes after.
    pub(crate) fn sampled_so_far_id(&self, name: &str) -> Option<u32> {
        let plan = self.graph.plan()?;
        let surface = plan.sampled_so_far_texture_of(self.graph.find_resource(name)?)?;
        Some(self.texture_id(surface))
    }

    /// The draw list's id of a surface: 0 for the canvas.
    fn texture_id(&self, surface: Surface) -> u32 {
        match surface {
            Surface::Canvas => 0,
            Surface::Texture(index) => {
                let index = usize::from(index);
                self.first_texture + self.slots.get(index).copied().unwrap_or(index as u32)
            }
        }
    }

    /// The draw list's id of what a render pass draws into: a surface, or the view of one of its
    /// layers where passes draw into it by layer.
    fn attachment_id(&self, surface: Surface, layer: u32) -> u32 {
        match surface {
            Surface::Texture(index) => match self.layer_views.get(usize::from(index)) {
                Some(&first) if first != NO_VIEWS => self.view_id(first, layer),
                _ => {
                    debug_assert!(layer == 0, "a pass draws into a layer through a view");
                    self.texture_id(surface)
                }
            },
            Surface::Canvas => 0,
        }
    }

    /// True when the frame's [`FrameGraph::prepare`] made or released a texture of the plan, so
    /// bind groups that name one must be made again.
    pub(crate) fn textures_made(&self) -> bool {
        self.textures_made
    }

    /// The draw list's id of the shadow map, which bind groups name, or `None` for a builder that
    /// binds none. Valid once the frame's [`FrameGraph::prepare`] made the plan's textures.
    pub(crate) fn shadow_map(&self) -> Option<u32> {
        if !self.shadow_map {
            return None;
        }
        self.made_id(SHADOW_MAP)
    }

    /// The draw list's id of the shadow atlas, which bind groups name, or `None` for a builder that
    /// binds no shadow map. Valid once the frame's [`FrameGraph::prepare`] made the plan's textures.
    pub(crate) fn shadow_atlas(&self) -> Option<u32> {
        if !self.shadow_map {
            return None;
        }
        self.made_id(SHADOW_ATLAS)
    }

    /// The draw list's id of the shadow tint map, which frame groups bind, or `None` while no
    /// material casts a tinted shadow. Valid once the frame's prepare made the plan's textures.
    pub(crate) fn shadow_tint_map(&self) -> Option<u32> {
        self.tint_shape()?;
        let plan = self.graph.plan()?;
        let surface = plan.texture_of(self.graph.find_resource(SHADOW_TINT)?)?;
        Some(self.texture_id(surface))
    }

    /// Binds the copy of each view whose copy runs to the texture of the view's image.
    #[optimize(size)]
    fn bind_view_copies(&mut self, list: &mut DrawList) -> Result<(), RecordError> {
        if self.view_copies.is_none() {
            return Ok(());
        }
        let made = self.textures_made;
        for place in 1..self.view_images.len() {
            let Some((image, copy)) = self.view_images[place] else {
                continue;
            };
            let Some(plan) = self.graph.plan() else {
                return Ok(());
            };
            if plan.step_of(copy).is_none() {
                continue;
            }
            let Some(surface) = plan.sampled_texture_of(image) else {
                continue;
            };
            let texture = self.texture_id(surface);
            if let Some(copies) = self.view_copies.as_mut() {
                copies.prepare(list, place, texture, made)?;
            }
        }
        Ok(())
    }

    /// Forgets the canvas size, the textures and views the draw lists made and the final pass's
    /// objects, so the next frame makes them all again, after the thread that draws replaced the
    /// GPU.
    #[optimize(size)]
    pub(crate) fn reset_gpu(&mut self) {
        self.made.clear();
        self.slots.clear();
        self.view_slots.clear();
        self.layer_views.clear();
        self.layer_slots.clear();
        self.made_views = 0;
        self.refill = 0;
        self.refill_served = 0;
        self.owed_runs = 0;
        self.fallbacks.reset_gpu();
        self.canvas = (0, 0);
        self.canvas_passes.reset_gpu();
        self.screen.reset_gpu();
        self.fullscreen.reset_gpu();
        self.compute.reset_gpu();
        self.effects.reset_gpu();
        self.steps.reset_gpu();
        if let Some(copies) = self.view_copies.as_mut() {
            copies.reset_gpu();
        }
        self.transmission.reset_gpu();
        self.motion_view.reset_gpu();
        // The blank texel and the two groups belong to the device that was lost.
        self.material_scene_has_blank = false;
        self.material_scene_bound = 0;
        self.material_scene_ready = false;
    }
}

/// The graph as a feature declares its passes in it (see [`FrameStep::declare`]).
pub(crate) struct Declare<'a> {
    graph: &'a mut FrameGraph,
    views: &'a [View],
    named: &'a [ViewPassNames],
    step: StepId,
    /// The passes that the feature added so far.
    passes: u8,
}

impl Declare<'_> {
    /// Adds the feature's next pass.
    pub(crate) fn add(&mut self, pass: Pass) {
        self.graph.add(pass, Role::Step(self.step, self.passes));
        self.passes += 1;
    }

    /// Adds a pass of the feature that goes by `number`, for a feature whose passes come from several
    /// places in the frame.
    pub(crate) fn add_as(&mut self, pass: Pass, number: usize) {
        self.graph.add(pass, Role::Step(self.step, number as u8));
        self.passes += 1;
    }

    /// Adds a pass that the frame builder records, as `role` says. It takes none of the feature's
    /// numbers.
    pub(crate) fn add_for_builder(&mut self, pass: Pass, role: Role) {
        self.graph.add(pass, role);
    }

    /// True on WebGPU, where a compute pass culls each view.
    pub(crate) fn culls_in_passes(&self) -> bool {
        self.graph.gpu_culling
    }

    /// Keeps the target `name` of `size` from frame to frame.
    pub(crate) fn keep(&mut self, name: &'static str, target: Target, size: Size) {
        self.graph.graph.keep(name, target, size);
    }

    /// The color that the scene's passes draw into.
    pub(crate) fn scene_color(&self) -> SceneColor {
        self.graph.scene_color
    }

    /// The size of the camera's view, or `None` in a frame without views.
    pub(crate) fn camera_size(&self) -> Option<Size> {
        self.views.first().map(view_size)
    }

    /// A pass `name` that draws the camera's surfaces, in a frame with views.
    pub(crate) fn camera_pass(&self, name: &'static str) -> Pass {
        let camera = &self.views[ViewId::CAMERA.index()];
        Pass::new(name, PassKind::Scene)
            .size(view_size(camera))
            .layers(camera.layers())
    }

    /// The pass of a layer of one sample, which tests against the scene's depth. A scene of one
    /// sample lends its own depth. A multisampled scene's pass creates the target `name` of one
    /// sample, and its first draw copies the scene depth into it, as the passes before leave it.
    pub(crate) fn layer_depth(&self, pass: Pass, name: &'static str) -> Pass {
        if self.graph.samples > 1 {
            pass.reads_so_far(SCENE_DEPTH)
                .creates(name, Target::depth(DEPTH_FORMAT))
        } else {
            pass.writes(SCENE_DEPTH)
        }
    }

    /// The depth target that [`Declare::layer_depth`] gave the layer's pass before.
    pub(crate) fn kept_layer_depth(&self, name: &'static str) -> &'static str {
        if self.graph.samples > 1 {
            name
        } else {
            SCENE_DEPTH
        }
    }

    /// The pass, which reads what the camera's surfaces read: the skinned vertices and the targets of
    /// other views.
    pub(crate) fn reads_surfaces(&self, mut pass: Pass) -> Pass {
        if self.graph.skins() {
            pass = pass.reads(SKINNED);
        }
        reads_targets(pass, self.views, self.named, ViewId::CAMERA.index())
    }

    /// The pass, which reads the copy of the camera's opaque depth while the frame makes it.
    pub(crate) fn reads_depth_copy(&self, pass: Pass) -> Pass {
        if self.graph.steps.depth_copy.declared() {
            pass.reads(DEPTH_COPY)
        } else {
            pass
        }
    }

    /// The pass, which reads the motion target where the device draws it.
    pub(crate) fn reads_motion(&self, pass: Pass) -> Pass {
        if self.graph.motion_supported() {
            pass.reads(MOTION_TARGET)
        } else {
            pass
        }
    }

    /// The scene's color before temporal anti-aliasing.
    pub(crate) fn unresolved_color(&self) -> &'static str {
        self.graph.unresolved_output()
    }

    /// The scene's color as the lens leaves it, before motion blur.
    pub(crate) fn focused_color(&self) -> &'static str {
        self.graph.focused_output()
    }

    /// The scene's color before the moment layer's anti-aliasing.
    pub(crate) fn unsmoothed_color(&self) -> &'static str {
        self.graph.unsmoothed_output()
    }

    /// The scene's lit color, before the volumetric fog and the custom effects.
    pub(crate) fn lit_color(&self) -> &'static str {
        self.graph.lit_output()
    }

    /// The scene's color after the custom effects.
    pub(crate) fn effects_color(&self) -> &'static str {
        self.graph.effects_output()
    }

    /// The color that bloom's first step reads.
    pub(crate) fn glow_color(&self) -> &'static str {
        self.graph.bloom_source()
    }

    /// The pass, which reads what the camera's opaque pass reads of the lights and the shadows, as
    /// the camera's frame group binds them.
    pub(crate) fn reads_lights(&self, mut pass: Pass) -> Pass {
        if self.graph.gpu_culling {
            pass = pass.reads(LIGHT_GRID);
        }
        if self.graph.shadow_map {
            pass = pass.reads(SHADOW_MAP).reads(SHADOW_ATLAS);
        }
        pass
    }

    /// The pass, which reads all that the camera's opaque pass reads of the light: the lights and the
    /// shadows, ambient occlusion, and the copy that screen-space reflections read.
    pub(crate) fn reads_scene_light(&self, pass: Pass) -> Pass {
        let mut pass = self.reads_lights(pass);
        if self.graph.screen_plan().ao {
            pass = pass.reads(screen::TARGET);
        }
        if self.graph.transmission.declared() {
            pass = pass.reads(transmission::COLOR);
        }
        pass
    }
}

/// The compiled graph as a feature finds the textures that its passes read in it (see
/// [`FrameStep::sources`]).
pub(crate) struct Planned<'a> {
    graph: &'a FrameGraph,
}

impl Planned<'_> {
    /// The id of the texture that the declared passes sample for the resource `name`.
    pub(crate) fn id(&self, name: &str) -> u32 {
        self.find(name)
            .expect("each pass of a feature reads a planned texture")
    }

    /// The id of the texture for the resource `name`, or `None` while no running pass samples it.
    pub(crate) fn find(&self, name: &str) -> Option<u32> {
        self.graph.sampled_id(name)
    }

    /// The id of the texture that the passes before the last draw into the resource `name` sample.
    pub(crate) fn so_far(&self, name: &str) -> u32 {
        (self.graph.sampled_so_far_id(name))
            .expect("the pass reads the target before its last draw")
    }

    /// The motion target's texture, or a blank one where the device draws none.
    pub(crate) fn motion(&self) -> u32 {
        (self.graph.motion_target_id()).unwrap_or(self.graph.motion_view.blank_id())
    }

    /// True while the temporal upscale takes the place of temporal anti-aliasing's resolve.
    pub(crate) fn upscales(&self) -> bool {
        self.graph.upscales()
    }

    /// The multisampled scene depth that the pass of [`Declare::layer_depth`] copies, or `None`
    /// where it tests against the scene's own.
    pub(crate) fn copied_depth(&self) -> Option<u32> {
        (self.graph.samples > 1).then(|| self.id(SCENE_DEPTH))
    }

    /// The texture of [`Declare::unresolved_color`].
    pub(crate) fn unresolved_color(&self) -> u32 {
        self.id(self.graph.unresolved_output())
    }

    /// The texture of [`Declare::focused_color`].
    pub(crate) fn focused_color(&self) -> u32 {
        self.id(self.graph.focused_output())
    }

    /// The texture of [`Declare::unsmoothed_color`].
    pub(crate) fn unsmoothed_color(&self) -> u32 {
        self.id(self.graph.unsmoothed_output())
    }

    /// The texture of [`Declare::lit_color`].
    pub(crate) fn lit_color(&self) -> u32 {
        self.id(self.graph.lit_output())
    }

    /// The texture of [`Declare::effects_color`].
    pub(crate) fn effects_color(&self) -> u32 {
        self.id(self.graph.effects_output())
    }

    /// The texture of [`Declare::glow_color`].
    pub(crate) fn glow_color(&self) -> u32 {
        self.id(self.graph.bloom_source())
    }

    /// The texture that the final pass reads the scene's color from.
    pub(crate) fn final_color(&self) -> u32 {
        self.id(self.graph.color_output())
    }

    /// The texel of automatic exposure, while its meter runs.
    pub(crate) fn exposure(&self) -> Option<u32> {
        self.graph.exposure_texel()
    }
}

/// The names of a view's passes and resources in the graph. The camera's view takes the scene's
/// names. A view with names of its own names its passes after its pass, and its depth after its
/// target. Any other view takes the engine's names, which end in its place.
struct ViewPassNames {
    culling: Cow<'static, str>,
    visible: Cow<'static, str>,
    prepass: Cow<'static, str>,
    opaque: Cow<'static, str>,
    transparent: Cow<'static, str>,
    color: Cow<'static, str>,
    depth: Cow<'static, str>,
    /// The image that the view draws where a pass copies it into the view's target, and that pass.
    image: Cow<'static, str>,
    copy: Cow<'static, str>,
    /// The targets of other views that the view reads.
    reads: Vec<Cow<'static, str>>,
    /// The depth prepass's surface term: the bounce light's diffuse share at each pixel, which the
    /// camera's gather reads. Each view writes its own.
    mask: Cow<'static, str>,
}

impl ViewPassNames {
    fn of(index: usize, view: &View, names: &ViewNames) -> Self {
        let reads = names.reads.iter().map(|name| name.clone().into()).collect();
        if index == ViewId::CAMERA.index() {
            return Self {
                culling: "Culling".into(),
                visible: "visible".into(),
                prepass: "DepthPrepass".into(),
                opaque: "Opaque".into(),
                transparent: "Transparent".into(),
                color: SCENE_COLOR.into(),
                depth: SCENE_DEPTH.into(),
                image: SCENE_COLOR.into(),
                copy: "Copy".into(),
                reads,
                mask: SURFACE_MASK.into(),
            };
        }
        if view.is_removed() || names.pass.is_empty() {
            return Self {
                culling: numbered("Culling", index),
                visible: numbered("visible", index),
                prepass: numbered("DepthPrepass", index),
                opaque: numbered("Opaque", index),
                transparent: numbered("Transparent", index),
                color: numbered("color", index),
                depth: numbered("depth", index),
                image: numbered("image", index),
                copy: numbered("Copy", index),
                reads,
                mask: numbered("surfaceMask", index),
            };
        }
        let pass = names.pass.as_str();
        let color = if names.target.is_empty() {
            joined(pass, "Color")
        } else {
            names.target.clone().into()
        };
        Self {
            culling: joined(pass, "Culling"),
            visible: joined(pass, "Visible"),
            prepass: joined(pass, "DepthPrepass"),
            opaque: pass.to_owned().into(),
            transparent: joined(pass, "Transparent"),
            depth: joined(&color, "Depth"),
            image: joined(&color, "Image"),
            copy: joined(pass, "Copy"),
            color,
            reads,
            mask: joined(pass, "SurfaceMask"),
        }
    }
}

/// `name` followed by `end`, without the text formatting code.
pub(crate) fn joined(name: &str, end: &str) -> Cow<'static, str> {
    let mut text = String::with_capacity(name.len() + end.len());
    text.push_str(name);
    text.push_str(end);
    Cow::Owned(text)
}

/// The format of the targets of views other than the camera's, which materials sample: the scene
/// color's on the HDR path, and 8-bit sRGB color on the 8-bit path, whose texels materials read
/// back as linear color.
fn view_target_format(scene_color: SceneColor) -> u32 {
    if scene_color.is_hdr() {
        scene_color.format()
    } else {
        format::RGBA8_UNORM_SRGB
    }
}

/// The format of a full-screen pass's target: the view targets' format, with an alpha channel even
/// where the scene color packs its color into 32 bits. A material that samples the pass's texture
/// reads its alpha, and the packed format has none to give: the pass's shader writes an alpha that
/// the target cannot hold, so every sampled alpha reads 1. That is the fault M3-V5 found.
pub(crate) fn fullscreen_target_format(scene_color: SceneColor) -> u32 {
    match view_target_format(scene_color) {
        format::RG11B10_UFLOAT => format::RGBA16_FLOAT,
        other => other,
    }
}

/// The size that a view draws at: its target's size in texels, or the render size halved as many
/// times as its target says.
fn view_size(view: &View) -> Size {
    view.target().graph_size()
}

/// The view whose work a role records, when it records for one view.
fn role_view_of(role: Role) -> Option<ViewId> {
    match role {
        Role::Cull(view)
        | Role::Prepass(view)
        | Role::Opaque(view)
        | Role::Occluders(view)
        | Role::Pyramid(view)
        | Role::LateCull(view)
        | Role::Shadow(view)
        | Role::ShadowTint(view)
        | Role::StillShadow(view)
        | Role::Transparent(view)
        | Role::ViewCopy(view)
        | Role::Fullscreen(view)
        | Role::Compute(view) => Some(view),
        _ => None,
    }
}

/// The view of a pass that draws a scene's objects, or `None` for a pass of another kind.
fn role_view(role: Role) -> Option<ViewId> {
    match role {
        Role::Opaque(view) | Role::Prepass(view) | Role::Transparent(view) => Some(view),
        _ => None,
    }
}

/// The GPU scope of a pass of `role`: the kind of step that it records, and its place among the
/// steps of that kind, such as the second step of bloom's chain. A view's scope carries the view's
/// place, which names a sketch's pass.
fn role_scope(role: Role) -> u32 {
    match role {
        Role::LightClusters => scope::LIGHT_CLUSTERS,
        Role::LightDepth => scope::LIGHT_DEPTH,
        Role::Skin => scope::SKIN,
        Role::Cull(view) => scope::of(scope::CULL, view.index() as u32),
        Role::Prepass(view) => scope::of(scope::PREPASS, view.index() as u32),
        Role::Opaque(view) => scope::of(scope::OPAQUE, view.index() as u32),
        Role::Occluders(view) => scope::of(scope::OCCLUDERS, view.index() as u32),
        Role::Pyramid(view) => scope::of(scope::PYRAMID, view.index() as u32),
        Role::LateCull(view) => scope::of(scope::LATE_CULL, view.index() as u32),
        Role::Shadow(view) | Role::ShadowTint(view) | Role::StillShadow(view) => {
            scope::of(scope::SHADOW, view.index() as u32)
        }
        Role::SunReach(cascades) => {
            let first = ViewId::cascade(cascades.trailing_zeros() as usize);
            scope::of(scope::SHADOW, first.index() as u32)
        }
        Role::DebugLines => scope::DEBUG_LINES,
        Role::Transparent(view) => scope::of(scope::TRANSPARENT, view.index() as u32),
        Role::Decals => scope::DECALS,
        Role::DecalRedraw => scope::DECAL_REDRAW,
        Role::Pick => scope::PICK,
        Role::PickResolve => scope::PICK_RESOLVE,
        Role::Resolve => scope::RESOLVE,
        Role::OutlineMask => scope::OUTLINE_MASK,
        Role::SkinLight => scope::SKIN_LIGHT,
        Role::Screen(step) => step.scope(),
        Role::Effect(step) => scope::of(scope::EFFECT, u32::from(step)),
        Role::Step(step, pass) => step.scope(pass),
        Role::Clouds(step) => scope::of(scope::CLOUDS, u32::from(step)),
        Role::ViewCopy(view) => scope::of(scope::VIEW_COPY, view.index() as u32),
        Role::Fullscreen(view) => scope::of(scope::FULLSCREEN, view.index() as u32),
        Role::Compute(view) => scope::of(scope::COMPUTE, view.index() as u32),
        Role::TransmissionCopy => scope::TRANSMISSION_COPY,
        Role::Motion => scope::MOTION,
        Role::MotionView => scope::MOTION_VIEW,
        Role::Canvas(step) => step.scope(),
        Role::Overlays => scope::OVERLAYS,
    }
}

/// True for a pass that draws on the canvas alone: the final pass, its still build, and the
/// overlays over them. What it records changes no accumulated color, so the still comparison leaves
/// it out.
fn on_canvas(role: Role) -> bool {
    matches!(role, Role::Canvas(_) | Role::Overlays)
}

/// The pass, optional when it belongs to a view other than the camera's, so it runs only while a
/// running pass reads what the view draws.
fn optional_beyond_camera(pass: Pass, index: usize) -> Pass {
    if index == ViewId::CAMERA.index() {
        pass
    } else {
        pass.optional()
    }
}

/// The pass of view `index`, reading the targets of other views that its objects may show: for
/// the camera's view, the target of every view that a texture shows, but a full-screen pass that
/// reads what the camera's view draws, whose image of the frame before it shows, and for any other
/// view, the targets that it names and those that are ready before the scene draws.
fn reads_targets(mut pass: Pass, views: &[View], named: &[ViewPassNames], index: usize) -> Pass {
    if index == ViewId::CAMERA.index() {
        for (other, view) in views.iter().enumerate().skip(1) {
            let after = view.fullscreen_pass().is_some_and(Fullscreen::reads_scene);
            if !view.is_removed() && view.target().shown && !after {
                pass = pass.reads(named[other].color.clone());
            }
        }
    } else {
        for name in &named[index].reads {
            pass = pass.reads(name.clone());
        }
        let ready = views_before_scene(views);
        for (other, view) in views.iter().enumerate().skip(1) {
            let target = &named[other].color;
            if ready & (1 << other) != 0
                && view.target().shown
                && !named[index].reads.contains(target)
            {
                pass = pass.reads(target.clone());
            }
        }
    }
    pass
}

/// Records the creation of a plan's texture under `id`, with its shape and the size it takes,
/// `made`. Bind groups see an array target as an array, whatever its layer count. A mipmapped
/// target has the whole chain of levels that its size takes.
fn create_texture(
    list: &mut DrawList,
    id: u32,
    (texture, (width, height)): (PlannedTexture, (u32, u32)),
) -> Result<(), RecordError> {
    let target = texture.target;
    let binding = if target.is_array() {
        view::D2_ARRAY
    } else {
        view::D2
    };
    let mips = if target.mipmapped {
        format::full_chain(width, height)
    } else {
        1
    };
    list.push(
        Op::CreateTexture,
        &[
            id,
            width,
            height,
            target.layers,
            target.format,
            texture.usage,
            target.samples,
            mips,
            binding,
        ],
    )?;
    Ok(())
}

#[cfg(test)]
pub(crate) mod test_graph;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ao::Ao;
    use crate::bloom::{ChainFrame, LEVELS, STEPS};
    use crate::bounce::BounceFrame;
    use crate::dof;
    use crate::final_pass::FinalPass;
    use crate::frame_step::CompileCache;
    use crate::local_exposure::LocalExposure;
    use crate::output::Antialias;
    use crate::sorted::SortedNeeds;
    use crate::view::ViewTarget;
    use test_graph::{
        IDS, bloom_sources, compute, drawn_frame, fallback, frame_graph, fullscreen,
        history_compute, operands, probe_frame, set_bloom, set_steps_for, shown, step_of, steps,
        stopped_pass,
    };

    #[test]
    fn a_mirror_view_fills_its_texture_at_a_share_of_the_render_size_and_culls_once() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.set_occlusion(true);
        let mirror = crate::mirror::Mirror::new([0.0, 1.0, 0.0], [0.0; 3]).unwrap();
        let mut reflection = View::mirror(mirror, None, None).with_target(ViewTarget {
            shown: true,
            ..ViewTarget::default()
        });
        reflection.follow_camera(1, 1);
        frames.sync(&[View::default(), reflection, shown()]);
        let size = |view: usize| frames.graph().pass_size(frames.opaque[view].1);
        assert_eq!(size(1), Size::Scaled(1));
        assert_eq!(size(2), Size::Full);
        assert!(frames.occludes(ViewId::CAMERA));
        assert!(
            !frames.occludes(ViewId::from_index(1)),
            "a mirror view culls once"
        );
        assert!(frames.occludes(ViewId::from_index(2)));
        // A new share of the render size declares the passes again.
        reflection.follow_camera(2, 1);
        frames.sync(&[View::default(), reflection, shown()]);
        assert_eq!(
            frames.graph().pass_size(frames.opaque[1].1),
            Size::Scaled(2)
        );
    }

    #[test]
    fn a_mirror_views_texture_is_made_again_at_each_new_render_scale() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.set_scaling(true, RenderScale::from_thousandths(500));
        let mirror = crate::mirror::Mirror::new([0.0, 1.0, 0.0], [0.0; 3]).unwrap();
        let mut reflection = View::mirror(mirror, None, None).with_target(ViewTarget {
            shown: true,
            ..ViewTarget::default()
        });
        reflection.follow_camera(1, 1);
        frames.sync(&[View::default(), reflection]);
        // A device's first frame counts the second step's build as built, so the frame may drop.
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        let mut list = DrawList::with_capacity(256);
        let half = RenderScale::from_thousandths(500);
        let made = |frames: &FrameGraph| {
            frames
                .made
                .iter()
                .flatten()
                .map(|made| made.1)
                .collect::<Vec<_>>()
        };
        frames.prepare(&mut list, (64, 48), half).unwrap();
        assert!(frames.textures_made());
        assert!(
            made(&frames).contains(&(16, 12)),
            "half of the render size of 32 x 24: {:?}",
            made(&frames)
        );
        frames.prepare(&mut list, (64, 48), half).unwrap();
        assert!(!frames.textures_made(), "the same scale makes nothing");
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
        assert!(frames.textures_made());
        assert!(made(&frames).contains(&(32, 24)));
        assert!(!made(&frames).contains(&(16, 12)));
        // The camera's own targets keep the canvas's size at any render scale.
        assert!(made(&frames).contains(&(64, 48)));
    }

    #[test]
    fn the_layers_of_compute_passes_take_no_views_of_the_graph() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.sync(&[View::default(), history_compute(true, 1, 128)]);
        let mut list = DrawList::with_capacity(4096);
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
        let target = frames
            .view_target(ViewId::from_index(1))
            .expect("the frame makes the target");
        let created = operands(&list, Op::CreateTexture);
        let made = created.iter().find(|texture| texture[0] == target);
        assert_eq!(made.expect("the plan makes the target")[3], 256);
        assert!(operands(&list, Op::CreateTextureView).is_empty());
    }

    #[test]
    fn a_plan_has_ids_for_every_view_at_a_size_of_its_own() {
        let lens = ([1.0; 16], [1.0; 16]);
        for (gpu_culling, scene_color) in [
            (true, format::RGBA16_FLOAT),
            (true, format::CANVAS),
            (false, format::RGBA16_FLOAT),
            (false, format::CANVAS),
        ] {
            let mut frames = frame_graph(scene_color, Antialias::Msaa, gpu_culling, true);
            let mut views = vec![View::default()];
            views.extend((1..MAX_VIEWS as u32).map(|k| {
                View::default().with_target(ViewTarget {
                    size: Some((16 + 4 * k, 20 + 4 * k)),
                    shown: true,
                    ..ViewTarget::default()
                })
            }));
            let mut list = DrawList::with_capacity(65536);
            // The bounce light's surface term gives each view the most textures: its two passes and
            // the resolves of their colors.
            frames.set_occlusion(true);
            frames.change_screen(|graph| {
                graph
                    .screen
                    .set_ao(Some(Ao::default()), None, Some(lens), 0.5)
            });
            for _ in 0..2 {
                frames.sync(&views);
                frames
                    .prepare(&mut list, (320, 180), RenderScale::FULL)
                    .unwrap_or_else(|error| panic!("culls on the GPU: {gpu_culling}: {error:?}"));
                frames.change_screen(|graph| {
                    graph.screen.set_bounce(Some(BounceFrame {
                        bounce: crate::bounce::Bounce::default(),
                        projection: (Mat4::default(), Mat4::default()),
                        mirrors: Default::default(),
                        estimate: None,
                    }))
                });
                frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
            }
            let textures = frames.made.len();
            // Each view takes its image, its depth and copies of their own of one sample at least.
            assert!(
                textures > 4 * MAX_VIEWS,
                "{textures}: the views share no texture"
            );
        }
    }

    #[test]
    fn a_plan_with_more_layers_than_the_graph_has_ids_for_is_refused() {
        let mut list = DrawList::with_capacity(4096);
        layered(LAYER_VIEWS)
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        list.clear();
        assert_eq!(
            layered(LAYER_VIEWS + 1).prepare(&mut list, (64, 64), RenderScale::FULL),
            Err(RecordError::GraphTexturesFull { limit: LAYER_VIEWS })
        );
        assert!(operands(&list, Op::CreateTexture).is_empty());
    }

    #[test]
    fn a_plan_that_was_refused_is_refused_again_until_it_changes() {
        let mut frames = layered(LAYER_VIEWS + 1);
        let mut list = DrawList::with_capacity(4096);
        for frame in 0..3 {
            assert_eq!(
                frames.prepare(&mut list, (64, 64), RenderScale::FULL),
                Err(RecordError::GraphTexturesFull { limit: LAYER_VIEWS }),
                "frame {frame} would draw with textures that no list made"
            );
        }
    }

    #[test]
    fn a_compute_pass_runs_before_each_pass_that_draws_a_material_reading_it() {
        // A material's vertex offset may sample a compute pass's output, so every pass that draws
        // the material reads the output and runs after the pass: a shadow cascade, the motion pass
        // and the pick.
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.bind_shadow_map(CascadeDepth::Unorm16);
        frames.set_shadows(Some(ShadowPasses {
            cascades: 1,
            map_size: 8,
            layers: 1,
            keeps_still: false,
            kept: 0,
            copied: 0,
        }));
        frames.sync(&[View::default()]);
        frames.set_motion(true, None);
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        frames.allow_motion(true, true);
        frames.set_picking(true);
        let mut list = DrawList::with_capacity(4096);
        // Nothing ties the pass to the other passes while no material samples it.
        frames.sync(&[View::default(), compute(true)]);
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        assert!(
            step_of(&frames, "Opaque1").is_some(),
            "a texture shows the pass"
        );
        assert!(step_of(&frames, "ShadowCascade0").is_some());
        assert!(step_of(&frames, "Motion").is_some());
        assert!(step_of(&frames, "Pick").is_some());

        // A material that the camera does not draw: only a shadow caster, the motion pass or the
        // pick draws it, so no texture shows the pass to the camera. The pass reads a full-screen
        // view that the graph declares after the camera, which the graph runs first, so the pass
        // itself cannot run early: only the reading pass's edge puts it first. Without that edge
        // the reader runs before the pass, and the pass is culled because nothing else reads it.
        let mut field = compute(false);
        field.compute_pass_mut().unwrap().maps.views = 1 << 2;
        let views = [View::default(), field, fullscreen(PassSource::None, false)];
        let readers = [
            (
                "ShadowCascade0",
                DrawnViews {
                    casters: 1 << 1,
                    ..DrawnViews::default()
                },
            ),
            (
                "Motion",
                DrawnViews {
                    motion: 1 << 1,
                    ..DrawnViews::default()
                },
            ),
            (
                "Pick",
                DrawnViews {
                    pick: 1 << 1,
                    ..DrawnViews::default()
                },
            ),
        ];
        for (reader, drawn) in readers {
            frames.set_drawn_views(drawn);
            frames.sync(&views);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            let pass = step_of(&frames, "Opaque1")
                .unwrap_or_else(|| panic!("{reader}: the pass runs because the reader reads it"));
            let reading =
                step_of(&frames, reader).unwrap_or_else(|| panic!("{reader}: the reader runs"));
            assert!(
                pass < reading,
                "{reader}: the pass runs at step {pass}, before its reader at {reading}"
            );
        }
    }

    #[test]
    fn a_pass_label_names_the_hero_tile_apart_from_the_cascades() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.bind_shadow_map(CascadeDepth::Unorm16);
        frames.set_shadows(Some(ShadowPasses {
            cascades: 1,
            map_size: 8,
            layers: 1,
            keeps_still: false,
            kept: 0,
            copied: 0,
        }));
        frames.set_tiles(Some(TilePasses {
            tiles: 2,
            size: 8,
            hero: Some(1),
        }));
        assert_eq!(
            frames.role_label(Role::Shadow(ViewId::cascade(0))),
            pass_role::label(PassRole::ShadowCascade, 0)
        );
        assert_eq!(
            frames.role_label(Role::Shadow(ViewId::tile(0))),
            pass_role::label(PassRole::ShadowTile, 0)
        );
        assert_eq!(
            frames.role_label(Role::Shadow(ViewId::tile(1))),
            pass_role::label(PassRole::ShadowHero, 0),
            "the atlas's last tile holds the hero while the sun names one"
        );
    }

    #[test]
    fn a_recorded_frame_gives_each_pass_the_label_of_what_it_draws_for() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.bind_shadow_map(CascadeDepth::Unorm16);
        frames.set_shadows(Some(ShadowPasses {
            cascades: 1,
            map_size: 8,
            layers: 1,
            keeps_still: false,
            kept: 0,
            copied: 0,
        }));
        frames.set_tiles(Some(TilePasses {
            tiles: 2,
            size: 8,
            hero: Some(1),
        }));
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(8192);
        let mut pipelines = PipelineCache::default();
        frames.request_pipelines(&mut pipelines, 1, 1);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        pipelines.create_new(&mut list, 2).unwrap();
        frames.request_pipelines(&mut pipelines, 2, 2);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        list.clear();
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| false,
                |list, role| {
                    // A compute pass that records nothing is left out, so the frame's compute
                    // work takes a dispatch of its own.
                    if matches!(role, Role::LightClusters | Role::Cull(_)) {
                        list.push(Op::Dispatch, &[1, 1, 1])?;
                    }
                    Ok(())
                },
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        let labels: Vec<u32> = operands(&list, Op::BeginRenderPass)
            .iter()
            .map(|pass| if pass.len() == 12 { pass[10] } else { pass[9] })
            .collect();
        assert!(labels.iter().all(|&label| label != 0));
        assert!(
            labels.contains(&pass_role::label(PassRole::ShadowCascade, 0)),
            "{labels:?}"
        );
        assert!(labels.contains(&pass_role::label(PassRole::ShadowHero, 0)));
        let computes = operands(&list, Op::BeginComputePass);
        assert!(computes.iter().all(|pass| pass.len() == 2 && pass[0] != 0));
        assert!(
            computes
                .iter()
                .any(|pass| pass[0] == pass_role::label(PassRole::Compute, 0)),
            "a step of unlike compute passes takes the compute role: {computes:?} {:?}",
            steps(&frames)
        );
    }

    #[test]
    fn views_after_the_camera_take_their_number_in_their_names() {
        assert_eq!(view_name(0, "sceneColor", "color"), "sceneColor");
        assert_eq!(view_name(1, "sceneColor", "color"), "color1");
        assert_eq!(view_name(10, "Opaque", "Opaque"), "Opaque10");
        assert_eq!(view_name(31, "Opaque", "Opaque"), "Opaque31");
    }

    #[test]
    fn each_role_names_a_step_of_the_frame() {
        assert_eq!(role_scope(Role::Opaque(ViewId::CAMERA)), scope::OPAQUE);
        assert_eq!(
            role_scope(Role::Transparent(ViewId::from_index(3))),
            scope::of(scope::TRANSPARENT, 3)
        );
        assert_eq!(
            role_scope(Role::Step(StepId::Bloom, 2)),
            scope::of(scope::BLOOM, 2)
        );
        assert_eq!(role_scope(Role::Canvas(CanvasStep::Final)), scope::FINAL);
        // Two steps never share a kind, so a scope names one step of the frame.
        let kinds = [
            scope::LIGHT_CLUSTERS,
            scope::SKIN,
            scope::CULL,
            scope::PREPASS,
            scope::OPAQUE,
            scope::OCCLUDERS,
            scope::PYRAMID,
            scope::LATE_CULL,
            scope::SHADOW,
            scope::DEBUG_LINES,
            scope::TRANSPARENT,
            scope::DECALS,
            scope::DECAL_REDRAW,
            scope::PICK,
            scope::PICK_RESOLVE,
            scope::RESOLVE,
            scope::BLOOM,
            scope::OUTLINE_MASK,
            scope::SKIN_LIGHT,
            scope::SUBSURFACE,
            scope::AO,
            scope::SSR,
            scope::EFFECT,
            scope::DOF,
            scope::MOTION_BLUR,
            scope::FOG_LIGHT,
            scope::FOG_BLOCK,
            scope::FOG_SUM,
            scope::FOG_APPLY,
            scope::TAA,
            scope::VIEW_COPY,
            scope::FULLSCREEN,
            scope::COMPUTE,
            scope::TRANSMISSION_COPY,
            scope::MOTION,
            scope::MOTION_VIEW,
            scope::WEIGHTED,
            scope::WEIGHTED_COMPOSITE,
            scope::SINGLE,
            scope::SINGLE_COMPOSITE,
            scope::PARTICLE_DEPTH_COPY,
            scope::ACCUMULATE,
            scope::FINAL,
            scope::FINAL_STILL,
            scope::FINAL_BLOOM,
            scope::OUTPUT,
            scope::OUTPUT_BLOOM,
        ];
        assert!(!kinds.contains(&scope::NONE));
        for (at, &kind) in kinds.iter().enumerate() {
            assert_eq!(
                kinds.iter().position(|&other| other == kind),
                Some(at),
                "two steps share the kind {kind}"
            );
        }
    }

    #[test]
    fn each_view_adds_its_passes_and_the_8_bit_path_resolves_into_the_canvas() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        frames.sync(&[View::default(), shown()]);
        let graph = frames.graph();
        let names = [
            "LightClusters",
            "Culling",
            "Culling1",
            "Opaque",
            "Opaque1",
            "DebugLines",
            "Transparent",
            "Transparent1",
            "Copy1",
            "OutlineCulling",
            "ToneCulling",
            "OutlineMask",
            "Resolve",
            "Final",
            "FinalOutline",
        ];
        assert_eq!(graph.pass_count(), names.len());
        for (place, name) in names.into_iter().enumerate() {
            assert_eq!(graph.find_pass(name).map(PassId::index), Some(place));
        }
        assert_eq!(
            frames.roles,
            [
                Role::LightClusters,
                Role::Cull(ViewId::CAMERA),
                Role::Cull(ViewId::from_index(1)),
                Role::Opaque(ViewId::CAMERA),
                Role::Opaque(ViewId::from_index(1)),
                Role::DebugLines,
                Role::Transparent(ViewId::CAMERA),
                Role::Transparent(ViewId::from_index(1)),
                Role::ViewCopy(ViewId::from_index(1)),
                Role::Cull(ViewId::OUTLINE),
                Role::Cull(ViewId::TONE),
                Role::OutlineMask,
                Role::Resolve,
                Role::Canvas(CanvasStep::Final),
                Role::Canvas(CanvasStep::Final),
            ]
        );
        for (place, name) in names.into_iter().enumerate() {
            let on = matches!(
                name,
                "LightClusters" | "Culling" | "Culling1" | "Resolve" | "Copy1"
            ) || name.starts_with("Opaque");
            let pass = graph.find_pass(name).unwrap();
            assert_eq!(
                (pass.index(), graph.is_enabled(pass)),
                (place, on),
                "{name}"
            );
        }
        assert!(graph.is_enabled(graph.find_pass("Resolve").unwrap()));

        // A render scale that can drop needs the final pass to scale the image up.
        frames.set_scaling(true, RenderScale::FULL);
        let graph = frames.graph();
        assert!(graph.is_enabled(graph.find_pass("Final").unwrap()));
        assert!(!graph.is_enabled(graph.find_pass("Resolve").unwrap()));

        // The WebGL2 path culls on the job workers, so its graph has no culling passes.
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, false, false);
        frames.sync(&[View::default()]);
        assert_eq!(frames.graph().pass_count(), 7);
        assert_eq!(frames.roles[0], Role::Opaque(ViewId::CAMERA));
    }

    #[test]
    fn one_sample_modes_draw_the_scene_color_that_the_final_pass_reads_on_both_paths() {
        for scene_color in [format::RGBA16_FLOAT, format::CANVAS] {
            for antialias in [Antialias::Fxaa, Antialias::None] {
                let mut frames = frame_graph(scene_color, antialias, true, false);
                frames.sync(&[View::default()]);
                assert_eq!(frames.scene_targets().samples, 1);
                let graph = &mut frames.graph;
                assert!(graph.compile().unwrap());
                assert!(graph.is_enabled(graph.find_pass("Final").unwrap()));
                assert!(!graph.is_enabled(graph.find_pass("Resolve").unwrap()));
                // No texture has more than one sample, and the final pass reads the color that
                // the scene draws into, which nothing resolves.
                let plan = graph.plan().unwrap();
                assert!(plan.textures().iter().all(|t| t.target.samples == 1));
                assert_eq!(plan.textures().len(), 2);
                let scene = graph.find_resource(SCENE_COLOR).unwrap();
                assert!(matches!(
                    plan.sampled_texture_of(scene),
                    Some(Surface::Texture(_))
                ));
                for step in plan.steps() {
                    assert!(plan.attachments(step).iter().all(|a| a.resolve.is_none()));
                }
                assert_eq!(
                    frames.upload_bound(),
                    FinalPass::UPLOAD_BYTES,
                    "a moving view's frames"
                );
            }
        }
    }

    #[test]
    fn transient_attachments_only_where_the_device_has_them() {
        use null3d_gpu::drawlist::texture_usage::TRANSIENT_ATTACHMENT;
        for transient in [false, true] {
            let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, transient);
            frames.sync(&[View::default()]);
            let graph = &mut frames.graph;
            graph.compile().unwrap();
            // The multisampled color and the depth live within the scene's render pass. The
            // texture that the color resolves into lasts until the final pass reads it.
            let short_lived: Vec<_> = graph
                .plan()
                .unwrap()
                .textures()
                .iter()
                .filter(|t| t.usage & TRANSIENT_ATTACHMENT != 0)
                .map(|t| t.target)
                .collect();
            let expected = if transient {
                vec![
                    Target::depth(DEPTH_FORMAT).samples(4),
                    Target::color(format::RGBA16_FLOAT).samples(4),
                ]
            } else {
                Vec::new()
            };
            assert_eq!(short_lived.len(), expected.len());
            for target in expected {
                assert!(short_lived.contains(&target), "{target:?}");
            }
        }
    }

    #[test]
    fn debug_lines_join_the_camera_render_pass_only_in_frames_with_lines() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        frames.sync(&[View::default(), shown()]);
        let mut list = DrawList::with_capacity(256);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        let without = steps(&frames);
        assert_eq!(
            without,
            [
                vec!["LightClusters", "Culling", "Culling1"],
                vec!["Opaque1"],
                vec!["Copy1"],
                vec!["Opaque", "Resolve"],
            ]
        );

        frames.set_debug_lines(true);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert_eq!(
            steps(&frames)[3],
            ["Opaque", "DebugLines", "Resolve"],
            "the lines draw over the camera's opaque objects, before the color resolves"
        );
        // The lines change no texture of the plan.
        list.clear();
        frames.set_debug_lines(false);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert_eq!(steps(&frames), without);
        assert!(list.is_empty(), "switching the lines makes no texture");
    }

    #[test]
    fn a_frame_with_lights_reduces_the_camera_depth_after_its_opaque_pass() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        frames.set_light_depth(true);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(256);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        let built = steps(&frames);
        let flat: Vec<&str> = built.iter().flatten().map(String::as_str).collect();
        let opaque = flat
            .iter()
            .position(|name| *name == "Opaque")
            .expect("an opaque pass");
        let depth = flat
            .iter()
            .position(|name| *name == "LightDepth")
            .expect("a depth reduction");
        assert!(
            depth > opaque,
            "the reduction reads the depth that the opaque pass leaves: {flat:?}"
        );
        // A frame without a local light declares no reduction, so its depth stays transient.
        let mut plain = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        plain.sync(&[View::default()]);
        plain
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert!(
            !steps(&plain)
                .iter()
                .flatten()
                .any(|name| name == "LightDepth")
        );
    }

    #[test]
    fn each_view_depth_prepass_draws_first_in_its_render_pass_and_creates_its_depth() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        frames.set_depth_prepass(true);
        frames.sync(&[View::default(), shown()]);
        assert_eq!(
            frames.roles[..7],
            [
                Role::LightClusters,
                Role::Cull(ViewId::CAMERA),
                Role::Cull(ViewId::from_index(1)),
                Role::Prepass(ViewId::CAMERA),
                Role::Opaque(ViewId::CAMERA),
                Role::Prepass(ViewId::from_index(1)),
                Role::Opaque(ViewId::from_index(1)),
            ]
        );
        let mut list = DrawList::with_capacity(256);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        let with = steps(&frames);
        assert_eq!(
            with,
            [
                vec!["LightClusters", "Culling", "Culling1"],
                vec!["DepthPrepass1", "Opaque1"],
                vec!["Copy1"],
                vec!["DepthPrepass", "Opaque", "Resolve"],
            ]
        );
        // The prepass begins each view's render pass, which clears the color and the depth.
        list.clear();
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| false,
                |_, _| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        let passes = operands(&list, Op::BeginRenderPass);
        let both = pass_flags::CLEAR_COLOR | pass_flags::CLEAR_DEPTH;
        assert!([0, 2].iter().all(|&at| passes[at][8] & both == both));
        // The prepass makes no texture of its own.
        let textures = frames.graph().plan().unwrap().textures().len();
        let mut without = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        without.sync(&[View::default(), shown()]);
        without
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert_eq!(without.graph().plan().unwrap().textures().len(), textures);
        // Views keep their prepass when they change.
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert_eq!(steps(&frames)[1], ["DepthPrepass", "Opaque", "Resolve"]);
    }

    /// A camera's passes, then a kept depth array of `layers` layers that a pass per layer draws
    /// into and a pass after them samples. The test passes take the role of the resolve pass,
    /// which records nothing of its own.
    fn layered(layers: u32) -> FrameGraph {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, false, false);
        frames.sync(&[View::default()]);
        let size = Size::Fixed {
            width: 256,
            height: 256,
        };
        let map = Target::depth(DEPTH_FORMAT).layers(layers).array();
        frames.graph.keep("layers", map, size);
        for layer in 0..layers {
            let pass = Pass::new(format!("Layer{layer}"), PassKind::Shadow)
                .size(size)
                .writes_layer("layers", layer);
            frames.add(pass, Role::Resolve);
        }
        let sampler = Pass::new("Sampler", PassKind::Scene)
            .creates("seen", Target::color(format::CANVAS))
            .reads("layers");
        frames.add(sampler, Role::Resolve);
        frames
    }

    #[test]
    fn passes_draw_into_views_of_the_layers_of_array_targets() {
        let mut frames = layered(3);
        let mut list = DrawList::with_capacity(512);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        // The kept array comes first, bound as an array, with a view of each layer after the ids
        // of the plan's textures.
        let usage = texture_usage::RENDER_ATTACHMENT | texture_usage::TEXTURE_BINDING;
        let array = [1, 256, 256, 3, DEPTH_FORMAT, usage, 1, 1, view::D2_ARRAY];
        assert_eq!(operands(&list, Op::CreateTexture)[0], array);
        let first = IDS.first_texture + LAYER_VIEWS;
        let views = [[first, 1, 0, 0], [first + 1, 1, 0, 1], [first + 2, 1, 0, 2]];
        assert_eq!(operands(&list, Op::CreateTextureView), views);
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| false,
                |_, _| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        let depth_only = pass_flags::CLEAR_DEPTH | pass_flags::STORE_DEPTH;
        let passes = operands(&list, Op::BeginRenderPass);
        let depth_passes: Vec<_> = passes.iter().filter(|p| p[0] == NO_TARGET).collect();
        assert_eq!(depth_passes.len(), 3);
        for (layer, pass) in depth_passes.into_iter().enumerate() {
            let [color, resolve, depth] = [pass[0], pass[1], pass[2]];
            assert_eq!([color, resolve], [NO_TARGET; 2]);
            assert_eq!(depth, first + layer as u32);
            assert_eq!(pass[8], depth_only);
        }
        null3d_gpu::mock::MockBackend::default()
            .replay(list.words())
            .unwrap();

        // Nothing changed: nothing is made again.
        list.clear();
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert!(list.is_empty());
    }

    #[test]
    fn multisampled_targets_are_made_again_when_the_pass_to_the_canvas_changes() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(512);
        let multisampled = |list: &DrawList| {
            let created = operands(list, Op::CreateTexture);
            created.into_iter().filter(|t| t[6] > 1).count()
        };
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        let first = multisampled(&list);
        assert!(first > 0);

        // The final pass takes over from the resolve pass, so the multisampled targets that
        // resolved into the canvas are made again, and so are they when the resolve pass returns.
        for scales in [true, false] {
            frames.set_scaling(scales, RenderScale::FULL);
            list.clear();
            frames
                .prepare(&mut list, (64, 64), RenderScale::FULL)
                .unwrap();
            assert_eq!(
                multisampled(&list),
                first,
                "render scale can drop: {scales}"
            );
            list.clear();
            frames
                .prepare(&mut list, (64, 64), RenderScale::FULL)
                .unwrap();
            assert!(list.is_empty());
        }
    }

    #[test]
    fn an_array_of_one_layer_is_still_an_array_and_fewer_layers_release_their_views() {
        let mut frames = layered(2);
        let mut list = DrawList::with_capacity(512);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert_eq!(operands(&list, Op::CreateTextureView).len(), 2);

        // The array shrinks to one layer: the texture and its one view are made again, bound as
        // an array, and the second view is released.
        frames = FrameGraph {
            made: std::mem::take(&mut frames.made),
            layer_views: std::mem::take(&mut frames.layer_views),
            made_views: frames.made_views,
            canvas: frames.canvas,
            ..layered(1)
        };
        list.clear();
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        let created = operands(&list, Op::CreateTexture);
        assert_eq!(created.len(), 1);
        assert_eq!(created[0][3], 1);
        assert_eq!(created[0][8], view::D2_ARRAY);
        let first = IDS.first_texture + LAYER_VIEWS;
        assert_eq!(operands(&list, Op::CreateTextureView), [[first, 1, 0, 0]]);
        assert_eq!(operands(&list, Op::DestroyTexture), [[first + 1]]);

        // A new device has none of them.
        frames.reset_gpu();
        list.clear();
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert_eq!(operands(&list, Op::CreateTextureView), [[first, 1, 0, 0]]);
    }

    #[test]
    fn transparent_passes_draw_last_in_each_view_render_pass_while_something_blends() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        frames.sync(&[View::default(), shown()]);
        let mut list = DrawList::with_capacity(256);
        frames.set_debug_lines(true);
        frames.set_transparent(true);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert_eq!(
            steps(&frames),
            [
                vec!["LightClusters", "Culling", "Culling1"],
                vec!["Opaque1", "Transparent1"],
                vec!["Copy1"],
                vec!["Opaque", "DebugLines", "Transparent", "Resolve"],
            ],
            "blended objects draw over the opaque ones and the lines, before the color resolves"
        );
        // Views declared later take the passes' state.
        frames.sync(&[View::default(), shown(), shown()]);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert!(steps(&frames).contains(&vec!["Opaque2".to_owned(), "Transparent2".to_owned()]));
        frames.set_transparent(false);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert!(steps(&frames).contains(&vec!["Opaque2".to_owned()]));

        // On the HDR path the final pass reads the scene color after the blended objects.
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        frames.sync(&[View::default()]);
        frames.set_transparent(true);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        assert_eq!(
            &steps(&frames)[1..],
            [vec!["Opaque", "Transparent"], vec!["Final"]]
        );
    }

    #[test]
    fn the_settings_turn_each_feature_on_only_with_hdr_color() {
        for (color, on) in [(format::RGBA16_FLOAT, true), (format::CANVAS, false)] {
            let mut frames = frame_graph(color, Antialias::Msaa, false, false);
            frames.sync(&[View::default()]);
            set_steps_for(&mut frames, SortedNeeds::default(), true, |settings| {
                settings.set_dof(Some(dof::Dof::default()));
                settings.set_motion_blur(Some(motion_blur::MotionBlur::default()));
                settings.set_taa(Some(taa::Taa::default()));
                settings.set_auto_exposure(Some(crate::exposure::AutoExposure::default()));
                settings.set_local_exposure(Some(LocalExposure::default()));
            });
            assert_eq!(frames.steps.dof.wanted(), on);
            assert_eq!(frames.steps.motion_blur.wanted(), on);
            assert_eq!(frames.steps.taa.wanted(), on);
            assert_eq!(frames.steps.subsurface.wanted(), on);
            assert_eq!(frames.steps.exposure.wanted(), on);
            assert_eq!(frames.steps.local_exposure.wanted(), on);
        }
    }

    #[test]
    fn the_blended_objects_turn_on_only_what_they_need_on_both_paths() {
        for color in [format::RGBA16_FLOAT, format::CANVAS] {
            for need in 0..4 {
                let mut frames = frame_graph(color, Antialias::Msaa, false, false);
                frames.sync(&[View::default()]);
                let needs = SortedNeeds {
                    weighted: need == 0,
                    moment: need == 1,
                    single: need == 2,
                    scene_depth: need == 3,
                };
                set_steps_for(&mut frames, needs, false, |_| {});
                let steps = &frames.steps;
                let wanted = [
                    steps.weighted.wanted(),
                    steps.moment.wanted(),
                    steps.single.wanted(),
                    steps.depth_copy.wanted(),
                ];
                assert_eq!(wanted, std::array::from_fn(|step| step == need));
            }
        }
    }

    #[test]
    fn a_view_on_the_canvas_gives_its_split_prepass_a_stand_in_color_where_the_gpu_culls() {
        let lens = ([1.0; 16], [1.0; 16]);
        let inset = View::canvas(CanvasRect {
            x: 0.5,
            y: 0.0,
            width: 0.5,
            height: 1.0,
        });
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, true);
        frames.sync(&[View::default(), inset]);
        let mut list = DrawList::with_capacity(65536);
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        frames.change_screen(|graph| {
            graph
                .screen
                .set_ao(Some(Ao::default()), None, Some(lens), 0.5)
        });
        frames.change_screen(|graph| {
            graph.screen.set_bounce(Some(BounceFrame {
                bounce: crate::bounce::Bounce::default(),
                projection: (Mat4::default(), Mat4::default()),
                mirrors: Default::default(),
                estimate: None,
            }))
        });
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        frames.sync(&[View::default(), inset]);
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        let plan = frames.graph().plan().unwrap();
        for &(index, pass) in &frames.prepasses {
            let step = plan.step_of(pass).unwrap();
            let attachments = plan.attachments(&plan.steps()[step]);
            assert!(
                attachments.iter().any(|a| !a.depth),
                "the prepass of view {index} draws with a color attached"
            );
        }
    }

    #[test]
    fn the_camera_prepass_writes_a_resolving_surface_mask_that_clears_to_diffuse() {
        let lens = ([1.0; 16], [1.0; 16]);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, true);
        frames.sync(&[View::default()]);
        let mut list = DrawList::with_capacity(65536);
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        frames.change_screen(|graph| {
            graph
                .screen
                .set_ao(Some(Ao::default()), None, Some(lens), 0.5)
        });
        frames.change_screen(|graph| {
            graph.screen.set_bounce(Some(BounceFrame {
                bounce: crate::bounce::Bounce::default(),
                projection: (Mat4::default(), Mat4::default()),
                mirrors: Default::default(),
                estimate: None,
            }))
        });
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        frames.sync(&[View::default()]);
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        let graph = frames.graph();
        let plan = graph.plan().unwrap();
        let pass = graph.find_pass("DepthPrepass").unwrap();
        let step = plan.step_of(pass).unwrap();
        let attachments = plan.attachments(&plan.steps()[step]);
        let at = attachments
            .iter()
            .position(|attachment| !attachment.depth)
            .expect("the prepass writes the surface term");
        let mask = &attachments[at];
        assert_eq!(mask.format, format::R8_UNORM);
        assert_eq!(mask.load, LoadOp::Clear);
        assert!(
            mask.resolve.is_some(),
            "the multisampled mask resolves for the gather to read"
        );
        // The prepass clears its color to one, so a pixel that no surface covers is diffuse when the
        // gather reads it.
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        frames
            .upload(
                &mut list,
                &mut arena,
                Output::default(),
                Grading::default(),
                Capsules::NONE,
                None,
                0,
            )
            .unwrap();
        list.clear();
        frames
            .record(
                &mut list,
                |_| [0.25, 0.5, 0.75, 1.0],
                |_| false,
                |_, _| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        let passes = operands(&list, Op::BeginRenderPass);
        let diffuse = [1.0f32.to_bits(); 4];
        assert_eq!(
            passes.iter().filter(|pass| pass[3..7] == diffuse).count(),
            1,
            "the depth prepass alone clears its color to diffuse"
        );
    }

    #[test]
    fn a_prepass_split_from_its_opaque_pass_starts_its_stand_in_color_as_the_switch_says() {
        let lens = ([1.0; 16], [1.0; 16]);
        let cases = [
            (PrepassColor::Load, true, LoadOp::Load),
            (PrepassColor::Clear, true, LoadOp::Clear),
            // The color is gone, so the pass draws into its depth alone.
            (PrepassColor::None, false, LoadOp::Clear),
        ];
        for (mode, has_color, load) in cases {
            let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, false, true);
            frames.set_prepass_color(mode);
            frames.sync(&[View::default(), shown()]);
            let mut list = DrawList::with_capacity(4096);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            frames.change_screen(|graph| {
                graph
                    .screen
                    .set_ao(Some(Ao::default()), None, Some(lens), 0.5)
            });
            frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
            frames.sync(&[View::default(), shown()]);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
            frames
                .upload(
                    &mut list,
                    &mut arena,
                    Output::default(),
                    Grading::default(),
                    Capsules::NONE,
                    None,
                    0,
                )
                .unwrap();
            list.clear();
            frames
                .record(
                    &mut list,
                    |_| [0.0; 4],
                    |_| false,
                    |_, _| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                    |_| Ok(()),
                )
                .unwrap();
            let plan = frames.graph().plan().unwrap();
            let pass = frames.graph().find_pass("DepthPrepass").unwrap();
            let step = plan.step_of(pass).unwrap();
            let attachments = plan.attachments(&plan.steps()[step]);
            let attached_colors = attachments.iter().filter(|a| !a.depth).count();
            assert_eq!(
                attached_colors == 1,
                has_color,
                "{mode:?}: the prepass attaches a stand-in color"
            );
            if let Some(color) = attachments.iter().find(|a| !a.depth) {
                assert_eq!(color.load, load, "{mode:?}: the stand-in color's load");
                assert_eq!(
                    color.store,
                    StoreOp::Discard,
                    "{mode:?}: nothing reads the stand-in color"
                );
            }
            // The pass's commands name the attachments that it draws into, so the color leaves the
            // draw list with the switch too, and the backend opens a framebuffer without one.
            let earlier = plan.steps()[..step]
                .iter()
                .filter(|step| matches!(step.kind, StepKind::Render { .. }))
                .count();
            let began = operands(&list, Op::BeginRenderPass);
            assert_eq!(
                began[earlier][0] != NO_TARGET,
                has_color,
                "{mode:?}: the prepass's render pass names a color"
            );
            // The prepass's stand-in color is the only color in the frame that a pass starts from
            // what the texture holds and then discards, which is the cost that Safari charges. A
            // later pass that brings the cost back fails here.
            for (at, other) in plan.steps().iter().enumerate() {
                if at == step {
                    continue;
                }
                for attachment in plan.attachments(other) {
                    assert!(
                        attachment.depth
                            || attachment.load != LoadOp::Load
                            || attachment.store != StoreOp::Discard,
                        "{mode:?}: another pass loads a color and discards it"
                    );
                }
            }
        }
    }

    #[test]
    fn decals_draw_after_the_camera_opaque_pass_only_while_some_object_is_one() {
        for gpu_culling in [true, false] {
            let canvas = (320, 180);
            let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, gpu_culling, false);
            frames.sync(&[View::default()]);
            frames.set_transparent(true);
            let mut list = DrawList::with_capacity(8192);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let without = steps(&frames);
            assert!(frames.decal_depth().is_none());

            frames.set_decals(true, false);
            frames.sync(&[View::default()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let with = steps(&frames);
            let decals = with
                .iter()
                .position(|step| step == &[DECALS_PASS])
                .expect("the decals draw in a render pass of their own");
            assert_eq!(
                with[decals - 1][0],
                "Opaque",
                "after the camera's opaque pass"
            );
            assert!(
                with[decals + 1].contains(&"Transparent".to_owned()),
                "before the transparent pass"
            );
            assert!(
                frames.decal_depth().is_some(),
                "the pass reads the scene depth"
            );
            let targets = frames.decal_targets();
            assert_eq!(targets.depth_format, format::NONE);
            assert_eq!(
                targets.permutation & permutation::DEPTH_MULTISAMPLED != 0,
                gpu_culling,
                "WebGPU reads sample 0 of the multisampled depth, WebGL2 a copy of one sample"
            );

            // The redraw of the objects that decals skip joins the render pass after the decals.
            frames.set_decals(true, true);
            frames.sync(&[View::default()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            let redrawn = steps(&frames);
            assert!(redrawn[decals + 1].contains(&DECAL_REDRAW_PASS.to_owned()));
            assert_eq!(
                redrawn.len(),
                with.len(),
                "the redraw takes no render pass of its own"
            );

            // Without decals, the frame declares nothing of them again.
            frames.set_decals(false, true);
            frames.sync(&[View::default()]);
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert_eq!(steps(&frames), without);
            assert!(frames.decal_depth().is_none());
        }
    }

    #[test]
    fn a_view_that_rests_changes_no_plan_and_makes_no_target() {
        let canvas = (320, 180);
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        let mut views = [View::default(), shown()];
        frames.sync(&views);
        let mut list = DrawList::with_capacity(65536);
        frames
            .prepare(&mut list, canvas, RenderScale::FULL)
            .unwrap();
        // The view was on in a frame, which the renderer marks as it paces the views.
        views[1].target_mut().was_on = true;
        let compiles = frames.graph().compiles();
        for enabled in [false, true, false, true, false, true] {
            views[1].target_mut().enabled = enabled;
            frames.sync(&views);
            list.clear();
            frames
                .prepare(&mut list, canvas, RenderScale::FULL)
                .unwrap();
            assert!(!frames.textures_made());
            assert!(operands(&list, Op::CreateTexture).is_empty());
            assert!(operands(&list, Op::DestroyTexture).is_empty());
            assert_eq!(frames.graph().compiles(), compiles);
        }
    }

    /// The commands of a recorded list that draw or dispatch, or copy into `target`.
    fn drawn_into(recorded: &DrawList, target: u32) -> usize {
        operands(recorded, Op::Dispatch).len()
            + operands(recorded, Op::Draw).len()
            + operands(recorded, Op::CopyTextureToTexture)
                .iter()
                .filter(|copy| copy[5] == target)
                .count()
    }

    /// A stopped pass's texture keeps its last image, and a preset change must not take it. A
    /// shadow map that a preset adds, or the color copy that a lighter preset drops, comes before
    /// the views' targets in the plan, and moved each target to another texture, which held
    /// nothing.
    #[test]
    fn a_stopped_pass_keeps_its_texture_when_a_target_before_it_comes() {
        for gpu in [true, false] {
            let views = if gpu {
                vec![
                    compute(true),
                    fullscreen(PassSource::None, true),
                    history_compute(true, 1, 1),
                ]
            } else {
                vec![fallback(1), fullscreen(PassSource::None, true)]
            };
            for view in views {
                let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, gpu, false);
                let stopped = stopped_pass(&mut frames, view);
                let target = frames.view_target(ViewId::from_index(1)).unwrap();
                let newest = frames.read_layer(1, u32::MAX);
                frames.bind_shadow_map(CascadeDepth::Unorm16);
                frames.sync(&[View::default(), stopped]);
                let (prepared, _u, recorded) = probe_frame(&mut frames, (64, 48));
                assert!(
                    frames.graph().find_resource(SHADOW_MAP).is_some(),
                    "the shadow map joins the plan"
                );
                let now = frames.view_target(ViewId::from_index(1)).unwrap();
                let remade = operands(&prepared, Op::CreateTexture)
                    .iter()
                    .any(|texture| texture[0] == now);
                assert_eq!(
                    now, target,
                    "gpu {gpu}: the stopped pass's target keeps its texture"
                );
                assert!(
                    !remade,
                    "gpu {gpu}: the stopped pass's texture is not made again"
                );
                assert_eq!(
                    drawn_into(&recorded, now),
                    0,
                    "gpu {gpu}: a stopped pass whose texture stays draws nothing"
                );
                assert_eq!(
                    frames.refill, 0,
                    "gpu {gpu}: nothing refills a kept texture"
                );
                assert_eq!(
                    frames.read_layer(1, u32::MAX),
                    newest,
                    "gpu {gpu}: readers keep the newest state"
                );
            }
        }
    }

    /// A texture that a view's target moved from its place keeps the slot that it took, so a later
    /// make of the plan's textures, after a pass comes and goes, makes nothing again.
    #[test]
    fn a_texture_that_a_kept_target_moved_is_not_made_again() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        let stopped = stopped_pass(&mut frames, compute(true));
        frames.bind_shadow_map(CascadeDepth::Unorm16);
        frames.sync(&[View::default(), stopped]);
        probe_frame(&mut frames, (64, 48));
        probe_frame(&mut frames, (64, 48));
        let fixed = frames.view_target(ViewId::from_index(1)).unwrap();
        for _ in 0..3 {
            frames.set_depth_prepass(true);
            frames.sync(&[View::default(), stopped]);
            let (prepared, _u, _r) = probe_frame(&mut frames, (64, 48));
            frames.set_depth_prepass(false);
            frames.sync(&[View::default(), stopped]);
            let (again, _u, _r) = probe_frame(&mut frames, (64, 48));
            let remade: Vec<u32> = operands(&again, Op::CreateTexture)
                .iter()
                .map(|texture| texture[0])
                .collect();
            assert!(
                remade.is_empty(),
                "the plan's textures return to what they were, so nothing is made again: {remade:?} (the prepass's make: {:?})",
                operands(&prepared, Op::CreateTexture)
                    .iter()
                    .map(|texture| texture[0])
                    .collect::<Vec<_>>()
            );
        }
        assert_eq!(frames.view_target(ViewId::from_index(1)).unwrap(), fixed);
    }

    /// A move to the 8-bit path makes a full-screen pass's target again in the new format, which
    /// holds no image: the stopped pass draws into it once, and then rests again.
    #[test]
    fn a_stopped_pass_draws_once_into_a_target_made_in_a_new_format() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        let stopped = stopped_pass(&mut frames, fullscreen(PassSource::None, true));
        frames.set_canvas(CanvasOutput {
            scene_color: SceneColor::from_format(format::CANVAS),
            antialias: Antialias::Fxaa,
            transparent: false,
        });
        frames.sync(&[View::default(), stopped]);
        frames.request_fullscreen_pipelines(
            &mut PipelineCache::default(),
            0,
            &[View::default(), stopped],
        );
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        let (prepared, refilled) = drawn_frame(&mut frames, (64, 48));
        let target = frames.view_target(ViewId::from_index(1)).unwrap();
        assert!(
            operands(&prepared, Op::CreateTexture)
                .iter()
                .any(|texture| texture[0] == target),
            "the 8-bit path makes the pass's target again"
        );
        let (_p, rested) = drawn_frame(&mut frames, (64, 48));
        let (_p, still) = drawn_frame(&mut frames, (64, 48));
        assert_eq!(
            operands(&refilled, Op::Draw).len(),
            operands(&rested, Op::Draw).len() + 1,
            "the stopped pass draws its image into the new target once"
        );
        assert_eq!(
            operands(&rested, Op::Draw).len(),
            operands(&still, Op::Draw).len(),
            "then it rests again"
        );
    }

    /// A texture that moves to another slot changes its id, and its readers read it there. Bloom's
    /// steps find their textures once for each plan; a make that moves them after a reader found
    /// them, as a new canvas size does or the make after an early compile, finds them again, and
    /// the steps bind the slots that hold them, not the textures that came into their old slots.
    #[test]
    fn a_texture_that_moves_is_read_from_its_new_slot() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        let stopped = stopped_pass(&mut frames, compute(true));
        let views = [View::default(), stopped];
        let names = [ViewNames::default(), ViewNames::default()];
        let mut pipelines = PipelineCache::default();
        let mut list = DrawList::with_capacity(65536);
        set_bloom(&mut frames, Some(ChainFrame::default()));
        for frame in 0..3 {
            frames.request_pipelines(&mut pipelines, frame, frame);
            frames.sync(&views);
            pipelines.create_new(&mut list, frame + 1).unwrap();
            probe_frame(&mut frames, (64, 48));
        }
        assert!(frames.steps.bloom.draws(), "bloom draws");
        // The texture that each step's group binds, as the frames bound it last.
        let first_group = IDS.steps.bloom.first_group;
        let mut bound = [0; STEPS];
        let mut bind = |lists: &[&DrawList]| {
            for list in lists {
                for group in operands(list, Op::CreateBindGroup) {
                    if group[1] == bind_layout::BLOOM {
                        bound[(group[0] - first_group) as usize] = group[10];
                    }
                }
            }
            bound
        };
        frames.bind_shadow_map(CascadeDepth::Unorm16);
        for (step, canvas) in [(64, 48), (80, 60), (64, 48), (80, 60), (64, 48)]
            .into_iter()
            .enumerate()
        {
            frames.set_depth_prepass(step % 2 == 1);
            frames.sync(&views);
            frames.check(&views, &names).unwrap();
            // A reader finds bloom's textures between the early compile and the frame's make.
            bloom_sources(&mut frames);
            let (prepared, uploaded, recorded) = probe_frame(&mut frames, canvas);
            let found = bloom_sources(&mut frames);
            frames.steps.bloom.keep_sources(CompileCache::default());
            let sources = bloom_sources(&mut frames);
            assert_eq!(
                found, sources,
                "step {step}: bloom reads its textures where they are now"
            );
            let bound = bind(&[&prepared, &uploaded, &recorded]);
            assert_eq!(
                bound,
                std::array::from_fn(|step| sources.of(step, LEVELS)),
                "step {step}: each bloom step binds the texture that it reads"
            );
        }
    }

    /// The builders ask for a frame's pipelines before they sync its views, so a view that appears
    /// first in this frame, such as a reflection probe's capture views, must be asked for with the
    /// views that the frame declares. A view whose copy pipeline waits for the next frame has no
    /// image in this one, and a held picture has no next frame to wait for.
    #[test]
    fn a_view_first_declared_in_a_frame_has_its_target_in_that_frame() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.sync(&[View::default()]);
        probe_frame(&mut frames, (64, 48));
        let view = shown();
        // In the builders' order: the pipelines are asked for before the views are synced.
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        frames.request_fullscreen_pipelines(
            &mut PipelineCache::default(),
            0,
            &[View::default(), view],
        );
        frames.sync(&[View::default(), view]);
        probe_frame(&mut frames, (64, 48));
        assert!(
            frames.view_target(ViewId::from_index(1)).is_some(),
            "the frame that first declares a view has its image"
        );
    }
}
