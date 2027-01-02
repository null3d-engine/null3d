//! What the layered clouds of the physical sky store: the shapes of their towers and their light.
//!
//! Both are volumes, and each lies in a flat texture as its slices side by side, so WebGL2 draws them
//! as WebGPU does. `lib/cloud_store.wgsl` gives their places in the textures.
//!
//! - The bubbles are the distances to the heaps that the towers are made of, for a few kinds of tower at
//!   a few moments of their beat. The pass draws them once.
//! - The light is what reaches each place round the camera: how much cloud lies toward the sun or the
//!   moon, and the shares of the sky's and the ground's light. The march would otherwise read many
//!   places of the clouds for each lit point of each pixel. The pass draws it again as the clouds, the
//!   lights or the camera move. While they move slowly it draws one row of tiles in each frame, so the
//!   light lags the clouds by a few frames at the most, and a sudden change draws every row at once.
//!
//! No shader reads the texture that it draws into, so the draw of the light reads the bubbles from
//! a texture that holds them alone, as the map of the clouds' shadows does. The clouds' own draw reads
//! both from one texture, because it has no room for another binding.

use null3d_gpu::drawlist::{
    DrawList, NO_TARGET, Op, format, pass_flags, state_flags, template, texture_usage, view,
};
use null3d_gpu::pass_role::{self, PassRole};

use crate::frame::RecordError;
use crate::physical_sky::SkyUniform;
use crate::pipelines::{DepthBias, PipelineCache, PipelineKey};

/// The width of both textures, and the heights of the bubbles and of the light.
const WIDTH: u32 = 1024;
const BUBBLES_HEIGHT: u32 = 480;
const LIGHT_HEIGHT: u32 = 512;
/// The tiles of the light that lie in a row, and the rows: each tile is one slice at one height.
const LIGHT_COLUMNS: u32 = 8;
const LIGHT_ROWS: u32 = 4;
/// The format of both textures: 16-bit floats, which every GPU path draws and filters.
const FORMAT: u32 = format::RGBA16_FLOAT;

/// The textures and groups that the stores take after the first of each.
pub(crate) const TEXTURES: u32 = 2;

/// The share of a slow change that no eye sees in the stored light. It moves the light of clouds 2,500
/// m wide by 6 m, where a cell of the store is at least 190 m wide.
const UNSEEN: f32 = 0.04;

/// The places of the pass's draws among the sky's passes, after the sky's tables and the map of the
/// clouds' shadows.
const BUBBLES_PLACE: u32 = 5;
const LIGHT_PLACE: u32 = 6;

/// The stores of the layered clouds and what the GPU holds of them.
#[derive(Debug)]
pub(crate) struct CloudStores {
    /// The texture of the bubbles alone, and after it the one that holds the bubbles and the light.
    textures: u32,
    /// The bind group of the light's draw, as [`crate::physical_sky::cloud_group`] makes it with the
    /// bubbles' texture.
    group: u32,
    /// The pipelines of the bubbles and of the light, once asked for.
    pipelines: Option<[u32; 2]>,
    /// True once the GPU has the textures.
    created: bool,
    /// True once both textures hold the bubbles.
    bubbles: bool,
    /// The values that each row of the light was drawn from.
    light: [Option<SkyUniform>; LIGHT_ROWS as usize],
    /// The row that a slow change draws next.
    next: u32,
}

impl CloudStores {
    pub(crate) fn new(textures: u32, group: u32) -> Self {
        Self {
            textures,
            group,
            pipelines: None,
            created: false,
            bubbles: false,
            light: [None; LIGHT_ROWS as usize],
            next: 0,
        }
    }

    /// The texture that holds the bubbles alone.
    pub(crate) fn bubbles_texture(&self) -> u32 {
        self.textures
    }

    /// The texture that the clouds' own draw reads.
    pub(crate) fn texture(&self) -> u32 {
        self.textures + 1
    }

    /// The texture of the bubbles, once it holds them.
    pub(crate) fn drawn_bubbles(&self) -> Option<u32> {
        self.bubbles.then_some(self.textures)
    }

    /// True once the texture holds what the clouds' own draw reads.
    pub(crate) fn ready(&self) -> bool {
        self.bubbles && self.light.iter().all(Option::is_some)
    }

    /// Asks `pipelines` for the pipelines while the scene marches layered clouds.
    pub(crate) fn request_pipelines(&mut self, pipelines: &mut PipelineCache, wanted: bool) {
        if wanted && self.pipelines.is_none() {
            self.pipelines = Some([template::CLOUD_BUBBLES, template::CLOUD_LIGHT].map(
                |template| {
                    pipelines.id(PipelineKey {
                        template,
                        permutation: 0,
                        vertex_format: 0,
                        color_format: FORMAT,
                        depth_format: format::NONE,
                        samples: 1,
                        state: state_flags::CULL_NONE | state_flags::NO_DEPTH_TEST,
                        bias: DepthBias::NONE,
                    })
                },
            ));
        }
    }

    /// Records the textures once. Returns true when it made them: the bind groups that read them are
    /// then made again.
    pub(crate) fn prepare(&mut self, list: &mut DrawList) -> Result<bool, RecordError> {
        if self.created {
            return Ok(false);
        }
        for (k, height) in [BUBBLES_HEIGHT, BUBBLES_HEIGHT + LIGHT_HEIGHT]
            .into_iter()
            .enumerate()
        {
            list.push(
                Op::CreateTexture,
                &[
                    self.textures + k as u32,
                    WIDTH,
                    height,
                    1,
                    FORMAT,
                    texture_usage::TEXTURE_BINDING | texture_usage::RENDER_ATTACHMENT,
                    1,
                    1,
                    view::D2,
                ],
            )?;
        }
        self.created = true;
        Ok(true)
    }

    /// Records the release of the textures once the scene marches no layered clouds. Returns true when
    /// it released them.
    pub(crate) fn release(&mut self, list: &mut DrawList) -> Result<bool, RecordError> {
        if !self.created {
            return Ok(false);
        }
        for k in 0..TEXTURES {
            list.push(Op::DestroyTexture, &[self.textures + k])?;
        }
        self.reset_gpu();
        Ok(true)
    }

    /// Records the draws that the frame's sky `values` need. `built` says whether a pipeline draws in
    /// this frame: while one does not, the stores wait and the frame shows no clouds.
    pub(crate) fn record(
        &mut self,
        list: &mut DrawList,
        values: &SkyUniform,
        built: impl Fn(u32) -> bool,
    ) -> Result<(), RecordError> {
        let Some(pipelines) = self.pipelines else {
            return Ok(());
        };
        if !self.created || !pipelines.iter().all(|&id| built(id)) {
            return Ok(());
        }
        let [bubbles, light] = pipelines;
        if !self.bubbles {
            for texture in [self.textures, self.textures + 1] {
                self.begin(list, texture, BUBBLES_PLACE)?;
                list.push(Op::SetPipeline, &[bubbles])?;
                list.push(Op::Draw, &[3, 1, 0, 0])?;
                list.push(Op::EndRenderPass, &[])?;
            }
            self.bubbles = true;
        }
        let (first, count) = self.rows(values);
        if count > 0 {
            self.begin(list, self.textures + 1, LIGHT_PLACE)?;
            list.push(Op::SetPipeline, &[light])?;
            // The shader's bindings lie in group 1, as those of the clouds' own draw do. The layout
            // needs a group before it, and the same one serves.
            list.push(Op::SetBindGroup, &[0, self.group, 0])?;
            list.push(Op::SetBindGroup, &[1, self.group, 0])?;
            // The shader draws one tile of six vertices for each slice, so a row of the light takes a
            // draw over the vertices of all of its columns.
            list.push(
                Op::Draw,
                &[6 * LIGHT_COLUMNS * count, 1, 6 * LIGHT_COLUMNS * first, 0],
            )?;
            list.push(Op::EndRenderPass, &[])?;
        }
        Ok(())
    }

    /// The rows of the light that the frame draws for `values`, as the first one and their count, and
    /// notes them as drawn: every row where one was never drawn or holds light that is far from
    /// `values`, the next old one where the change is slow, and none where no eye sees a change.
    fn rows(&mut self, values: &SkyUniform) -> (u32, u32) {
        let far = |held: &Option<SkyUniform>, share| {
            held.is_none_or(|held| !held.clouds_within(values, share))
        };
        if self.light.iter().any(|held| far(held, 1.0)) {
            self.light = [Some(*values); LIGHT_ROWS as usize];
            self.next = 0;
            return (0, LIGHT_ROWS);
        }
        let old = (0..LIGHT_ROWS)
            .map(|k| (self.next + k) % LIGHT_ROWS)
            .find(|&row| far(&self.light[row as usize], UNSEEN));
        let Some(row) = old else {
            return (0, 0);
        };
        self.light[row as usize] = Some(*values);
        self.next = (row + 1) % LIGHT_ROWS;
        (row, 1)
    }

    /// Records the start of a pass that draws into `texture` and keeps what it held.
    fn begin(&self, list: &mut DrawList, texture: u32, place: u32) -> Result<(), RecordError> {
        let zero = 0f32.to_bits();
        list.push(
            Op::BeginRenderPass,
            &[
                texture,
                NO_TARGET,
                NO_TARGET,
                zero,
                zero,
                zero,
                zero,
                zero,
                pass_flags::STORE_COLOR,
                pass_role::label(PassRole::Sky, place),
            ],
        )?;
        Ok(())
    }

    /// Forgets the GPU's objects after the thread that draws replaced the GPU.
    pub(crate) fn reset_gpu(&mut self) {
        *self = Self {
            pipelines: self.pipelines,
            ..Self::new(self.textures, self.group)
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shaders_lay_the_stores_out_in_textures_of_the_size_the_renderer_makes() {
        let source = include_str!("../../null3d-shaders/wgsl/lib/cloud_store.wgsl");
        let number = |name: &str| {
            let start = source
                .find(&format!("const {name}: f32 = "))
                .unwrap_or_else(|| panic!("no {name}"));
            let line = source[start..].lines().next().expect("a line");
            let value = line.rsplit(' ').next().expect("a value");
            value.trim_end_matches(';').parse::<f32>().expect(name) as u32
        };
        let bubbles = number("BUBBLE_TILE");
        let light = number("LIGHT_TILE");
        assert_eq!(number("STORE_WIDTH"), WIDTH);
        assert_eq!(number("BUBBLE_ROWS") * bubbles, BUBBLES_HEIGHT);
        assert_eq!(number("LIGHT_ROWS"), LIGHT_ROWS);
        assert_eq!(number("LIGHT_COLUMNS"), LIGHT_COLUMNS);
        assert_eq!(LIGHT_ROWS * light, LIGHT_HEIGHT);
        assert_eq!(LIGHT_COLUMNS * light, WIDTH);
        assert!(number("BUBBLE_COLUMNS") * bubbles <= WIDTH);
        let slices = number("BUBBLE_KINDS") * number("BUBBLE_SLICES");
        assert!(slices <= number("BUBBLE_ROWS") * number("BUBBLE_COLUMNS"));
    }
}
