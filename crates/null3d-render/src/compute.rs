//! Compute passes of the render graph: the sketch's WGSL, run as a compute pipeline that fills the
//! whole target of a view of its own (see [`crate::view::Compute`]). The target is a storage
//! texture, and the render graph keeps it from frame to frame. Materials, effects and other passes
//! sample it in the same frame, and the graph orders the pass before every one that reads it.
//!
//! A pass binds its block of the uniform buffer and its target in group 0, then its own textures
//! in group 1, as a custom effect does. Its block holds what an effect's block holds, so a shader
//! reads the render size, the target size, the clock, the camera and its own values.
//!
//! A pass that keeps history holds its two states in textures of their own: a run writes one and
//! reads the other, and every binding covers a whole texture, as compatibility mode requires. Once
//! the frame's runs have finished, the frame copies both states into the target's layers: the first
//! state into the first layers and the second into the layers after them. Readers name the state
//! they want by its layer. The frame runs the pass's dispatch as often as the pass asks, swapping
//! the states between runs.
//!
//! Each view's block uploads only when it changed, and each view's bind group is made again only
//! when what it binds changed, so passes that stay still record only their dispatches.
//!
//! Only WebGPU records these passes. WebGL2 has no compute shaders, so a page that draws there
//! runs a full-screen pass in place of each compute pass, or runs none.

use null3d_gpu::drawlist::{
    DrawList, Op, buffer_usage as usage, format, layout as bind_layout, resource_kind,
    texture_usage, view,
};

use crate::bloom::bytes_of;
use crate::camera::Mat4;
use crate::effects::{BLOCK, BLOCK_BYTES, Block, EFFECT_FLOATS, IDENTITY};
use crate::frame::{RecordError, UploadArena};
use crate::graph::{RenderScale, Size};
use crate::id_table::IdRow;
use crate::pipelines::{BuildsAhead, Created};
use crate::view::{Compute, MAX_VIEWS};

/// The GPU objects of the compute passes, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct ComputePassIds {
    /// The uniform buffer of every view's block.
    pub(crate) buffer: u32,
    /// Group 0 of each view's first state, from this id on, by the view's place.
    pub(crate) first_group: u32,
    /// Group 0 of each view's second state, from this id on, by the view's place.
    pub(crate) first_history_group: u32,
    /// The compute pipeline of each view's pass, from this id on, by the view's place.
    pub(crate) first_pipeline: u32,
    /// One bind-group view of each state texture for each view, from this id on, by the view's
    /// place.
    pub(crate) first_view: u32,
    /// The two state textures of each view, from this id on, by the view's place.
    pub(crate) first_state: u32,
}

impl ComputePassIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            buffer: ids.buffers(1),
            first_group: ids.groups(MAX_VIEWS as u32),
            first_history_group: ids.groups(MAX_VIEWS as u32),
            first_pipeline: ids.pipelines(MAX_VIEWS as u32),
            first_view: ids.textures(2 * MAX_VIEWS as u32),
            first_state: ids.textures(2 * MAX_VIEWS as u32),
        }
    }
}

/// Bytes of the uniform buffer: a block for each view.
const BUFFER_BYTES: usize = MAX_VIEWS * BLOCK;

/// The format code of a history pass's state textures.
const fn state_code(pass: &Compute) -> u32 {
    if pass.format == 0 {
        format::RGBA16_FLOAT
    } else {
        pass.format
    }
}

/// The texture that holds one state of the pass at view place `place`.
const fn state_texture(ids: ComputePassIds, place: usize, state: u32) -> u32 {
    ids.first_state + (place * 2) as u32 + state
}

/// The bind-group view of that state texture, which covers all of its layers.
const fn state_view(ids: ComputePassIds, place: usize, state: u32) -> u32 {
    ids.first_view + (place * 2) as u32 + state
}

/// The bind group layout of a compute pass's group 0 for the target format `target`, or for a pass
/// that writes the two buffers of an instance draw.
pub(crate) const fn layout_of(target: u32, buffers: bool) -> u32 {
    if buffers {
        return bind_layout::COMPUTE_INSTANCE_BUFFERS;
    }
    match target {
        format::R32_FLOAT => bind_layout::COMPUTE_R32_FLOAT,
        format::RGBA8_UNORM => bind_layout::COMPUTE_RGBA8_UNORM,
        _ => bind_layout::COMPUTE_RGBA16_FLOAT,
    }
}

/// The bind group layout of a compute pass's group 0 when it keeps history: the same entries, and
/// the state of the run before as a sampled texture at binding 2.
pub(crate) const fn history_layout_of(target: u32) -> u32 {
    match target {
        format::R32_FLOAT => bind_layout::COMPUTE_HISTORY_R32_FLOAT,
        format::RGBA8_UNORM => bind_layout::COMPUTE_HISTORY_RGBA8_UNORM,
        _ => bind_layout::COMPUTE_HISTORY_RGBA16_FLOAT,
    }
}

/// The bit of a compute pipeline's format code that says the pass samples textures at group 1.
/// The GPU side reads the bit and gives the pipeline the materials' maps layout as well as its
/// target's layout.
pub(crate) const PIPELINE_MAPS_BIT: u32 = 1 << 8;

/// The bit of a compute pipeline's format code that says the pass keeps history, so its group 0
/// also binds the state of the run before.
pub(crate) const PIPELINE_HISTORY_BIT: u32 = 1 << 9;

/// The format code that a compute pass's pipeline names for its bind group layouts: 0 for a pass
/// that fills an instance draw's two buffers, and its target's format otherwise. A pass that keeps
/// the default format writes rgba16float, which a code of 0 would also name, so the default is
/// written out. A pass that samples textures sets the maps bit, since its pipeline takes the maps
/// layout at group 1 and a pass without maps binds nothing there. A pass with history sets the
/// history bit, so its group 0 takes the layout that also binds the previous state.
pub(crate) const fn pipeline_format(format: u32, buffers: bool, maps: bool, history: bool) -> u32 {
    let base = if buffers {
        0
    } else if format == 0 {
        format::RGBA16_FLOAT
    } else {
        format
    };
    let maps = if maps { PIPELINE_MAPS_BIT } else { 0 };
    let history = if history { PIPELINE_HISTORY_BIT } else { 0 };
    base | maps | history
}

/// What a compute pass's group binds: the target's texture, the layout of its group 0, the
/// target's size in texels, and the state that the group writes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Bound {
    target: u32,
    layout: u32,
    drawn: (u32, u32),
    state: u32,
}

/// The passes' GPU objects and what the GPU holds of them, by view place.
#[derive(Debug)]
pub(crate) struct ComputePasses {
    ids: ComputePassIds,
    created: bool,
    /// The template that each view's pipeline was made for, and its history flag.
    pipelines: [Option<(u32, bool)>; MAX_VIEWS],
    /// The frame whose list created each view's pipeline.
    created_in: [Created; MAX_VIEWS],
    /// The frame being recorded, and the newest frame that drew with every pipeline built.
    frame: u32,
    pipelines_built: u32,
    /// The first frame that drew on the GPU's device.
    first_drawn: Option<u32>,
    /// What the current frame may take for built.
    builds: BuildsAhead,
    /// The values of the last turn of each view's pass that came before its pipeline was built, or
    /// `None` for a pass that owes no run.
    owed: [Option<[f32; EFFECT_FLOATS]>; MAX_VIEWS],
    /// The block that each view's part of the buffer holds, or `None` before its upload.
    uploaded: [Option<Block>; MAX_VIEWS],
    /// What each view's groups bind, by the state that a group writes, or `None` before the group
    /// exists.
    bound: [[Option<Bound>; 2]; MAX_VIEWS],
    /// The target that a view's states are copied into, or 0 before the frame prepares them.
    viewed: [u32; MAX_VIEWS],
    /// The size of each view's state textures, in texels.
    sized: [(u32, u32); MAX_VIEWS],
    /// The layers and format code of each view's state textures.
    layers: [u32; MAX_VIEWS],
    code: [u32; MAX_VIEWS],
    /// True once each view's two state textures exist.
    states: [bool; MAX_VIEWS],
    /// True when each view's pass ran in this frame, so its states must reach the target.
    ran: [bool; MAX_VIEWS],
    /// The state that each view's next run writes: 0 or 1.
    state: [u8; MAX_VIEWS],
    /// The state that the last run wrote, which readers sample.
    newest: [u8; MAX_VIEWS],
    /// The state that each view's first run of the frame writes, which its steps count from.
    draw_state: [u8; MAX_VIEWS],
    /// The reset count that each view's builder has acted on.
    reset_seen: [u32; MAX_VIEWS],
    /// The template and history flag that each view's state belongs to, so another pass at the
    /// same place starts from empty.
    seen: [Option<(u32, bool, u32)>; MAX_VIEWS],
}

impl ComputePasses {
    /// Bytes a frame may copy into its arena: every view's block.
    pub(crate) const UPLOAD_BYTES: usize = MAX_VIEWS * BLOCK_BYTES;

    /// The passes, with GPU objects from `ids`.
    pub(crate) fn new(ids: ComputePassIds) -> Self {
        Self {
            ids,
            created: false,
            pipelines: [None; MAX_VIEWS],
            created_in: [Created::default(); MAX_VIEWS],
            frame: 0,
            pipelines_built: 0,
            first_drawn: None,
            builds: BuildsAhead::default(),
            owed: [None; MAX_VIEWS],
            uploaded: [None; MAX_VIEWS],
            bound: [[None; 2]; MAX_VIEWS],
            viewed: [0; MAX_VIEWS],
            sized: [(0, 0); MAX_VIEWS],
            layers: [0; MAX_VIEWS],
            code: [0; MAX_VIEWS],
            states: [false; MAX_VIEWS],
            ran: [false; MAX_VIEWS],
            state: [0; MAX_VIEWS],
            newest: [0; MAX_VIEWS],
            draw_state: [0; MAX_VIEWS],
            reset_seen: [0; MAX_VIEWS],
            seen: [None; MAX_VIEWS],
        }
    }

    /// Destroys the state textures of the view at `place`, if it has them. The states start empty
    /// when a pass next takes the place.
    pub(crate) fn free_states(
        &mut self,
        list: &mut DrawList,
        place: usize,
    ) -> Result<(), RecordError> {
        if !self.states[place] {
            return Ok(());
        }
        for state in 0..2u32 {
            let view = state_view(self.ids, place, state);
            list.push(Op::DestroyTexture, &[view])?;
            let texture = state_texture(self.ids, place, state);
            list.push(Op::DestroyTexture, &[texture])?;
        }
        self.states[place] = false;
        self.sized[place] = (0, 0);
        self.seen[place] = None;
        self.bound[place] = [None; 2];
        Ok(())
    }

    /// Starts the view's frame: the state that its first run writes, and the state that its last
    /// run leaves for readers. A frame of no runs, or of an even number of steps, leaves the state
    /// that the frame before left. A frame whose state textures are stale, because this view's own
    /// size, layers or shader changed, makes them again and starts both states empty.
    pub(crate) fn begin_frame(
        &mut self,
        place: usize,
        pass: &Compute,
        runs: bool,
        drawn: (u32, u32),
    ) {
        if pass.history && self.states_stale(place, pass, drawn) {
            self.state[place] = 0;
            self.newest[place] = 0;
        }
        self.draw_state[place] = self.state[place];
        self.ran[place] = pass.history && runs && pass.steps > 0;
        if pass.history && runs && pass.steps > 0 {
            // Each run writes the state that the one before read, so the last run of an odd count
            // leaves the state that the frame started from, and one of an even count the other.
            self.newest[place] = self.state[place] ^ ((pass.steps - 1) & 1) as u8;
            self.state[place] ^= (pass.steps & 1) as u8;
        }
    }

    /// Copies the states that the view's pass holds into its target in this frame, though the pass
    /// runs no step: the frame made the target anew, so it holds neither state. States that this
    /// frame's pass and target do not fit start empty when the pass next runs, and copy nothing.
    pub(crate) fn refill(&mut self, place: usize, pass: &Compute, drawn: (u32, u32)) {
        if pass.history && !self.states_stale(place, pass, drawn) {
            self.ran[place] = true;
        }
    }

    /// True when the view's state textures do not hold what this frame's pass and target need, so
    /// the frame makes them again and both states start empty. A pass of a fixed size keeps them
    /// through a canvas resize.
    fn states_stale(&self, place: usize, pass: &Compute, drawn: (u32, u32)) -> bool {
        !self.states[place]
            || self.sized[place] != drawn
            || self.layers[place] != pass.layers.max(1)
            || self.code[place] != state_code(pass)
            || self.seen[place] != Some((pass.template, pass.history, pass.added))
    }

    /// The array layer of the state that a history pass last wrote, or 0 for a pass that keeps no
    /// history. Readers sample the pass's texture from this layer.
    pub(crate) fn reader_layer(&self, place: usize, pass: &Compute) -> u32 {
        if !pass.history {
            return 0;
        }
        u32::from(self.newest.get(place).copied().unwrap_or(0)) * pass.layers.max(1)
    }

    /// Starts the view at `place` again from the first state, after the page cleared its states.
    /// Returns true, once for each request, when the builder must record the clear.
    pub(crate) fn take_reset(&mut self, place: usize, pass: &Compute) -> bool {
        if pass.reset == self.reset_seen[place] {
            return false;
        }
        self.reset_seen[place] = pass.reset;
        self.state[place] = 0;
        self.newest[place] = 0;
        // The states start empty, so the next frame that runs the pass makes their textures again.
        self.seen[place] = None;
        self.ran[place] = false;
        true
    }

    /// Says what the frame `frame` that starts may take for built: `pipelines_built` is the newest
    /// frame that drew with every pipeline built.
    pub(crate) fn set_builds(&mut self, frame: u32, builds: BuildsAhead, pipelines_built: u32) {
        self.frame = frame;
        self.builds = builds;
        self.pipelines_built = pipelines_built;
    }

    /// Notes that the frame draws.
    pub(crate) fn note_drawn(&mut self) {
        self.first_drawn.get_or_insert(self.frame);
    }

    /// True when the pipeline of the pass at view place `place` is known to be built. The first frame
    /// that draws waits for the pipelines that exist by then. The later ones may wait for none,
    /// though pipelines for other presets still build and no frame has drawn with every one built.
    fn knows_built(&self, place: usize, pass: &Compute) -> bool {
        let created = &self.created_in[place];
        self.pipelines[place] == Some((pass.template, pass.history))
            && if self.pipelines_built == 0 {
                self.first_drawn.is_some_and(|first| created.made_by(first))
            } else {
                created.built(self.builds, self.pipelines_built)
            }
    }

    /// Takes the turn of the pass at view place `place`, which fills the buffers of an instance draw,
    /// and returns true when the frame runs the pass though its turn has not come. `turn` is true
    /// when its turn comes in this frame, and `ready` once it has all that it needs but its pipeline.
    ///
    /// No frame waits for the pipeline of such a pass, and a dispatch without a pipeline does nothing.
    /// So a turn that comes before the pipeline is known to be built still records its dispatch, and
    /// the pass also owes a run with the values of that turn. A later turn settles the run. Without
    /// one, as after a sketch switched the pass off, the first frame that knows the pipeline as built
    /// runs it once. The pass may have run in the frame that owed, when its build ended before the
    /// GPU's thread took that frame.
    pub(crate) fn take_turn(
        &mut self,
        place: usize,
        pass: &Compute,
        turn: bool,
        ready: bool,
    ) -> bool {
        let runs = ready && self.knows_built(place, pass);
        if turn {
            self.owed[place] = (!runs).then_some(pass.values);
            return false;
        }
        runs && self.owed[place].is_some()
    }

    /// True when the pass at view place `place` owes a run.
    pub(crate) fn owes(&self, place: usize) -> bool {
        self.owed[place].is_some()
    }

    /// Settles the run that the pass at view place `place` owes, and returns the values that it runs
    /// with.
    pub(crate) fn settle(&mut self, place: usize) -> Option<[f32; EFFECT_FLOATS]> {
        self.owed[place].take()
    }

    /// The first uniform that the GPU holds in the block of the view at `place`.
    #[cfg(test)]
    pub(crate) fn uploaded_value(&self, place: usize) -> Option<f32> {
        self.uploaded[place].map(|block| block.values[0])
    }

    /// Forgets the run that the pass at view place `place` owes, for a view that holds another pass
    /// or none.
    pub(crate) fn forget_run(&mut self, place: usize) {
        self.owed[place] = None;
    }

    /// Records the pipeline of the pass at view place `place` when its template changed or the thread
    /// that draws may hold it. Returns true when the frame created it. A pipeline among the frame's
    /// first commands builds in the background, and one that follows other commands builds at once.
    pub(crate) fn request_pipeline(
        &mut self,
        list: &mut DrawList,
        place: usize,
        pass: &Compute,
    ) -> Result<bool, RecordError> {
        let pipeline = (pass.template, pass.history);
        if self.pipelines[place] != Some(pipeline) {
            self.created_in[place] = Created::default();
            self.pipelines[place] = Some(pipeline);
            self.bound[place] = [None; 2];
        }
        if !self.created_in[place].wanted(self.frame, self.builds, self.pipelines_built) {
            return Ok(false);
        }
        list.push(
            Op::CreateComputePipeline,
            &[
                self.ids.first_pipeline + place as u32,
                pass.template,
                pipeline_format(
                    pass.format,
                    pass.buffers.is_some(),
                    pass.maps.any(),
                    pass.history,
                ),
            ],
        )?;
        Ok(true)
    }

    /// Makes the buffer when the GPU lacks it, records the pipeline of the pass at view place
    /// `place` when no earlier command of the frame did, uploads its block
    /// when it changed, and binds it to its target in `target` when the group is new or the frame
    /// made the plan's textures again (`textures_made`). `drawn` is the pass's target size in
    /// texels, `canvas` the canvas's size, `scale` the render scale and `counted` the one whose rows
    /// the levels of detail count ([`crate::taa::counted_scale`]), `clock` the sketch time and
    /// the seconds since the frame before, and `inverse_projection` the inverse of the camera's
    /// projection.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        (place, pass, target): (usize, &Compute, u32),
        drawn: (u32, u32),
        (canvas, scale, counted): ((u32, u32), RenderScale, RenderScale),
        clock: [f32; 2],
        inverse_projection: Option<Mat4>,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        if !self.created {
            list.push(
                Op::CreateBuffer,
                &[
                    ids.buffer,
                    BUFFER_BYTES as u32,
                    usage::UNIFORM | usage::COPY_DST,
                ],
            )?;
            self.created = true;
        }
        self.request_pipeline(list, place, pass)?;
        let render = Size::Full.viewport(canvas, scale);
        let (width, height) = (drawn.0.max(1) as f32, drawn.1.max(1) as f32);
        let block = Block {
            size: [
                render.0 as f32,
                render.1 as f32,
                canvas.0.max(1) as f32,
                canvas.1.max(1) as f32,
            ],
            clock: [
                clock[0],
                clock[1],
                0.0,
                Size::Full.viewport(canvas, counted).1 as f32,
            ],
            inverse_projection: inverse_projection.unwrap_or(IDENTITY),
            values: pass.values,
            drawn: [width, height, height, 1.0],
            bloom: [0.0; 4],
        };
        if self.uploaded[place] != Some(block) {
            let (at, bytes) = arena.push(bytes_of(&block))?;
            let offset = (place * BLOCK) as u32;
            list.push(Op::WriteBuffer, &[ids.buffer, offset, at, bytes])?;
            self.uploaded[place] = Some(block);
        }
        let layout = match pass.history {
            true => history_layout_of(pass.format),
            false => layout_of(pass.format, pass.buffers.is_some()),
        };
        match pass.buffers {
            // Group 0 of a pass that writes an instance draw: the pass's block, the draw's count
            // word and its per-instance rows.
            Some(buffers) => {
                let bound = Bound {
                    target,
                    layout,
                    drawn,
                    state: 0,
                };
                if !textures_made && self.bound[place][0] == Some(bound) {
                    return Ok(());
                }
                let words = [
                    ids.first_group + place as u32,
                    layout,
                    3,
                    0,
                    resource_kind::BUFFER,
                    ids.buffer,
                    (place * BLOCK) as u32,
                    BLOCK_BYTES as u32,
                    1,
                    resource_kind::BUFFER,
                    buffers.counts,
                    0,
                    crate::feature_instances::COUNT_BYTES,
                    2,
                    resource_kind::BUFFER,
                    buffers.instances,
                    0,
                    buffers.instances_bytes,
                ];
                list.push(Op::CreateBindGroup, &words)?;
                self.bound[place][0] = Some(bound);
            }
            None if pass.history => {
                let layers = pass.layers.max(1);
                let code = state_code(pass);
                // Two textures hold the states, so a run writes one and samples the other, and
                // every binding covers a whole texture, which compatibility mode requires. They
                // are made again only when this view's own size, layers or shader changes: a
                // canvas resize leaves a pass of a fixed size, and the state it holds, alone.
                let same = !self.states_stale(place, pass, drawn);
                if !same {
                    self.free_states(list, place)?;
                    for state in 0..2u32 {
                        let texture = state_texture(ids, place, state);
                        list.push(
                            Op::CreateTexture,
                            &[
                                texture,
                                drawn.0.max(1),
                                drawn.1.max(1),
                                layers,
                                code,
                                texture_usage::STORAGE_BINDING
                                    | texture_usage::TEXTURE_BINDING
                                    | texture_usage::COPY_SRC
                                    | texture_usage::COPY_DST,
                                1,
                                1,
                                view::D2_ARRAY,
                            ],
                        )?;
                        list.push(
                            Op::CreateBindView,
                            &[state_view(ids, place, state), texture, 0, layers],
                        )?;
                    }
                    self.states[place] = true;
                    self.sized[place] = drawn;
                    self.layers[place] = layers;
                    self.code[place] = code;
                    self.seen[place] = Some((pass.template, pass.history, pass.added));
                    self.bound[place] = [None; 2];
                }
                self.viewed[place] = target;
                for state in 0..2u32 {
                    let bound = Bound {
                        target,
                        layout,
                        drawn,
                        state,
                    };
                    if self.bound[place][state as usize] == Some(bound) {
                        continue;
                    }
                    let write = state_view(ids, place, state);
                    let read = state_view(ids, place, 1 - state);
                    let group = match state {
                        0 => ids.first_group + place as u32,
                        _ => ids.first_history_group + place as u32,
                    };
                    let words = [
                        group,
                        layout,
                        3,
                        0,
                        resource_kind::BUFFER,
                        ids.buffer,
                        (place * BLOCK) as u32,
                        BLOCK_BYTES as u32,
                        1,
                        resource_kind::TEXTURE,
                        write,
                        0,
                        0,
                        2,
                        resource_kind::TEXTURE,
                        read,
                        0,
                        0,
                    ];
                    list.push(Op::CreateBindGroup, &words)?;
                    self.bound[place][state as usize] = Some(bound);
                }
            }
            // Group 0: the pass's block, then the storage texture that it fills.
            None => {
                let bound = Bound {
                    target,
                    layout,
                    drawn,
                    state: 0,
                };
                if !textures_made && self.bound[place][0] == Some(bound) {
                    return Ok(());
                }
                let words = [
                    ids.first_group + place as u32,
                    layout,
                    2,
                    0,
                    resource_kind::BUFFER,
                    ids.buffer,
                    (place * BLOCK) as u32,
                    BLOCK_BYTES as u32,
                    1,
                    resource_kind::TEXTURE,
                    target,
                    0,
                    0,
                ];
                list.push(Op::CreateBindGroup, &words)?;
                self.bound[place][0] = Some(bound);
            }
        }
        Ok(())
    }

    /// Records the dispatch of the pass at view place `place` inside the compute pass that the
    /// render graph began, once for each step that the pass asks for. A history pass swaps its two
    /// states between steps, so a frame of `n` steps leaves the state that run `n` wrote. A pass
    /// without a pipeline or a bind group dispatches nothing, and its target keeps its last image.
    pub(crate) fn record(
        &mut self,
        list: &mut DrawList,
        place: usize,
        pass: &Compute,
        drawn: (u32, u32),
    ) -> Result<(), RecordError> {
        if self.pipelines[place] != Some((pass.template, pass.history)) {
            return Ok(());
        }
        if pass.maps.any() {
            if pass.maps.group == 0 {
                return Ok(());
            }
            list.push(Op::SetBindGroup, &[1, pass.maps.group, 0])?;
        }
        list.push(
            Op::SetComputePipeline,
            &[self.ids.first_pipeline + place as u32],
        )?;
        let steps = if pass.history { pass.steps } else { 1 };
        let [x, y, z] = pass.workgroups(drawn);
        let mut state = if pass.history {
            self.draw_state[place]
        } else {
            0
        };
        for _ in 0..steps {
            if self.bound[place][state as usize].is_none() {
                return Ok(());
            }
            let group = match state {
                0 => self.ids.first_group + place as u32,
                _ => self.ids.first_history_group + place as u32,
            };
            list.push(Op::SetBindGroup, &[0, group, 0])?;
            list.push(Op::Dispatch, &[x, y, z])?;
            if pass.history {
                state = 1 - state;
            }
        }
        Ok(())
    }

    /// Copies the view's two states into the target's blocks once the frame's runs have finished,
    /// so a reader sees both states as layers of the pass's texture. A pass that did not run left
    /// its target holding them, so nothing copies.
    pub(crate) fn copy_states(
        &self,
        list: &mut DrawList,
        place: usize,
        pass: &Compute,
    ) -> Result<(), RecordError> {
        if !pass.history || !self.ran[place] || !self.states[place] {
            return Ok(());
        }
        let target = self.viewed[place];
        if target == 0 {
            return Ok(());
        }
        let layers = pass.layers.max(1);
        let (width, height) = self.sized[place];
        for state in 0..2u32 {
            list.push(
                Op::CopyTextureToTexture,
                &[
                    state_texture(self.ids, place, state),
                    0,
                    0,
                    0,
                    0,
                    target,
                    0,
                    0,
                    0,
                    state * layers,
                    width,
                    height,
                    layers,
                ],
            )?;
        }
        Ok(())
    }

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU. The states start empty again, so the first one is next.
    pub(crate) fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
        self.pipelines = [None; MAX_VIEWS];
        self.created_in = [Created::default(); MAX_VIEWS];
        self.first_drawn = None;
        self.uploaded = [None; MAX_VIEWS];
        self.viewed = [0; MAX_VIEWS];
        self.sized = [(0, 0); MAX_VIEWS];
        self.layers = [0; MAX_VIEWS];
        self.code = [0; MAX_VIEWS];
        self.states = [false; MAX_VIEWS];
        self.ran = [false; MAX_VIEWS];
        self.state = [0; MAX_VIEWS];
        self.newest = [0; MAX_VIEWS];
        self.draw_state = [0; MAX_VIEWS];
        self.seen = [None; MAX_VIEWS];
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = [[None; 2]; MAX_VIEWS];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pass_that_fills_buffers_takes_the_buffer_layout() {
        // A texture pass takes the layout of its target's format, and a pass that fills an
        // instance draw takes the buffer layout whatever its format field says.
        assert_eq!(
            layout_of(format::RGBA16_FLOAT, false),
            bind_layout::COMPUTE_RGBA16_FLOAT
        );
        assert_eq!(
            layout_of(format::R32_FLOAT, false),
            bind_layout::COMPUTE_R32_FLOAT
        );
        assert_eq!(
            layout_of(format::RGBA8_UNORM, false),
            bind_layout::COMPUTE_RGBA8_UNORM
        );
        assert_eq!(layout_of(0, true), bind_layout::COMPUTE_INSTANCE_BUFFERS);
        assert_eq!(
            layout_of(format::RGBA16_FLOAT, true),
            bind_layout::COMPUTE_INSTANCE_BUFFERS
        );
    }

    #[test]
    fn a_history_pass_takes_the_layout_that_binds_the_previous_state() {
        assert_eq!(
            history_layout_of(format::RGBA16_FLOAT),
            bind_layout::COMPUTE_HISTORY_RGBA16_FLOAT
        );
        assert_eq!(
            history_layout_of(format::R32_FLOAT),
            bind_layout::COMPUTE_HISTORY_R32_FLOAT
        );
        assert_eq!(
            history_layout_of(format::RGBA8_UNORM),
            bind_layout::COMPUTE_HISTORY_RGBA8_UNORM
        );
    }

    #[test]
    fn a_texture_pass_pipeline_names_its_format() {
        // The GPU side reads a format code of 0 as the instance buffers' layout, so a pass that
        // writes a texture names its format, and the default rgba16float as well.
        assert_eq!(
            pipeline_format(0, false, false, false),
            format::RGBA16_FLOAT
        );
        assert_eq!(
            pipeline_format(format::R32_FLOAT, false, false, false),
            format::R32_FLOAT
        );
        assert_eq!(
            pipeline_format(format::RGBA8_UNORM, false, false, false),
            format::RGBA8_UNORM
        );
        assert_eq!(pipeline_format(0, true, false, false), 0);
        assert_eq!(pipeline_format(format::RGBA16_FLOAT, true, false, false), 0);
    }

    #[test]
    fn a_pass_that_samples_textures_sets_the_maps_bit() {
        // A pass that samples textures takes the maps layout at group 1, and one without maps
        // binds nothing there, so its pipeline takes group 0 alone.
        assert_eq!(
            pipeline_format(format::RGBA16_FLOAT, false, true, false),
            format::RGBA16_FLOAT | PIPELINE_MAPS_BIT
        );
        assert_eq!(
            pipeline_format(0, true, true, false),
            PIPELINE_MAPS_BIT,
            "a pass that fills buffers and samples textures still takes the buffer layout"
        );
    }

    #[test]
    fn a_history_pass_sets_the_history_bit() {
        assert_eq!(
            pipeline_format(format::RGBA16_FLOAT, false, true, true),
            format::RGBA16_FLOAT | PIPELINE_MAPS_BIT | PIPELINE_HISTORY_BIT
        );
        assert_eq!(
            pipeline_format(format::R32_FLOAT, false, false, true),
            format::R32_FLOAT | PIPELINE_HISTORY_BIT
        );
    }

    /// The grass lists its tufts by the rows that the levels of detail count, which are the canvas's
    /// while the temporal upscale draws fewer.
    #[test]
    fn a_pass_reads_the_rows_that_the_levels_of_detail_count() {
        let pass = Compute {
            template: 1,
            workgroup: [8, 8, 1],
            dispatch: None,
            format: format::RGBA16_FLOAT,
            after_scene: false,
            values: [0.0; crate::effects::EFFECT_FLOATS],
            maps: crate::effects::EffectMaps::NONE,
            buffers: None,
            history: false,
            layers: 1,
            steps: 1,
            reset: 0,
            added: 0,
        };
        let mut passes = ComputePasses::new(ComputePassIds {
            buffer: 1,
            first_group: 10,
            first_history_group: 20,
            first_pipeline: 30,
            first_view: 40,
            first_state: 60,
        });
        let mut list = DrawList::with_capacity(1024);
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        let half = RenderScale::from_thousandths(500);
        for (counted, rows) in [(half, 200.0), (RenderScale::FULL, 400.0)] {
            let frame = ((800, 400), half, counted);
            passes
                .prepare(
                    &mut list,
                    &mut arena,
                    (1, &pass, 5),
                    (16, 16),
                    frame,
                    [2.0, 0.5],
                    None,
                    true,
                )
                .unwrap();
            let block = passes.uploaded[1].unwrap();
            assert_eq!(block.size, [400.0, 200.0, 800.0, 400.0]);
            assert_eq!(block.clock, [2.0, 0.5, 0.0, rows]);
        }
    }

    #[test]
    fn a_rebuilt_target_starts_the_states_again_from_empty() {
        let pass = Compute {
            template: 1,
            workgroup: [8, 8, 1],
            dispatch: None,
            format: format::RGBA16_FLOAT,
            after_scene: false,
            values: [0.0; crate::effects::EFFECT_FLOATS],
            maps: crate::effects::EffectMaps::NONE,
            buffers: None,
            history: true,
            layers: 1,
            steps: 3,
            reset: 0,
            added: 0,
        };
        let ids = ComputePassIds {
            buffer: 1,
            first_group: 10,
            first_history_group: 20,
            first_pipeline: 30,
            first_view: 40,
            first_state: 60,
        };
        let mut passes = ComputePasses::new(ids);
        // The state textures hold a frame at this size and pass, so a frame at the same size keeps
        // them and their states.
        passes.states[1] = true;
        passes.sized[1] = (16, 16);
        passes.layers[1] = 1;
        passes.code[1] = format::RGBA16_FLOAT;
        passes.seen[1] = Some((pass.template, pass.history, pass.added));
        passes.begin_frame(1, &pass, true, (16, 16));
        assert_eq!(
            passes.state[1], 1,
            "an odd count of steps leaves the second state"
        );
        // The frame makes the state textures at another size, so the states start empty and it
        // records no run.
        let idle = Compute { steps: 0, ..pass };
        passes.begin_frame(1, &idle, true, (32, 32));
        assert_eq!(passes.state[1], 0);
        // The frame's prepare then makes them at the new size, and the first run writes the empty
        // state, not the one that the old size left.
        passes.sized[1] = (32, 32);
        let once = Compute { steps: 1, ..pass };
        passes.begin_frame(1, &once, true, (32, 32));
        assert_eq!(passes.state[1], 1);
    }

    #[test]
    fn a_history_pass_keeps_the_state_that_its_last_step_wrote() {
        let pass = Compute {
            template: 1,
            workgroup: [8, 8, 1],
            dispatch: None,
            format: format::RGBA16_FLOAT,
            after_scene: false,
            values: [0.0; crate::effects::EFFECT_FLOATS],
            maps: crate::effects::EffectMaps::NONE,
            buffers: None,
            history: true,
            layers: 1,
            steps: 3,
            reset: 0,
            added: 0,
        };
        let ids = ComputePassIds {
            buffer: 1,
            first_group: 10,
            first_history_group: 20,
            first_pipeline: 30,
            first_view: 40,
            first_state: 60,
        };
        let mut passes = ComputePasses::new(ids);
        assert_eq!(pass.target_layers(), 2);
        assert_eq!(pass.workgroups((64, 64)), [8, 8, 1]);
        // An even count of steps leaves the state that the odd one wrote, so readers sample it.
        passes.newest[1] = 1;
        assert_eq!(passes.reader_layer(1, &pass), 1);
    }

    #[test]
    fn a_layered_pass_runs_once_along_z_for_each_layer() {
        let pass = Compute {
            template: 1,
            workgroup: [8, 8, 1],
            dispatch: None,
            format: format::RGBA16_FLOAT,
            after_scene: false,
            values: [0.0; crate::effects::EFFECT_FLOATS],
            maps: crate::effects::EffectMaps::NONE,
            buffers: None,
            history: true,
            layers: 4,
            steps: 1,
            reset: 0,
            added: 0,
        };
        assert_eq!(pass.target_layers(), 8);
        assert_eq!(pass.workgroups((64, 64)), [8, 8, 4]);
    }
}
