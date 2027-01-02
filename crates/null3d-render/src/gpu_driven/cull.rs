//! The culling passes: one compute dispatch per view. Each thread tests one source's bounding
//! sphere against the view's frustum, appends a visible source to its bucket's slice of the view's
//! compacted instance buffer, and counts it in each of the bucket's indirect draws, which the
//! view's bundle then draws. Every view reads the same sources, and writes buffers of its own. The
//! views of cameras read the scene layout's bucket tables, and the shadow cascades' views read the
//! casters' layout's.
//!
//! A view's parameters also hold its layer mask, and the shader skips a source whose layer mask
//! shares no bit with it.
//!
//! A view's planes are relative to its camera. The offset from its camera to each cell in use goes
//! into the view's row of the cell offsets texture, and its parameters name the row. The shader
//! adds a source's offset to its matrix before it tests the source, and copies the moved matrix
//! into the compacted instance buffer, so the vertex shader draws positions relative to the view's
//! camera. Each thread reads its own cell's texel: a table in the uniform parameters gave every
//! thread of a group one thread's entry on the Galaxy S25 (Adreno 830).
//!
//! A bucket whose pipelines read their instances by index (see
//! [`super::RendererConfig::index_instances`]) gets no copy: the shader writes each visible
//! source's index into the bucket's slice, after the copies in the same buffer, so culling binds
//! no storage buffer more. The view's index group then gives those pipelines' vertex shaders the
//! view's culling parameters, for its row of the cell offsets texture, the scene's matrices, the
//! bucket tables of the layout that the view draws, and the cell offsets texture. It binds the same
//! resources as the culling group, so it is made again whenever that group is.
//!
//! When the scene's sources lie in more than one grid cell, the CPU first finds the cells whose
//! still sources a view can see (see [`crate::cells`]). The view's parameters then hold the runs of
//! the cell order that it culls: the visible cells' runs and the moving sources' run. Its dispatch
//! covers those runs alone, and each workgroup finds its run and reads its sources' places from
//! the cell order. Otherwise the dispatch covers every source in place.
//!
//! A camera view that culls in two phases against its depth pyramid (see [`super::pyramid`])
//! binds its pyramid as the group's last buffer, where other views bind a placeholder, and keeps
//! its history, a word for each source, after its indirect draws in their buffer. In a frame
//! without marked occluders it culls once, with the plain culling pipeline, into the second set
//! of indirect draws. Its first dispatch keeps only the sources that
//! showed in its last frame, in the first set of indirect draws, which its occluders' pass draws.
//! Its late dispatch, after the pyramid, tests every source against the pyramid, writes the
//! history, and counts the visible sources in a second set of indirect draws, after the first,
//! which its opaque pass draws. Its parameters hold what the late dispatch reads: the
//! view-projection matrix, the render size and the pyramid's levels. After the history come four
//! words that the late dispatch counts into: the sources in view that would draw, and those that
//! the pyramid hides, then the frame that the counts belong to, which each frame writes as it
//! resets them, so a readback of them names its frame (see [`super::occlusion_check`]).

use null3d_core::cells::MAX_CELLS;
use null3d_core::scene::SceneStorage;
use null3d_gpu::drawlist::{
    CullHeader, DrawList, Op, buffer_usage as usage, format, layout as bind_layout, permutation,
    resource_kind, sizes, template, texture_usage, view,
};

use super::ids;
use super::layout::Layout;
use super::pyramid::Levels;
use crate::cells::{CellCulling, CellMask};
use crate::frame::{
    CellOffsets, RecordError, UploadArena, grown_size, grown_size_within, unbound_buffer_bytes,
    words_as_bytes,
};
use crate::pipelines::built_by_or_first;
use crate::view::{MAX_VIEW_IDS, ViewFrame, ViewId};
use null3d_core::levels::LevelRule;

/// Words of the occlusion phases' values: the view-projection matrix, the render size, the
/// pyramid's levels, the first set's draws, where the history starts and an occluder's least span.
/// The shader works out each level's shape from the render size.
const OCCLUSION_WORDS: usize = 16 + 4 + 4;

const _: () = assert!(OCCLUSION_WORDS as u32 * 4 == sizes::CULL_OCCLUSION_BYTES);
/// Bytes at the end of a view's indirect draws where the culling shader counts the copies that its
/// slice's guard drops, which no draw or history reaches.
const DROPPED_COPIES_BYTES: u32 = 4;
/// Bytes of a view's counts: the sources in view that would draw, the sources that the pyramid
/// hides, the frame that they belong to, and a spare word. A view that culls in one phase keeps
/// them too, so the check of what pieces cull can stamp and read the frame of its counts.
pub(super) const COUNTS_BYTES: u32 = 16;

/// Where a view's counts start in its indirect draws' buffer, in bytes. In a view that culls in
/// `two_phases`, they follow both sets of draws and the history of every source of `layout`; in
/// another, they follow its one set of draws.
pub(super) fn counts_offset(layout: &Layout, two_phases: bool) -> u32 {
    let draws = layout.draws.len() as u32 * sizes::INDIRECT_WORDS;
    if two_phases {
        (2 * draws + layout.sources) * 4
    } else {
        draws * 4
    }
}
/// Bytes of one indexed indirect draw.
pub(super) const INDIRECT_BYTES: u32 = sizes::INDIRECT_WORDS * 4;
/// The buffers of the culling pass's bind group, one per binding, the last the depth pyramid, then
/// the cell offsets texture, the skin firsts texture and the distance ranges texture. Eight storage
/// buffers is what every device allows a shader stage, so the history shares the indirect draws'
/// buffer, and the cell offsets, the first joints and the ranges sit in textures.
const CULL_BINDINGS: usize = 12;
/// Words of the culling pass's bind group entries, the largest group that binds the cell offsets
/// texture: three for the group, five per entry.
const CULL_GROUP_WORDS: usize = 3 + CULL_BINDINGS * 5;
/// Bytes of the placeholder that views without a pyramid bind in its place.
const NO_PYRAMID_BYTES: u32 = 16;

// Runs of the cell order that follow each other join, so a view's runs are at most one per pair
// of cells, and one for the moving sources.
const _: () = assert!(sizes::MAX_CULL_RANGES == MAX_CELLS / 2 + 1);
const _: () = assert!(size_of::<[u32; 4]>() as u32 == sizes::CULL_RANGE_BYTES);

/// A view's culling buffers that grow with the layout: their sizes, 0 before they exist. And the
/// workgroups of its culling dispatch in the frame being recorded.
/// Also the runs of the cell order that it culls in that frame, as its parameters hold them, and
/// whether it culls in two phases.
#[derive(Clone, Debug)]
struct ViewBuffers {
    visible: u32,
    indirect: u32,
    occlusion: bool,
    groups: u32,
    ranges: Vec<[u32; 4]>,
    range_count: usize,
}

impl Default for ViewBuffers {
    fn default() -> Self {
        Self {
            visible: 0,
            indirect: 0,
            occlusion: false,
            groups: 0,
            ranges: vec![[0; 4]; sizes::MAX_CULL_RANGES as usize],
            range_count: 0,
        }
    }
}

/// The culling passes' GPU objects, and each view's buffers.
#[derive(Debug, Default)]
pub(super) struct Culling {
    /// Each view's buffers by view id, or `None` for a view whose buffers do not exist.
    views: Vec<Option<ViewBuffers>>,
    /// The offsets from the camera of the view being uploaded to each cell in use.
    offsets: CellOffsets,
    /// True once the placeholder of views without a pyramid exists.
    placeholder: bool,
    /// True once the cell offsets texture exists.
    offsets_made: bool,
    /// True when each view has an index group, for the pipelines that read their instances by
    /// index.
    index_instances: bool,
    /// The frame whose list created the order passes' pipelines, once one did.
    order_created: Option<u32>,
    /// True while the order passes' pipelines are built, so the views that order their copies do.
    order_ready: bool,
    /// The first frame that may ask for the order passes, which a test of the renderer sets.
    #[cfg(feature = "testing")]
    order_held_until: u32,
}

/// How a view's culling dispatch culls.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Phase {
    /// Once, against the frustum alone: shadow views, views without occlusion culling, and frames
    /// without marked occluders, which count into the second set of indirect draws.
    Once,
    /// The first phase of occlusion culling: the occluders.
    Early,
    /// The second phase of occlusion culling: every source against the pyramid.
    Late,
    /// The motion view's culling, which keeps the sources that move, with the last frame's
    /// matrices of the frame parity's copy.
    Motion(usize),
}

/// Records a bind group of `layout` that binds `buffers` in order, then the cell offsets texture,
/// then `textures`.
#[optimize(size)]
fn push_offsets_group(
    list: &mut DrawList,
    group: u32,
    layout: u32,
    buffers: &[u32],
    textures: &[u32],
) -> Result<(), RecordError> {
    let count = buffers.len() + 1 + textures.len();
    let mut entries = [0u32; CULL_GROUP_WORDS];
    entries[..3].copy_from_slice(&[group, layout, count as u32]);
    let resources = buffers
        .iter()
        .map(|&buffer| (resource_kind::BUFFER, buffer))
        .chain(std::iter::once((resource_kind::TEXTURE, ids::CELL_OFFSETS)))
        .chain(
            textures
                .iter()
                .map(|&texture| (resource_kind::TEXTURE, texture)),
        );
    for (binding, (kind, id)) in resources.enumerate() {
        let at = 3 + binding * 5;
        entries[at..at + 5].copy_from_slice(&[binding as u32, kind, id, 0, 0]);
    }
    list.push(Op::CreateBindGroup, &entries[..3 + count * 5])?;
    Ok(())
}

/// Records the creation of the culling pipeline.
pub(super) fn create_pipeline(list: &mut DrawList) -> Result<(), RecordError> {
    list.push(Op::CreateComputePipeline, &[ids::CULL, template::CULL, 0])?;
    Ok(())
}

/// Records the creation of the order passes' pipelines.
fn create_order_pipelines(list: &mut DrawList) -> Result<(), RecordError> {
    for (id, template) in [
        (ids::CULL_ORDER, template::CULL_ORDER),
        (ids::CULL_ORDER_PREFIX, template::CULL_ORDER_PREFIX),
        (ids::CULL_ORDER_PLACE, template::CULL_ORDER_PLACE),
    ] {
        list.push(Op::CreateComputePipeline, &[id, template, 0])?;
    }
    Ok(())
}

/// Records the creation of the motion view's culling pipeline, whose shader loads on first use.
pub(super) fn create_motion_pipeline(list: &mut DrawList) -> Result<(), RecordError> {
    list.push(
        Op::CreateComputePipeline,
        &[ids::CULL_MOTION, template::CULL, permutation::MOTION],
    )?;
    Ok(())
}

/// The bind group of the motion view's culling for each frame parity: the view's culling group,
/// and its index group, which no motion pipeline reads.
pub(super) const fn motion_group(parity: usize) -> u32 {
    if parity == 0 {
        ids::cull_group(ViewId::MOTION)
    } else {
        ids::index_group(ViewId::MOTION)
    }
}

/// True for a view whose instances lie relative to its own eye, so that the pieces of its copies
/// may take the cone test: the camera's own view. Shadow views place their instances relative to
/// the camera, not their light, and mirrors and probes keep other eyes, so they test the frustum
/// alone. The shader also skips the test for an orthographic lens.
pub(super) fn view_takes_cones(view: ViewId) -> bool {
    view == ViewId::CAMERA
}

/// True for a view whose copies the order pass puts in the order of their sources: a view that
/// shades its surfaces, whose texture reads pick their mip levels from derivatives. A GPU may pack
/// the fragments of neighboring triangles into one 2x2 group in the order their instances arrive,
/// so the culling's order, which changes from frame to frame, would move those derivatives. The
/// views of shadows, of the motion vectors and of the outline and tone masks draw no texture whose
/// mip level shows, so they keep the order that their culling appends in.
pub(super) fn view_orders(view: ViewId) -> bool {
    view.is_camera() || view == ViewId::SUBSURFACE
}

/// The word of a view's indirect draws where its list of large buckets starts, after its counts,
/// for a view that orders its copies (`orders`) while the layout has large buckets; 0 otherwise.
/// Without the list, the culling places a large bucket's copies in its slice as it does any other
/// bucket's.
fn order_list_word(orders: bool, layout: &Layout, two_phases: bool) -> u32 {
    if orders && !layout.large.is_empty() {
        (counts_offset(layout, two_phases) + COUNTS_BYTES) / 4
    } else {
        0
    }
}

/// The part of the render size's larger side that an occluder's bounds span at least. Smaller
/// objects hide few others, and drawing their depth would cost more than it saves.
const OCCLUDER_SPAN_DIVISOR: u32 = 16;

/// The occlusion phases' values in a view's culling parameters: the view-projection matrix for
/// positions relative to its camera, the render size, the pyramid's levels, the first phase's
/// draws and the word of the indirect draws' buffer where the history starts, after both phases'
/// draws, and an occluder's least span.
fn occlusion_words(frame: &ViewFrame, levels: &Levels, draws: u32) -> [u32; OCCLUSION_WORDS] {
    let mut words = [0u32; OCCLUSION_WORDS];
    for (word, value) in words.iter_mut().zip(frame.uniform.view_proj) {
        *word = value.to_bits();
    }
    let (width, height) = levels.render;
    words[16] = (width as f32).to_bits();
    words[17] = (height as f32).to_bits();
    words[20] = levels.count;
    words[21] = draws;
    words[22] = 2 * draws * sizes::INDIRECT_WORDS;
    words[23] = width.max(height).div_ceil(OCCLUDER_SPAN_DIVISOR);
    words
}

impl Culling {
    /// The culling passes, with an index group for each view with `index_instances`.
    pub(super) fn new(index_instances: bool) -> Self {
        Self {
            index_instances,
            ..Self::default()
        }
    }

    /// Records the creation of the order passes' pipelines once, and notes whether they are built,
    /// for frame `frame` of a builder whose thread that draws last drew every pipeline built in
    /// frame `pipelines_built`. A live start creates them once the thread that draws has drawn its
    /// first frame, so that frame never waits for their builds, and orders no copy until they are
    /// built. `fixed` frames, which hold mode or a replay draws, create them with the
    /// first frame, which then waits for them, so every frame that they draw is ordered.
    #[optimize(size)]
    pub(super) fn request_order(
        &mut self,
        list: &mut DrawList,
        frame: u32,
        pipelines_built: u32,
        fixed: bool,
    ) -> Result<(), RecordError> {
        let asks = fixed || pipelines_built != 0;
        if self.order_created.is_none() && asks && !self.order_held(frame) {
            create_order_pipelines(list)?;
            self.order_created = Some(frame);
        }
        self.order_ready = self
            .order_created
            .is_some_and(|created| built_by_or_first(created, pipelines_built));
        Ok(())
    }

    /// Holds the order passes' request back until frame `frame`, for a test.
    #[cfg(feature = "testing")]
    pub(super) fn hold_order_until(&mut self, frame: u32) {
        self.order_held_until = frame;
    }

    /// True while a test holds the order passes' request back in frame `frame`.
    #[cfg(feature = "testing")]
    fn order_held(&self, frame: u32) -> bool {
        frame < self.order_held_until
    }

    /// True while a test holds the order passes' request back: never, outside the tests.
    #[cfg(not(feature = "testing"))]
    fn order_held(&self, _frame: u32) -> bool {
        false
    }

    /// True when `view` puts its copies in the order of their sources in this frame: a view that
    /// orders ([`view_orders`]) once the order passes' pipelines are built. A frame before that
    /// draws them in the culling's order, and never accumulates into a still view.
    pub(super) fn orders(&self, view: ViewId) -> bool {
        self.order_ready && view_orders(view)
    }

    /// True while a view that orders its copies would draw unordered, as the order passes'
    /// pipelines still build.
    pub(super) fn order_pending(&self) -> bool {
        !self.order_ready
    }

    /// True when a view culls in two phases.
    pub(super) fn occludes(&self, view: ViewId) -> bool {
        self.views
            .get(view.index())
            .is_some_and(|buffers| buffers.as_ref().is_some_and(|b| b.occlusion))
    }

    /// True when a view's culling buffers exist.
    pub(super) fn has_view(&self, view: ViewId) -> bool {
        self.views.get(view.index()).is_some_and(Option::is_some)
    }

    /// True when a view has its compacted instance and indirect buffers: its compacted instances
    /// are sized (`visible > 0`), as `size_buffers` sizes both together. Only a view that draws the
    /// scene gets them; a view of a pass that draws no scene, such as a full-screen pass's, has
    /// none.
    pub(super) fn has_scene_buffers(&self, view: ViewId) -> bool {
        self.views
            .get(view.index())
            .and_then(|buffers| buffers.as_ref())
            .is_some_and(|buffers| buffers.visible > 0)
    }

    /// Creates a view's parameter buffer, unless it exists.
    #[optimize(size)]
    pub(super) fn add_view(
        &mut self,
        list: &mut DrawList,
        view: ViewId,
    ) -> Result<(), RecordError> {
        if self.has_view(view) {
            return Ok(());
        }
        if !self.placeholder {
            list.push(
                Op::CreateBuffer,
                &[ids::NO_PYRAMID, NO_PYRAMID_BYTES, usage::STORAGE],
            )?;
            self.placeholder = true;
        }
        if !self.offsets_made {
            list.push(
                Op::CreateTexture,
                &[
                    ids::CELL_OFFSETS,
                    MAX_CELLS,
                    MAX_VIEW_IDS as u32,
                    1,
                    format::RGBA32_FLOAT,
                    texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
                    1,
                    1,
                    view::D2,
                ],
            )?;
            self.offsets_made = true;
        }
        list.push(
            Op::CreateBuffer,
            &[
                ids::cull_params(view),
                sizes::CULL_PARAMS_BYTES,
                usage::UNIFORM | usage::COPY_DST,
            ],
        )?;
        if self.views.len() <= view.index() {
            self.views.resize(view.index() + 1, None);
        }
        self.views[view.index()] = Some(ViewBuffers::default());
        Ok(())
    }

    /// Sizes a view's compacted instance and indirect buffers for the layout, at most
    /// `binding_bytes` each, and binds its culling group again when a buffer it binds is new:
    /// one of its own, or one that `shared_recreated` names, of the layouts or the pyramid. The
    /// group binds the layout's bucket tables beside the scene's matrices and layer table. With
    /// `occlusion`, the view culls in two phases: it has twice the indirect draws with its history
    /// after them, and a group of the occlusion layout, which binds its pyramid too. Returns true
    /// when the view's compacted instances or indirect draws are new, which other groups that bind
    /// them must then bind again. With `direct_draws`, the CPU fills the instances and no such group
    /// exists, so it returns false.
    #[allow(clippy::too_many_arguments)]
    #[optimize(size)]
    pub(super) fn apply(
        &mut self,
        list: &mut DrawList,
        direct_draws: bool,
        view: ViewId,
        layout: &Layout,
        shared_recreated: bool,
        binding_bytes: u32,
        occlusion: bool,
    ) -> Result<bool, RecordError> {
        if direct_draws {
            self.apply_direct(list, view, layout, binding_bytes)?;
            return Ok(false);
        }
        let (recreated, made) = self.size_buffers(
            list,
            view,
            layout,
            shared_recreated,
            binding_bytes,
            occlusion,
        )?;
        if recreated {
            let pyramid = if occlusion {
                ids::pyramid(view)
            } else {
                ids::NO_PYRAMID
            };
            let buffers = Self::group_buffers(view, layout, pyramid);
            push_offsets_group(
                list,
                ids::cull_group(view),
                bind_layout::CULL,
                &buffers,
                &[ids::SKIN_FIRSTS, ids::INSTANCE_RANGES],
            )?;
            if self.index_instances {
                push_offsets_group(
                    list,
                    ids::index_group(view),
                    bind_layout::INSTANCE_INDEX,
                    &buffers[..4],
                    &[],
                )?;
            }
        }
        Ok(made)
    }

    /// Sizes the motion view's buffers for the motion layout, as [`Self::apply`] sizes a view's,
    /// and binds its two culling groups again when a buffer they bind is new, or the last frame's
    /// matrix buffers are (`last_recreated`): one for each frame parity, each with that parity's
    /// copy of the last frame's matrices, `last`, where other views bind their pyramid.
    #[optimize(size)]
    pub(super) fn apply_motion(
        &mut self,
        list: &mut DrawList,
        layout: &Layout,
        shared_recreated: bool,
        binding_bytes: u32,
        last: [u32; 2],
    ) -> Result<(), RecordError> {
        let view = ViewId::MOTION;
        let (recreated, _) =
            self.size_buffers(list, view, layout, shared_recreated, binding_bytes, false)?;
        if recreated {
            for (parity, last) in last.into_iter().enumerate() {
                let buffers = Self::group_buffers(view, layout, last);
                push_offsets_group(
                    list,
                    motion_group(parity),
                    bind_layout::CULL,
                    &buffers,
                    &[ids::SKIN_FIRSTS, ids::INSTANCE_RANGES],
                )?;
            }
        }
        Ok(())
    }

    /// The buffers of a view's culling group, in binding order, with `eighth` at binding 8.
    fn group_buffers(view: ViewId, layout: &Layout, eighth: u32) -> [u32; 9] {
        let (bucket_table, bucket_records) = layout.table_ids();
        [
            ids::cull_params(view),
            ids::MATRICES,
            bucket_table,
            bucket_records,
            ids::visible(view),
            ids::indirect(view),
            ids::SOURCE_LAYERS,
            ids::ORDER,
            eighth,
        ]
    }

    /// Sizes a view's compacted instance and indirect buffers for the layout, at most
    /// `binding_bytes` each. Returns whether its culling group must be made again, because a
    /// buffer of its own is new, or one that `shared_recreated` names, or its phases changed; and
    /// whether a buffer of its own is new.
    #[optimize(size)]
    fn size_buffers(
        &mut self,
        list: &mut DrawList,
        view: ViewId,
        layout: &Layout,
        shared_recreated: bool,
        binding_bytes: u32,
        occlusion: bool,
    ) -> Result<(bool, bool), RecordError> {
        let buffers = self.views[view.index()]
            .as_mut()
            .expect("a view's buffers exist before it culls");
        let (phases, history) = if occlusion {
            (2, layout.sources * 4 + COUNTS_BYTES)
        } else {
            (1, COUNTS_BYTES)
        };
        // A view that orders its copies keeps its list of large buckets and their tables after
        // its counts.
        let history = history + u32::from(view_orders(view)) * layout.order_words * 4;
        let draws = layout.draws.len() as u32 * phases;
        let rebind = shared_recreated || buffers.occlusion != occlusion;
        buffers.occlusion = occlusion;
        let mut made_any = false;
        let needed = [
            (
                ids::visible(view),
                &mut buffers.visible,
                layout.compacted_bytes(),
                usage::VERTEX | usage::STORAGE,
            ),
            (
                ids::indirect(view),
                &mut buffers.indirect,
                draws.max(1) * INDIRECT_BYTES + history + DROPPED_COPIES_BYTES,
                usage::INDIRECT | usage::STORAGE | usage::COPY_DST | usage::DROP_COUNTED,
            ),
        ];
        for (id, made, size, flags) in needed {
            if *made < size {
                *made = grown_size(size, binding_bytes).ok_or(RecordError::BufferFull {
                    bytes: binding_bytes,
                })?;
                list.push(Op::CreateBuffer, &[id, *made, flags])?;
                made_any = true;
            }
        }
        Ok((rebind || made_any, made_any))
    }

    /// Sizes a view's compacted instance buffer for the layout on the direct-draw path, which
    /// fills it from the CPU, and its indirect draws while the layout holds a feature-instance
    /// draw, whose count the GPU writes. The instance buffer also takes uploads, and binds no
    /// group: no culling dispatches read or write it, so only the device's largest buffer bounds
    /// it, not the largest storage binding.
    #[optimize(size)]
    fn apply_direct(
        &mut self,
        list: &mut DrawList,
        view: ViewId,
        layout: &Layout,
        binding_bytes: u32,
    ) -> Result<(), RecordError> {
        let buffers = self.views[view.index()]
            .as_mut()
            .expect("a view's buffers exist before it culls");
        let size = layout.compacted_bytes();
        if buffers.visible < size {
            let limit = unbound_buffer_bytes(Some(binding_bytes));
            buffers.visible = grown_size_within(size, limit)?;
            list.push(
                Op::CreateBuffer,
                &[
                    ids::visible(view),
                    buffers.visible,
                    usage::VERTEX | usage::COPY_DST,
                ],
            )?;
        }
        let draws = layout.draws.len() as u32 * INDIRECT_BYTES;
        if buffers.indirect < draws && layout.feature_buckets().next().is_some() {
            buffers.indirect = grown_size(draws, binding_bytes).ok_or(RecordError::BufferFull {
                bytes: binding_bytes,
            })?;
            list.push(
                Op::CreateBuffer,
                &[
                    ids::indirect(view),
                    buffers.indirect,
                    usage::INDIRECT | usage::COPY_DST,
                ],
            )?;
        }
        Ok(())
    }

    /// Resets the indirect draws of the feature-instance draws in `view` to the layout's template,
    /// on the direct-draw path. The frame then copies the add-on's counts over it, as it does
    /// after the reset of the path that culls on the GPU.
    pub(super) fn reset_feature_draws(
        list: &mut DrawList,
        arena: &mut UploadArena,
        view: ViewId,
        drawn: &Layout,
    ) -> Result<(), RecordError> {
        for bucket in drawn.feature_buckets() {
            let words = |draws: u32| (draws * sizes::INDIRECT_WORDS) as usize;
            let entries = words(bucket.first_draw)..words(bucket.first_draw + bucket.draws);
            let (at, bytes) = arena.push(words_as_bytes(&drawn.indirect_template[entries]))?;
            let offset = bucket.first_draw * INDIRECT_BYTES;
            list.push(Op::WriteBuffer, &[ids::indirect(view), offset, at, bytes])?;
        }
        Ok(())
    }

    /// Uploads a view's culling parameters: its frustum's planes, the source count, its layer
    /// mask, the offset from its camera to each cell in use in `scene`, and, while `cells` culls by
    /// cell, the runs of the cell order of the cells it can see. `sources` is the scene's layout,
    /// whose sources and cell order every view culls, and `drawn` the layout whose buckets the
    /// view draws. Resets its indirect draws' instance counts to zero, and notes the workgroups of
    /// its dispatch. `detail` gives the inputs of the view's choice of levels of detail. A view that
    /// culls in two phases gets `pyramid`'s levels too, the values its
    /// late dispatch reads, and both sets of its indirect draws reset.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn upload(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        view: ViewId,
        frame: &ViewFrame,
        sources: &Layout,
        drawn: &Layout,
        scene: &SceneStorage,
        cells: &CellCulling,
        pyramid: Option<&Levels>,
        detail: &LevelRule,
    ) -> Result<(), RecordError> {
        self.offsets.update(scene, &frame.camera);
        let orders = self.orders(view);
        let buffers = self.views[view.index()]
            .as_mut()
            .expect("a view's buffers exist before it culls");
        let (ranges, groups) = if cells.active() {
            let visible: CellMask = cells.visible(&frame.frustum, self.offsets.as_slice());
            sources.ranges(&visible, &mut buffers.ranges)
        } else {
            (0, sources.sources.div_ceil(sizes::CULL_WORKGROUP_SIZE))
        };
        (buffers.groups, buffers.range_count) = (groups, ranges);
        let header = CullHeader {
            planes: *frame.frustum.planes(),
            instance_count: sources.sources,
            layers: frame.layers,
            range_count: ranges as u32,
            offsets_row: view.index() as u32,
            levels: detail.uniform(),
            measure: detail.measure_uniform(),
            debug: [
                u32::from(drawn.codes),
                u32::from(view_takes_cones(view)),
                detail.cards.to_bits(),
                detail.bounds.to_bits(),
            ],
            card_extra: [
                detail.camera_cards.to_bits(),
                u32::from(detail.card_texels),
                u32::from(detail.lower_cards),
                detail.card_pixels.to_bits(),
            ],
            order_list: order_list_word(orders, drawn, buffers.occlusion),
            _pad: [0; 3],
        };
        let (at, bytes) = arena.push(words_as_bytes(header.as_words()))?;
        let params_id = ids::cull_params(view);
        list.push(Op::WriteBuffer, &[params_id, 0, at, bytes])?;
        let cells = self.offsets.as_slice().len() as u32;
        if cells > 0 {
            let (at, bytes) = arena.push(self.offsets.as_bytes())?;
            list.push(
                Op::WriteTexture,
                &[
                    ids::CELL_OFFSETS,
                    0,
                    0,
                    view.index() as u32,
                    0,
                    cells,
                    1,
                    1,
                    at,
                    bytes,
                ],
            )?;
        }
        if ranges > 0 {
            let words = buffers.ranges[..ranges].as_flattened();
            let (at, bytes) = arena.push(words_as_bytes(words))?;
            list.push(
                Op::WriteBuffer,
                &[params_id, sizes::CULL_HEADER_BYTES, at, bytes],
            )?;
        }
        if let (Some(levels), true) = (pyramid, buffers.occlusion) {
            let words = occlusion_words(frame, levels, drawn.draws.len() as u32);
            let (at, bytes) = arena.push(words_as_bytes(&words))?;
            list.push(
                Op::WriteBuffer,
                &[params_id, sizes::CULL_OCCLUSION_OFFSET, at, bytes],
            )?;
        }
        if !drawn.draws.is_empty() {
            let (at, bytes) = arena.push(words_as_bytes(&drawn.indirect_template))?;
            list.push(Op::WriteBuffer, &[ids::indirect(view), 0, at, bytes])?;
            if buffers.occlusion {
                list.push(Op::WriteBuffer, &[ids::indirect(view), bytes, at, bytes])?;
            }
        }
        let list_word = order_list_word(orders, drawn, buffers.occlusion);
        if list_word != 0 {
            let (at, bytes) = arena.push(words_as_bytes(&drawn.order_list))?;
            list.push(
                Op::WriteBuffer,
                &[ids::indirect(view), list_word * 4, at, bytes],
            )?;
        }
        Ok(())
    }

    /// Resets a view's counts for frame `frame`, which they then name, after the view's other
    /// uploads of the frame, where a view that culls in `two_phases` or not keeps them. The
    /// still-camera accumulation's comparison skips the frame's number, which every frame changes,
    /// so a view that holds still with the culling on comes to rest.
    pub(super) fn reset_counts(
        list: &mut DrawList,
        arena: &mut UploadArena,
        view: ViewId,
        layout: &Layout,
        frame: u32,
        two_phases: bool,
    ) -> Result<(), RecordError> {
        const FRAME_BYTES: std::ops::Range<usize> = 8..12;
        let (at, bytes) = arena.push_masked(words_as_bytes(&[0, 0, frame, 0]), &[FRAME_BYTES])?;
        let offset = counts_offset(layout, two_phases);
        list.push(Op::WriteBuffer, &[ids::indirect(view), offset, at, bytes])?;
        Ok(())
    }

    /// The offsets from the camera of the view uploaded last to each cell in use.
    pub(super) fn offsets(&self) -> &CellOffsets {
        &self.offsets
    }

    /// The runs of the cell order that a view's culling pass covers in the last recorded frame,
    /// each its first position and its end, or `None` when it covers every source in place.
    pub(super) fn ranges(&self, view: ViewId) -> Option<impl Iterator<Item = (u32, u32)> + '_> {
        let buffers = self.views.get(view.index())?.as_ref()?;
        (buffers.range_count > 0 || buffers.groups == 0).then(|| {
            buffers.ranges[..buffers.range_count]
                .iter()
                .map(|&[start, end, _, _]| (start, end))
        })
    }

    /// Records a view's culling dispatch for `phase`, or nothing when no bucket draws or no source
    /// is in a cell the view can see. In a view that orders its copies ([`view_orders`]), the
    /// order pass follows, which puts each bucket's slice in the order of its copies' sources,
    /// then the two passes that place the copies of the large buckets in that order.
    pub(super) fn record(
        &self,
        list: &mut DrawList,
        view: ViewId,
        layout: &Layout,
        phase: Phase,
    ) -> Result<(), RecordError> {
        let groups = self.views[view.index()]
            .as_ref()
            .map_or(0, |buffers| buffers.groups);
        if layout.buckets.is_empty() || groups == 0 {
            return Ok(());
        }
        let (pipeline, group) = match phase {
            Phase::Once => (ids::CULL, ids::cull_group(view)),
            Phase::Early => (ids::OCCLUSION_EARLY, ids::cull_group(view)),
            Phase::Late => (ids::OCCLUSION_LATE, ids::cull_group(view)),
            Phase::Motion(parity) => (ids::CULL_MOTION, motion_group(parity)),
        };
        list.push(Op::SetComputePipeline, &[pipeline])?;
        list.push(Op::SetBindGroup, &[0, group, 0])?;
        list.push(Op::Dispatch, &[groups, 1, 1])?;
        if matches!(phase, Phase::Motion(_)) || !self.orders(view) {
            return Ok(());
        }
        // The order pass's third dimension names the set of draws it orders: 1 for the early
        // phase's first set, 0 for the set that every other phase counts into.
        let set = u32::from(phase == Phase::Early);
        list.push(Op::SetComputePipeline, &[ids::CULL_ORDER])?;
        list.push(Op::Dispatch, &[layout.buckets.len() as u32, 1, 1 + set])?;
        let large = layout.large.len() as u32;
        if large > 0 {
            let blocks = layout.large_blocks();
            list.push(Op::SetComputePipeline, &[ids::CULL_ORDER_PREFIX])?;
            list.push(Op::Dispatch, &[large, 1, 1])?;
            list.push(Op::SetComputePipeline, &[ids::CULL_ORDER_PLACE])?;
            list.push(Op::Dispatch, &[large, blocks, 1])?;
        }
        Ok(())
    }

    /// Forgets every view's buffers, so each is made again, after the thread that draws replaced
    /// the GPU.
    pub(super) fn forget_gpu(&mut self) {
        self.views.clear();
        self.placeholder = false;
        self.offsets_made = false;
        self.order_created = None;
        self.order_ready = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use null3d_gpu::drawlist::decode;

    /// The sizes that a frame's list made the view's instance buffer with.
    fn made(list: &DrawList, view: ViewId) -> Vec<u32> {
        decode(list.words())
            .filter_map(|command| {
                let command = command.expect("the buffer commands decode");
                (command.op == Op::CreateBuffer && command.operands[0] == ids::visible(view))
                    .then_some(command.operands[1])
            })
            .collect()
    }

    /// A view's indirect draws hold its counts whether it culls in one phase or two, before the
    /// last word, which counts the dropped copies: the check of what pieces cull stamps and reads
    /// the counts' frame in either.
    #[test]
    fn a_view_keeps_its_counts_inside_its_indirect_draws_in_either_phase() {
        let mut layout = Layout::with_copies(4);
        layout.draws = (0..3)
            .map(|_| super::super::layout::Draw {
                page: 0,
                index_count: 3,
                first_index: 0,
                base_vertex: 0,
                vertices: None,
            })
            .collect();
        for two_phases in [false, true] {
            let mut culling = Culling::default();
            let mut list = DrawList::with_capacity(256);
            let view = ViewId::CAMERA;
            culling
                .add_view(&mut list, view)
                .expect("the view's buffers");
            culling
                .apply(&mut list, false, view, &layout, false, u32::MAX, two_phases)
                .expect("the view's culling group");
            assert_eq!(culling.occludes(view), two_phases);
            let made: Vec<u32> = decode(list.words())
                .filter_map(|command| {
                    let command = command.expect("the buffer commands decode");
                    (command.op == Op::CreateBuffer && command.operands[0] == ids::indirect(view))
                        .then_some(command.operands[1])
                })
                .collect();
            let size = *made.last().expect("the indirect draws' buffer");
            let end = counts_offset(&layout, two_phases) + COUNTS_BYTES;
            assert!(
                end + DROPPED_COPIES_BYTES <= size,
                "the counts end at {end} in a buffer of {size} bytes, two phases: {two_phases}"
            );
            let draws = layout.draws.len() as u32 * INDIRECT_BYTES;
            assert!(counts_offset(&layout, two_phases) >= draws * if two_phases { 2 } else { 1 });
        }
    }

    /// The direct path's instance buffer holds a layout that fills the largest buffer of its path,
    /// and a layout one copy past that buffer fails the frame instead of asking for one.
    #[test]
    fn a_direct_layout_past_the_largest_buffer_is_refused() {
        let binding = sizes::PORTABLE_STORAGE_BINDING_BYTES;
        let limit = unbound_buffer_bytes(Some(binding));
        // The buffer holds one copy past the last, so this many copies take the limit's bytes.
        let copies = limit / sizes::INSTANCE_STRIDE;
        let record = |copied: u32| {
            let mut culling = Culling::default();
            let mut list = DrawList::with_capacity(64);
            culling
                .add_view(&mut list, ViewId::CAMERA)
                .expect("the view's buffers");
            let layout = Layout::with_copies(copied);
            let outcome = culling.apply_direct(&mut list, ViewId::CAMERA, &layout, binding);
            (outcome, made(&list, ViewId::CAMERA))
        };
        // A layout whose copies take the largest buffer exactly fits it.
        let (outcome, sizes_made) = record(copies - 1);
        outcome.expect("the layout fits the largest buffer");
        assert_eq!(sizes_made, [limit]);
        // One copy more passes the largest buffer, so the frame fails and names the limit.
        let (outcome, sizes_made) = record(copies);
        assert_eq!(outcome, Err(RecordError::BufferFull { bytes: limit }));
        assert!(
            sizes_made.is_empty(),
            "a buffer was made past the limit: {sizes_made:?}"
        );
    }
}
