//! Transmission: surfaces that let light through, as three.js's `transmission` does, for glass and
//! clear water. Filament's way: the camera's view copies the color of its opaque objects into a
//! texture with a whole chain of mip levels, and each such surface samples the copy behind it.
//!
//! # The passes
//!
//! While some mesh and material pair lets light through, the render graph declares the copy pass
//! after the camera's opaque pass and the debug lines. It reads the scene color as those passes
//! leave it (a multisampled one through its resolve), and draws it, one texel per pixel, into the
//! first level of its target. After the copy's render pass, the frame makes the target's other
//! levels from it, each from the one before with a linear filter ([`Op::GenerateMipmaps`]). The
//! camera's transparent pass then reads the target: pairs that let light through draw there, back
//! to front with the blended ones, so the copy holds what lies behind them and none of them.
//!
//! The copy also reads the scene depth as the opaque pass leaves it, with the masked surfaces that
//! the depth prepass leaves out, and keeps a code of its distance in the first level's alpha. A
//! multisampled depth gives its sample 0 on WebGPU, and WebGL2's backend binds a copy of one
//! sample in its place.
//!
//! The target has the render size's texture, whose corner the frame draws into at a render scale
//! below 1. Its format is the scene color's on the HDR path, or 16-bit floats where the scene
//! color's packed format has no alpha. On the 8-bit path, where the scene color holds display
//! color, it is an sRGB texture, and the copy writes the decoded color, as the copies of views'
//! images do: the levels then average linear color, and materials read it.
//!
//! # How a surface reads it
//!
//! The frame group binds the target at binding 15, or a blank texel while no copy draws, and
//! the frame's values say which. The surface's shader follows three.js's
//! `getIBLVolumeRefraction`: the light leaves the volume after its thickness along the refracted
//! direction, and the shader samples the copy where that point lands on the screen, at a mip
//! level that the roughness sets. Where the opaque surface under that point stands in front of the
//! surface, as the depth code in the alpha says, the shader samples the surface's own pixel
//! instead. Views other than the camera's have no copy: there such surfaces show the environment's
//! light through them. The camera's transparent pass leaves such surfaces out until the copy
//! draws, as while the copy's pipeline builds: they appear from the first frame whose copy draws,
//! as any new object waits for its pipeline.

use null3d_gpu::drawlist::permutation::DEPTH_MULTISAMPLED;
use null3d_gpu::drawlist::{
    DrawList, Op, format, layout as bind_layout, resource_kind, state_flags, template,
};

use crate::frame::RecordError;
use crate::frame_step::CompileCache;
use crate::id_table::IdRow;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};
use crate::triangle_pass::draw_triangle;

/// The pass that copies the camera's opaque color, and the target with a mip chain that it creates,
/// which the camera's transparent pass reads.
pub(crate) const PASS: &str = "Transmission";
pub(crate) const COLOR: &str = "transmissionColor";

/// The binding of the copy in the frame group of scene pipelines, which the environment's
/// sampler reads.
pub(crate) const BINDING: u32 = 15;

/// The GPU objects of the copy, which the frame builder's id ranges set.
#[derive(Clone, Copy, Debug)]
pub(crate) struct TransmissionIds {
    /// The copy's bind group.
    pub(crate) group: u32,
    /// The texel that frame groups bind while no copy draws.
    pub(crate) blank: u32,
}

impl TransmissionIds {
    /// Takes the ids of the pass's objects from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        Self {
            group: ids.groups(1),
            blank: ids.textures(1),
        }
    }
}

/// The draw list's ids of the scene color and depth that the copy reads, and of its target.
pub(crate) type CopyTextures = (u32, u32, u32);

/// The copy of the camera's opaque color, with its pipeline and bind group.
#[derive(Debug)]
pub(crate) struct TransmissionCopy {
    ids: TransmissionIds,
    /// The copy's pipeline, for targets of the format and the permutation it was asked for.
    pipeline: Option<(u32, u32, u32)>,
    /// The scene color and depth textures that the bind group reads, or 0 before it has a group.
    bound: (u32, u32),
    /// True while some object lets light through.
    wanted: bool,
    /// True once the copy's pipeline is built, after the frame whose list created it.
    built: bool,
    /// True when the declared passes hold the copy.
    declared: bool,
    /// The copy's textures, found once for each compile of the graph.
    found: CompileCache<CopyTextures>,
}

impl TransmissionCopy {
    /// The copy, with GPU objects from `ids`.
    pub(crate) fn new(ids: TransmissionIds) -> Self {
        Self {
            ids,
            pipeline: None,
            bound: (0, 0),
            wanted: false,
            built: false,
            declared: false,
            found: CompileCache::default(),
        }
    }

    /// Turns the copy on while some object lets light through, and off otherwise.
    pub(crate) fn set_wanted(&mut self, wanted: bool) {
        self.wanted = wanted;
    }

    /// True while some object lets light through.
    pub(crate) fn wanted(&self) -> bool {
        self.wanted
    }

    /// Notes whether the copy's pipeline is built.
    pub(crate) fn note_built(&mut self, built: bool) {
        self.built = built;
    }

    /// True while the copy draws for surfaces that let light through. Until then the camera's
    /// transparent pass leaves them out (`SortedRows::leaves_out_transmission`): a pipeline of theirs
    /// can be built before the copy's, and would draw them with nothing behind them. The reflections
    /// and the bounce light make the frame copy the color too.
    pub(crate) fn draws(&self) -> bool {
        self.wanted && self.built
    }

    /// Notes whether the graph's passes hold the copy.
    pub(crate) fn note_declared(&mut self, declared: bool) {
        self.declared = declared;
    }

    /// True while the graph's passes hold the copy.
    pub(crate) fn declared(&self) -> bool {
        self.declared
    }

    /// The copy's textures as the last compile found them.
    pub(crate) fn found(&self) -> CompileCache<CopyTextures> {
        self.found
    }

    /// Keeps the textures that a compile found.
    pub(crate) fn keep(&mut self, found: CompileCache<CopyTextures>) {
        self.found = found;
    }

    /// Waits for the pipeline again, as the scene's targets changed, whose format it draws into.
    pub(crate) fn restart(&mut self) {
        self.built = false;
    }

    /// Asks `pipelines` for the copy's pipeline into targets of `color_format`, and returns its
    /// id. The TONE_MAP bit of `permutation` builds the copy that decodes display color, and
    /// `multisampled` the one that reads sample 0 of a multisampled depth.
    pub(crate) fn request_pipeline(
        &mut self,
        pipelines: &mut PipelineCache,
        color_format: u32,
        permutation: u32,
        multisampled: bool,
    ) -> u32 {
        let permutation = if multisampled {
            permutation | DEPTH_MULTISAMPLED
        } else {
            permutation
        };
        match self.pipeline {
            Some((id, format, bits)) if format == color_format && bits == permutation => id,
            _ => {
                let id = pipelines.id(PipelineKey {
                    template: template::TRANSMISSION_COPY,
                    permutation,
                    vertex_format: 0,
                    color_format,
                    depth_format: format::NONE,
                    samples: 1,
                    state: state_flags::CULL_NONE,
                    bias: DepthBias::NONE,
                });
                self.pipeline = Some((id, color_format, permutation));
                id
            }
        }
    }

    /// Binds the copy to `color` and `depth`, the draw list's textures of the scene color and
    /// depth that it reads, when its group is new, a source moved, or the frame made the plan's
    /// textures again.
    pub(crate) fn prepare(
        &mut self,
        list: &mut DrawList,
        color: u32,
        depth: u32,
        textures_made: bool,
    ) -> Result<(), RecordError> {
        if !textures_made && self.bound == (color, depth) {
            return Ok(());
        }
        let layout = match self.pipeline {
            Some((.., permutation)) if permutation & DEPTH_MULTISAMPLED != 0 => {
                bind_layout::TRANSMISSION_COPY_MS
            }
            _ => bind_layout::WEIGHTED_COMPOSITE,
        };
        list.push(
            Op::CreateBindGroup,
            &[
                self.ids.group,
                layout,
                2,
                0,
                resource_kind::TEXTURE,
                color,
                0,
                0,
                1,
                resource_kind::TEXTURE,
                depth,
                0,
                0,
            ],
        )?;
        self.bound = (color, depth);
        Ok(())
    }

    /// Records the copy inside the render pass that the render graph began into its target.
    pub(crate) fn record(&self, list: &mut DrawList) -> Result<(), RecordError> {
        let Some((pipeline, ..)) = self.pipeline else {
            return Ok(());
        };
        draw_triangle(list, pipeline, self.ids.group)
    }

    /// The texel that frame groups bind while no copy draws.
    pub(crate) fn blank(&self) -> u32 {
        self.ids.blank
    }

    /// Forgets the bind group, so the next frame makes it again, after the thread that draws
    /// replaced the GPU. The pipeline keeps its id, which the cache creates again.
    pub(crate) fn reset_gpu(&mut self) {
        self.forget_sources();
    }

    /// Forgets the textures that the bind groups name, as the frame made the plan's textures again.
    /// A pass that sits out that frame then binds the new ones at its next draw.
    pub(crate) fn forget_sources(&mut self) {
        self.bound = (0, 0);
    }
}

/// Records the creation of the texel that frame groups bind while no copy draws: a texture array
/// of one black texel in one layer, which samples as no light.
pub(crate) fn create_blank(list: &mut DrawList, id: u32) -> Result<(), RecordError> {
    list.push(
        Op::CreateTexture,
        &[
            id,
            1,
            1,
            1,
            format::RGBA8_UNORM,
            null3d_gpu::drawlist::texture_usage::TEXTURE_BINDING,
            1,
            1,
            null3d_gpu::drawlist::view::D2_ARRAY,
        ],
    )?;
    Ok(())
}
