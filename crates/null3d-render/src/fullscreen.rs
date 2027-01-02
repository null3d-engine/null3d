//! Full-screen passes of the render graph: the sketch's WGSL, built as a custom effect's (see
//! [`crate::effects`]), drawn as one triangle over the whole target of a view of its own (see
//! [`crate::view::Fullscreen`]). The render graph keeps the target from frame to frame, and
//! materials and effects sample it as they sample a scene pass's.
//!
//! A pass reads an input image: the scene color as the camera's passes leave it, the outline mask,
//! or a blank texel. It can read the scene's depth, and textures of its own, which bind in a
//! second bind group as an effect's do. Its block holds what an effect's holds, with the size of
//! its own target in the last vector, which tells the shader that it draws a pass texture: the
//! image's bottom row first, as materials sample it, on both paths.
//!
//! Each view's block of the uniform buffer uploads only when it changed, and each view's bind
//! group is made again only when what it reads changed, so passes that stay still record only
//! their draws.

use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, buffer_usage as usage, format, layout as bind_layout, pass_flags,
    permutation, state_flags, texture_usage, view,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::bloom::bytes_of;
use crate::camera::Mat4;
use crate::effects::{BLOCK, BLOCK_BYTES, Block, IDENTITY, create_effect_group, create_texel};
use crate::frame::{RecordError, UploadArena, create_shared_objects};
use crate::graph::{RenderScale, Size};
use crate::id_table::{FALLBACK_IDS, IdRow};
use crate::pipelines::{DepthBias, KeptPipeline, PipelineCache, PipelineKey};
use crate::triangle_pass::draw_triangle;
use crate::view::{Fullscreen, MAX_VIEWS, View};

/// Bytes of the uniform buffer: a block for each view.
const BUFFER_BYTES: usize = MAX_VIEWS * BLOCK;

/// The array layers that one fragment form draws, each with a block of its own: a WebGL2 page
/// draws a pass of several layers one layer at a time. The call refuses a pass of more layers.
pub(crate) const MAX_FALLBACK_LAYERS: u32 = 32;

/// Bytes of the buffer that holds one block for each state layer of each view.
const LAYER_BUFFER_BYTES: usize = MAX_VIEWS * MAX_FALLBACK_LAYERS as usize * BLOCK;

/// The GPU objects of the full-screen passes, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct FullscreenIds {
    /// The uniform buffer of every view's block.
    pub(crate) buffer: u32,
    /// The linear sampler that passes read their input with, which clamps at the edges.
    pub(crate) sampler: u32,
    /// The bind group of each view, from this id on, by the view's place.
    pub(crate) first_group: u32,
    /// The texel that a pass without an input image reads.
    pub(crate) blank_color: u32,
    /// The texel that a pass which reads no depth binds in its place.
    pub(crate) blank_depth: u32,
    /// The views of a fallback pass's target: two states of up to [`MAX_FALLBACK_LAYERS`] layers,
    /// from this id on by the view's place.
    pub(crate) first_view: u32,
    /// The scratch texture of a fallback pass's read state, from this id on by the view's place.
    pub(crate) first_scratch: u32,
    /// The group of each state layer of a fallback pass of several layers, from this id on.
    pub(crate) first_layer_group: u32,
    /// The buffer of those groups' blocks.
    pub(crate) layer_buffer: u32,
}

impl FullscreenIds {
    /// The most ids of one kind that the fragment forms of compute passes take: two states of
    /// every layer's view, and a texture for each view of the scene.
    #[cfg(test)]
    pub(crate) const FORM_IDS: u32 = MAX_VIEWS as u32 * (2 * MAX_FALLBACK_LAYERS + 1);

    /// Takes the ids of the passes' objects from `ids`. Those of the fragment forms of compute
    /// passes lie above every range that grows with the scene, from [`FALLBACK_IDS`] on.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        let mut forms = IdRow::from(FALLBACK_IDS);
        let layers = MAX_VIEWS as u32 * MAX_FALLBACK_LAYERS;
        Self {
            buffer: ids.buffers(1),
            sampler: ids.samplers(1),
            first_group: ids.groups(MAX_VIEWS as u32),
            blank_color: ids.textures(1),
            blank_depth: ids.textures(1),
            first_view: forms.textures(2 * layers),
            first_scratch: forms.textures(MAX_VIEWS as u32),
            first_layer_group: forms.groups(layers),
            layer_buffer: forms.buffers(1),
        }
    }
}

/// The id of the view of one state layer of the fallback pass at `place`.
const fn layer_view(ids: FullscreenIds, place: usize, state: u32, layer: u32) -> u32 {
    ids.first_view + (place as u32 * 2 + state) * MAX_FALLBACK_LAYERS + layer
}

/// What a fallback pass's scratch texture and state views were made for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FallbackMade {
    target: u32,
    drawn: (u32, u32),
    scratch: u32,
    /// The states that the target holds, and so the layer views that it draws into.
    states: u32,
    /// The array layers of each state.
    layers: u32,
}

/// What a pass reads this frame: its input image and its depth, as textures of the draw list.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct PassInputs {
    pub(crate) color: u32,
    pub(crate) depth: u32,
}

/// The pipeline of a pass: one triangle into a target of `format` with one sample.
const fn pipeline(template: u32, format: u32, multisampled: bool) -> PipelineKey {
    PipelineKey {
        template,
        permutation: if multisampled {
            permutation::DEPTH_MULTISAMPLED
        } else {
            0
        },
        vertex_format: 0,
        color_format: format,
        depth_format: format::NONE,
        samples: 1,
        state: state_flags::CULL_NONE,
        bias: DepthBias::NONE,
    }
}

/// What a pass's states belong to: its drawn size, its layers, its template and its history flag. A
/// resize that leaves the fixed-size target alone leaves the states alone.
type StatesOf = ((u32, u32), u32, u32, bool);

/// The states that the fragment form of a compute pass keeps in the layers of its target, as the
/// passes of [`crate::compute`] keep theirs.
#[derive(Clone, Copy, Debug, Default)]
struct FallbackState {
    /// The state that the next run writes, the one that the last run wrote, and the one that the
    /// frame starts from.
    next: u8,
    newest: u8,
    draw: u8,
    /// The reset count that the states acted on.
    reset_seen: u32,
    made_for: Option<StatesOf>,
}

/// The states of each fragment form, by view place. They live in targets that the scene color's
/// format does not choose, so they outlive [`FullscreenPasses`].
#[derive(Debug, Default)]
pub(crate) struct FallbackStates([FallbackState; MAX_VIEWS]);

impl FallbackStates {
    /// Starts the view at `place` again from the first state, after the page cleared its states.
    /// Returns true, once for each request, when the builder must record the clear.
    pub(crate) fn take_reset(&mut self, place: usize, pass: &Fullscreen) -> bool {
        let state = &mut self.0[place];
        if pass.reset == state.reset_seen {
            return false;
        }
        state.reset_seen = pass.reset;
        (state.next, state.newest) = (0, 0);
        true
    }

    /// Starts the view's frame: the state that its first run writes, and the state that its last run
    /// leaves for readers. The states are the target's layers, so they start again from empty when
    /// the frame made the target `anew`, as after a lost device, or when this view's own size,
    /// layers or shader changed. A canvas resize leaves a fixed-size pass alone.
    pub(crate) fn begin_frame(
        &mut self,
        place: usize,
        pass: &Fullscreen,
        runs: bool,
        drawn: (u32, u32),
        anew: bool,
    ) {
        let state = &mut self.0[place];
        let made_for = Some((drawn, pass.layers.max(1), pass.template, pass.history));
        if pass.history && (anew || state.made_for != made_for) {
            (state.next, state.newest) = (0, 0);
        }
        state.made_for = made_for;
        state.draw = state.next;
        if pass.history && runs && pass.steps > 0 {
            state.newest = state.next ^ ((pass.steps - 1) & 1) as u8;
            state.next ^= (pass.steps & 1) as u8;
        }
    }

    /// The state that the frame of the view at `place` starts from.
    pub(crate) fn drawn(&self, place: usize) -> u8 {
        self.0[place].draw
    }

    /// The array layer of the state that a history pass last wrote, or 0 for a pass that keeps no
    /// history.
    pub(crate) fn reader_layer(&self, place: usize, pass: &Fullscreen) -> u32 {
        if pass.history {
            u32::from(self.0[place].newest) * pass.layers.max(1)
        } else {
            0
        }
    }

    /// Forgets the states, whose textures are gone with the GPU. A reset that a state acted on stays
    /// acted on.
    pub(crate) fn reset_gpu(&mut self) {
        for state in &mut self.0 {
            *state = FallbackState {
                reset_seen: state.reset_seen,
                ..FallbackState::default()
            };
        }
    }
}

/// The passes' GPU objects and what the GPU holds of them, by view place.
#[derive(Debug)]
pub(crate) struct FullscreenPasses {
    ids: FullscreenIds,
    /// True when the scene's depth is multisampled and the shaders read it as such: on WebGPU
    /// with MSAA.
    multisampled_depth: bool,
    /// The format that the scene's views draw into, which a full-screen pass takes unless its
    /// fragment form declares a compute pass's format.
    format: u32,
    /// Each view's pipeline.
    pipelines: [KeptPipeline; MAX_VIEWS],
    created: bool,
    /// The block that each view's part of the buffer holds, or `None` before its upload.
    uploaded: [Option<Block>; MAX_VIEWS],
    /// What each view's bind group reads, with its layout, or `None` before the group exists.
    bound: [Option<(PassInputs, u32)>; MAX_VIEWS],
    /// What each fallback pass's scratch texture and state views were made for.
    fallback: [Option<FallbackMade>; MAX_VIEWS],
    /// What each layer of a fallback pass of several layers binds, or `None` before its group
    /// exists.
    bound_layers: [[Option<(PassInputs, u32)>; MAX_FALLBACK_LAYERS as usize]; MAX_VIEWS],
    /// True once the buffer of the layer groups' blocks exists.
    layers_created: bool,
}

impl FullscreenPasses {
    /// Bytes a frame may copy into its arena: every view's block.
    pub(crate) const UPLOAD_BYTES: usize = MAX_VIEWS * BLOCK_BYTES;

    /// Bytes that the frame copies for the views: one block for each pass, or one for each layer
    /// of a pass of several layers.
    pub(crate) fn upload_bound(&self, views: &[View]) -> usize {
        views
            .iter()
            .filter_map(View::fullscreen_pass)
            .filter(|pass| pass.fallback)
            .map(|pass| {
                (pass.layers.clamp(1, MAX_FALLBACK_LAYERS) as usize).saturating_sub(1) * BLOCK_BYTES
            })
            .sum()
    }

    /// The passes, with GPU objects from `ids`, drawing into targets of `format`, whose depth reads
    /// are multisampled when `multisampled_depth` says.
    pub(crate) fn new(ids: FullscreenIds, format: u32, multisampled_depth: bool) -> Self {
        Self {
            ids,
            multisampled_depth,
            format,
            pipelines: [None; MAX_VIEWS],
            created: false,
            uploaded: [None; MAX_VIEWS],
            bound: [None; MAX_VIEWS],
            fallback: [None; MAX_VIEWS],
            bound_layers: [[None; MAX_FALLBACK_LAYERS as usize]; MAX_VIEWS],
            layers_created: false,
        }
    }

    /// True when `pass` reads its depth from a multisampled texture.
    fn reads_multisampled(&self, pass: &Fullscreen) -> bool {
        self.multisampled_depth && pass.depth
    }

    /// The format of `pass`'s target: the one that a compute pass declares for its fragment form,
    /// or the format that the scene's views draw into.
    fn format_of(&self, pass: &Fullscreen) -> u32 {
        if pass.fallback && pass.format != 0 {
            pass.format
        } else {
            self.format
        }
    }

    /// Asks `pipelines` for the pipeline of the pass at view place `place`.
    pub(crate) fn request_pipeline(
        &mut self,
        pipelines: &mut PipelineCache,
        place: usize,
        pass: &Fullscreen,
    ) {
        let multisampled = self.reads_multisampled(pass);
        let format = self.format_of(pass);
        pipelines.keep(
            &mut self.pipelines[place],
            pipeline(pass.template, format, multisampled),
        );
    }

    /// The id of the pipeline that the pass at view place `place` draws with, once asked for.
    pub(crate) fn pipeline(&self, place: usize) -> Option<u32> {
        self.pipelines
            .get(place)
            .copied()
            .flatten()
            .map(|(_, id)| id)
    }

    /// The output's sizes that the last block of the pass at view place `place` gave its shader.
    #[cfg(test)]
    pub(crate) fn drawn(&self, place: usize) -> Option<[f32; 4]> {
        self.uploaded[place].map(|block| block.drawn)
    }

    /// Makes the buffer, the sampler and the blank texels when the GPU lacks them, uploads the
    /// block of the pass at view place `place` when it changed, and binds the pass to `inputs`
    /// when its group is new or the frame made the plan's textures again (`textures_made`).
    /// `drawn` is the pass's target size in texels, `canvas` the canvas's size and `scale` the
    /// render scale, which place the input image, `clock` the sketch time and the seconds since
    /// the frame before, and `inverse_projection` the inverse of the camera's projection.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        (place, pass, inputs): (usize, &Fullscreen, PassInputs),
        drawn: (u32, u32),
        (canvas, scale): ((u32, u32), RenderScale),
        clock: [f32; 2],
        inverse_projection: Option<Mat4>,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        if !self.created {
            create_objects(list, ids)?;
            self.created = true;
        }
        let render = Size::Full.viewport(canvas, scale);
        let (width, height) = (drawn.0.max(1) as f32, drawn.1.max(1) as f32);
        let block = Block {
            size: [
                render.0 as f32,
                render.1 as f32,
                canvas.0.max(1) as f32,
                canvas.1.max(1) as f32,
            ],
            clock: [clock[0], clock[1], 0.0, 0.0],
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
        let inputs = PassInputs {
            color: if inputs.color == 0 {
                ids.blank_color
            } else {
                inputs.color
            },
            depth: if pass.depth && inputs.depth != 0 {
                inputs.depth
            } else {
                ids.blank_depth
            },
        };
        let layout = if self.reads_multisampled(pass) {
            bind_layout::EFFECT_DEPTH_MS
        } else {
            bind_layout::EFFECT
        };
        if !textures_made && self.bound[place] == Some((inputs, layout)) {
            return Ok(());
        }
        create_effect_group(
            list,
            (ids.first_group + place as u32, layout),
            (ids.buffer, (place * BLOCK) as u32, BLOCK_BYTES as u32),
            (inputs.color, ids.sampler, inputs.depth),
            (0, 0),
        )?;
        self.bound[place] = Some((inputs, layout));
        Ok(())
    }

    /// Prepares the fragment form of a compute pass: its scratch texture holds the state that
    /// each step reads, and its group samples that state as the pass's input image. A pass of
    /// several layers draws one layer at a time, each with a block that names its layer.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn prepare_fallback(
        &mut self,
        list: &mut DrawList,
        arena: &mut UploadArena,
        (place, pass, target, inputs): (usize, &Fullscreen, u32, PassInputs),
        drawn: (u32, u32),
        (canvas, scale): ((u32, u32), RenderScale),
        clock: [f32; 2],
        inverse_projection: Option<Mat4>,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        let ids = self.ids;
        if !self.created {
            create_objects(list, ids)?;
            self.created = true;
        }
        let states = if pass.history { 2 } else { 1 };
        let layers = pass.layers.clamp(1, MAX_FALLBACK_LAYERS);
        let made = FallbackMade {
            target,
            drawn,
            scratch: ids.first_scratch + place as u32,
            states,
            layers,
        };
        if textures_made || self.fallback[place] != Some(made) {
            if let Some(old) = self.fallback[place] {
                list.push(Op::DestroyTexture, &[old.scratch])?;
                for state in 0..old.states {
                    for layer in 0..old.layers {
                        list.push(Op::DestroyTexture, &[layer_view(ids, place, state, layer)])?;
                    }
                }
            }
            if pass.history {
                // The scratch holds the state that each run reads. A pass without history reads
                // its own input image instead.
                let (width, height) = (drawn.0.max(1), drawn.1.max(1));
                list.push(
                    Op::CreateTexture,
                    &[
                        made.scratch,
                        width,
                        height,
                        1,
                        self.format_of(pass),
                        texture_usage::TEXTURE_BINDING | texture_usage::COPY_DST,
                        1,
                        1,
                        view::D2,
                    ],
                )?;
            }
            for state in 0..states {
                for layer in 0..layers {
                    list.push(
                        Op::CreateTextureView,
                        &[
                            layer_view(ids, place, state, layer),
                            target,
                            0,
                            state * layers + layer,
                        ],
                    )?;
                }
            }
            self.fallback[place] = Some(made);
            self.bound[place] = None;
            self.bound_layers[place] = [None; MAX_FALLBACK_LAYERS as usize];
        }
        if layers == 1 {
            let inputs = if pass.history {
                PassInputs {
                    color: made.scratch,
                    depth: 0,
                }
            } else {
                inputs
            };
            return self.prepare(
                list,
                arena,
                (place, pass, inputs),
                drawn,
                (canvas, scale),
                clock,
                inverse_projection,
                textures_made,
            );
        }
        // A pass of several layers gives each layer a block of its own, which names the layer that
        // the fragment form writes. The blocks share a buffer of their own.
        if !self.layers_created {
            list.push(
                Op::CreateBuffer,
                &[
                    ids.layer_buffer,
                    LAYER_BUFFER_BYTES as u32,
                    usage::UNIFORM | usage::COPY_DST,
                ],
            )?;
            self.layers_created = true;
        }
        let render = Size::Full.viewport(canvas, scale);
        let (width, height) = (drawn.0.max(1) as f32, drawn.1.max(1) as f32);
        let layout = if self.reads_multisampled(pass) {
            bind_layout::EFFECT_DEPTH_MS
        } else {
            bind_layout::EFFECT
        };
        for layer in 0..layers {
            let slot = place as u32 * MAX_FALLBACK_LAYERS + layer;
            let block = Block {
                size: [
                    render.0 as f32,
                    render.1 as f32,
                    canvas.0.max(1) as f32,
                    canvas.1.max(1) as f32,
                ],
                clock: [clock[0], clock[1], 0.0, 0.0],
                inverse_projection: inverse_projection.unwrap_or(IDENTITY),
                values: pass.values,
                // The engine writes the layer plus one, so each layer takes the pass-texture path.
                drawn: [width, height, height, (layer + 1) as f32],
                bloom: [0.0; 4],
            };
            let (at, bytes) = arena.push(bytes_of(&block))?;
            list.push(
                Op::WriteBuffer,
                &[ids.layer_buffer, slot * BLOCK as u32, at, bytes],
            )?;
            let read = PassInputs {
                color: if inputs.color == 0 {
                    ids.blank_color
                } else if pass.history {
                    made.scratch
                } else {
                    inputs.color
                },
                depth: if pass.depth && inputs.depth != 0 {
                    inputs.depth
                } else {
                    ids.blank_depth
                },
            };
            if self.bound_layers[place][layer as usize] == Some((read, layout)) {
                continue;
            }
            create_effect_group(
                list,
                (ids.first_layer_group + slot, layout),
                (ids.layer_buffer, slot * BLOCK as u32, BLOCK_BYTES as u32),
                (read.color, ids.sampler, read.depth),
                (0, 0),
            )?;
            self.bound_layers[place][layer as usize] = Some((read, layout));
        }
        Ok(())
    }

    /// Records the runs of a fallback pass: each step copies the state that it reads into the
    /// scratch texture, then draws the next state into the other state's layer. The target keeps
    /// both states as its two layers, so a reader samples either. A pass without history draws
    /// once, into its only layer. A pass of several layers draws each layer of each step.
    pub(crate) fn record_fallback(
        &self,
        list: &mut DrawList,
        place: usize,
        pass: &Fullscreen,
        target: u32,
        state: u8,
    ) -> Result<(), RecordError> {
        let Some((_, pipeline)) = self.pipelines[place] else {
            return Ok(());
        };
        let Some(made) = self.fallback[place].filter(|made| made.target == target) else {
            return Ok(());
        };
        let ids = self.ids;
        let (width, height) = made.drawn;
        let layers = made.layers;
        let steps = if pass.history { pass.steps } else { 1 };
        let mut state = state;
        for _ in 0..steps {
            let read = 1 - state;
            for layer in 0..layers {
                if pass.history {
                    // The state that this run reads goes into the scratch texture that it samples.
                    list.push(
                        Op::CopyTextureToTexture,
                        &[
                            target,
                            0,
                            0,
                            0,
                            u32::from(read) * layers + layer,
                            made.scratch,
                            0,
                            0,
                            0,
                            0,
                            width,
                            height,
                            1,
                        ],
                    )?;
                }
                list.push(
                    Op::BeginRenderPass,
                    &[
                        layer_view(ids, place, u32::from(state), layer),
                        NO_TARGET,
                        NO_TARGET,
                        0,
                        0,
                        0,
                        0,
                        0,
                        pass_flags::STORE_COLOR,
                        pass_role::label(PassRole::Fullscreen, place as u32),
                    ],
                )?;
                list.push(Op::SetPipeline, &[pipeline])?;
                let group = if layers == 1 {
                    ids.first_group + place as u32
                } else {
                    ids.first_layer_group + place as u32 * MAX_FALLBACK_LAYERS + layer
                };
                list.push(Op::SetBindGroup, &[0, group, 0])?;
                if pass.maps.any() {
                    if pass.maps.group == 0 {
                        list.push(Op::EndRenderPass, &[])?;
                        return Ok(());
                    }
                    list.push(Op::SetBindGroup, &[1, pass.maps.group, 0])?;
                }
                list.push(Op::Draw, &[3, 1, 0, 0])?;
                list.push(Op::EndRenderPass, &[])?;
            }
            state = read;
        }
        Ok(())
    }

    /// Records the pass at view place `place` inside the render pass that the render graph began
    /// into its target. A pass whose textures have no bind group yet, or that has no pipeline,
    /// draws nothing, and its target keeps its last image.
    pub(crate) fn record(
        &self,
        list: &mut DrawList,
        place: usize,
        pass: &Fullscreen,
    ) -> Result<(), RecordError> {
        let Some((_, pipeline)) = self.pipelines[place] else {
            return Ok(());
        };
        if pass.maps.any() {
            if pass.maps.group == 0 {
                return Ok(());
            }
            list.push(Op::SetBindGroup, &[1, pass.maps.group, 0])?;
        }
        draw_triangle(list, pipeline, self.ids.first_group + place as u32)
    }

    /// Forgets the GPU objects, so the next frame makes them again, after the thread that draws
    /// replaced the GPU. The pipelines keep their ids, which the cache creates again.
    pub(crate) fn reset_gpu(&mut self) {
        self.forget_sources();
        self.created = false;
        self.uploaded = [None; MAX_VIEWS];
        self.fallback = [None; MAX_VIEWS];
        self.layers_created = false;
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = [None; MAX_VIEWS];
        self.bound_layers = [[None; MAX_FALLBACK_LAYERS as usize]; MAX_VIEWS];
        // The views of a fallback pass's target are of the old texture too. No target has the id 0,
        // so the pass makes them again, and destroys the old ones.
        for made in self.fallback.iter_mut().flatten() {
            made.target = 0;
        }
    }
}

/// Records the creation of the uniform buffer, the linear sampler, which clamps at the edges, and
/// the blank color and depth texels.
fn create_objects(list: &mut DrawList, ids: FullscreenIds) -> Result<(), RecordError> {
    create_shared_objects(list, (ids.buffer, BUFFER_BYTES as u32), ids.sampler)?;
    create_texel(list, ids.blank_color, format::RGBA16_FLOAT)?;
    create_texel(list, ids.blank_depth, format::R32_FLOAT)
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::resource_kind;

    use super::*;
    use crate::capsule::Capsules;
    use crate::effects::{self, Effect, EffectJoins, EffectMaps};
    use crate::frame::CanvasOutput;
    use crate::frame_graph::test_graph::{
        IDS, compute, fallback, frame_graph, fullscreen, history_compute, operands, probe_frame,
        step_of, steps, stopped_pass,
    };
    use crate::frame_graph::{FrameGraph, Role, fullscreen_target_format};
    use crate::grading::Grading;
    use crate::graph::PassKind;
    use crate::output::{Antialias, Output, SceneColor};
    use crate::pipelines::BuildsAhead;
    use crate::view::{Compute, ComputeBuffers, PassSource, ViewId, ViewTarget};

    /// A compute pass of template 80 that fills the two buffers of an instance draw.
    fn compute_buffers() -> View {
        View::compute(
            Compute {
                template: 80,
                workgroup: [64, 1, 1],
                dispatch: Some([1, 1, 1]),
                format: 0,
                after_scene: false,
                values: [0.0; effects::EFFECT_FLOATS],
                maps: EffectMaps::NONE,
                buffers: Some(ComputeBuffers {
                    counts: 41,
                    instances: 42,
                    instances_bytes: 4096,
                }),
                history: false,
                layers: 1,
                steps: 1,
                reset: 0,
                added: 0,
            },
            ViewTarget {
                shown: false,
                ..ViewTarget::default()
            },
        )
    }

    #[test]
    fn passes_upload_the_layers_that_the_texture_work_of_their_frame_left() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut views = [
            View::default(),
            compute_buffers(),
            fullscreen(PassSource::SceneColor, true),
        ];
        let float = EffectMaps::layer_float(0);
        views[1].compute_pass_mut().unwrap().values[float] = -1.0;
        views[2].fullscreen_pass_mut().unwrap().values[float] = -1.0;
        frames.sync(&views);
        // The frame's texture work finishes the uploads after the passes were declared.
        views[1].compute_pass_mut().unwrap().values[float] = 3.0;
        views[2].fullscreen_pass_mut().unwrap().values[float] = 4.0;
        frames.set_post_values(&[], &views);
        let own = &frames.declared_views();
        assert_eq!(own[1].compute_pass().unwrap().values[float], 3.0);
        assert_eq!(own[2].fullscreen_pass().unwrap().values[float], 4.0);
    }

    /// Records a frame of a pass that fills an instance draw's buffers, with `value` as its first
    /// uniform, and returns how many dispatches its list holds and the value that the pass's block
    /// uploads, if the frame uploads it. `on` switches the pass, `builds` says what builds ahead, and
    /// `pipelines_built` is the newest frame that drew with every pipeline built.
    fn buffer_pass_frame(
        frames: &mut FrameGraph,
        view: &mut View,
        (frame, on, value): (u32, bool, f32),
        (builds, pipelines_built): (BuildsAhead, u32),
    ) -> (usize, Option<f32>) {
        view.target_mut().enabled = on;
        view.target_mut().pace((64, 48), !builds.ahead, false);
        view.compute_pass_mut().unwrap().values[0] = value;
        let views = [View::default(), *view];
        frames.sync(&views);
        frames.set_post_values(&[], &views);
        frames.set_frame_draws(!builds.ahead);
        frames.set_compute_builds(frame, builds, pipelines_built);
        let mut list = DrawList::with_capacity(256);
        frames.request_buffer_passes(&mut list, &views).unwrap();
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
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
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| true,
                |_: &mut DrawList, _: Role| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        let uploaded = frames.compute_passes().uploaded_value(1);
        (operands(&list, Op::Dispatch).len(), uploaded)
    }

    #[test]
    fn a_pass_of_buffers_that_was_on_only_while_its_pipeline_built_runs_once_after() {
        let scene = BuildsAhead::default();
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut view = compute_buffers();
        // The scene draws since frame 9, and the pass comes in frame 10, for that frame only. The
        // frame records its dispatch, which does nothing while the pipeline builds.
        let mut frame = |at: (u32, bool, f32), built| {
            buffer_pass_frame(&mut frames, &mut view, at, (scene, built))
        };
        assert_eq!(frame((10, true, 3.0), 9), (1, Some(3.0)));
        assert_eq!(frame((11, false, 5.0), 9), (0, Some(3.0)));
        assert_eq!(frame((12, false, 5.0), 9), (0, Some(3.0)));
        // The first frame that knows the pipeline as built runs it, with the values of its turn.
        assert_eq!(frame((13, false, 5.0), 11), (1, Some(3.0)));
        assert_eq!(frame((14, false, 5.0), 13), (0, Some(3.0)));
        // A later turn needs no second run.
        assert_eq!(frame((15, true, 7.0), 14), (1, Some(7.0)));
        assert_eq!(frame((16, false, 7.0), 15), (0, Some(7.0)));
    }

    #[test]
    fn a_pass_of_buffers_owes_no_run_once_a_turn_came_with_its_pipeline_built() {
        let scene = BuildsAhead::default();
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut view = compute_buffers();
        let mut frame = |at: (u32, bool, f32), built| {
            buffer_pass_frame(&mut frames, &mut view, at, (scene, built)).0
        };
        assert_eq!(frame((10, true, 0.0), 9), 1);
        assert_eq!(frame((11, true, 0.0), 9), 1);
        assert_eq!(frame((12, true, 0.0), 11), 1);
        assert_eq!(frame((13, false, 0.0), 12), 0);
    }

    #[test]
    fn a_pass_of_buffers_in_the_first_frame_owes_no_run() {
        let scene = BuildsAhead::default();
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut view = compute_buffers();
        for start in [0, 100] {
            let mut frame = |at: (u32, bool, f32), built| {
                buffer_pass_frame(&mut frames, &mut view, at, (scene, built)).0
            };
            // The first frame that draws waits for its pipelines.
            assert_eq!(frame((start + 1, true, 0.0), 0), 1);
            assert_eq!(frame((start + 2, false, 0.0), 0), 0);
            // The pass's pipeline is there in each later frame, whatever else still builds.
            assert_eq!(frame((start + 3, true, 0.0), 0), 1);
            assert_eq!(frame((start + 4, false, 0.0), 0), 0);
            assert_eq!(frame((start + 5, false, 0.0), start + 4), 0);
            // A new device builds every pipeline again, and its first frame waits for them.
            frames.reset_gpu();
        }
    }

    #[test]
    fn a_pass_of_buffers_that_joins_while_the_first_pipelines_build_owes_a_run() {
        let scene = BuildsAhead::default();
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut view = compute_buffers();
        // Pipelines for other presets still build after the first drawn frame, so no frame has
        // drawn with every pipeline built. A lost device starts that again.
        for start in [0, 100] {
            let mut frame = |at: (u32, bool, f32), built| {
                buffer_pass_frame(&mut frames, &mut view, at, (scene, built)).0
            };
            assert_eq!(frame((start + 1, false, 0.0), 0), 0);
            assert_eq!(frame((start + 10, true, 0.0), 0), 1);
            assert_eq!(frame((start + 11, false, 0.0), 0), 0);
            assert_eq!(frame((start + 12, false, 0.0), start + 11), 1);
            assert_eq!(frame((start + 13, false, 0.0), start + 12), 0);
            frames.reset_gpu();
        }
    }

    #[test]
    fn a_pass_of_buffers_that_owes_a_run_runs_on_a_new_device() {
        let scene = BuildsAhead::default();
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut view = compute_buffers();
        // The pass is on for one frame, and the device goes while its pipeline builds.
        let first = buffer_pass_frame(&mut frames, &mut view, (10, true, 3.0), (scene, 9));
        assert_eq!(first, (1, Some(3.0)));
        frames.reset_gpu();
        // The new device's first frame waits for the pipeline and runs the pass with its values.
        let next = buffer_pass_frame(&mut frames, &mut view, (11, false, 5.0), (scene, 0));
        assert_eq!(next, (1, Some(3.0)));
        let later = buffer_pass_frame(&mut frames, &mut view, (12, false, 5.0), (scene, 11));
        assert_eq!(later.0, 0);
    }

    #[test]
    fn a_frame_that_builds_ahead_takes_no_turn_of_a_pass_of_buffers() {
        let ahead = BuildsAhead {
            ahead: true,
            stalled: true,
        };
        let scene = BuildsAhead {
            ahead: false,
            stalled: true,
        };
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut view = compute_buffers();
        let mut frame = |at: (u32, bool, f32), builds, built| {
            buffer_pass_frame(&mut frames, &mut view, at, (builds, built)).0
        };
        frame((10, true, 0.0), ahead, 9);
        assert_eq!(frame((11, false, 0.0), scene, 10), 0, "nothing is owed");
        // The thread that draws holds the pipeline that the frame ahead created, so the pass's
        // first turn creates it again and counts it as not built.
        assert_eq!(frame((12, true, 0.0), scene, 11), 1);
        assert_eq!(frame((13, false, 0.0), scene, 11), 0);
        assert_eq!(frame((14, false, 0.0), scene, 12), 1);
        assert_eq!(frame((15, false, 0.0), scene, 14), 0);
    }

    #[test]
    fn a_compute_pass_that_fills_buffers_runs_though_no_texture_reads_it() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.sync(&[View::default(), compute_buffers()]);
        let pass = frames
            .graph()
            .find_pass("Opaque1")
            .expect("the pass is declared");
        assert_eq!(frames.graph().pass_kind(pass), PassKind::Compute);
        // Nothing reads the pass's view target, but the draw reads the buffers, which the graph
        // does not model: the pass still runs.
        assert!(!frames.graph().is_culled(pass));
        let mut list = DrawList::with_capacity(256);
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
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
        // Group 0 binds the pass's block, the draw's count word and its rows.
        let group = operands(&list, Op::CreateBindGroup)
            .into_iter()
            .find(|group| group[1] == bind_layout::COMPUTE_INSTANCE_BUFFERS)
            .expect("the pass takes the buffer layout");
        assert_eq!(group[2], 3);
        assert_eq!(group[4], resource_kind::BUFFER);
        assert_eq!(group[9], resource_kind::BUFFER);
        assert_eq!(group[10], 41);
        assert_eq!(group[14], resource_kind::BUFFER);
        assert_eq!(group[15], 42);
        assert_eq!(group[17], 4096);
        list.clear();
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| true,
                |_: &mut DrawList, _: Role| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(operands(&list, Op::BeginComputePass).len(), 1);
        assert_eq!(operands(&list, Op::Dispatch).len(), 1);
    }

    #[test]
    fn the_all_compute_hook_runs_once_after_every_compute_step_and_before_the_first_render_step() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.sync(&[View::default(), compute_buffers()]);
        let mut list = DrawList::with_capacity(256);
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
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
        // The final pass asks for its pipeline before it records, as the thread that draws does.
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        let mut calls = Vec::new();
        list.clear();
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| false,
                |_: &mut DrawList, _: Role| Ok(()),
                |_| Ok(()),
                |list| {
                    calls.push(list.len());
                    Ok(())
                },
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(calls.len(), 1, "the hook records once in a frame");
        let at = calls[0];
        // The compute step's commands are all before the hook, and the first render pass is after
        // it: it is the one place where every compute write is final for every reader.
        let commands: Vec<_> = null3d_gpu::drawlist::decode(list.words())
            .map(|command| command.unwrap())
            .collect();
        let mut word_of = 0usize;
        let mut last_end = None;
        let mut first_render = None;
        for command in &commands {
            if command.op == Op::EndComputePass && word_of < at {
                last_end = Some(word_of);
            }
            if command.op == Op::BeginRenderPass && first_render.is_none() {
                first_render = Some(word_of);
            }
            word_of += command.operands.len() + 1;
        }
        let last_end = last_end.expect("the compute step ends before the hook");
        assert!(last_end < at, "the hook follows every compute step");
        let first_render = first_render.expect("the frame draws");
        assert!(
            at <= first_render,
            "the hook records before the first render pass"
        );
    }

    #[test]
    fn a_compute_pass_fills_a_storage_texture_that_the_camera_samples_in_the_same_frame() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.sync(&[View::default(), compute(true)]);
        let mut list = DrawList::with_capacity(256);
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
        let pass = frames
            .graph()
            .find_pass("Opaque1")
            .expect("the pass is declared");
        assert_eq!(frames.graph().pass_kind(pass), PassKind::Compute);
        // The camera's opaque pass samples the target, so the compute pass runs before it.
        let pass_step = step_of(&frames, "Opaque1").expect("a texture shows the pass");
        assert!(pass_step < step_of(&frames, "Opaque").unwrap());
        // The plan gives the target the storage usage that the shader writes through, and the
        // sampling usage that materials read it with.
        let target = frames
            .view_target(ViewId::from_index(1))
            .expect("the frame makes the target");
        let created = operands(&list, Op::CreateTexture)
            .into_iter()
            .find(|texture| texture[0] == target)
            .expect("the plan makes the target");
        assert_ne!(created[5] & texture_usage::STORAGE_BINDING, 0);
        assert_ne!(created[5] & texture_usage::TEXTURE_BINDING, 0);
        assert_eq!(created[4], format::RGBA16_FLOAT);
        // The frame creates the pass's pipeline and its group, and dispatches it over the target.
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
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
        let pipeline = IDS.compute.first_pipeline + 1;
        // A texture pass names its target's format: a code of 0 would take the instance buffers'
        // layout on the GPU side.
        assert!(
            operands(&list, Op::CreateComputePipeline)
                .iter()
                .any(|made| made.as_slice() == [pipeline, 80, format::RGBA16_FLOAT])
        );
        assert!(
            operands(&list, Op::CreateBindGroup)
                .iter()
                .any(|group| group[0] == IDS.compute.first_group + 1
                    && group[1] == bind_layout::COMPUTE_RGBA16_FLOAT
                    && group[10] == target)
        );
        list.clear();
        // The render steps ask for pipelines that this test never builds, so it records the
        // compute step alone: skipping a role leaves a render step out, and a compute step has none.
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| true,
                |_: &mut DrawList, _: Role| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(operands(&list, Op::BeginComputePass).len(), 1);
        assert_eq!(
            operands(&list, Op::SetComputePipeline),
            vec![vec![pipeline]]
        );
        // 64 x 48 texels over workgroups of 8 x 8, once along z.
        assert_eq!(operands(&list, Op::Dispatch), vec![vec![8, 6, 1]]);
        assert_eq!(frames.written(1 << 1), 1 << 1, "it writes its target");
        // A pass that nothing shows or reads costs nothing, and writes nothing.
        frames.sync(&[View::default(), compute(false)]);
        for _ in 0..2 {
            frames
                .prepare(&mut list, (64, 48), RenderScale::FULL)
                .unwrap();
            assert_eq!(step_of(&frames, "Opaque1"), None);
        }
        assert_eq!(frames.written(1 << 1), 0, "the graph left it out");
    }

    #[test]
    fn a_fallback_pass_draws_each_run_into_a_state_and_reads_the_other() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, false, false);
        let view = fallback(2);
        frames.sync(&[View::default(), view]);
        frames.request_fullscreen_pipelines(
            &mut PipelineCache::default(),
            0,
            &[View::default(), view],
        );
        let mut list = DrawList::with_capacity(512);
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
        let target = frames
            .view_target(ViewId::from_index(1))
            .expect("the frame makes the target");
        let created = operands(&list, Op::CreateTexture)
            .into_iter()
            .find(|texture| texture[0] == target)
            .expect("the plan makes the target");
        assert_eq!(created[3], 2, "two states, one layer each");
        assert_ne!(created[5] & texture_usage::COPY_SRC, 0);
        assert_ne!(created[5] & texture_usage::COPY_DST, 0);
        // Its own scratch texture reads the state that a run does not write, and the two views
        // draw into one state each.
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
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
        let scratch = IDS.fullscreen.first_scratch + 1;
        assert!(operands(&list, Op::CreateTexture).iter().any(|texture| {
            texture[0] == scratch && texture[3] == 1 && texture[5] & texture_usage::COPY_DST != 0
        }));
        let views: Vec<_> = operands(&list, Op::CreateTextureView)
            .into_iter()
            .filter(|view| view[1] == target)
            .collect();
        assert_eq!(
            views,
            vec![
                vec![IDS.fullscreen.first_view + 2 * 32, target, 0, 0],
                vec![IDS.fullscreen.first_view + 3 * 32, target, 0, 1],
            ]
        );
        assert!(
            operands(&list, Op::CreateBindGroup)
                .iter()
                .any(|group| group[0] == IDS.fullscreen.first_group + 1 && group[10] == scratch)
        );
        // Two runs copy the state before into the scratch and draw the next state: first state 1
        // copied and state 0 drawn, then the other way.
        list.clear();
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| true,
                |_: &mut DrawList, _: Role| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        let copies: Vec<_> = operands(&list, Op::CopyTextureToTexture)
            .into_iter()
            .filter(|copy| copy[0] == target)
            .collect();
        assert_eq!(copies.len(), 2);
        assert_eq!(copies[0][4], 1, "the first run copies state 1");
        assert_eq!(copies[1][4], 0, "the second run copies state 0");
        let draws: Vec<_> = operands(&list, Op::BeginRenderPass)
            .into_iter()
            .filter(|pass| {
                pass[0] == IDS.fullscreen.first_view + 2 * 32
                    || pass[0] == IDS.fullscreen.first_view + 3 * 32
            })
            .collect();
        assert_eq!(
            draws.iter().map(|pass| pass[0]).collect::<Vec<_>>(),
            vec![
                IDS.fullscreen.first_view + 2 * 32,
                IDS.fullscreen.first_view + 3 * 32
            ]
        );
        assert_eq!(operands(&list, Op::Draw).len(), 2);
        assert_eq!(
            frames.read_layer(1, u32::MAX),
            1,
            "two runs leave the second state"
        );
    }

    #[test]
    fn a_history_pass_swaps_its_two_states_and_readers_sample_the_last_one() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.sync(&[View::default(), history_compute(true, 3, 1)]);
        let mut list = DrawList::with_capacity(512);
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
        // The target holds both states as two layers, and a copy or a clear may read it.
        let target = frames
            .view_target(ViewId::from_index(1))
            .expect("the frame makes the target");
        let created = operands(&list, Op::CreateTexture)
            .into_iter()
            .find(|texture| texture[0] == target)
            .expect("the plan makes the target");
        assert_eq!(created[3], 2, "two states, one layer each");
        assert_ne!(created[5] & texture_usage::RENDER_ATTACHMENT, 0);
        assert_ne!(created[5] & texture_usage::COPY_SRC, 0);
        // The pass takes the layout that binds the state of the run before. Two state textures hold
        // the states, and each state's group writes one and reads the other.
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        list.clear();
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
        let states: Vec<_> = operands(&list, Op::CreateTexture)
            .into_iter()
            .filter(|texture| {
                texture[0] == IDS.compute.first_state + 2
                    || texture[0] == IDS.compute.first_state + 3
            })
            .collect();
        assert_eq!(states.len(), 2, "a texture for each state");
        assert_ne!(states[0][5] & texture_usage::STORAGE_BINDING, 0);
        assert_ne!(states[0][5] & texture_usage::COPY_SRC, 0);
        let views: Vec<_> = operands(&list, Op::CreateBindView)
            .into_iter()
            .filter(|view| {
                view[0] == IDS.compute.first_view + 2 || view[0] == IDS.compute.first_view + 3
            })
            .collect();
        assert_eq!(
            views,
            vec![
                vec![
                    IDS.compute.first_view + 2,
                    IDS.compute.first_state + 2,
                    0,
                    1
                ],
                vec![
                    IDS.compute.first_view + 3,
                    IDS.compute.first_state + 3,
                    0,
                    1
                ]
            ],
            "each view covers all the layers of its state's texture"
        );
        let groups: Vec<_> = operands(&list, Op::CreateBindGroup)
            .into_iter()
            .filter(|group| {
                group[0] == IDS.compute.first_group + 1
                    || group[0] == IDS.compute.first_history_group + 1
            })
            .collect();
        assert_eq!(groups.len(), 2);
        for group in &groups {
            assert_eq!(group[1], bind_layout::COMPUTE_HISTORY_RGBA16_FLOAT);
        }
        assert_eq!(
            groups[0][10],
            (IDS.compute.first_view + 2),
            "the first state writes its own view"
        );
        assert_eq!(
            groups[0][15],
            (IDS.compute.first_view + 3),
            "and reads the second state"
        );
        assert_eq!(groups[1][10], (IDS.compute.first_view + 3));
        assert_eq!(groups[1][15], (IDS.compute.first_view + 2));
        // Three runs alternate the groups, and leave the first state for the frame's readers: each
        // run writes the state that the one before read.
        list.clear();
        frames
            .record(
                &mut list,
                |_| [0.0; 4],
                |_| true,
                |_: &mut DrawList, _: Role| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
                |_| Ok(()),
            )
            .unwrap();
        assert_eq!(operands(&list, Op::Dispatch), vec![vec![8, 6, 1]; 3]);
        let bound: Vec<_> = operands(&list, Op::SetBindGroup)
            .into_iter()
            .filter(|group| group[0] == 0)
            .collect();
        assert_eq!(
            bound,
            vec![
                vec![0, IDS.compute.first_group + 1, 0],
                vec![0, IDS.compute.first_history_group + 1, 0],
                vec![0, IDS.compute.first_group + 1, 0],
            ]
        );
        // Once the runs have finished, both states reach the target's blocks, which readers sample.
        let copies: Vec<_> = operands(&list, Op::CopyTextureToTexture)
            .into_iter()
            .filter(|copy| copy[5] == target)
            .collect();
        assert_eq!(
            copies,
            vec![
                vec![
                    IDS.compute.first_state + 2,
                    0,
                    0,
                    0,
                    0,
                    target,
                    0,
                    0,
                    0,
                    0,
                    64,
                    48,
                    1
                ],
                vec![
                    IDS.compute.first_state + 3,
                    0,
                    0,
                    0,
                    0,
                    target,
                    0,
                    0,
                    0,
                    1,
                    64,
                    48,
                    1
                ],
            ]
        );
        let view = frames.declared_views()[1];
        let pass = view.compute_pass().expect("the view keeps its pass");
        assert_eq!(
            frames.compute_passes().reader_layer(1, pass),
            0,
            "three runs leave the first state"
        );
    }

    #[test]
    fn a_reset_clears_both_states_before_the_pass_runs() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut view = history_compute(true, 1, 1);
        view.compute_pass_mut()
            .expect("a compute view has a pass")
            .reset = 1;
        frames.sync(&[View::default(), view]);
        let mut list = DrawList::with_capacity(256);
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
        let target = frames
            .view_target(ViewId::from_index(1))
            .expect("the frame makes the target");
        let clears: Vec<_> = operands(&list, Op::ClearTexture)
            .into_iter()
            .filter(|clear| clear[0] == target)
            .collect();
        assert_eq!(
            clears,
            vec![vec![target, 0, 2]],
            "a clear of both states comes before the frame's passes"
        );
    }

    #[test]
    fn a_full_screen_pass_fills_a_share_of_the_render_size_before_the_camera_that_shows_it() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        frames.set_scaling(true, RenderScale::from_thousandths(500));
        frames.sync(&[View::default(), fullscreen(PassSource::None, true)]);
        // A device's first frame counts the second step's build as built, so the frame may drop.
        frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
        let mut list = DrawList::with_capacity(256);
        frames
            .prepare(&mut list, (64, 48), RenderScale::from_thousandths(500))
            .unwrap();
        let pass = frames
            .graph()
            .find_pass("Opaque1")
            .expect("the pass is declared");
        assert_eq!(frames.graph().pass_kind(pass), PassKind::Fullscreen);
        assert_eq!(frames.graph().pass_size(pass), Size::Scaled(1));
        assert_eq!(
            Size::Scaled(1).viewport((64, 48), RenderScale::from_thousandths(500)),
            (16, 12)
        );
        // The pass's shader fills the texture that the frame made, not a share of the canvas.
        let mut arena = UploadArena::default();
        arena.begin_frame().unwrap();
        frames.upload_fullscreen(&mut list, &mut arena).unwrap();
        assert_eq!(
            frames.fullscreen_passes().drawn(1),
            Some([16.0, 12.0, 12.0, 1.0])
        );
        assert!(
            frames.graph().find_pass("Culling1").is_none(),
            "a pass culls nothing"
        );
        assert!(frames.graph().find_pass("Transparent1").is_none());
        let pass_step = step_of(&frames, "Opaque1").expect("a texture shows the pass");
        assert!(pass_step < step_of(&frames, "Opaque").unwrap());
        assert!(frames.view_target(ViewId::from_index(1)).is_some());
        assert_eq!(frames.written(1 << 1), 1 << 1, "it writes its target");
        // A pass that nothing shows or reads does not run, and writes nothing.
        frames.sync(&[View::default(), fullscreen(PassSource::None, false)]);
        for _ in 0..2 {
            frames
                .prepare(&mut list, (64, 48), RenderScale::FULL)
                .unwrap();
            assert_eq!(step_of(&frames, "Opaque1"), None);
        }
        assert_eq!(frames.written(1 << 1), 0, "the graph left it out");
    }

    #[test]
    fn a_full_screen_pass_that_reads_the_scene_runs_after_it_for_the_effect_that_reads_it() {
        let mut frames = frame_graph(format::CANVAS, Antialias::Msaa, true, false);
        let views = [View::default(), fullscreen(PassSource::SceneColor, true)];
        frames.sync(&views);
        let mut list = DrawList::with_capacity(256);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        // Shown alone, it still runs, after the camera's passes, so a material shows the frame
        // before; the 8-bit path's final pass takes the place of the resolve pass.
        let pass_step = step_of(&frames, "Opaque1").expect("a shown pass runs");
        assert!(pass_step > step_of(&frames, "Opaque").unwrap());
        assert_eq!(step_of(&frames, "Resolve"), None);
        assert!(step_of(&frames, "Final").is_some());

        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let effect = Effect {
            template: 64,
            depth: false,
            bloom: None,
            values: [0.0; effects::EFFECT_FLOATS],
            maps: EffectMaps {
                views: 1 << 1,
                ..EffectMaps::NONE
            },
        };
        frames.set_effects(&[effect], &EffectJoins::default(), [0.0; 2], None);
        frames.sync(&[View::default(), fullscreen(PassSource::SceneColor, false)]);
        frames
            .prepare(&mut list, (64, 64), RenderScale::FULL)
            .unwrap();
        let pass_step = step_of(&frames, "Opaque1").expect("the effect reads the pass");
        let effect_step = steps(&frames)
            .iter()
            .position(|step| step.iter().any(|pass| pass.starts_with("Effect")))
            .expect("the effect runs");
        assert!(step_of(&frames, "Transparent").is_none_or(|camera| camera < pass_step));
        assert!(pass_step < effect_step);
    }

    #[test]
    fn a_fullscreen_target_holds_the_alpha_that_its_shader_writes() {
        // The packed HDR format has no alpha channel, so a full-screen pass's target takes
        // rgba16float there. The 8-bit path's sRGB target already has one.
        assert_eq!(
            fullscreen_target_format(SceneColor::from_format(format::RG11B10_UFLOAT)),
            format::RGBA16_FLOAT
        );
        assert_eq!(
            fullscreen_target_format(SceneColor::from_format(format::RGBA8_UNORM_SRGB)),
            format::RGBA8_UNORM_SRGB
        );
        assert_eq!(
            fullscreen_target_format(SceneColor::from_format(format::RGBA16_FLOAT)),
            format::RGBA16_FLOAT
        );
    }

    #[test]
    fn a_fullscreen_target_takes_a_format_with_alpha_where_the_scene_color_packs() {
        // The packed HDR scene color has no alpha channel, so the plan gives a full-screen pass's
        // target rgba16float instead: a shader that writes an alpha has a channel to write it to.
        let mut frames = frame_graph(format::RG11B10_UFLOAT, Antialias::Fxaa, true, false);
        frames.sync(&[View::default(), fullscreen(PassSource::SceneColor, true)]);
        let mut list = DrawList::with_capacity(512);
        frames
            .prepare(&mut list, (64, 48), RenderScale::FULL)
            .unwrap();
        let target = frames
            .view_target(ViewId::from_index(1))
            .expect("the view's target");
        let created = operands(&list, Op::CreateTexture)
            .into_iter()
            .find(|texture| texture[0] == target)
            .expect("the plan makes the target");
        assert_eq!(created[4], format::RGBA16_FLOAT);
    }

    #[test]
    fn a_compute_reader_in_the_same_step_samples_the_copied_state() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let a = history_compute(true, 1, 1);
        let mut b = compute(true);
        b.compute_pass_mut().unwrap().maps.views = 1 << 1;
        frames.sync(&[View::default(), a, b]);
        let (_p, _u, recorded) = probe_frame(&mut frames, (64, 48));
        eprintln!("P1 steps: {:?}", steps(&frames));
        let target = frames.view_target(ViewId::from_index(1)).unwrap();
        let commands: Vec<(Op, Vec<u32>)> = null3d_gpu::drawlist::decode(recorded.words())
            .map(|command| command.unwrap())
            .map(|command| (command.op, command.operands.to_vec()))
            .collect();
        for (index, (op, words)) in commands.iter().enumerate() {
            if matches!(
                op,
                Op::Dispatch
                    | Op::CopyTextureToTexture
                    | Op::BeginComputePass
                    | Op::EndComputePass
                    | Op::SetComputePipeline
            ) {
                eprintln!("command {index}: {op:?} {words:?}");
            }
        }
        let copy = commands
            .iter()
            .position(|(op, words)| *op == Op::CopyTextureToTexture && words[5] == target)
            .expect("the history pass's states reach its target");
        let last_dispatch = commands
            .iter()
            .rposition(|(op, _)| *op == Op::Dispatch)
            .unwrap();
        eprintln!(
            "P1 A step {:?}, B step {:?}; A's copy at {copy}, B's dispatch at {last_dispatch}",
            step_of(&frames, "Opaque1"),
            step_of(&frames, "Opaque2")
        );
        assert!(
            copy < last_dispatch,
            "the reader's dispatch (at {last_dispatch}) comes before the copy of the newest state into the target (at {copy})"
        );
    }

    #[test]
    fn a_canvas_resize_keeps_a_stopped_fixed_size_pass_at_its_newest_state() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut view = history_compute(true, 2, 1);
        view.target_mut().size = Some((16, 16));
        frames.sync(&[View::default(), view]);
        probe_frame(&mut frames, (64, 48));
        assert_eq!(
            frames.read_layer(1, u32::MAX),
            1,
            "two runs leave the second state"
        );
        let mut stopped = view;
        stopped.compute_pass_mut().unwrap().steps = 0;
        frames.sync(&[View::default(), stopped]);
        probe_frame(&mut frames, (64, 48));
        assert_eq!(
            frames.read_layer(1, u32::MAX),
            1,
            "a stopped pass keeps its newest state"
        );
        let target = frames.view_target(ViewId::from_index(1)).unwrap();
        let (prepared, _u, _r) = probe_frame(&mut frames, (128, 96));
        let remade = operands(&prepared, Op::CreateTexture)
            .iter()
            .any(|texture| texture[0] == target);
        eprintln!(
            "the fixed-size target {target} remade at the resize: {remade}; now {:?}; textures made: {}",
            frames.view_target(ViewId::from_index(1)),
            frames.made_textures()
        );
        assert_eq!(
            frames.read_layer(1, u32::MAX),
            1,
            "a canvas resize moves a stopped fixed-size pass's readers to its older state"
        );
    }

    #[test]
    fn a_history_pass_that_goes_takes_its_states_with_it() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let [first, second] = [2, 3].map(|state| IDS.compute.first_state + state);
        let views = [2, 3].map(|state| IDS.compute.first_view + state);
        let shown = history_compute(true, 1, 1);
        // What a frame of the views destroys of the states, and whether it makes them.
        let mut frame = |pass: View| {
            frames.sync(&[View::default(), pass]);
            let lists = probe_frame(&mut frames, (64, 48));
            let lists = [lists.0, lists.1, lists.2];
            let of = |op: Op| lists.iter().flat_map(move |list| operands(list, op));
            let destroyed: Vec<u32> = of(Op::DestroyTexture)
                .map(|texture| texture[0])
                .filter(|id| [first, second].contains(id) || views.contains(id))
                .collect();
            let made = of(Op::CreateTexture).filter(|texture| texture[0] == first);
            (destroyed, made.count())
        };
        assert_eq!(frame(shown), (vec![], 1));
        assert_eq!(frame(shown), (vec![], 0));
        // A pass that is switched off keeps them, as it may go on.
        assert_eq!(frame(history_compute(false, 1, 1)), (vec![], 0));
        assert_eq!(frame(shown), (vec![], 0));
        let states = vec![views[0], first, views[1], second];
        assert_eq!(frame(View::removed()), (states.clone(), 0));
        assert_eq!(frame(View::removed()), (vec![], 0), "once");
        // The same pass finds its old states no more.
        assert_eq!(frame(shown), (vec![], 1));
        // A pass like the one before it that takes its place between two frames finds none either.
        let mut next = shown;
        next.compute_pass_mut().unwrap().added = 1;
        assert_eq!(frame(next), (states.clone(), 1));
        assert_eq!(frame(next), (vec![], 0));
        assert_eq!(frame(shown), (states.clone(), 1));
        // Nor do the states stay when the page cleared them before the pass went.
        let mut cleared = history_compute(false, 1, 1);
        cleared.compute_pass_mut().unwrap().reset = 1;
        assert_eq!(frame(cleared), (vec![], 0));
        assert_eq!(frame(View::removed()), (states.clone(), 0));
        assert_eq!(frame(shown), (vec![], 1));
        // A pass without history that takes the place needs none either.
        assert_eq!(frame(compute(true)), (states, 0));
    }

    #[test]
    fn a_canvas_resize_keeps_the_states_of_a_fixed_size_pass() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let mut view = history_compute(true, 1, 1);
        view.target_mut().size = Some((16, 16));
        frames.sync(&[View::default(), view]);
        probe_frame(&mut frames, (64, 48));
        let (_p, uploaded, _r) = probe_frame(&mut frames, (64, 48));
        assert!(
            operands(&uploaded, Op::CreateTexture)
                .iter()
                .all(|texture| texture[0] != IDS.compute.first_state + 2
                    && texture[0] != IDS.compute.first_state + 3),
            "a still canvas keeps the states"
        );
        let (prepared, uploaded, _r) = probe_frame(&mut frames, (128, 96));
        let target = frames.view_target(ViewId::from_index(1)).unwrap();
        eprintln!(
            "target remade at the resize: {}",
            operands(&prepared, Op::CreateTexture)
                .iter()
                .any(|texture| texture[0] == target)
        );
        let remade: Vec<_> = operands(&uploaded, Op::CreateTexture)
            .into_iter()
            .filter(|texture| {
                texture[0] == IDS.compute.first_state + 2
                    || texture[0] == IDS.compute.first_state + 3
            })
            .collect();
        assert!(
            remade.is_empty(),
            "a canvas resize made a fixed-size pass's states again, so its field starts from empty: {remade:?}"
        );
    }

    #[test]
    fn a_pass_resized_while_off_copies_states_of_its_new_size() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, true, false);
        let view = history_compute(true, 1, 1);
        frames.sync(&[View::default(), view]);
        probe_frame(&mut frames, (64, 48));
        // The pass was on in a frame, which the renderer marks as it paces the views.
        let mut off = view;
        off.target_mut().was_on = true;
        off.target_mut().enabled = false;
        frames.sync(&[View::default(), off]);
        let (_p2, u2, _r2) = probe_frame(&mut frames, (128, 96));
        frames.sync(&[View::default(), view]);
        let (_p3, u3, r3) = probe_frame(&mut frames, (128, 96));
        let states: Vec<_> = [&u2, &u3]
            .iter()
            .flat_map(|list| operands(list, Op::CreateTexture))
            .filter(|texture| texture[0] == IDS.compute.first_state + 2)
            .collect();
        let copies: Vec<_> = operands(&r3, Op::CopyTextureToTexture)
            .into_iter()
            .filter(|copy| copy[0] == IDS.compute.first_state + 2)
            .collect();
        eprintln!(
            "P4 state 0 made after the first frame: {states:?}; its copies once on again: {copies:?}"
        );
        let copied = copies.first().map(|copy| (copy[10], copy[11]));
        assert!(copied.is_some(), "the pass copies its states once on again");
        assert!(
            states
                .iter()
                .any(|texture| Some((texture[1], texture[2])) == copied),
            "the copy of {copied:?} texels reads a state texture made at the first frame's size"
        );
    }

    #[test]
    fn a_canvas_resize_keeps_a_stopped_fixed_size_fallback_at_its_newest_state() {
        // WebGL2's form of probe P2: two runs, then the pass stops, then the canvas resizes.
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, false, false);
        let mut view = fallback(2);
        view.target_mut().size = Some((16, 16));
        frames.sync(&[View::default(), view]);
        frames.request_fullscreen_pipelines(
            &mut PipelineCache::default(),
            0,
            &[View::default(), view],
        );
        probe_frame(&mut frames, (64, 48));
        assert_eq!(
            frames.read_layer(1, u32::MAX),
            1,
            "two runs leave the second state"
        );
        let mut stopped = view;
        stopped.fullscreen_pass_mut().unwrap().steps = 0;
        frames.sync(&[View::default(), stopped]);
        probe_frame(&mut frames, (64, 48));
        assert_eq!(
            frames.read_layer(1, u32::MAX),
            1,
            "a stopped pass keeps its newest state"
        );
        let target = frames.view_target(ViewId::from_index(1)).unwrap();
        let (prepared, _u, _r) = probe_frame(&mut frames, (128, 96));
        let remade = operands(&prepared, Op::CreateTexture)
            .iter()
            .any(|texture| texture[0] == target);
        eprintln!(
            "the fixed-size fallback target {target} remade at the resize: {remade}; now {:?}; textures made: {}; reader layer {}",
            frames.view_target(ViewId::from_index(1)),
            frames.made_textures(),
            frames.read_layer(1, u32::MAX)
        );
        assert!(
            !remade,
            "the fixed-size target keeps its texture through a canvas resize"
        );
        assert_eq!(
            frames.read_layer(1, u32::MAX),
            1,
            "a canvas resize moves a stopped fixed-size WebGL2 pass's readers to its older state"
        );
    }

    #[test]
    fn a_canvas_resize_keeps_a_running_fixed_size_fallback_on_its_newest_state() {
        // WebGL2's form of probe P3: one run a frame, then the canvas resizes. Each run must read
        // the state that the frame before left, as the compute path does. The resize comes after
        // an odd count of runs, so a run that starts again from the first state reads the other.
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Fxaa, false, false);
        let mut view = fallback(1);
        view.target_mut().size = Some((16, 16));
        frames.sync(&[View::default(), view]);
        frames.request_fullscreen_pipelines(
            &mut PipelineCache::default(),
            0,
            &[View::default(), view],
        );
        probe_frame(&mut frames, (64, 48));
        let target = frames.view_target(ViewId::from_index(1)).unwrap();
        for (frame, canvas) in [(2, (64, 48)), (3, (64, 48)), (4, (128, 96))] {
            let newest = frames.read_layer(1, u32::MAX);
            let (prepared, _u, recorded) = probe_frame(&mut frames, canvas);
            let remade = operands(&prepared, Op::CreateTexture)
                .iter()
                .any(|texture| texture[0] == target);
            let copies: Vec<_> = operands(&recorded, Op::CopyTextureToTexture)
                .into_iter()
                .filter(|copy| copy[0] == target)
                .collect();
            eprintln!(
                "frame {frame} at {canvas:?}: newest before {newest}; target remade {remade}; textures made {}; the run's copies {copies:?}; newest after {}",
                frames.made_textures(),
                frames.read_layer(1, u32::MAX)
            );
            assert!(
                !remade,
                "the fixed-size target keeps its texture through a canvas resize"
            );
            assert_eq!(
                copies.first().map(|copy| copy[4]),
                Some(newest),
                "frame {frame}: the run reads an older state, not the one that the frame before left"
            );
        }
    }

    /// A move between MSAA and FXAA, as the first effect that needs HDR color makes, keeps a
    /// history pass's states on WebGPU: a stopped pass's readers keep the newest state, and a
    /// running pass goes on from it rather than from empty.
    #[test]
    fn a_canvas_mode_change_keeps_a_history_pass_s_states() {
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, false);
        let view = history_compute(true, 1, 1);
        let stopped = stopped_pass(&mut frames, view);
        let newest = frames.read_layer(1, u32::MAX);
        frames.set_canvas(CanvasOutput {
            scene_color: SceneColor::from_format(format::RGBA16_FLOAT),
            antialias: Antialias::Fxaa,
            transparent: false,
        });
        frames.sync(&[View::default(), stopped]);
        probe_frame(&mut frames, (64, 48));
        assert_eq!(
            frames.read_layer(1, u32::MAX),
            newest,
            "a stopped pass's readers keep the newest state"
        );
        frames.sync(&[View::default(), view]);
        let (_p, uploaded, recorded) = probe_frame(&mut frames, (64, 48));
        assert!(
            operands(&uploaded, Op::CreateTexture)
                .iter()
                .all(|texture| texture[0] != IDS.compute.first_state + 2
                    && texture[0] != IDS.compute.first_state + 3),
            "the pass keeps its state textures"
        );
        assert_eq!(
            operands(&recorded, Op::Dispatch).len(),
            1,
            "the pass runs on"
        );
        assert_ne!(
            frames.read_layer(1, u32::MAX),
            newest,
            "its run reads the newest state and writes the other"
        );
    }
}
