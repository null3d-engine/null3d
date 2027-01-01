//! The ids of the GPU objects that both frame builders make: the frame graph's, those of the
//! passes that each builder draws the same way, and the blank textures that frame groups bind.
//! The passes take them one after another from the first id of each kind on, so the ids are the same
//! in both builders, and one table of them serves both. Each builder's own ids follow them in its
//! id tables (see [`crate::id_table`]). A new pass adds its line to [`SharedIds::take`] or to
//! [`GraphIds::take`], and no builder changes.

use crate::background::BackgroundIds;
use crate::cloud_shadow::CloudShadowIds;
use crate::frame_graph::GraphIds;
use crate::id_table::{FIRST_ID, IdRow};
use crate::particles::ParticleIds;
use crate::physical_sky::PhysicalSkyIds;
use crate::pick::PickIds;
use crate::readback;
use crate::sky_maps::LIGHT_RING;
use crate::view::MAX_VIEWS;

/// The ids that both builders' objects take alike.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SharedIds {
    pub(crate) graph: GraphIds,
    pub(crate) background: BackgroundIds,
    pub(crate) particles: ParticleIds,
    pub(crate) physical_sky: PhysicalSkyIds,
    pub(crate) cloud_shadow: CloudShadowIds,
    pub(crate) pick: PickIds,
    /// The vertices of the debug lines.
    pub(crate) lines: u32,
    /// The frame's shadow settings, which receivers read beside the shadow map and the atlas: the
    /// sun's cascades, then the atlas's tiles (D-146).
    pub(crate) shadows: u32,
    /// The motion pass's block: the last frame's view and clock.
    pub(crate) motion_block: u32,
    /// The table of object ranges, which the vertex shaders of custom materials that read an
    /// instance's index or an object's id search.
    pub(crate) object_ranges: u32,
    /// Each camera view's list of reflection probes, one slot per view.
    pub(crate) probe_lists: u32,
    /// The buffers of compute pass reads, one for each read that may wait for the GPU.
    pub(crate) pass_reads: u32,
    /// The buffers of the sky maps' light captures, one for each read that may wait for the GPU.
    pub(crate) sky_light_reads: u32,
    /// The blank texture array that frame groups bind while the scene has no probe and no area
    /// light. The probes own the shared array of the probes' maps and the light tables (see
    /// [`crate::probes::ProbeTextures`]).
    pub(crate) blank_probes: u32,
    /// Two pairs of the reflection probes' maps and the chain that each probe's filter draws
    /// through (see [`crate::probes::ProbeTextures`]).
    pub(crate) probe_textures: u32,
    /// The blank cube that the frame's groups bind while the scene has no environment.
    pub(crate) blank_environment: u32,
    /// The blank 3D texture that the frame's groups bind while the scene has no light probe grid.
    pub(crate) blank_probe_grid: u32,
    /// Every animated instance's skinning matrices (see [`crate::skinning`]).
    pub(crate) joints: u32,
    /// Every morphed mesh's deltas, in half floats (see [`crate::morph`]).
    pub(crate) morphs: u32,
    /// Every morphed object's weights (see [`crate::morph`]).
    pub(crate) morph_weights: u32,
    /// The noise field of the volumetric cloud tier, which the renderer makes at its first use.
    pub(crate) cloud_noise: u32,
    /// The repeating linear sampler of the noise field.
    pub(crate) cloud_sampler: u32,
    /// The comparison sampler of the shadow atlas. The shadow map reads its texels without one.
    pub(crate) shadow_sampler: u32,
    /// The sampler of the environment's cube texture.
    pub(crate) environment_sampler: u32,
    /// The bind group of the scene depth that the decal pass reads.
    pub(crate) decal_depth_group: u32,
    /// The frame groups that carry the moment store, from this id on.
    pub(crate) moment_frame_groups: u32,
}

/// The ids that both builders' objects take.
pub(crate) static SHARED: SharedIds = SharedIds::take(&mut IdRow::from(FIRST_ID));

impl SharedIds {
    /// How many ids of each kind the objects take.
    pub(crate) const COUNTS: IdRow = {
        let mut ids = IdRow::from(0);
        Self::take(&mut ids);
        ids
    };

    /// Takes the ids of every object from `ids`.
    pub(crate) const fn take(ids: &mut IdRow) -> Self {
        let blank_environment = ids.textures(1);
        let environment_sampler = ids.samplers(1);
        let noise = [ids.textures(1), ids.samplers(1)];
        let shadows = ids.buffers(1);
        Self {
            graph: GraphIds::take(ids),
            background: BackgroundIds::take(ids, blank_environment, environment_sampler, noise),
            particles: ParticleIds::take(ids, shadows, environment_sampler),
            physical_sky: PhysicalSkyIds::take(ids, noise),
            cloud_shadow: CloudShadowIds::take(ids, noise, shadows),
            pick: PickIds::take(ids),
            lines: ids.buffers(1),
            shadows,
            motion_block: ids.buffers(1),
            object_ranges: ids.buffers(1),
            probe_lists: ids.buffers(1),
            pass_reads: ids.buffers(readback::RING as u32),
            sky_light_reads: ids.buffers(LIGHT_RING as u32),
            blank_probes: ids.textures(1),
            probe_textures: ids.textures(4),
            blank_environment,
            blank_probe_grid: ids.textures(1),
            joints: ids.textures(1),
            morphs: ids.textures(1),
            morph_weights: ids.textures(1),
            cloud_noise: noise[0],
            cloud_sampler: noise[1],
            shadow_sampler: ids.samplers(1),
            environment_sampler,
            decal_depth_group: ids.groups(1),
            moment_frame_groups: ids.groups(MAX_VIEWS as u32),
        }
    }
}
