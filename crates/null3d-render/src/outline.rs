//! A crisp line around the objects that a sketch outlines. The render graph's mask pass runs after
//! the scene passes, and the final pass draws the line from the mask (see [`crate::frame_graph`]):
//!
//! 1. The mask pass draws the outlined objects from the camera's view into a mask of the render
//!    size (see [`crate::view::ViewId::OUTLINE`]). Its depth target is the scene's depth, which it
//!    tests but never writes. Each object draws twice: once with no depth test, which marks every
//!    part of it in the red channel, and once with the test, which marks the parts that nothing
//!    hides in the green channel. The mask has the scene's samples, and resolves into a texture of
//!    one sample, so the edges of its coverage keep the scene's anti-aliasing.
//! 2. The final pass reads the mask at the pixel's place and at 8 places on a circle of the line's
//!    width around it: across, down and on both diagonals. Outside the outlined objects, the
//!    highest coverage among those reads is the line's coverage, so the line ends as sharply as the
//!    objects' own edges, with no blur. The line takes the visible color where a read finds a part
//!    that nothing hides, and the hidden color where the reads find only hidden parts. The pass
//!    paints it over the canvas color after the output transform, so it shows its colors exactly.
//!
//! The line is as wide as the sketch sets it at any pixel ratio and render scale, because the reads
//! space themselves in pixels of the canvas. Parts thinner than the width can fall between the
//! reads, so a wide line can leave a gap beside them.

use null3d_gpu::drawlist::{format, permutation, state_flags, template};

use crate::frame::{SceneSettings, linear_to_srgb};
use crate::graph::PassId;
use crate::pipelines::{DepthBias, DrawKey};

/// The format of the mask: coverage in red, and the parts that nothing hides in green.
pub const MASK_FORMAT: u32 = format::RGBA8_UNORM;

/// How outlines look.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Outline {
    /// The linear color of the line around the parts that nothing hides.
    pub color: [f32; 3],
    /// The linear color of the line around the parts that other objects hide, or `None` for no
    /// line there.
    pub hidden_color: Option<[f32; 3]>,
    /// The line's width in CSS pixels.
    pub width: f32,
}

impl Default for Outline {
    /// A white line of 2 CSS pixels around the parts that nothing hides.
    fn default() -> Self {
        Self {
            color: [1.0; 3],
            hidden_color: None,
            width: 2.0,
        }
    }
}

impl Outline {
    /// The same outline on a screen of `pixel_ratio` device pixels per CSS pixel, with its width
    /// in pixels of the canvas.
    pub(crate) fn on_canvas(self, pixel_ratio: f32) -> Self {
        Self {
            width: self.width * pixel_ratio,
            ..self
        }
    }

    /// The final pass's two blocks of the outline: the visible color encoded for the display, with
    /// the width in pixels of the canvas, then the hidden color encoded for the display, with 1
    /// where the line draws around hidden parts and 0 where it does not.
    pub(crate) fn uniform(self) -> [[f32; 4]; 2] {
        let display = |c: [f32; 3]| c.map(|channel| linear_to_srgb(channel.clamp(0.0, 1.0)));
        let [r, g, b] = display(self.color);
        // With no hidden line, the hidden color is the visible one, so no mix of the two tints the
        // line beside a hidden part.
        let (hidden, draws) = match self.hidden_color {
            Some(color) => (display(color), 1.0),
            None => ([r, g, b], 0.0),
        };
        let [hr, hg, hb] = hidden;
        [[r, g, b, self.width], [hr, hg, hb, draws]]
    }
}

/// The depth bias of the mask's draw of the parts that nothing hides, toward the camera: it lets a
/// surface pass the depth test against the depth that the scene passes drew for it. The mask places
/// each vertex exactly as the scene passes do, so a few steps suffice. It has no slope term: a
/// slope term grows without limit where a surface turns edge-on, as at a sphere's outline, and
/// there lifted hidden parts in front of the objects that hide them.
const VISIBLE_BIAS: DepthBias = DepthBias {
    constant: 4,
    slope_bits: 0,
};

/// The keys of the two pipelines that draw an outlined pair, which draws with `pipeline`, into the
/// mask: every part with no depth test, then the parts that nothing hides, nudged toward the
/// camera so that its own surface passes. Both draw both faces and write no depth, so a part seen
/// from behind still counts. The mask template places the vertices as the depth template does,
/// and skins and morphs them in the vertex shader where `pipeline` does. Both read their instances by index
/// where `pipeline` does, thin leaf cards where it does, and draw lines where it does.
pub(crate) const fn mask_keys(pipeline: DrawKey) -> (DrawKey, DrawKey) {
    let lines = pipeline.state & state_flags::LINE_LIST;
    let every = DrawKey {
        template: template::OUTLINE_MASK,
        permutation: pipeline.permutation
            & (permutation::SKIN
                | permutation::MORPH
                | permutation::INSTANCE_INDEX
                | permutation::CARDS),
        vertex_format: pipeline.vertex_format,
        state: state_flags::CULL_NONE | state_flags::NO_DEPTH_TEST | lines,
        bias: DepthBias::NONE,
    };
    let visible = DrawKey {
        permutation: every.permutation | permutation::OUTLINE_VISIBLE,
        state: state_flags::CULL_NONE | state_flags::NO_DEPTH_WRITE | lines,
        bias: VISIBLE_BIAS,
        ..every
    };
    (every, visible)
}

/// What draws into the outline mask: the outlined objects, and the objects whose material keeps its
/// display color, which the final pass reads to skip the tone curve.
#[derive(Debug)]
pub(crate) struct OutlineMask {
    /// The outline's settings while the sketch turns it on.
    outline: Option<Outline>,
    /// True while some object is outlined.
    outlined: bool,
    /// True while some material keeps its display color.
    tone: bool,
    /// True on the HDR path, whose final pass applies the tone curve. The 8-bit path applies the
    /// materials' flags in their shaders, so the mask costs it nothing.
    hdr: bool,
    /// The culling passes on WebGPU and the mask pass, once declared.
    pub(crate) passes: Vec<PassId>,
    /// True when the passes that read the mask were declared reading it.
    pub(crate) read: bool,
}

impl OutlineMask {
    /// The mask of a scene drawn in high dynamic range color or not.
    pub(crate) fn new(hdr: bool) -> Self {
        Self {
            outline: None,
            outlined: false,
            tone: false,
            hdr,
            passes: Vec::new(),
            read: false,
        }
    }

    /// Takes a new path: `hdr` for the HDR path.
    pub(crate) fn set_hdr(&mut self, hdr: bool) {
        self.hdr = hdr;
    }

    /// Turns outlines on with their settings, or off with `None`, while `outlined` says that some
    /// object is outlined.
    pub(crate) fn set_outline(&mut self, outline: Option<Outline>, outlined: bool) {
        self.outline = outline;
        self.outlined = outlined;
    }

    /// Says whether some material keeps its color as the display shows it.
    pub(crate) fn set_tone(&mut self, tone: bool) {
        self.tone = tone;
    }

    /// The outline's settings. With no outline they draw nothing, since the mask holds no coverage
    /// in its red and green channels.
    pub(crate) fn settings(&self) -> Outline {
        self.outline.unwrap_or_default()
    }

    /// True while outlines draw: the sketch turned them on, and some object is outlined.
    pub(crate) fn outlines(&self) -> bool {
        self.outline.is_some() && self.outlined
    }

    /// True while the tone mask draws: some material keeps its display color, and the path draws
    /// HDR color.
    pub(crate) fn tones(&self) -> bool {
        self.tone && self.hdr
    }

    /// True while the mask draws, for outlines or for the tone of a material.
    pub(crate) fn draws(&self) -> bool {
        self.outlines() || self.tones()
    }
}

impl SceneSettings {
    /// The outline's settings while it is on, with its width in pixels of the canvas, and `None`
    /// while it is off or a debug view draws, whose colors reach the canvas as its shader writes
    /// them.
    pub fn outline(&self) -> Option<Outline> {
        self.outline
            .filter(|_| !self.debug_view.is_debug())
            .map(|outline| outline.on_canvas(self.pixel_ratio))
    }

    /// Turns outlines on with their settings, or off with `None`, from the next recorded frame on.
    /// They draw around the objects whose outlined flag is set.
    pub fn set_outline(&mut self, outline: Option<Outline>) {
        self.outline = outline;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_final_pass_takes_display_colors_and_the_width_on_the_canvas() {
        let outline = Outline {
            color: [1.0, 0.5, 0.0],
            hidden_color: Some([0.0, 0.0, 2.0]),
            width: 1.5,
        };
        let near = |a: [f32; 4], b: [f32; 4]| a.iter().zip(b).all(|(x, y)| (x - y).abs() < 1e-6);
        let [visible, hidden] = outline.on_canvas(2.0).uniform();
        let half = linear_to_srgb(0.5);
        assert!(
            near(visible, [1.0, half, 0.0, 3.0]),
            "the width counts pixels of the canvas"
        );
        assert!(
            near(hidden, [0.0, 0.0, 1.0, 1.0]),
            "colors clamp to what a display shows"
        );

        let [visible, hidden] = Outline::default().uniform();
        assert!(near(visible, [1.0, 1.0, 1.0, 2.0]));
        assert!(
            near(hidden, [1.0, 1.0, 1.0, 0.0]),
            "no line around hidden parts"
        );
    }

    #[test]
    fn the_mask_draws_every_part_then_the_parts_that_nothing_hides() {
        let pair = DrawKey {
            template: template::INSTANCED_LIT,
            permutation: permutation::ALPHA_MASK,
            vertex_format: 5,
            state: state_flags::BLEND_NORMAL,
            bias: DepthBias::from_polygon_offset(1.0, 1.0),
        };
        let (every, visible) = mask_keys(pair);
        assert_eq!(every.vertex_format, 5);
        assert_eq!(every.permutation, 0);
        assert_ne!(every.state & state_flags::NO_DEPTH_TEST, 0);
        assert_eq!(visible.permutation, permutation::OUTLINE_VISIBLE);
        assert_eq!(visible.state & state_flags::NO_DEPTH_TEST, 0);
        assert_ne!(visible.state & state_flags::NO_DEPTH_WRITE, 0);
        assert!(visible.bias.constant > 0, "toward the camera");
        assert_eq!(
            f32::from_bits(visible.bias.slope_bits),
            0.0,
            "no slope term, which lifts edge-on parts past the objects in front"
        );
    }

    #[test]
    fn the_mask_draws_for_outlined_objects_and_for_tones_on_the_hdr_path() {
        let mut mask = OutlineMask::new(false);
        mask.set_outline(Some(Outline::default()), false);
        assert!(!mask.draws(), "nothing is outlined");
        mask.set_outline(Some(Outline::default()), true);
        assert!(mask.draws() && !mask.tones());
        mask.set_outline(None, true);
        mask.set_tone(true);
        assert!(
            !mask.draws(),
            "the 8-bit path applies the tone in its shaders"
        );
        mask.set_hdr(true);
        assert!(mask.draws() && !mask.outlines());
    }
}

/// The feature's passes in the frame graph.
#[cfg(test)]
mod graph_tests {
    use null3d_gpu::drawlist::{DrawList, Op, pass_flags};

    use super::*;
    use crate::capsule::Capsules;
    use crate::frame::UploadArena;
    use crate::frame_graph::test_graph::{IDS, frame_graph, operands, steps};
    use crate::grading::Grading;
    use crate::graph::{LoadOp, RenderScale, StoreOp};
    use crate::output::{Antialias, Output};
    use crate::pipelines::PipelineCache;
    use crate::view::View;

    #[test]
    fn outlines_run_their_mask_with_the_scene_depth_only_while_something_is_outlined() {
        for (scene_color, gpu_culling) in [(format::RGBA16_FLOAT, true), (format::CANVAS, false)] {
            let mut frames = frame_graph(scene_color, Antialias::Msaa, gpu_culling, true);
            frames.sync(&[View::default()]);
            let mut list = DrawList::with_capacity(4096);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            let without = steps(&frames);
            let textures = frames.graph().plan().unwrap().textures().len();

            // Outlines on with nothing outlined change nothing.
            frames.set_outline(Some(Outline::default()), false);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            assert_eq!(steps(&frames), without);

            frames.set_outline(Some(Outline::default()), true);
            frames.request_pipelines(&mut PipelineCache::default(), 0, 0);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            let names = steps(&frames);
            let tail: Vec<&str> = names[names.len() - 2..]
                .iter()
                .map(|step| step[0].as_str())
                .collect();
            assert_eq!(
                tail,
                ["OutlineMask", "FinalOutline"],
                "the final pass runs in place of the resolve pass, after the mask pass"
            );
            let graph = frames.graph();
            let plan = graph.plan().unwrap();
            let opaque = plan.step_of(graph.find_pass("Opaque").unwrap()).unwrap();
            let depth = plan.attachments(&plan.steps()[opaque])[1];
            assert_eq!(depth.store, StoreOp::Store, "the mask pass needs the depth");
            let mask = plan
                .step_of(graph.find_pass("OutlineMask").unwrap())
                .unwrap();
            let mask = plan.attachments(&plan.steps()[mask]);
            assert_eq!(
                (mask[0].format, mask[0].load, mask[1].load, mask[1].depth),
                (MASK_FORMAT, LoadOp::Clear, LoadOp::Load, true)
            );
            assert!(mask[0].resolve.is_some(), "the multisampled mask resolves");
            list.clear();
            let background = [0.25f32, 0.5, 0.75, 1.0].map(f32::to_bits);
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
            let cleared_to_zero: Vec<_> =
                passes.iter().filter(|pass| pass[3..7] == [0; 4]).collect();
            assert_eq!(cleared_to_zero.len(), 1, "only the mask clears to zero");
            let flags = cleared_to_zero[0][8];
            assert_eq!(
                flags & (pass_flags::CLEAR_COLOR | pass_flags::CLEAR_DEPTH),
                pass_flags::CLEAR_COLOR,
                "the mask clears its color and keeps the scene's depth"
            );
            assert_eq!(
                passes[0][3..7],
                background,
                "the scene clears to the background"
            );

            let mut arena = UploadArena::default();
            arena.begin_frame().unwrap();
            list.clear();
            let output = Output::default();
            frames
                .upload(
                    &mut list,
                    &mut arena,
                    output,
                    Grading::default(),
                    Capsules::NONE,
                    None,
                    0,
                )
                .unwrap();
            let groups = operands(&list, Op::CreateBindGroup);
            assert_eq!(
                groups.len(),
                1,
                "the final pass binds the mask in its own group"
            );
            // Binding 11 is the outline mask; binding 12 is the automatic exposure's texel, which
            // every build binds, so filter for the mask alone.
            let outline_entries: Vec<_> = groups[0][3..]
                .chunks(5)
                .filter(|entry| entry[0] == 11)
                .map(|entry| entry[2])
                .collect();
            assert_eq!(outline_entries.len(), 1);
            assert_ne!(
                outline_entries[0], IDS.canvas.final_pass.blank_outline,
                "the mask, not the blank texture"
            );

            // Nothing outlined: the mask pass and the mask are gone.
            frames.set_outline(Some(Outline::default()), false);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            assert_eq!(steps(&frames), without);
            assert_eq!(frames.graph().plan().unwrap().textures().len(), textures);
        }
    }

    #[test]
    fn the_tone_mask_runs_only_on_the_hdr_path_while_a_material_keeps_its_display_color() {
        for (scene_color, gpu_culling) in [(format::RGBA16_FLOAT, true), (format::CANVAS, false)] {
            let mut frames = frame_graph(scene_color, Antialias::Msaa, gpu_culling, true);
            frames.sync(&[View::default()]);
            let mut list = DrawList::with_capacity(4096);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            let without = steps(&frames);

            frames.set_tone_mask(true);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            let names = steps(&frames);
            if scene_color == format::CANVAS {
                assert_eq!(
                    names, without,
                    "the 8-bit path applies the flag in the material's shader"
                );
                continue;
            }
            let tail: Vec<&str> = names[names.len() - 2..]
                .iter()
                .map(|step| step[0].as_str())
                .collect();
            assert_eq!(
                tail,
                ["OutlineMask", "FinalOutline"],
                "the final pass reads the mask that the tone view draws"
            );
            assert!(frames.tone_mask_draws());

            frames.set_tone_mask(false);
            frames
                .prepare(&mut list, (320, 180), RenderScale::FULL)
                .unwrap();
            assert_eq!(steps(&frames), without);
            assert!(!frames.tone_mask_draws());
        }

        // The two-step pass's first step applies the tone curve, so it reads the mask. A change of
        // the mask declares the passes again, and the plan that names the read always runs with
        // the pass that writes it.
        let mut frames = frame_graph(format::RGBA16_FLOAT, Antialias::Msaa, true, true);
        frames.sync(&[View::default()]);
        frames.set_scaling(true, RenderScale::FULL);
        let mut list = DrawList::with_capacity(4096);
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        frames.set_tone_mask(true);
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        assert!(frames.tone_mask_draws());
        frames.set_tone_mask(false);
        frames
            .prepare(&mut list, (320, 180), RenderScale::FULL)
            .unwrap();
        assert!(!frames.tone_mask_draws());
    }
}
