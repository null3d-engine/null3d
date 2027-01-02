//! The opaque passes: one scene pass per view, which replays the view's bundle. The bundle binds
//! the view's frame uniform and draws every bucket from the view's compacted instances with the
//! view's indirect draws, so the draws' first instance stays 0. It is recorded again only when the
//! layout or the mesh buffers change. The shadow passes record and replay their bundles the same
//! way (see [`super::shadow`]).
//!
//! A bucket whose surface writes no color draws before the buckets that write color, so the depth
//! it writes holds back their color. A no-color surface is a holdout: it shows nothing itself and
//! hides what lies behind it.
//!
//! A bucket whose pipelines read their instances by index draws its slice of index entries, which
//! follow the copies in the view's compacted instance buffer, and binds the view's index group
//! after its other groups (see [`super::cull`]).
//!
//! With the depth prepass, each camera view has a second bundle, which the prepass replays before
//! the view's bundle in the same render pass. It draws the same buckets from the same compacted
//! instances and indirect draws, with each bucket's depth pipeline, and leaves out the buckets that
//! have none. It binds the view's frame uniform through a group of the depth template's layout.
//!
//! A camera view that culls in two phases replays the depth bundle in its occluders' pass, a render
//! pass of its own with no color target, from the first set of indirect draws. Its bundle then
//! draws from the second set, which follows the first in the view's indirect buffer. The depth
//! bundle of such a view holds only the buckets that held occluders lately (see
//! [`super::occlusion_check::OccluderBuckets`]), so the pass does not replay a draw of no
//! instances for every other bucket.
//!
//! The outline view's bundle draws the outlined layout's buckets into the outline mask, twice: once
//! to mark every part of each object, then again to mark the parts that nothing hides. It binds
//! the outline view's frame uniform through a group of the depth template's layout too.
//!
//! The subsurface view's bundle draws the subsurface layout's buckets into the skin pass's target,
//! with the skin pass's pipelines. They shade with the camera's lights, so the bundle binds the
//! camera view's frame group, and its own compacted instances and indirect draws.
//!
//! The motion view has a bundle for each frame parity, which draws the motion layout's buckets into
//! the motion target (see [`crate::motion`]). Each binds the parity's motion frame group, which
//! holds the last frame's joints, and reads the last frame's place of each vertex from vertex buffer
//! slot 2: the parity's copy of a skinned part's region, or the mesh page's own vertices. Every
//! bucket binds a map's group after the frame's, a blank one's where its material has no map.

use null3d_gpu::drawlist::{
    DrawList, Op, buffer_usage as usage, index_format, layout as bind_layout, resource_kind, sizes,
};

use super::cull::INDIRECT_BYTES;
use super::ids;
use super::layout::{Bucket, Layout};
use super::occlusion_check::OccluderBuckets;
use super::skin::DrawGroups;
use crate::environment;
use crate::frame::{MeshBuffers, RecordError, UploadArena};
use crate::frame_data::FrameUniform;
use crate::pipelines::PassTargets;
use crate::probe_grid;
use crate::probes::{self, ProbeList};
use crate::shared_ids::SHARED;
use crate::transmission;
use crate::view::{ViewFrame, ViewId};

/// Records the creation of a view's frame uniform buffer.
pub(super) fn create_frame_buffer(list: &mut DrawList, view: ViewId) -> Result<(), RecordError> {
    list.push(
        Op::CreateBuffer,
        &[
            ids::frame(view),
            sizes::FRAME_UNIFORM_BYTES,
            usage::UNIFORM | usage::COPY_DST,
        ],
    )?;
    Ok(())
}

/// The binding of the row values texture in the frame group and in the depth template's group,
/// which only vertex shaders read.
pub(super) const ROW_VALUES_BINDING: u32 = 16;

/// The binding of the table of object ranges in the frame group and in the depth template's group,
/// as the mesh shaders declare it.
pub(super) const OBJECT_RANGES_BINDING: u32 = 17;

/// What a view's frame group binds besides the objects that every view shares: the light grid and
/// light records of view `lights`, the view's own once they exist, the camera's before, the main
/// directional light's shadow map, the shadow atlas of point and spot lights, the texture of
/// ambient occlusion, the environment's cube texture, the light probe grids' 3D texture, and the
/// copy of the opaque color that surfaces which let light through sample.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct FrameInputs {
    pub lights: ViewId,
    pub shadow_map: u32,
    pub atlas: u32,
    pub occlusion: u32,
    pub environment: u32,
    pub probe_grid: u32,
    pub transmission: u32,
    pub tint: u32,
    pub probes: u32,
}

/// The entries of a frame group, before the environment's.
const FRAME_ENTRIES: usize = 17;

/// Records the creation of a camera view's frame group: its frame uniform, the material table,
/// the materials' custom values, with three.js's table of the split-sum terms of specular light,
/// the shadow map with its cascades and the sampler that reads four of its texels at once, the
/// light grid and light records, the shadow atlas with its comparison sampler and its tiles, the
/// texture of ambient occlusion, the environment's cube texture with its sampler, the light probe
/// grids' texture, the copy of the opaque color, which the environment's sampler reads too, the
/// row values of instance batches, the table of object ranges, and the reflection probes' array,
/// which carries the light tables' layers, with the view's list of probes. A new shadow map,
/// atlas, occlusion texture, environment, grid, copy, row values texture, light buffers or probes
/// array needs the group again.
pub(super) fn bind_frame(
    list: &mut DrawList,
    view: ViewId,
    inputs: &FrameInputs,
    parallax: bool,
) -> Result<(), RecordError> {
    let group = ids::frame_group(view);
    push_frame_group(
        list,
        group,
        bind_layout::FRAME,
        view,
        inputs,
        FrameSlots {
            copy: inputs.transmission,
            store: None,
        },
        |_| true,
    )?;
    if parallax {
        let group = ids::frame_parallax_group(view);
        let layout = bind_layout::FRAME_PARALLAX;
        push_frame_group(
            list,
            group,
            layout,
            view,
            inputs,
            FrameSlots {
                copy: inputs.transmission,
                store: None,
            },
            |binding| binding != transmission::BINDING,
        )?;
    }
    if inputs.tint != 0 {
        push_frame_group(
            list,
            ids::tint_frame_group(view),
            bind_layout::FRAME,
            view,
            inputs,
            FrameSlots {
                copy: inputs.tint,
                store: None,
            },
            |_| true,
        )?;
    }
    Ok(())
}

/// Records the creation of the decal pass's frame group: the camera's frame group without the
/// light probe grids' texture, which no decal build reads, so that a decal with maps stays within
/// WebGPU's default count of sampled textures per stage. It carries the copy of the opaque color,
/// which the reflections' lit code reads in every lit build, decals included.
pub(super) fn bind_decal_frame(
    list: &mut DrawList,
    inputs: &FrameInputs,
) -> Result<(), RecordError> {
    let (group, layout) = (ids::DECAL_FRAME_GROUP, bind_layout::DECAL_FRAME);
    push_frame_group(
        list,
        group,
        layout,
        ViewId::CAMERA,
        inputs,
        FrameSlots {
            copy: inputs.transmission,
            store: None,
        },
        |binding| binding != probe_grid::MAP_BINDING,
    )
}

/// The entries after the frame's own that a group can replace: the texture at the opaque copy's
/// binding, and the moment store that a moment group adds.
struct FrameSlots {
    copy: u32,
    store: Option<u32>,
}

/// Records the creation of frame group `group` of `layout` for `view`, with the entries whose
/// binding `keeps` takes.
fn push_frame_group(
    list: &mut DrawList,
    group: u32,
    layout: u32,
    view: ViewId,
    inputs: &FrameInputs,
    slots: FrameSlots,
    keeps: impl Fn(u32) -> bool,
) -> Result<(), RecordError> {
    let entry = |binding: u32, kind: u32, id: u32| [binding, kind, id, 0, 0];
    // An overlay has no list of probes, and its surfaces read none, so it binds the camera's.
    let list_owner = if view.is_camera() {
        view
    } else {
        ViewId::CAMERA
    };
    let entries: [[u32; 5]; FRAME_ENTRIES] = [
        entry(0, resource_kind::BUFFER, ids::frame(view)),
        entry(1, resource_kind::BUFFER, ids::MATERIALS),
        entry(2, resource_kind::TEXTURE, ids::CUSTOM_VALUES),
        entry(probes::ARRAY_BINDING, resource_kind::TEXTURE, inputs.probes),
        entry(4, resource_kind::TEXTURE, inputs.shadow_map),
        entry(5, resource_kind::SAMPLER, SHARED.shadow_sampler),
        entry(6, resource_kind::BUFFER, SHARED.shadows),
        entry(7, resource_kind::BUFFER, ids::light_grid(inputs.lights)),
        entry(8, resource_kind::BUFFER, ids::lights(inputs.lights)),
        entry(9, resource_kind::TEXTURE, inputs.atlas),
        entry(
            probe_grid::MAP_BINDING,
            resource_kind::TEXTURE,
            inputs.probe_grid,
        ),
        entry(11, resource_kind::TEXTURE, inputs.occlusion),
        entry(14, resource_kind::SAMPLER, ids::SHADOW_TEXEL_SAMPLER),
        entry(transmission::BINDING, resource_kind::TEXTURE, slots.copy),
        entry(ROW_VALUES_BINDING, resource_kind::TEXTURE, ids::ROW_VALUES),
        entry(
            OBJECT_RANGES_BINDING,
            resource_kind::BUFFER,
            SHARED.object_ranges,
        ),
        [
            probes::LIST_BINDING,
            resource_kind::BUFFER,
            SHARED.probe_lists,
            list_owner.index() as u32 * probes::LIST_STRIDE,
            probes::LIST_BYTES,
        ],
    ];
    let mut words = [0u32; 3 + 5 * FRAME_ENTRIES + environment::ENTRY_WORDS];
    let mut end = 3;
    for entry in entries.iter().filter(|entry| keeps(entry[0])) {
        words[end..end + 5].copy_from_slice(entry);
        end += 5;
    }
    // A moment group adds the moment store after the frame's own entries. The copy of the opaque
    // color keeps its binding, which every lit build declares.
    if let Some(store) = slots.store {
        words[end..end + 5].copy_from_slice(&entry(
            crate::moment::STORE_BINDING,
            resource_kind::TEXTURE,
            store,
        ));
        end += 5;
    }
    words[end..end + environment::ENTRY_WORDS].copy_from_slice(&environment::entries(
        inputs.environment,
        SHARED.environment_sampler,
    ));
    end += environment::ENTRY_WORDS;
    let count = ((end - 3) / 5) as u32;
    words[..3].copy_from_slice(&[group, layout, count]);
    list.push(Op::CreateBindGroup, &words[..end])?;
    Ok(())
}

/// Records the creation of the camera's frame group that carries the moment layer's moment store
/// beside the frame group's own entries, at a binding of its own after them.
pub(super) fn bind_moment_frame(
    list: &mut DrawList,
    inputs: &FrameInputs,
    store: u32,
) -> Result<(), RecordError> {
    let group = ids::moment_frame_group(ViewId::CAMERA);
    let layout = bind_layout::MOMENT_FRAME;
    // The colour builds declare no light probe grid, which leaves its entry out of their layout
    // and their group; it would otherwise take the fragment stage past its sampled textures.
    push_frame_group(
        list,
        group,
        layout,
        ViewId::CAMERA,
        inputs,
        FrameSlots {
            copy: inputs.transmission,
            store: Some(store),
        },
        |binding| binding != probe_grid::MAP_BINDING,
    )
}

/// Uploads a view's list of reflection probes into its slot.
pub(super) fn upload_probes(
    list: &mut DrawList,
    arena: &mut UploadArena,
    view: ViewId,
    probes: &ProbeList,
) -> Result<(), RecordError> {
    let (at, bytes) = arena.push(probes.as_bytes())?;
    let offset = view.index() as u32 * probes::LIST_STRIDE;
    list.push(Op::WriteBuffer, &[SHARED.probe_lists, offset, at, bytes])?;
    Ok(())
}

/// Uploads a view's frame uniform.
pub(super) fn upload(
    list: &mut DrawList,
    arena: &mut UploadArena,
    view: ViewId,
    frame: &ViewFrame,
) -> Result<(), RecordError> {
    let (at, bytes) =
        arena.push_masked(frame.uniform.as_bytes(), &FrameUniform::volatile_ranges())?;
    list.push(Op::WriteBuffer, &[ids::frame(view), 0, at, bytes])?;
    Ok(())
}

/// What a view's bundle draws.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Bundle {
    /// The view's objects, each bucket with its pipeline and its material's maps: a camera view's
    /// opaque pass, or a shadow pass.
    Opaque,
    /// The view's objects as `Opaque` draws them, in a view without the depth prepass that the
    /// other views have.
    Alone,
    /// The depth of the camera view's opaque objects, for the depth prepass.
    Prepass,
    /// The depth of a camera view's occluders, for the occluders' pass of occlusion culling, into
    /// a depth target of one sample.
    Occluders,
    /// The outline view's objects into the outline mask: every bucket with the pipeline that marks
    /// every part, then every bucket again with the pipeline that marks the parts nothing hides.
    Outline,
    /// The tone view's objects into the blue channel of the outline mask: each bucket with the
    /// mask pipeline, which tests the scene's depth.
    Tone,
    /// The casters that never move into a cascade's layer of the still map.
    StillCasters,
    /// The casters that move into a cascade's layer of the shadow map, over the still ones.
    MovingCasters,
    /// The casters' depth into a tile of the shadow atlas, each bucket with its pipeline for the
    /// tiles, whose depth format may differ from the cascades'.
    Tile,
    /// The casters' transmitted color into the shadow tint map, each bucket with its tint
    /// pipeline.
    Tint,
    /// The subsurface view's objects into the skin pass's target, each bucket with its skin pass
    /// pipeline and its material's maps, lit through the camera view's frame group.
    Subsurface,
    /// The motion view's moving objects into the motion target, with the last frame's data of the
    /// copy of a frame parity.
    Motion(usize),
}

impl Bundle {
    fn id(self, view: ViewId) -> u32 {
        match self {
            Self::Opaque
            | Self::Alone
            | Self::Outline
            | Self::Tone
            | Self::Tile
            | Self::MovingCasters
            | Self::Subsurface => ids::bundle(view),
            Self::Tint => ids::tint_bundle(view),
            // A cascade has no depth prepass, so its second bundle takes the place of one.
            Self::Prepass | Self::StillCasters => ids::prepass_bundle(view),
            Self::Occluders => ids::occluders_bundle(view),
            Self::Motion(parity) => ids::motion_bundle(parity),
        }
    }
}

/// Records a view's bundle of `kind`: each draw of every bucket of the layout, with the bucket's
/// slice of the view's compacted instances and, where the bucket shades or its prepass draws with
/// its own vertex shader, the bind group of its material's map, from its mesh page's buffers in
/// `meshes`, into `targets`. Its draws start `first_draw` draws into the view's indirect buffer.
/// It leaves out each bucket whose maps' group `hidden` names: a group that binds a target that
/// the view draws into, or one that is not ready for it. With `leave_out_unseen` false it keeps a
/// draw of every bucket that the view's seen test does not cover.
#[allow(clippy::too_many_arguments)]
pub(super) fn record_bundle(
    list: &mut DrawList,
    view: ViewId,
    layout: &Layout,
    meshes: &MeshBuffers,
    targets: PassTargets,
    kind: Bundle,
    first_draw: u32,
    hidden: &dyn Fn(u32) -> bool,
    leave_out_unseen: bool,
    tint_frame: u32,
) -> Result<(), RecordError> {
    record_bundle_of(
        list,
        view,
        layout,
        meshes,
        targets,
        kind,
        first_draw,
        hidden,
        None,
        leave_out_unseen,
        tint_frame,
    )
}

/// Records the depth bundle of a view that culls in two phases, which its occluders' pass replays:
/// as [`record_bundle`] records a depth bundle, but only of the buckets that `occluders` draws.
#[allow(clippy::too_many_arguments)]
pub(super) fn record_occluders_bundle(
    list: &mut DrawList,
    view: ViewId,
    layout: &Layout,
    meshes: &MeshBuffers,
    targets: PassTargets,
    hidden: &dyn Fn(u32) -> bool,
    occluders: &OccluderBuckets,
    leave_out_unseen: bool,
) -> Result<(), RecordError> {
    let kind = Bundle::Occluders;
    record_bundle_of(
        list,
        view,
        layout,
        meshes,
        targets,
        kind,
        0,
        hidden,
        Some(occluders),
        leave_out_unseen,
        0,
    )
}

/// Records a bundle as [`record_bundle`] does, of the buckets that `only` draws where it is given.
#[allow(clippy::too_many_arguments)]
fn record_bundle_of(
    list: &mut DrawList,
    view: ViewId,
    layout: &Layout,
    meshes: &MeshBuffers,
    targets: PassTargets,
    kind: Bundle,
    first_draw: u32,
    hidden: &dyn Fn(u32) -> bool,
    only: Option<&OccluderBuckets>,
    leave_out_unseen: bool,
    tint_frame: u32,
) -> Result<(), RecordError> {
    list.push(
        Op::BeginBundle,
        &[
            kind.id(view),
            targets.color_format,
            targets.depth_format,
            targets.samples,
        ],
    )?;
    Draws::of_kind(
        view,
        layout,
        meshes,
        kind,
        first_draw,
        hidden,
        None,
        only,
        leave_out_unseen,
        tint_frame,
    )
    .record_kind(list, kind)?;
    list.push(Op::EndBundle, &[])?;
    Ok(())
}

/// Records a view's pass on the direct-draw path: the buckets of `kind`, each with the instance
/// count that the CPU culling gave it, from `meshes` into the pass that the render graph began.
/// No bundle holds them: a bundle's draws keep the counts they were recorded with, and a direct
/// draw's count changes every frame. `counts` holds each bucket's count, in the layout's bucket
/// order. With `leave_out_unseen` true it leaves out each bucket whose count is 0; with it false it
/// leaves out only a level bucket whose count is 0, as the path did before the seen test.
#[allow(clippy::too_many_arguments)]
pub(super) fn record_direct(
    list: &mut DrawList,
    view: ViewId,
    layout: &Layout,
    meshes: &MeshBuffers,
    kind: Bundle,
    counts: &[u32],
    hidden: &dyn Fn(u32) -> bool,
    leave_out_unseen: bool,
    tint_frame: u32,
) -> Result<(), RecordError> {
    Draws::of_kind(
        view,
        layout,
        meshes,
        kind,
        0,
        hidden,
        Some(counts),
        None,
        leave_out_unseen,
        tint_frame,
    )
    .record_kind(list, kind)
}

/// Records a view's pick pass: the draws of every bucket that has a pick build, each with the
/// pipeline that finds its pixels in the scene's depth, from the view's compacted instances.
/// `counts` holds each bucket's instance count on the direct-draw path, and `None` reads the
/// view's indirect draws from `first_draw` on: the set that the view's opaque pass draws, which
/// is the second set in a view that culls in two phases. A bucket whose pick build binds the
/// material's maps binds them, as a custom material's pick build does; the pick template reads
/// none.
#[allow(clippy::too_many_arguments)]
pub(super) fn record_pick(
    list: &mut DrawList,
    view: ViewId,
    layout: &Layout,
    meshes: &MeshBuffers,
    counts: Option<&[u32]>,
    first_draw: u32,
    hidden: &dyn Fn(u32) -> bool,
    leave_out_unseen: bool,
) -> Result<(), RecordError> {
    let draws = Draws {
        view,
        layout,
        meshes,
        frame_group: ids::frame_group(view),
        shading_group: ids::frame_group(view),
        // A pick build draws the frame group alone: its pipelines take no maps' group, so they
        // never take the frame group of parallax either.
        parallax_frame: 0,
        first_draw,
        hidden,
        counts,
        motion: None,
        // A pick build shades no surface, so its pipeline takes no scene group.
        scene: 0,
        only: None,
        seen: false,
        leave_out_unseen,
        waits: false,
    };
    draws.record(
        list,
        |bucket| bucket.pick,
        // A pick build reads the frame group, and a masked one reads the material's maps too, as
        // the shading of the same draw does.
        |_| true,
        |bucket| if bucket.pick_maps { bucket.group } else { 0 },
        |_| true,
    )
}

/// What a bundle's buckets draw from: the view, its layout and the mesh pages' buffers, the
/// group that the depth and mask templates read, the group that shading reads, the first of the
/// view's indirect draws, and, on the direct-draw path, each bucket's instance count.
struct Draws<'a> {
    view: ViewId,
    layout: &'a Layout,
    meshes: &'a MeshBuffers,
    frame_group: u32,
    shading_group: u32,
    /// The group that replaces the view's frame group for a bucket whose material takes parallax,
    /// or 0 where this pass binds another layout under that id.
    parallax_frame: u32,
    first_draw: u32,
    hidden: &'a dyn Fn(u32) -> bool,
    /// Each bucket's instance count on the direct-draw path, or `None` for a bundle.
    counts: Option<&'a [u32]>,
    /// The frame parity whose last frame's data a motion bundle reads, or `None` for any other.
    motion: Option<usize>,
    /// The group that a bucket whose material reads the scene's depth binds: the blank texel, or
    /// 0 for a pass whose buckets bind none.
    scene: u32,
    /// The buckets that the bundle draws, or `None` for every bucket.
    only: Option<&'a OccluderBuckets>,
    /// True for a bundle that leaves out the buckets that its view does not see.
    seen: bool,
    /// The renderer's setting: with it false a direct pass leaves out only a level bucket whose
    /// count is 0, and a bundle keeps every bucket.
    leave_out_unseen: bool,
    /// True where each draw waits for the pipeline that shades its surface, as the depth passes'
    /// draws do. A depth pipeline that many materials share can be there long before a new
    /// material's own, and depth with no color would hide what lies behind the object and leave a
    /// hole.
    waits: bool,
}

impl<'a> Draws<'a> {
    /// The draws of a bundle or a direct pass of `kind` for `view`, with the groups that the kind
    /// binds, each bucket's instance count on the direct-draw path, and the buckets that `only`
    /// names where it is given.
    #[allow(clippy::too_many_arguments)]
    fn of_kind(
        view: ViewId,
        layout: &'a Layout,
        meshes: &'a MeshBuffers,
        kind: Bundle,
        first_draw: u32,
        hidden: &'a dyn Fn(u32) -> bool,
        counts: Option<&'a [u32]>,
        only: Option<&'a OccluderBuckets>,
        leave_out_unseen: bool,
        tint_frame: u32,
    ) -> Self {
        let default_group = ids::frame_group(view);
        let frame_group = match kind {
            Bundle::Prepass | Bundle::Occluders => ids::prepass_group(view),
            Bundle::Subsurface => ids::frame_group(ViewId::CAMERA),
            Bundle::Motion(parity) => ids::motion_frame_group(parity),
            Bundle::Opaque | Bundle::Alone if tint_frame != 0 => tint_frame,
            _ => default_group,
        };
        let shading_group = match kind {
            Bundle::Subsurface => frame_group,
            Bundle::Opaque | Bundle::Alone if tint_frame != 0 => tint_frame,
            _ => ids::frame_group(view),
        };
        Self {
            view,
            layout,
            meshes,
            frame_group,
            shading_group,
            parallax_frame: if layout.parallax_frame() {
                ids::frame_parallax_group(view)
            } else {
                0
            },
            first_draw,
            hidden,
            counts,
            motion: match kind {
                Bundle::Motion(parity) => Some(parity),
                _ => None,
            },
            scene: SHARED.graph.material_scene,
            only,
            seen: leave_out_unseen
                && counts.is_none()
                && matches!(
                    kind,
                    Bundle::Opaque | Bundle::Alone | Bundle::Prepass | Bundle::Tile
                ),
            leave_out_unseen,
            waits: matches!(kind, Bundle::Prepass | Bundle::Occluders),
        }
    }

    /// Records the draws of `kind`: each bucket with the pipeline, the vertex shader and the maps
    /// that the kind draws with.
    fn record_kind(&self, list: &mut DrawList, kind: Bundle) -> Result<(), RecordError> {
        match kind {
            Bundle::Opaque | Bundle::Alone => {
                let pipeline_of: fn(&Bucket) -> u32 = match kind {
                    Bundle::Alone => |b| b.alone,
                    _ => |b| b.pipeline,
                };
                // The surfaces that write no color draw first, so the depth they write holds back
                // the color of the surfaces behind them.
                self.record(list, pipeline_of, |_| true, |b| b.group, |b| b.holdout)?;
                self.record(list, pipeline_of, |_| true, |b| b.group, |b| !b.holdout)
            }
            Bundle::Subsurface => {
                self.record(list, |b| b.pipeline, |_| true, |b| b.group, |_| true)
            }
            Bundle::Prepass => self.record(
                list,
                |b| b.prepass,
                |b| b.prepass_own,
                |b| b.group,
                |_| true,
            ),
            Bundle::Occluders => self.record(
                list,
                |b| b.occluder,
                |b| b.occluder_own,
                |b| b.group,
                |_| true,
            ),
            Bundle::StillCasters | Bundle::MovingCasters => {
                let takes: fn(&Bucket) -> bool = match kind {
                    Bundle::StillCasters => |b| !b.moving_casters,
                    _ => |b| b.moving_casters,
                };
                self.record(list, |b| b.pipeline, |_| true, |b| b.group, takes)
            }
            Bundle::Tile => self.record(list, |b| b.prepass, |_| true, |b| b.group, |_| true),
            Bundle::Tint => self.record(list, |b| b.tint, |_| true, |b| b.group, |_| true),
            Bundle::Motion(_) => {
                self.record(list, |b| b.pipeline, |_| false, |b| b.group, |_| true)
            }
            Bundle::Outline => {
                self.record(list, |b| b.pipeline, |_| false, |_| 0, |_| true)?;
                self.record(list, |b| b.prepass, |_| false, |_| 0, |_| true)
            }
            Bundle::Tone => self.record(list, |b| b.pipeline, |_| false, |_| 0, |_| true),
        }
    }

    /// Records the draws of every bucket of the layout with the pipeline that `pipeline_of` picks,
    /// leaving out the buckets for which it gives 0 and the buckets that `takes` refuses. A bucket
    /// for which `own_of` is true draws with its own template's vertex shader: it reads the view's
    /// frame group and its maps' group as its shading does. The others read the depth group alone,
    /// as the depth and mask templates do. The selectors are plain functions, so every kind of
    /// pass shares one copy of the loop.
    fn record(
        &self,
        list: &mut DrawList,
        pipeline_of: fn(&Bucket) -> u32,
        own_of: fn(&Bucket) -> bool,
        maps_of: fn(&Bucket) -> u32,
        takes: fn(&Bucket) -> bool,
    ) -> Result<(), RecordError> {
        let Self {
            view,
            layout,
            meshes,
            frame_group,
            shading_group,
            parallax_frame,
            first_draw,
            hidden,
            counts,
            motion,
            scene,
            only,
            seen,
            leave_out_unseen,
            waits,
        } = *self;
        let (mut pipeline, mut vertices, mut indices) = (None, None, None);
        let mut last_vertices = None;
        let mut groups = DrawGroups::default();
        let mut bound = None;
        for b in layout.drawn_buckets() {
            let bucket = &layout.buckets[b];
            if !takes(bucket) || only.is_some_and(|only| !only.draws(b)) {
                continue;
            }
            // A feature-instance draw's count is the GPU's, so it takes its indirect draw on both
            // paths.
            let counts = counts.filter(|_| bucket.feature == 0);
            // A bucket that holds no copy draws nothing. A direct pass leaves out each bucket whose
            // count is 0 where the seen test is on, and only each level bucket whose count is 0
            // where the setting keeps the old draw list. A bundle leaves out the buckets outside
            // its view, and the draws of a level that the frame's counts have found idle, with its
            // pieces' draws.
            let empty = match counts {
                Some(counts) => {
                    (leave_out_unseen || layout.marks.get(b).is_some_and(|&mark| mark != 0))
                        && counts.get(b).copied().unwrap_or(0) == 0
                }
                None => {
                    layout.idle.get(b).copied().unwrap_or(false)
                        || seen && !layout.seen.holds(view, b)
                }
            };
            if empty {
                continue;
            }
            let id = pipeline_of(bucket);
            // A feature-instance draw whose feature does not draw now records nothing: the views
            // take no room for it, and its count word is not copied either.
            if id == 0
                || (bucket.feature != 0 && !bucket.feature_ready)
                || (bucket.group != 0 && hidden(bucket.group))
            {
                continue;
            }
            let own = own_of(bucket);
            // A bucket whose material takes parallax reads the displacement map in the fragment
            // stage too, so its own template's pipelines bind the frame group of parallax.
            let group = if own && bucket.parallax && parallax_frame != 0 {
                parallax_frame
            } else if own {
                shading_group
            } else {
                frame_group
            };
            if bound != Some(group) {
                list.push(Op::SetBindGroup, &[0, group, 0])?;
                bound = Some(group);
            }
            let set = (id, if waits { bucket.pipeline } else { 0 });
            if pipeline != Some(set) {
                let operands = [set.0, set.1];
                let named = if set.1 == 0 { 1 } else { 2 };
                list.push(Op::SetPipeline, &operands[..named])?;
                pipeline = Some(set);
            }
            let maps = if own {
                maps_of(bucket)
            } else if motion.is_some() {
                bucket.group
            } else {
                0
            };
            let (stride, index) = if bucket.indexed {
                (sizes::INDEX_STRIDE, ids::index_group(view))
            } else {
                (layout.copy_stride(), 0)
            };
            // A bucket whose material reads the scene's depth binds the group after its maps.
            let scene = if own && bucket.scene_depth { scene } else { 0 };
            groups.set(list, maps, scene, bucket.skins, index)?;
            // A feature-instance draw reads the rows that the frame's conversion wrote from the
            // add-on's world rows, from the buffer's first instance on.
            let (instances, offset, bytes) = if bucket.feature != 0 {
                (
                    ids::feature_relative(bucket.feature),
                    0,
                    bucket.feature_capacity.max(1) * sizes::INSTANCE_STRIDE,
                )
            } else {
                (
                    ids::visible(view),
                    bucket.base * stride,
                    bucket.capacity.max(1) * stride,
                )
            };
            list.push(Op::SetVertexBuffer, &[1, instances, offset, bytes])?;
            // A cluster mesh draws the indices that the cluster pass copied for this view, in one
            // draw that the pass sized, instead of its whole triangle list. The direct-draw path
            // counts its own instances and records no cluster pass, so it draws the whole list.
            if let Some(cluster) = bucket.cluster.filter(|_| self.counts.is_none()) {
                let draw = layout.draws[bucket.first_draw as usize];
                let (page_vertices, _) = meshes.ids(draw.page);
                if vertices != Some((page_vertices, 0)) {
                    list.push(Op::SetVertexBuffer, &[0, page_vertices, 0, 0])?;
                    vertices = Some((page_vertices, 0));
                }
                let tree_indices = ids::cluster_list(view);
                if indices != Some(tree_indices) {
                    list.push(
                        Op::SetIndexBuffer,
                        &[tree_indices, index_format::UINT32, 0, 0],
                    )?;
                    indices = Some(tree_indices);
                }
                list.push(
                    Op::DrawIndexedIndirect,
                    &[
                        ids::cluster_draws(view),
                        super::clusters::Clusters::draw_offset(cluster),
                    ],
                )?;
                continue;
            }
            for index in bucket.first_draw..bucket.first_draw + bucket.draws {
                let draw = layout.draws[index as usize];
                let (page_vertices, page_indices) = meshes.ids(draw.page);
                // A skinned part draws its own region of skinned vertices with its page's indices.
                let source = draw.vertices.unwrap_or((page_vertices, 0));
                if vertices != Some(source) {
                    list.push(Op::SetVertexBuffer, &[0, source.0, source.1, 0])?;
                    vertices = Some(source);
                }
                if let Some(parity) = motion {
                    let last = match draw.vertices {
                        Some((buffer, offset)) => (ids::last_skinned_of(buffer, parity), offset),
                        None => source,
                    };
                    if last_vertices != Some(last) {
                        list.push(Op::SetVertexBuffer, &[2, last.0, last.1, 0])?;
                        last_vertices = Some(last);
                    }
                }
                if indices != Some(page_indices) {
                    list.push(
                        Op::SetIndexBuffer,
                        &[page_indices, index_format::UINT16, 0, 0],
                    )?;
                    indices = Some(page_indices);
                }
                match counts {
                    Some(counts) => {
                        let instances = counts.get(b).copied().unwrap_or(0);
                        list.push(
                            Op::DrawIndexed,
                            &[
                                draw.index_count,
                                instances,
                                draw.first_index,
                                draw.base_vertex,
                                0,
                            ],
                        )?;
                    }
                    None => list.push(
                        Op::DrawIndexedIndirect,
                        &[ids::indirect(view), (first_draw + index) * INDIRECT_BYTES],
                    )?,
                }
            }
        }
        Ok(())
    }
}

/// Records a view's pass, which replays one of its bundles inside the render pass that the
/// render graph began.
pub(super) fn record(list: &mut DrawList, view: ViewId, bundle: Bundle) -> Result<(), RecordError> {
    list.push(Op::ExecuteBundles, &[1, bundle.id(view)])?;
    Ok(())
}
