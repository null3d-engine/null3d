//! The render pipeline cache. A render pipeline is keyed by everything that sets it apart: its
//! template, its permutation bits, the vertex format of the meshes it draws, its target formats,
//! its sample count and its state flags. A frame builder asks its cache for the id of each pipeline
//! it draws with, by key, and the builder's next draw list creates each pipeline that the GPU does
//! not have yet, once. An id stays with its key while the builder lives, so layouts, bundles and
//! draw records keep their ids across rebuilds.
//!
//! A key has two parts. What a mesh and material pair decides is a [`DrawKey`]: the template of its
//! shading, the permutation bits of its features, its mesh's vertex format, its state flags and its
//! depth bias. Builders sort their buckets by it. What a pass decides is its [`PassTargets`]: the
//! formats and the sample count of its targets, and the permutation bits that it sets for every
//! pipeline in it.
//!
//! # The depth prepass
//!
//! With the depth prepass, the scene's opaque objects draw twice in each view's render pass. The
//! prepass draws their depth alone into the view's depth. The opaque pass then shades each object
//! only where its depth equals what the prepass left, which is the nearest surface, and writes no
//! depth. A pair whose depth the prepass cannot draw the same way stays out of the prepass and
//! shades as it would without it (see [`DrawKey::prepass`]).
//!
//! A mirror view draws no prepass. Its opaque pass draws the same builds, with pipelines that write
//! depth and keep the later of two surfaces at one depth, so its picture is the one that a prepass
//! gives ([`PipelineCache::alone`]).
//!
//! The test for equal depth needs both passes to give each pixel the same depth, to the last bit.
//! Each GPU path draws the prepass in the way that does so on it ([`Prepass`]).

use std::cell::Cell;

use null3d_core::frames::frame_after;
use null3d_gpu::drawlist::{DrawList, Op, format, permutation, state_flags, template};

use crate::frame::RecordError;

/// Everything that sets one render pipeline apart from another: the operands of
/// `CreateRenderPipeline` after the pipeline's id.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PipelineKey {
    /// The shader template (`template::*`).
    pub template: u32,
    /// The permutation bits (`permutation::*`), which pick the template's shader variant.
    pub permutation: u32,
    /// The vertex format (`vertex::*` bits) of the meshes that the pipeline draws.
    pub vertex_format: u32,
    /// The format of the color target, or `format::NONE` for a pipeline that draws depth only.
    pub color_format: u32,
    /// The format of the depth target, or `format::NONE` for a pipeline without depth.
    pub depth_format: u32,
    /// MSAA samples of the targets.
    pub samples: u32,
    /// The state flags (`state_flags::*`).
    pub state: u32,
    /// The depth bias.
    pub bias: DepthBias,
}

impl PipelineKey {
    /// True for a custom material's pipeline that draws an overlay's objects on the canvas: a
    /// material's build that ends the picture itself, where no depth is attached.
    fn on_overlay(&self) -> bool {
        self.template >= template::CUSTOM_FIRST
            && self.color_format == format::CANVAS
            && self.depth_format == format::NONE
            && self.permutation & permutation::TONE_MAP != 0
    }

    /// Whether the pipeline draws parallax, for one of a displaced material that can draw both ways.
    pub fn parallax(&self) -> Option<bool> {
        (template::is_standard_maps(self.template)
            && self.permutation & permutation::DISPLACEMENT != 0)
            .then_some(self.permutation & permutation::PARALLAX != 0)
    }

    /// How many features of the lights apart this key and `other` are, where both draw the same lit
    /// objects: whether they read the shadow maps, read the clouds' shadows alone, and shade area
    /// lights. `None` for keys that differ in anything else, or that no light shades.
    fn lights_apart(&self, other: &Self) -> Option<u32> {
        let builds = permutation::RECEIVE_SHADOWS | permutation::AREA_LIGHTS;
        let states = state_flags::CLOUD_SHADOWS_ONLY;
        let (bits, state) = (
            self.permutation ^ other.permutation,
            self.state ^ other.state,
        );
        let same = Self {
            permutation: other.permutation,
            state: other.state,
            ..*self
        } == *other;
        ((self.reflects_lights() || self.template == template::LINE_LIT)
            && same
            && bits & !builds == 0
            && state & !states == 0)
            .then(|| bits.count_ones() + state.count_ones())
    }

    /// True for a pipeline that shades its objects with the lights, so shadows can fall on them:
    /// one of a lit pair, also in the skin pass, the moment layer and a depth pass that draws with
    /// the pair's own template.
    fn reflects_lights(&self) -> bool {
        let apart = permutation::CASTER | permutation::MOTION | permutation::PICK;
        self.permutation & apart == 0
            && (crate::debug_view::shades_with_lights(self.template)
                || matches!(
                    self.template,
                    template::SUBSURFACE
                        | template::SUBSURFACE_MAPS
                        | template::MOMENT_LIT
                        | template::MOMENT_STANDARD_MAPS
                ))
    }

    /// The operands of `CreateRenderPipeline` that create this key's pipeline under `id`.
    pub const fn operands(&self, id: u32) -> [u32; 10] {
        [
            id,
            self.template,
            self.permutation,
            self.color_format,
            self.depth_format,
            self.samples,
            self.state,
            self.vertex_format,
            self.bias.constant as u32,
            self.bias.slope_bits,
        ]
    }
}

/// A pipeline's depth bias as the draw list holds it, in reversed depth: a positive bias moves a
/// surface toward the camera. The constant counts the depth target's smallest steps, and the
/// slope scale multiplies the surface's depth slope. The slope scale is kept as its bits, so keys
/// compare exactly.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DepthBias {
    pub constant: i32,
    pub slope_bits: u32,
}

impl DepthBias {
    /// No bias.
    pub const NONE: DepthBias = DepthBias {
        constant: 0,
        slope_bits: 0,
    };

    /// The bias of three.js's `polygonOffset` with a factor of `slope_scale` and `constant`
    /// units, whose positive values push a surface away from the camera. The constant rounds to a
    /// whole number of steps, as WebGPU takes it, and stops at the ends of the 32-bit integers that
    /// WebGPU's bias takes. So a constant of any size keeps its direction.
    pub fn from_polygon_offset(constant: f32, slope_scale: f32) -> Self {
        Self {
            constant: (constant.round() as i32).saturating_neg(),
            slope_bits: (-slope_scale + 0.0).to_bits(),
        }
    }
}

/// What a pass draws into, which every pipeline in the pass shares: the formats and the sample
/// count of its targets, and the permutation bits that the pass sets, such as the draw index where
/// WebGL2 draws with multi-draw. `mask_format` is the format of the depth prepass's surface term,
/// the bounce light's diffuse share, or [`format::NONE`] while no prepass writes one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PassTargets {
    pub color_format: u32,
    pub depth_format: u32,
    pub samples: u32,
    pub permutation: u32,
    pub mask_format: u32,
}

impl PassTargets {
    /// The same targets for a shader that reads no draw index, such as a pass's own triangles or
    /// lines: of the pass's bits, only tone mapping on the 8-bit path stays, as scene shaders
    /// apply it.
    pub(crate) const fn tone_map_only(self) -> PassTargets {
        PassTargets {
            permutation: self.permutation & permutation::TONE_MAP,
            ..self
        }
    }

    /// The same targets for the depth template, which writes no color: of the pass's bits, only
    /// the draw index stays.
    pub(crate) const fn depth_only(self) -> PassTargets {
        PassTargets {
            permutation: self.permutation & permutation::DRAW_INDEX,
            ..self
        }
    }

    /// The targets of the depth prepass before this pass: its color is the surface term where the
    /// prepass writes one.
    pub(crate) const fn prepass(self) -> PassTargets {
        PassTargets {
            color_format: if self.mask_format == format::NONE {
                self.color_format
            } else {
                self.mask_format
            },
            ..self
        }
    }

    /// The occluders' pass of occlusion culling: the depth target alone, with one sample, whatever
    /// the scene's samples.
    pub(crate) const fn occluder_depth(self) -> PassTargets {
        PassTargets {
            color_format: format::NONE,
            samples: 1,
            mask_format: format::NONE,
            ..self.depth_only()
        }
    }
}

/// How a frame builder draws the depth of opaque pairs before the pass that shades them, if at all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Prepass {
    /// No such pass.
    Off,
    /// With the depth template's prepass build, which computes each position with the same steps
    /// as the shading templates. Every template marks its position invariant, and on WebGPU that
    /// gives both programs the same depth.
    DepthTemplate,
    /// With the shading pipeline's own build and the `PREPASS` bit, which the WebGL2 backend draws
    /// with that build's vertex shader and a fragment shader that writes nothing. On WebGL2, two
    /// programs whose positions take the same steps can still give different depths, although
    /// both mark the position invariant: ANGLE on Metal did so in Chrome on a Mac. Two programs
    /// with the same vertex shader gave the same depths.
    OwnVertexShader,
}

impl Prepass {
    /// This way of drawing the prepass when `on`, else none.
    pub const fn if_on(self, on: bool) -> Prepass {
        if on { self } else { Prepass::Off }
    }
}

/// How a pair's depth can draw, as its material's WGSL says. The default says nothing, as for a
/// material of the engine's own, or a whole shader of the sketch's.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct CustomDepth {
    /// The WGSL names its mask, so the material has a prepass build that tests it. A pair of one of
    /// the engine's own templates that drops fragments has one too ([`DrawKey::cuts_in_prepass`]).
    pub cuts_mask: bool,
    /// The material builds into the engine's template and declares no vertex offset, so its vertex
    /// shader places each vertex as the depth template does.
    pub keeps_vertices: bool,
}

/// What a mesh and material pair decides about the pipeline that draws it: the template of the
/// material's shading, the permutation bits of the pair's features, the mesh's vertex format, and
/// the material's state flags and depth bias. Its order is the order in which builders sort their
/// buckets.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct DrawKey {
    pub template: u32,
    pub permutation: u32,
    pub vertex_format: u32,
    pub state: u32,
    pub bias: DepthBias,
}

impl DrawKey {
    /// True when the pair blends over what lies behind it.
    pub const fn blends(self) -> bool {
        self.state & state_flags::BLEND != 0
    }

    /// True when the pair lets light through: its shader samples the copy of the opaque objects'
    /// color behind it.
    pub const fn transmits(self) -> bool {
        self.permutation & permutation::TRANSMISSION != 0
    }

    /// True when the pair draws back to front in the transparent pass, after the opaque objects:
    /// it blends, or it lets light through. A decal blends, but draws in the decal pass instead.
    pub const fn sorts(self) -> bool {
        (self.blends() || self.transmits()) && !self.decal()
    }

    /// True for a decal's pair: the box of its object projects the material onto the surfaces
    /// inside it, in the decal pass after the camera's opaque pass. Such a pair draws in no other
    /// pass: it casts no shadow, has no depth and no outline.
    pub const fn decal(self) -> bool {
        self.template == template::DECAL || self.template == template::DECAL_MAPS
    }

    /// True when the pair leaves the opaque buckets for a pass that culls and orders its rows on
    /// the job workers: the transparent pass or the decal pass.
    pub const fn leaves_opaque(self) -> bool {
        self.sorts() || self.decal()
    }

    /// True when the pair writes depth wherever it draws, so a background drawn after the opaque
    /// objects leaves its pixels alone.
    pub const fn writes_depth(self) -> bool {
        self.state & (state_flags::NO_DEPTH_WRITE | state_flags::NO_DEPTH_TEST) == 0
    }

    /// The key of the pipeline that draws the pair's depth in the depth prepass with the depth
    /// template ([`Prepass::DepthTemplate`]), or `None` when the pair stays out of the prepass. The
    /// depth template places the vertices of the engine's templates as they do, with the same faces
    /// and depth bias. The prepass cannot follow a pair that blends, discards fragments by their
    /// alpha or by a fading level of detail's dither, lets light through, skips the depth test or
    /// depth writes, or has a line material, whose fragment shader cuts out round ends and dashes.
    /// A pair that draws its own depth ([`DrawKey::draws_own_depth`]) takes only the key's faces and
    /// state, and draws with its own vertex shader. A custom shader that discards pixels or writes
    /// its own depth stays out too, which the key does not say: the builders ask
    /// [`crate::materials::Shading::shapes_depth`].
    pub const fn prepass(self) -> Option<DrawKey> {
        let unfit = state_flags::BLEND
            | state_flags::LINE_LIST
            | state_flags::NO_DEPTH_WRITE
            | state_flags::NO_DEPTH_TEST;
        if self.state & unfit != 0
            || self.permutation
                & (permutation::ALPHA_MASK | permutation::TRANSMISSION | permutation::LOD_FADE)
                != 0
            || self.template == template::LINE
            || self.template == template::LINE_LIT
        {
            return None;
        }
        let faces = state_flags::CULL_NONE | state_flags::CULL_FRONT | state_flags::MIRRORED;
        let kept = permutation::SKIN | permutation::INSTANCE_INDEX | permutation::CARDS;
        Some(DrawKey {
            template: template::SHADOW_DEPTH,
            permutation: permutation::PREPASS | (self.permutation & kept),
            vertex_format: self.vertex_format,
            state: (self.state & faces) | state_flags::NO_COLOR_WRITE,
            bias: self.bias,
        })
    }

    /// True for a masked pair whose own template's build can draw its depth in the camera's depth
    /// prepass: a custom material that places its own vertices and names the mask that its shader
    /// tests. The build keeps a fragment only where the mask keeps every sample of it, so the depth
    /// it writes never hides a surface that the opaque pass draws. On WebGPU the material's prepass
    /// build draws it, and on WebGL2 the mask entry of its shading build. A pair that blends, skips
    /// the depth test or write, draws lines or lets light through stays out.
    pub const fn mask_prepass_fits(self) -> bool {
        self.template >= template::CUSTOM_FIRST
            && self.permutation & permutation::ALPHA_MASK != 0
            && self.cutout_prepass_state_fits()
    }

    /// True for a pair of one of the engine's own mesh templates, the standard and basic materials
    /// with and without their maps, that drops fragments by its mask or by its level fade's dither.
    /// The pair draws its depth with the mask entry of the very build that shades it, on both GPU
    /// paths: the same vertices, the same relief and the same alpha test, so the two drop the same
    /// fragments, and the prepass needs no build that the scene does not already load.
    pub const fn builtin_cutout_prepass_fits(self) -> bool {
        matches!(
            self.template,
            template::INSTANCED_LIT
                | template::INSTANCED_STANDARD_MAPS
                | template::INSTANCED_LIT_LOOKUP
                | template::INSTANCED_STANDARD_MAPS_LOOKUP
                | template::INSTANCED_UNLIT
                | template::INSTANCED_UNLIT_MAP
        ) && self.permutation & (permutation::ALPHA_MASK | permutation::LOD_FADE) != 0
            && self.cutout_prepass_state_fits()
    }

    /// True for a scene pair that drops fragments and draws its depth in the camera's prepass with
    /// a build that drops the same ones: a masked or fading pair of one of the engine's own mesh
    /// templates, or a masked custom material whose WGSL names its mask (`names_mask`).
    pub const fn cuts_in_prepass(self, names_mask: bool) -> bool {
        self.builtin_cutout_prepass_fits() || (self.mask_prepass_fits() && names_mask)
    }

    /// True for a pair that drops fragments, which the camera's depth prepass can follow without
    /// changing the image: it does not blend, draw lines, skip the depth test or write, let light
    /// through, or join the weighted layer.
    const fn cutout_prepass_state_fits(self) -> bool {
        self.permutation & (permutation::TRANSMISSION | permutation::WEIGHTED) == 0
            && self.state
                & (state_flags::BLEND
                    | state_flags::LINE_LIST
                    | state_flags::NO_DEPTH_WRITE
                    | state_flags::NO_DEPTH_TEST)
                == 0
    }

    /// True for a pair of the engine's own templates that a displacement map moves.
    pub const fn displaces(self) -> bool {
        self.template < template::CUSTOM_FIRST && self.permutation & permutation::DISPLACEMENT != 0
    }

    /// True for a pair whose template may place its vertices in a way that the depth template does
    /// not follow: a custom material, whose vertex offset may move them, a displaced standard
    /// material, or a sprite material, whose quads turn to face the camera. The key alone does not
    /// tell a custom material that keeps its vertices from one that moves them:
    /// [`DrawKey::draws_own_depth`] does, with what the material's WGSL says.
    pub const fn places_own_vertices(self) -> bool {
        self.template >= template::CUSTOM_FIRST
            || self.permutation & permutation::DISPLACEMENT != 0
            || self.template == template::SPRITE
            || self.template == template::SPRITE_MAP
    }

    /// True for a pair whose depth only its own vertex shader draws where its surface lies, so the
    /// prepass and the occluders' pass draw it with its own template's build on every path, as
    /// WebGL2 draws every pair ([`Prepass::OwnVertexShader`]). A pair that places its own vertices
    /// draws so, apart from a custom material that keeps them (`custom`): its vertex shader finds
    /// the position with the same library functions, in the same order, as the depth template's,
    /// and both mark it invariant, so WebGPU gives both the same depth, as it does for the engine's
    /// own mesh templates (D-43). A masked pair still draws its own, whose build tests the mask
    /// ([`DrawKey::mask_prepass_fits`]), and so does an engine template's pair that drops fragments
    /// ([`DrawKey::builtin_cutout_prepass_fits`]).
    pub const fn draws_own_depth(self, custom: CustomDepth) -> bool {
        self.builtin_cutout_prepass_fits()
            || self.places_own_vertices()
                && !(custom.keeps_vertices
                    && self.template >= template::CUSTOM_FIRST
                    && self.permutation
                        & (permutation::DISPLACEMENT
                            | permutation::CARDS
                            | permutation::ALPHA_MASK)
                        == 0)
    }

    /// True for a pipeline that drops the faces of one side, so a mesh that its transform mirrors
    /// needs the mark of [`DrawKey::with_mirror`]. Lines have no faces.
    pub const fn culls_faces(self) -> bool {
        self.state & (state_flags::CULL_NONE | state_flags::LINE_LIST) == 0
    }

    /// The same key with the mark of a mesh whose transform mirrors it on or off: with it, the
    /// backend swaps which faces the cull mode keeps.
    pub const fn with_mirror(self, mirrored: bool) -> DrawKey {
        let plain = self.state & !state_flags::MIRRORED;
        DrawKey {
            state: if mirrored {
                plain | state_flags::MIRRORED
            } else {
                plain
            },
            ..self
        }
    }

    /// True for a pair that blends and culls no faces, whose transparent draws can show its back
    /// faces through its front faces: a mesh template's, not a sprite's or a line's, which face
    /// the camera, nor a debug view's.
    pub const fn blends_both_faces(self) -> bool {
        self.blends()
            && self.state & state_flags::CULL_NONE != 0
            && !matches!(
                self.template,
                template::SPRITE
                    | template::SPRITE_MAP
                    | template::OVERLAY_SPRITE
                    | template::OVERLAY_SPRITE_MAP
                    | template::LINE
                    | template::LINE_LIT
                    | template::PARTICLE
                    | template::PARTICLE_MAP
                    | template::PARTICLE_LIT
                    | template::PARTICLE_LIT_MAP
                    | template::PARTICLE_STRIP
                    | template::PARTICLE_STRIP_LIT
                    | template::DEBUG_VIEW
            )
    }

    /// The pair's key with only its back faces, or only its front faces when `front`, which a
    /// double-sided pair that blends draws one after the other, as three.js does. Back faces light
    /// as the double-sided pair's do.
    pub const fn faces(self, front: bool) -> DrawKey {
        let culled = if front { 0 } else { state_flags::CULL_FRONT };
        DrawKey {
            state: (self.state & !(state_flags::CULL_NONE | state_flags::CULL_FRONT)) | culled,
            ..self
        }
    }

    /// The key of the pipeline that draws the pair in the camera's weighted layer (see
    /// [`crate::weighted`]): the build that writes the weighted color sum and the coverage, which
    /// both add into their targets, so the order of draws does not matter. It writes no depth, and
    /// a double-sided pair draws both faces in one draw. It lets no light through a thin surface,
    /// and leaves out the output transform, which the composite applies on the 8-bit path.
    pub const fn weighted(self) -> DrawKey {
        DrawKey {
            permutation: (self.permutation & !(permutation::TRANSLUCENCY | permutation::TONE_MAP))
                | permutation::WEIGHTED,
            state: (self.state & !state_flags::BLEND)
                | state_flags::BLEND_ADDITIVE
                | state_flags::NO_DEPTH_WRITE,
            ..self
        }
    }

    /// The key of the pipeline that draws the pair's object where the lit templates shade area
    /// lights. Every other template keeps its key: a custom material's builds always hold the area
    /// lights' code, so they never take the bit.
    pub const fn lit_by_areas(self) -> DrawKey {
        if template::is_standard_lit(self.template) || self.template == template::LINE_LIT {
            DrawKey {
                permutation: self.permutation | permutation::AREA_LIGHTS,
                ..self
            }
        } else {
            self
        }
    }

    /// The key of the pipeline that draws the pair's object in the frame's shadows. `receives` says
    /// whether the objects' shadows fall on it, and `clouds` whether the sky's clouds cast shadows,
    /// which fall on everything that the lights shade. A pair that the lights leave alone keeps its
    /// key.
    pub const fn shadowed(self, receives: bool, clouds: bool) -> DrawKey {
        if !(receives || clouds) || !crate::debug_view::shades_with_lights(self.template) {
            return self;
        }
        let state = if receives {
            self.state
        } else {
            self.state | state_flags::CLOUD_SHADOWS_ONLY
        };
        DrawKey {
            permutation: self.permutation | permutation::RECEIVE_SHADOWS,
            state,
            ..self
        }
    }

    /// The key of the pipeline that draws the pair on an overlay (see [`crate::overlay`]), over
    /// the finished picture on the canvas, or `None` for a pair that an overlay does not draw: one
    /// whose template takes the scene's light, its depth or what lies behind it. The engine's
    /// unlit templates have builds of their own, which the overlay loads on first use. A custom
    /// material draws with the builds that write display color, which it has for the 8-bit path.
    ///
    /// The canvas has one sample and no depth, so the pair tests and writes none, and a mask cuts
    /// at its cutoff, also where the material asks for the alpha hash or for coverage.
    pub const fn overlay(self) -> Option<DrawKey> {
        let values = permutation::VERTEX_COLOR | permutation::ALPHA_MASK | permutation::ROW_VALUES;
        let (template, permutation) = match self.template {
            template::INSTANCED_UNLIT => (template::OVERLAY_UNLIT, self.permutation & values),
            template::INSTANCED_UNLIT_MAP => {
                (template::OVERLAY_UNLIT_MAP, self.permutation & values)
            }
            template::SPRITE => (
                template::OVERLAY_SPRITE,
                self.permutation & permutation::ALPHA_MASK,
            ),
            template::SPRITE_MAP => (
                template::OVERLAY_SPRITE_MAP,
                self.permutation & permutation::ALPHA_MASK,
            ),
            custom if custom >= template::CUSTOM_FIRST && !self.transmits() => {
                (custom, self.permutation & values | permutation::TONE_MAP)
            }
            _ => return None,
        };
        let kept = state_flags::BLEND
            | state_flags::CULL_NONE
            | state_flags::CULL_FRONT
            | state_flags::MIRRORED
            | state_flags::LINE_LIST
            | state_flags::NO_COLOR_WRITE;
        Some(DrawKey {
            template,
            permutation,
            vertex_format: self.vertex_format,
            state: (self.state & kept) | state_flags::NO_DEPTH_TEST | state_flags::NO_DEPTH_WRITE,
            bias: DepthBias::NONE,
        })
    }

    /// The state of `depth`, the pair's depth key, for a pipeline that draws the depth with the pair's
    /// own template. It keeps the mark of a pair that takes the clouds' shadows alone, as the pipeline
    /// that shades the pair does.
    const fn own_depth_state(self, depth: DrawKey) -> u32 {
        depth.state | (self.state & state_flags::CLOUD_SHADOWS_ONLY)
    }

    /// True for a pair that the objects' shadows fall on.
    pub const fn receives_objects(self) -> bool {
        self.permutation & permutation::RECEIVE_SHADOWS != 0
            && self.state & state_flags::CLOUD_SHADOWS_ONLY == 0
    }

    /// The permutation bits that the moment layer's builds carry for a pair of `template`, or 0
    /// for a template that has none. A pair whose key holds any other bit keeps the transparent
    /// pass's sort: the moment layer has no build for it, and a shader build cannot be asked for
    /// one that it does not make (decision record D-261).
    pub const fn moment_bits(template: u32) -> u32 {
        let lit = permutation::TONE_MAP
            | permutation::VERTEX_COLOR
            | permutation::RECEIVE_SHADOWS
            | permutation::AREA_LIGHTS
            | permutation::SKIN
            | permutation::MORPH
            | permutation::DRAW_INDEX
            | permutation::ROW_VALUES
            | permutation::TRANSLUCENCY;
        match template {
            template::INSTANCED_LIT | template::INSTANCED_LIT_LOOKUP => lit,
            template::INSTANCED_STANDARD_MAPS | template::INSTANCED_STANDARD_MAPS_LOOKUP => {
                lit | permutation::DISPLACEMENT
            }
            template::INSTANCED_UNLIT | template::INSTANCED_UNLIT_MAP => {
                permutation::TONE_MAP
                    | permutation::VERTEX_COLOR
                    | permutation::SKIN
                    | permutation::MORPH
                    | permutation::DRAW_INDEX
                    | permutation::ROW_VALUES
            }
            template::SPRITE | template::SPRITE_MAP => {
                permutation::TONE_MAP | permutation::DRAW_INDEX
            }
            _ => 0,
        }
    }

    /// True for a pair that the moment layer draws: a blended pair of a template that has moment
    /// builds, whose key holds only the bits that those builds carry. A double-sided pair draws
    /// both faces in one draw, and a pair that lets light through, tests no depth or blends
    /// additively or by multiplication keeps the sort. The layer's builds leave out the output
    /// transform, which the composite applies on the 8-bit path.
    pub const fn moment_drawn(self) -> bool {
        let bits = Self::moment_bits(self.template);
        bits != 0
            && self.blends()
            && !self.transmits()
            && self.permutation & !bits == 0
            && self.state & state_flags::NO_DEPTH_TEST == 0
            && self.state & (state_flags::BLEND & !state_flags::BLEND_NORMAL) == 0
    }

    /// The key of the pipeline that writes a pair of [`Self::moment_drawn`] into the moment layer's
    /// moment store (see [`crate::moment`]): four power moments of the fragment's optical depth,
    /// which add into the target, so the order of the draws does not matter. It uses the outline
    /// mask's permutation value, which no template with a moment build lists otherwise, so its
    /// builds load with the moment layer alone. It writes no depth, and a double-sided pair draws
    /// both faces in one draw.
    pub const fn moment(self) -> DrawKey {
        DrawKey {
            permutation: (self.permutation
                & Self::moment_bits(self.template)
                & !permutation::TONE_MAP)
                | permutation::OUTLINE_VISIBLE,
            state: (self.state & !state_flags::BLEND)
                | state_flags::BLEND_ADDITIVE
                | state_flags::NO_DEPTH_WRITE,
            ..self
        }
    }

    /// The key of the pipeline that draws the same pair again into the moment layer's colour sum,
    /// from the moment store's transmittance at the fragment's own depth. Its template is the
    /// template's own moment colour template, a shader entry of its own (decision record D-261).
    pub const fn moment_colour(self) -> DrawKey {
        DrawKey {
            template: template::moment_colour(self.template),
            permutation: self.permutation
                & Self::moment_bits(self.template)
                & !permutation::TONE_MAP,
            state: (self.state & !state_flags::BLEND)
                | state_flags::BLEND_ADDITIVE
                | state_flags::NO_DEPTH_WRITE,
            ..self
        }
    }

    /// True for a pair whose template has WebGPU builds that read each instance by index from
    /// storage buffers ([`permutation::INSTANCE_INDEX`]): the engine's templates that the culling
    /// shader draws, apart from those that only tests and development builds draw. Custom
    /// materials, sprites, lines and meshes skinned in the vertex shader read the culling shader's
    /// copies.
    pub const fn reads_index(self) -> bool {
        permutation::buildable(self.permutation | permutation::INSTANCE_INDEX)
            && matches!(
                self.template,
                template::INSTANCED_LIT
                    | template::INSTANCED_STANDARD_MAPS
                    | template::INSTANCED_LIT_LOOKUP
                    | template::INSTANCED_STANDARD_MAPS_LOOKUP
                    | template::INSTANCED_UNLIT
                    | template::INSTANCED_UNLIT_MAP
                    | template::SHADOW_DEPTH
                    | template::OUTLINE_MASK
            )
    }

    /// The same key with the build that reads each instance by index.
    pub const fn by_index(self) -> DrawKey {
        DrawKey {
            permutation: self.permutation | permutation::INSTANCE_INDEX,
            ..self
        }
    }

    /// The key of the pipeline that shades the pair after the depth prepass drew its depth: it
    /// draws only where its depth equals the target's, and writes none.
    pub const fn after_prepass(self) -> DrawKey {
        DrawKey {
            state: self.state | state_flags::DEPTH_EQUAL | state_flags::NO_DEPTH_WRITE,
            ..self
        }
    }

    /// The key of the pipeline that draws the pair in a pass with these targets. A masked pair
    /// with alpha to coverage fades its alpha ([`permutation::ALPHA_COVERAGE`]) where the targets
    /// have more than one sample, and tests it as a plain mask where they have one. A target
    /// without alpha cannot turn alpha into coverage, so there the shader writes the coverage
    /// itself ([`permutation::SAMPLE_MASK`]).
    pub const fn in_pass(self, targets: PassTargets) -> PipelineKey {
        let mut permutation = self.permutation | targets.permutation;
        let mut state = self.state;
        if state & state_flags::ALPHA_TO_COVERAGE != 0 {
            state &= !state_flags::ALPHA_TO_COVERAGE;
            if targets.samples > 1 && permutation & permutation::ALPHA_MASK != 0 {
                permutation |= permutation::ALPHA_COVERAGE;
                if format::covers_by_alpha(targets.color_format) {
                    state |= state_flags::ALPHA_TO_COVERAGE;
                } else {
                    permutation |= permutation::SAMPLE_MASK;
                }
            }
        }
        PipelineKey {
            template: self.template,
            permutation,
            vertex_format: self.vertex_format,
            color_format: targets.color_format,
            depth_format: targets.depth_format,
            samples: targets.samples,
            state,
            bias: self.bias,
        }
    }
}

/// True when a pipeline that the list of frame `created` made is built, for a builder whose thread
/// that draws last drew every pipeline built in frame `pipelines_built`: `created` is that frame or
/// one before it. Frames compare by their order around the count, which goes round.
pub fn built_by(created: u32, pipelines_built: u32) -> bool {
    !frame_after(created, pipelines_built)
}

/// True when the thread that draws has built the pipelines that frame `created` made, or has not
/// drawn a frame yet: until it has drawn one, each frame waits for its pipelines, so every pipeline
/// draws then. A held scene records every frame before the thread that draws draws one, so no held
/// frame needs work kept back for that alone.
pub fn built_by_or_first(created: u32, pipelines_built: u32) -> bool {
    pipelines_built == 0 || built_by(created, pipelines_built)
}

/// True when a pipeline of `template` reads the frame's clock from the frame's values: the physical
/// sky, whose stars twinkle, and every custom material, whose shaders may read the time. The
/// still-camera comparison leaves the clock out (see [`crate::still`]), so a frame that draws with
/// such a pipeline must not read as still: its image changes with the clock alone.
pub fn reads_frame_clock(template: u32) -> bool {
    template == template::BACKGROUND_ATMOSPHERE
        || template == template::BACKGROUND_ATMOSPHERE_STARS
        || template == template::DEBUG_LIT_CHANNEL
        || template == template::DEBUG_LIT_CHANNEL_MAPS
        || template >= template::CUSTOM_FIRST
}

/// What the current frame may take for built, where frames build the pipelines of another quality
/// preset ahead. Once such a build stalled a frame, the thread that draws holds each pipeline that
/// only those frames created, until a frame of the scene creates it again.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BuildsAhead {
    /// The frame builds another preset ahead, and draws nothing.
    pub ahead: bool,
    /// The builds ahead stall the frames, so the thread that draws holds them.
    pub stalled: bool,
}

/// What a builder knows of a compute pipeline that it creates outside the [`PipelineCache`].
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct Created {
    /// The frame whose list created it last.
    frame: Option<u32>,
    /// Only frames that build ahead asked for it so far.
    ahead: bool,
}

impl Created {
    /// True when the list of `frame` must create the pipeline: the GPU lacks it, or only frames
    /// that build ahead created it, and the thread that draws may hold it. Call it in each frame
    /// that wants the pipeline.
    pub fn wanted(&mut self, frame: u32, builds: BuildsAhead, pipelines_built: u32) -> bool {
        let Some(created) = self.frame else {
            self.frame = Some(frame);
            self.ahead = builds.ahead;
            return true;
        };
        if !self.ahead || builds.ahead {
            return false;
        }
        if builds.stalled {
            self.frame = Some(frame);
            self.ahead = false;
            return true;
        }
        self.ahead = !built_by(created, pipelines_built);
        false
    }

    /// True once the pipeline is created.
    pub fn made(&self) -> bool {
        self.frame.is_some()
    }

    /// True when a list of the scene created the pipeline in frame `frame` or before.
    pub fn made_by(&self, frame: u32) -> bool {
        !self.ahead && self.frame.is_some_and(|created| built_by(created, frame))
    }

    /// True once the pipeline works, as [`PipelineCache::built`] says of a render pipeline.
    pub fn built(&self, builds: BuildsAhead, pipelines_built: u32) -> bool {
        !(self.ahead && builds.stalled)
            && self
                .frame
                .is_some_and(|frame| built_by_or_first(frame, pipelines_built))
    }
}

/// Who asked for a render pipeline that the GPU has.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Asker {
    /// A frame of the scene.
    Scene,
    /// Only frames that build ahead.
    Ahead,
    /// A frame of the scene, for one that the thread that draws may hold, so the next list of such
    /// a frame creates it again.
    Again,
}

/// The render pipelines that a frame builder draws with, by key. Ids count from 1 in the order in
/// which keys first come, and the GPU has the pipelines of the first `created` keys.
#[derive(Debug, Default)]
pub struct PipelineCache {
    keys: Vec<PipelineKey>,
    created: usize,
    /// The frame whose list created each pipeline that the GPU has, by id - 1.
    created_in: Vec<u32>,
    /// Who asked for each pipeline that the GPU has, by id - 1.
    askers: Vec<Cell<Asker>>,
    /// True while a pipeline waits for its second creation.
    again: Cell<bool>,
    /// True while a list that built ahead created a pipeline that the layouts may hold the id of,
    /// and the layouts have not asked for their pipelines since the builds stalled.
    relist: bool,
    /// What the current frame may take for built.
    builds: BuildsAhead,
    /// The ids of created pipelines that the cache released, which the next list destroys.
    released: Vec<u32>,
    /// The shader builds, by template and permutation, that the thread that draws cannot make, as
    /// their file did not load. A pipeline of one draws nothing.
    lost: Vec<(u32, u32)>,
    /// True when a build was lost since [`Self::take_lost`] last looked.
    more_lost: bool,
    /// The frame whose list created the newest render or compute pipeline that the GPU has, or none
    /// before the first.
    newest: Option<u32>,
    /// The ids given out since [`Self::note_ids`], while one looks for them.
    noted: Option<Vec<u32>>,
}

/// A pipeline that its owner keeps, with the key that it asked for.
pub(crate) type KeptPipeline = Option<(PipelineKey, u32)>;

/// The template of a released key, which no pipeline has, so no key asks for it again.
const RELEASED: u32 = u32::MAX;

impl PipelineCache {
    /// Says what the frame that starts may take for built.
    pub fn set_builds_ahead(&mut self, builds: BuildsAhead) {
        self.builds = builds;
    }

    /// What the current frame may take for built.
    pub(crate) fn builds_ahead(&self) -> BuildsAhead {
        self.builds
    }

    /// True when the thread that draws may hold the pipeline at `index`, as only frames that build
    /// ahead asked for it and such builds stall. A frame of the scene that wants it then has the
    /// next list create it again, which starts its build.
    fn held(&self, index: usize) -> bool {
        if !self.builds.stalled {
            return false;
        }
        let Some(asker) = self.askers.get(index) else {
            return false;
        };
        if asker.get() == Asker::Ahead && !self.builds.ahead {
            asker.set(Asker::Again);
            self.again.set(true);
        }
        asker.get() != Asker::Scene
    }

    /// The id of a key's pipeline. The next [`PipelineCache::create_new`] creates a new key's
    /// pipeline.
    ///
    /// Where the shader's build of `key` is lost, the objects keep the pipeline that drew them under
    /// other lights, if the cache holds one, so they stay on the screen.
    pub fn id(&mut self, key: PipelineKey) -> u32 {
        let id = self.kept_id(key).unwrap_or_else(|| self.own_id(key));
        self.held(id as usize - 1);
        if let Some(noted) = &mut self.noted {
            noted.push(id);
        }
        id
    }

    /// The id of the pipeline that stands in for `key`, whose shader's build is lost: the one with the
    /// most of its lights.
    fn kept_id(&self, key: PipelineKey) -> Option<u32> {
        if !self.loses(&key) {
            return None;
        }
        let others = self.keys.iter().zip(1..);
        others
            .filter(|(other, _)| !self.loses(other))
            .filter_map(|(other, id)| Some((key.lights_apart(other)?, id)))
            .min()
            .map(|(_, id)| id)
    }

    /// True when the shader's build of `key` is lost.
    fn loses(&self, key: &PipelineKey) -> bool {
        !self.lost.is_empty() && self.lost.contains(&(key.template, key.permutation))
    }

    /// The keys whose shader's build is lost, and that no other pipeline stands in for.
    pub fn unanswered(&self) -> impl Iterator<Item = &PipelineKey> {
        self.keys
            .iter()
            .filter(|&&key| self.loses(&key) && self.kept_id(key).is_none())
    }

    /// Notes each id that the cache gives out from here on, until [`Self::take_noted`].
    pub fn note_ids(&mut self) {
        self.noted = Some(Vec::new());
    }

    /// The ids given out since [`Self::note_ids`], each once.
    pub fn take_noted(&mut self) -> Vec<u32> {
        let mut ids = self.noted.take().unwrap_or_default();
        ids.sort_unstable();
        ids.dedup();
        ids
    }

    fn own_id(&mut self, key: PipelineKey) -> u32 {
        let index = match self.keys.iter().position(|&k| k == key) {
            Some(index) => index,
            None => {
                self.keys.push(key);
                self.keys.len() - 1
            }
        };
        index as u32 + 1
    }

    /// The id of a key's pipeline, which `slot` keeps, so an owner that asks for the same key in
    /// every frame compares no other key. A slot asks again when its key changed, or when
    /// [`PipelineCache::release`] took its pipeline.
    pub(crate) fn keep(&mut self, slot: &mut KeptPipeline, key: PipelineKey) -> u32 {
        self.drop_other(slot, key);
        slot.get_or_insert_with(|| (key, self.id(key))).1
    }

    /// Empties `slot` unless it keeps the pipeline of `key` and the cache still holds that one. An
    /// owner that cannot ask for its pipeline yet calls it, so nothing draws with one that is gone
    /// or that belonged to another key.
    pub(crate) fn drop_other(&self, slot: &mut KeptPipeline, key: PipelineKey) {
        if slot.is_some_and(|(asked, id)| asked != key || self.keys[id as usize - 1] != key) {
            *slot = None;
        }
    }

    /// Records the creation of every pipeline that the GPU does not have yet, in id order, in the
    /// list of `frame`, and returns how many it recorded. A frame of the scene also creates each
    /// pipeline again that it wants and that the thread that draws may hold.
    pub fn create_new(&mut self, list: &mut DrawList, frame: u32) -> Result<usize, RecordError> {
        let mut count = 0;
        if self.again.get() && !self.builds.ahead {
            self.again.set(false);
            for (index, asker) in self.askers.iter().enumerate() {
                if asker.get() != Asker::Again {
                    continue;
                }
                asker.set(Asker::Scene);
                if self.keys[index].template == RELEASED {
                    continue;
                }
                list.push(
                    Op::CreateRenderPipeline,
                    &self.keys[index].operands(index as u32 + 1),
                )?;
                self.created_in[index] = frame;
                count += 1;
            }
        }
        let asker = if self.builds.ahead {
            Asker::Ahead
        } else {
            Asker::Scene
        };
        while let Some(key) = self.keys.get(self.created) {
            if key.template != RELEASED {
                list.push(
                    Op::CreateRenderPipeline,
                    &key.operands(self.created as u32 + 1),
                )?;
                count += 1;
            }
            match self.created_in.get_mut(self.created) {
                Some(created_in) => *created_in = frame,
                None => self.created_in.push(frame),
            }
            match self.askers.get(self.created) {
                Some(slot) => slot.set(asker),
                None => self.askers.push(Cell::new(asker)),
            }
            self.relist |= self.builds.ahead;
            self.created += 1;
        }
        // After the creations, which the thread that draws starts before the rest of the list.
        for id in self.released.drain(..) {
            list.push(Op::DestroyPipeline, &[id])?;
        }
        Ok(count)
    }

    /// Releases every pipeline of each template that `unused` names, such as a custom material's
    /// whose last material was destroyed. The next list destroys the ones the GPU has. Their ids
    /// are not given out again, so a list that a capture replays never names another pipeline
    /// under them; a template that comes back gets new ids.
    pub fn release(&mut self, unused: impl Fn(u32) -> bool) {
        for (index, key) in self.keys.iter_mut().enumerate() {
            if key.template == RELEASED || !unused(key.template) {
                continue;
            }
            if index < self.created {
                self.released.push(index as u32 + 1);
            }
            key.template = RELEASED;
        }
    }

    /// The id of the pipeline that draws an opaque pair with `key` into the occluders' pass of
    /// occlusion culling, a pass of depth alone of one sample beside a scene pass's `targets`, and
    /// whether it is the pair's own template's build; or 0 for a pair that hides nothing, as one
    /// that blends or cuts holes. Most pairs draw with the depth template. A pair that draws its own
    /// depth ([`DrawKey::draws_own_depth`]), such as a custom material that moves its vertices,
    /// draws with its own template's prepass build, as the depth prepass does, so its depth lies
    /// where its surface does.
    pub fn occluder(
        &mut self,
        key: DrawKey,
        targets: PassTargets,
        custom: CustomDepth,
    ) -> (u32, bool) {
        let Some(depth) = key.prepass() else {
            return (0, false);
        };
        let targets = targets.occluder_depth();
        if !key.draws_own_depth(custom) {
            return (self.id(depth.in_pass(targets)), false);
        }
        let shading = key.after_prepass().in_pass(targets);
        let own = PipelineKey {
            color_format: format::NONE,
            permutation: shading.permutation | permutation::PREPASS,
            state: key.own_depth_state(depth),
            ..shading
        };
        (self.id(own), true)
    }

    /// The ids of the pipelines that draw an opaque pair with `key` into a scene pass's `targets`:
    /// the one that shades it, and with a `prepass`, the one that draws its depth first, or 0 for a
    /// pair that stays out of it. After a depth prepass the pair shades only at the depth that the
    /// prepass found. A custom material's pair draws its depth as if it moved its vertices.
    pub fn opaque(&mut self, key: DrawKey, targets: PassTargets, prepass: Prepass) -> (u32, u32) {
        self.opaque_with(key, targets, prepass, CustomDepth::default())
    }

    /// [`Self::opaque`], for a pair whose depth draws as `custom` says. On WebGPU a custom material
    /// that keeps its vertices draws its depth with the depth template, so such materials share one
    /// depth pipeline for each vertex format, faces and bias.
    ///
    /// A pair that drops fragments ([`CustomDepth::cuts_mask`]) joins the depth prepass
    /// through a build that keeps a fragment only where the shading keeps every sample of it. On
    /// WebGPU a custom material's own prepass build draws it, and every other such pair draws with
    /// the mask entry of the build that shades it, as WebGL2 draws every one: the same vertex
    /// shader gives the same depth there. The prepass depth is then never nearer than a surface
    /// that the opaque pass draws. An engine template's pair whose cut is whole or nothing shades
    /// only at the prepass's depth, as an opaque pair does. Another pair shades at that depth or
    /// nearer, so an edge that the coverage leaves part covered keeps its samples, and a fragment
    /// hidden behind one that wrote pays no light. The ambient occlusion, contact shadows, bounce
    /// light and reflections that read the prepass's depth then see the pair. A pair whose depth
    /// the prepass cannot draw that way keeps out, as without `cuts_mask`.
    ///
    /// A pair whose builds for the prepass are lost keeps out of it, and shades at any depth.
    pub fn opaque_with(
        &mut self,
        key: DrawKey,
        targets: PassTargets,
        prepass: Prepass,
        custom: CustomDepth,
    ) -> (u32, u32) {
        let (shading, depth) = self.after_prepass_with(key, targets, prepass, custom);
        if depth != 0 && (self.lacks(shading) || self.lacks(depth)) {
            return (self.id(key.in_pass(targets)), 0);
        }
        (shading, depth)
    }

    fn after_prepass_with(
        &mut self,
        key: DrawKey,
        targets: PassTargets,
        prepass: Prepass,
        custom: CustomDepth,
    ) -> (u32, u32) {
        let fits = key.mask_prepass_fits() || key.builtin_cutout_prepass_fits();
        let cut = custom.cuts_mask && prepass != Prepass::Off && fits;
        let template = match key.prepass() {
            Some(depth) if !cut && prepass != Prepass::Off => Some(depth),
            _ => None,
        };
        let mut shading = match template {
            Some(_) => key.after_prepass(),
            None => key,
        }
        .in_pass(targets);
        // The prepass that draws with the shading build's own shader names a color only where
        // it writes the bounce light's surface term, so a screen step may split it from the opaque
        // pass into a framebuffer of depth alone (D-269). On WebGL2 its fragment stage writes
        // nothing, or the surface term's share.
        let own = |state: u32| PipelineKey {
            color_format: if prepass == Prepass::OwnVertexShader {
                format::NONE
            } else {
                shading.color_format
            },
            permutation: shading.permutation | permutation::PREPASS,
            state,
            ..shading
        };
        let depth = if cut {
            let faces = key.state
                & (state_flags::CULL_NONE
                    | state_flags::CULL_FRONT
                    | state_flags::CLOUD_SHADOWS_ONLY
                    | state_flags::MIRRORED);
            let depth = own(faces | state_flags::NO_COLOR_WRITE);
            // An engine template's prepass runs the shading build's own cut, so a cut that keeps
            // a fragment whole or not at all finds the same pixels in both passes. A custom
            // material's prepass build may read less than its shading, as it drops the scene's
            // depth, so its shading keeps the nearer-or-equal test.
            let coverage = permutation::ALPHA_COVERAGE | permutation::SAMPLE_MASK;
            shading.state |=
                if shading.permutation & coverage == 0 && key.builtin_cutout_prepass_fits() {
                    state_flags::DEPTH_EQUAL | state_flags::NO_DEPTH_WRITE
                } else {
                    state_flags::DEPTH_OR_EQUAL
                };
            Some(depth)
        } else {
            // The depth template's own build draws the depth, or the shading template's where the
            // pair draws its own depth.
            template.map(|depth| {
                if prepass == Prepass::OwnVertexShader || key.draws_own_depth(custom) {
                    own(key.own_depth_state(depth))
                } else {
                    depth.in_pass(targets.depth_only())
                }
            })
        };
        let shading = self.id(shading);
        // While the depth prepass writes the bounce light's surface term, its pipeline draws into
        // the mask's format and keeps its color: the fragment writes the surface's diffuse share.
        let depth = depth.map_or(0, |depth| {
            self.id(if targets.mask_format != format::NONE {
                PipelineKey {
                    color_format: targets.mask_format,
                    state: depth.state & !state_flags::NO_COLOR_WRITE,
                    ..depth
                }
            } else {
                depth
            })
        });
        (shading, depth)
    }

    /// The id of the pipeline that draws the pair of `shading` and `depth`, which
    /// [`Self::opaque_with`] gave, in a view without the depth prepass. It keeps the shading
    /// pipeline's build and writes depth itself. It draws where its depth equals the target's too,
    /// so of two surfaces at one depth the later one shows, as after the prepass.
    pub fn alone(&mut self, shading: u32, depth: u32) -> u32 {
        // A material that only casts shadows has neither pipeline, and a pair outside the prepass
        // has no depth pipeline.
        if depth == 0 {
            return shading;
        }
        let key = self.keys[shading as usize - 1];
        if key.state & state_flags::DEPTH_EQUAL == 0 {
            return shading;
        }
        self.id(PipelineKey {
            state: (key.state & !(state_flags::DEPTH_EQUAL | state_flags::NO_DEPTH_WRITE))
                | state_flags::DEPTH_OR_EQUAL,
            ..key
        })
    }

    /// Every key, in id order: the key at index `k` has id `k + 1`.
    pub fn keys(&self) -> &[PipelineKey] {
        &self.keys
    }

    /// True when the pipeline `id` draws once the GPU replays a list that uses it, for a builder
    /// whose thread that draws last drew every pipeline built in frame `pipelines_built`: its list
    /// created the pipeline in that frame or before. Until the thread that draws has drawn a frame,
    /// each frame waits for its pipelines, so every pipeline draws then. After that, a draw whose
    /// pipeline is still building, or waits for its shader file, draws nothing. A pass that must
    /// not draw nothing, such as one that writes the whole canvas, keeps to the pipelines it had
    /// until its new ones are built. A lost pipeline never draws, so such a pass stays off.
    ///
    /// A pipeline that only frames building ahead created is not built while such builds stall, as
    /// the thread that draws holds it. So ask only for a pipeline that the frame wants: in a frame
    /// of the scene, the question also has the pipeline created again, which starts its build.
    pub fn built(&self, id: u32, pipelines_built: u32) -> bool {
        let index = id as usize - 1;
        if self.lacks(id) {
            return false;
        }
        if pipelines_built == 0 {
            return true;
        }
        if index >= self.created || self.held(index) {
            return false;
        }
        let built = built_by(self.created_in[index], pipelines_built);
        // The scene uses it from here on, so a later stall holds it no more.
        if built && !self.builds.ahead {
            self.askers[index].set(Asker::Scene);
        }
        built
    }

    /// True when a pipeline that the cache holds reads the frame's clock from the frame's values,
    /// by [`reads_frame_clock`]. A frame of such a builder never reads as still. A pipeline of an
    /// overlay does not count: it draws over the finished picture, so it changes no still view.
    pub fn reads_clock(&self) -> bool {
        self.keys.iter().any(|key| {
            key.template != RELEASED && reads_frame_clock(key.template) && !key.on_overlay()
        })
    }

    /// Notes that the thread that draws can never build the pipeline `id`, nor another one of its
    /// shader's build.
    pub fn lose(&mut self, id: u32) {
        let Some(key) = self.keys.get((id as usize).wrapping_sub(1)) else {
            return;
        };
        let build = (key.template, key.permutation);
        if key.template != RELEASED && !self.lost.contains(&build) {
            self.lost.push(build);
            self.more_lost = true;
        }
    }

    /// True once after builds were lost, so that the layouts pick other pipelines. True also in the
    /// first frame of the scene that finds the builds ahead stalled, so that the layouts ask for
    /// their pipelines, some of which the thread that draws may hold.
    pub fn take_lost(&mut self) -> bool {
        let relist = self.relist && self.builds.stalled && !self.builds.ahead;
        if relist {
            self.relist = false;
        }
        std::mem::take(&mut self.more_lost) || relist
    }

    /// True when any build is lost.
    pub fn lacks_any(&self) -> bool {
        !self.lost.is_empty()
    }

    /// True when the pipeline `id` can never draw, because its shader's build is lost.
    pub fn lacks(&self, id: u32) -> bool {
        self.keys
            .get((id as usize).wrapping_sub(1))
            .is_some_and(|key| self.loses(key))
    }

    /// True when no pipeline of `ids` still builds: each draws, by [`Self::built`], or is lost.
    pub fn all_settled(&self, ids: impl Iterator<Item = u32>, pipelines_built: u32) -> bool {
        self.each(ids, |id| self.lacks(id) || self.built(id, pipelines_built))
    }

    /// True when `holds` is true for every id. While builds ahead stall, it asks for every id, so
    /// the builds of all the held ones start together.
    fn each(&self, mut ids: impl Iterator<Item = u32>, holds: impl Fn(u32) -> bool) -> bool {
        if !self.builds.stalled {
            return ids.all(holds);
        }
        let mut all = true;
        for id in ids {
            all &= holds(id);
        }
        all
    }

    /// Notes the list of `frame` once it is recorded. Its creations of render pipelines, which
    /// this cache records, and of compute pipelines, which passes outside it record, make it the
    /// frame of the newest pipeline.
    pub fn note_list(&mut self, frame: u32, list: &DrawList) {
        if list.creates_pipeline() {
            self.newest = Some(frame);
        }
    }

    /// True when every render and compute pipeline that the GPU has works, by [`Self::built`]: the
    /// list that created the newest of them came in frame `pipelines_built` or before, by
    /// [`Self::note_list`]. A compute pipeline that still builds dispatches nothing. A frame drawn while one still
    /// builds, or waits for its shader file, may skip that pipeline's draws, so a still view counts
    /// no such frame (see [`crate::still`]).
    pub fn every_built(&self, pipelines_built: u32) -> bool {
        pipelines_built == 0
            || self
                .newest
                .is_none_or(|frame| built_by(frame, pipelines_built))
    }

    /// True when every pipeline of `ids` draws, by [`Self::built`].
    pub fn all_built(&self, ids: impl Iterator<Item = u32>, pipelines_built: u32) -> bool {
        self.each(ids, |id| self.built(id, pipelines_built))
    }

    /// Forgets which pipelines the GPU has, after the thread that draws replaced it, so the next
    /// frame creates each again under the same id.
    pub fn forget(&mut self) {
        self.created = 0;
        self.askers.clear();
        self.again.set(false);
        self.relist = false;
        self.released.clear();
        self.lost.clear();
    }
}

#[cfg(test)]
mod tests {
    use null3d_gpu::drawlist::{decode, format, permutation, state_flags, template, vertex};

    use super::*;

    /// A custom material whose WGSL names its mask.
    const CUTS_MASK: CustomDepth = CustomDepth {
        cuts_mask: true,
        keeps_vertices: false,
    };

    /// A custom material whose WGSL declares no vertex offset.
    const KEEPS_VERTICES: CustomDepth = CustomDepth {
        cuts_mask: false,
        keeps_vertices: true,
    };

    const TARGETS: PassTargets = PassTargets {
        color_format: format::CANVAS,
        depth_format: format::DEPTH32_FLOAT,
        samples: 4,
        permutation: permutation::DRAW_INDEX,
        mask_format: format::NONE,
    };

    fn lit(vertex_format: u32) -> DrawKey {
        DrawKey {
            template: template::INSTANCED_LIT,
            permutation: 0,
            vertex_format,
            state: 0,
            bias: DepthBias::NONE,
        }
    }

    /// The permutation names that a `[shaders.<name>]` table of shaders.toml lists for the variant
    /// `variant` (see the manifest).
    fn listed(toml: &str, shader: &str, variant: &str) -> Vec<String> {
        let table = toml
            .split(&format!("[shaders.{shader}]\n"))
            .nth(1)
            .expect("the shader's table");
        let line = table
            .lines()
            .find(|line| line.starts_with(&format!("variants.{variant} ")))
            .unwrap_or_else(|| {
                panic!(
                    "{shader} has no variant {variant}:\n{}",
                    &table[..table.len().min(800)]
                )
            });
        let list = line.split("permutations = [").nth(1).expect("a list");
        let list = &list[..list.find(']').expect("the list's end")];
        list.split(',')
            .map(|name| name.trim().trim_matches('"').to_owned())
            .filter(|name| !name.is_empty())
            .collect()
    }

    /// The bits of a manifest list.
    fn listed_bits(names: &[String]) -> u32 {
        names
            .iter()
            .map(|name| permutation::bit(name).expect("a permutation bit"))
            .fold(0, |all, bit| all | bit)
    }

    /// The operands of each command in a list.
    fn commands(list: &DrawList) -> Vec<(Op, Vec<u32>)> {
        decode(list.words())
            .map(|command| {
                let command = command.unwrap();
                (command.op, command.operands.to_vec())
            })
            .collect()
    }

    #[test]
    fn a_key_holds_every_operand_of_its_pipeline_in_the_order_of_the_command() {
        let key = DrawKey {
            template: template::INSTANCED_UNLIT,
            permutation: permutation::TONE_MAP,
            vertex_format: vertex::UV0 | vertex::COLOR,
            state: state_flags::CULL_NONE,
            bias: DepthBias::from_polygon_offset(2.0, -1.5),
        }
        .in_pass(TARGETS);
        assert_eq!(
            key.operands(7),
            [
                7,
                template::INSTANCED_UNLIT,
                permutation::TONE_MAP | permutation::DRAW_INDEX,
                format::CANVAS,
                format::DEPTH32_FLOAT,
                4,
                state_flags::CULL_NONE,
                vertex::UV0 | vertex::COLOR,
                -2i32 as u32,
                1.5f32.to_bits(),
            ]
        );
    }

    #[test]
    fn the_parts_of_the_shaders_load_on_first_use_and_the_scenes_builds_carry_none() {
        let toml = include_str!("../../null3d-shaders/shaders.toml");
        let with_parts: Vec<&str> = toml
            .split("\n[shaders.")
            .skip(1)
            .filter(|table| {
                table
                    .lines()
                    .any(|line| line.starts_with("variants.") && line.contains("\"OBJECT_PARTS\""))
            })
            .map(|table| &table[..table.find(']').unwrap()])
            .collect();
        assert_eq!(with_parts, ["object_parts"]);
        assert!(toml.contains("file = \"object_parts.wgsl\"\nfirst_use = true"));
        assert_eq!(
            template::lookup_of(template::INSTANCED_LIT),
            Some(template::INSTANCED_LIT_LOOKUP)
        );
        assert_eq!(
            template::lookup_of(template::INSTANCED_STANDARD_MAPS),
            Some(template::INSTANCED_STANDARD_MAPS_LOOKUP)
        );
        assert_eq!(template::lookup_of(template::INSTANCED_UNLIT), None);
        assert!(template::is_standard_lit(template::INSTANCED_LIT_LOOKUP));
        assert!(template::is_standard_maps(
            template::INSTANCED_STANDARD_MAPS_LOOKUP
        ));
    }

    #[test]
    fn the_manifest_lists_the_bits_that_a_moment_build_carries() {
        // A pipeline whose bits a shader entry does not list finds no build and draws nothing, so
        // the renderer's bit mask and the manifest's lists must agree.
        let toml = include_str!("../../null3d-shaders/shaders.toml");
        for (entry, template) in [
            ("moment_lit", template::INSTANCED_LIT),
            ("moment_standard_maps", template::INSTANCED_STANDARD_MAPS),
            ("moment_unlit", template::INSTANCED_UNLIT),
            ("moment_unlit_map", template::INSTANCED_UNLIT_MAP),
            ("moment_sprite", template::SPRITE),
            ("moment_sprite_map", template::SPRITE_MAP),
        ] {
            for (device, absent) in [
                // A WebGPU build reads no draw index and morphs in the skinning pass instead.
                ("webgpu", permutation::DRAW_INDEX | permutation::MORPH),
                ("webgl2", 0),
            ] {
                let bits = listed_bits(&listed(toml, entry, device));
                let carried = DrawKey::moment_bits(template);
                assert_eq!(
                    bits & !carried,
                    0,
                    "{entry}.{device} lists a bit that a moment build does not carry"
                );
                assert_eq!(
                    carried & !bits & !absent,
                    0,
                    "{entry}.{device} lacks a bit that a moment build needs"
                );
            }
        }
        // The moment pass's own builds, in the mesh entries, list the same bits and the outline
        // mask's value.
        for (entry, template) in [
            ("lit", template::INSTANCED_LIT),
            ("standard_maps", template::INSTANCED_STANDARD_MAPS),
            ("unlit", template::INSTANCED_UNLIT),
            ("unlit_map", template::INSTANCED_UNLIT_MAP),
            ("sprite", template::SPRITE),
            ("sprite_map", template::SPRITE_MAP),
        ] {
            for (device, absent) in [
                ("webgpu", permutation::DRAW_INDEX | permutation::MORPH),
                ("webgl2", 0),
            ] {
                let names = listed(
                    toml,
                    entry,
                    &format!(
                        "moment_{}",
                        if device == "webgpu" { "wgpu" } else { device }
                    ),
                );
                assert!(
                    names.iter().any(|name| name == "OUTLINE_VISIBLE"),
                    "{entry}.moment_{device} holds the outline mask's value"
                );
                let bits = listed_bits(&names) & !permutation::OUTLINE_VISIBLE;
                let carried = DrawKey::moment_bits(template);
                assert_eq!(
                    bits & !carried,
                    0,
                    "{entry}.moment_{device} lists a bit that a moment build does not carry"
                );
                assert_eq!(
                    carried & !bits & !absent,
                    0,
                    "{entry}.moment_{device} lacks a bit that a moment build needs"
                );
            }
        }
    }

    #[test]
    fn the_moment_layer_draws_only_the_pairs_whose_bits_its_builds_carry() {
        // A blended lit pair with the bits that a moment build has draws in both passes.
        let pair = DrawKey {
            state: state_flags::BLEND_NORMAL | state_flags::CULL_NONE,
            permutation: permutation::TONE_MAP | permutation::VERTEX_COLOR,
            ..lit(vertex::UV0)
        };
        assert!(pair.moment_drawn());
        // Neither build tone maps: the composite applies the output transform to the average.
        let moment = pair.moment();
        assert_eq!(
            moment.permutation,
            permutation::VERTEX_COLOR | permutation::OUTLINE_VISIBLE
        );
        assert_eq!(
            moment.state & state_flags::BLEND,
            state_flags::BLEND_ADDITIVE
        );
        let colour = pair.moment_colour();
        assert_eq!(colour.template, template::MOMENT_LIT);
        assert_eq!(colour.permutation, permutation::VERTEX_COLOR);
        // Each of these keeps the transparent pass's sort.
        for unsupported in [
            // A feature that no moment build carries.
            DrawKey {
                permutation: permutation::COAT_SHEEN,
                ..pair
            },
            // A pair that lets light through.
            DrawKey {
                permutation: permutation::TRANSMISSION,
                ..pair
            },
            // A mask, an additive pair, a pair that skips the depth test, and a template with no
            // moment build.
            DrawKey {
                permutation: permutation::ALPHA_MASK,
                ..pair
            },
            DrawKey {
                state: state_flags::BLEND_ADDITIVE,
                ..pair
            },
            DrawKey {
                state: state_flags::BLEND_NORMAL | state_flags::NO_DEPTH_TEST,
                ..pair
            },
            DrawKey {
                template: template::LINE,
                ..pair
            },
        ] {
            assert!(!unsupported.moment_drawn(), "{unsupported:?}");
        }
        // The bit set of each template that has builds matches its manifest entries.
        for (template, bits) in [
            (
                template::INSTANCED_LIT,
                permutation::VERTEX_COLOR | permutation::SKIN,
            ),
            (template::SPRITE, permutation::TONE_MAP),
            (template::LINE, 0),
        ] {
            assert_eq!(DrawKey::moment_bits(template) & bits, bits);
        }
    }

    #[test]
    fn a_polygon_offset_turns_into_a_bias_of_reversed_depth() {
        // three.js pushes a surface away from the camera with positive values, and reversed depth
        // moves it away with negative ones. The constant rounds to whole steps.
        let away = DepthBias::from_polygon_offset(1.4, 2.0);
        assert_eq!(away.constant, -1);
        assert_eq!(f32::from_bits(away.slope_bits), -2.0);
        let toward = DepthBias::from_polygon_offset(-4.0, -1.0);
        assert_eq!(
            (toward.constant, f32::from_bits(toward.slope_bits)),
            (4, 1.0)
        );
        assert_eq!(
            DepthBias::from_polygon_offset(0.0, 0.0),
            DepthBias::NONE,
            "no offset is no bias, so its pipelines share keys with the default"
        );
    }

    #[test]
    fn a_constant_past_the_32_bit_integers_stops_at_their_end_and_keeps_its_direction() {
        for constant in [-3e9, f32::MIN, -2_147_483_648.0] {
            assert_eq!(
                DepthBias::from_polygon_offset(constant, 0.0).constant,
                i32::MAX,
                "a pull toward the camera of {constant} steps stays a pull"
            );
        }
        for constant in [3e9, f32::MAX, 2_147_483_648.0] {
            assert_eq!(
                DepthBias::from_polygon_offset(constant, 0.0).constant,
                -i32::MAX,
                "a push away from the camera of {constant} steps stays a push"
            );
        }
    }

    #[test]
    fn keys_that_differ_in_any_part_are_different_pipelines() {
        let base = lit(0).in_pass(TARGETS);
        let others = [
            PipelineKey {
                template: template::INSTANCED_UNLIT,
                ..base
            },
            PipelineKey {
                permutation: 0,
                ..base
            },
            PipelineKey {
                vertex_format: vertex::UV0,
                ..base
            },
            PipelineKey {
                color_format: format::RGBA16_FLOAT,
                ..base
            },
            PipelineKey {
                depth_format: format::NONE,
                ..base
            },
            PipelineKey { samples: 1, ..base },
            PipelineKey {
                state: state_flags::CULL_NONE,
                ..base
            },
            PipelineKey {
                bias: DepthBias::from_polygon_offset(0.0, 1.0),
                ..base
            },
        ];
        let mut cache = PipelineCache::default();
        assert_eq!(cache.id(base), 1);
        for (k, key) in others.iter().enumerate() {
            assert_eq!(cache.id(*key), k as u32 + 2, "{key:?}");
        }
        assert_eq!(cache.id(base), 1, "a key keeps its id");
        assert_eq!(cache.keys().len(), others.len() + 1);
    }

    #[test]
    fn each_pipeline_is_created_once_in_id_order_and_again_after_a_new_device() {
        let mut cache = PipelineCache::default();
        let mut list = DrawList::with_capacity(256);
        let first = cache.id(lit(0).in_pass(TARGETS));
        let second = cache.id(lit(vertex::UV0).in_pass(TARGETS));
        assert_eq!(cache.create_new(&mut list, 1), Ok(2));
        let created = commands(&list);
        assert_eq!(created.len(), 2);
        assert!(
            created
                .iter()
                .all(|(op, _)| *op == Op::CreateRenderPipeline)
        );
        assert_eq!(created[0].1[0], first);
        assert_eq!(
            created[1].1,
            lit(vertex::UV0).in_pass(TARGETS).operands(second)
        );

        // Known keys create nothing; a new key creates only its own pipeline.
        list.clear();
        cache.id(lit(0).in_pass(TARGETS));
        assert_eq!(cache.create_new(&mut list, 1), Ok(0));
        let third = cache.id(lit(vertex::COLOR).in_pass(TARGETS));
        assert_eq!(cache.create_new(&mut list, 1), Ok(1));
        assert_eq!(commands(&list)[0].1[0], third);

        // A new device has none of them: the next list creates all three under the same ids.
        list.clear();
        cache.forget();
        assert_eq!(cache.create_new(&mut list, 1), Ok(3));
        let ids: Vec<u32> = commands(&list).iter().map(|(_, o)| o[0]).collect();
        assert_eq!(ids, [first, second, third]);
    }

    #[test]
    fn a_pipeline_draws_once_a_frame_drew_with_every_pipeline_built_since_its_creation() {
        let mut cache = PipelineCache::default();
        let mut list = DrawList::with_capacity(256);
        let first = cache.id(lit(0).in_pass(TARGETS));
        assert!(cache.built(first, 0), "before the first frame, frames wait");
        assert!(
            !cache.built(first, 4),
            "a pipeline the GPU lacks does not draw"
        );
        cache.create_new(&mut list, 5).unwrap();
        let second = cache.id(lit(vertex::UV0).in_pass(TARGETS));
        cache.create_new(&mut list, 7).unwrap();
        assert!(!cache.built(first, 4));
        assert!(cache.built(first, 5));
        assert!(!cache.built(second, 6));
        assert!(cache.built(second, 7));
        cache.forget();
        cache.create_new(&mut list, 9).unwrap();
        assert!(
            !cache.built(first, 8),
            "a new device builds each pipeline again"
        );
        assert!(cache.built(first, 9));
    }

    #[test]
    fn a_lost_build_never_counts_as_built_until_a_new_device_loads_it_again() {
        let mut cache = PipelineCache::default();
        let mut list = DrawList::with_capacity(256);
        let lost = cache.id(lit(0).in_pass(TARGETS));
        let other = cache.id(lit(0).in_pass(PassTargets {
            permutation: 0,
            ..TARGETS
        }));
        cache.create_new(&mut list, 5).unwrap();
        cache.lose(lost);
        for pipelines_built in [0, 5, 9] {
            assert!(!cache.built(lost, pipelines_built));
            assert!(cache.built(other, pipelines_built));
            assert!(cache.all_settled([lost, other].into_iter(), pipelines_built));
        }
        cache.forget();
        assert!(!cache.lacks_any());
        cache.create_new(&mut list, 11).unwrap();
        assert!(cache.built(lost, 11));
    }

    const AHEAD: BuildsAhead = BuildsAhead {
        ahead: true,
        stalled: true,
    };
    const SCENE: BuildsAhead = BuildsAhead {
        ahead: false,
        stalled: true,
    };

    /// Records the creations of `frame`, and returns the ids that it creates.
    fn created(cache: &mut PipelineCache, frame: u32) -> Vec<u32> {
        let mut list = DrawList::with_capacity(256);
        cache.create_new(&mut list, frame).unwrap();
        cache.note_list(frame, &list);
        (commands(&list).into_iter())
            .filter(|(op, _)| *op == Op::CreateRenderPipeline)
            .map(|(_, operands)| operands[0])
            .collect()
    }

    #[test]
    fn a_pipeline_that_a_stall_may_hold_builds_once_a_frame_of_the_scene_wants_it() {
        let mut cache = PipelineCache::default();
        let own = cache.id(lit(0).in_pass(TARGETS));
        assert_eq!(created(&mut cache, 1), [own]);
        cache.set_builds_ahead(AHEAD);
        let held = cache.id(lit(1).in_pass(TARGETS));
        let other = cache.id(lit(2).in_pass(TARGETS));
        assert_eq!(created(&mut cache, 5), [held, other]);
        // Another frame ahead asks in vain.
        assert!(!cache.built(held, 9) && created(&mut cache, 6).is_empty());

        cache.set_builds_ahead(SCENE);
        // A question about every pipeline starts no build.
        assert!(cache.every_built(9));
        assert!(created(&mut cache, 10).is_empty());
        assert!(cache.built(own, 9));

        // A frame that waits for it has it created again, once, and it is built from then on.
        assert!(!cache.all_settled([held].into_iter(), 10));
        assert_eq!(created(&mut cache, 11), [held]);
        assert!(!cache.built(held, 10) && !cache.every_built(10));
        assert!(created(&mut cache, 12).is_empty());
        assert!(cache.built(held, 11) && cache.every_built(11));

        // So does a frame that asks for its id, and a lost build asks no more.
        cache.lose(other);
        assert!(!cache.built(other, 12) && created(&mut cache, 13).is_empty());
        cache.forget();
        assert_eq!(created(&mut cache, 14), [own, held, other]);
        assert!(
            cache.built(other, 14),
            "a new device builds it for the scene"
        );
    }

    #[test]
    fn a_pipeline_that_the_scene_used_before_a_stall_stays_built() {
        let mut cache = PipelineCache::default();
        cache.set_builds_ahead(BuildsAhead {
            ahead: true,
            stalled: false,
        });
        let used = cache.id(lit(0).in_pass(TARGETS));
        let late = cache.id(lit(1).in_pass(TARGETS));
        created(&mut cache, 5);
        cache.set_builds_ahead(BuildsAhead::default());
        assert!(cache.built(used, 6) && !cache.built(late, 4));
        assert!(!cache.take_lost());
        cache.set_builds_ahead(SCENE);
        assert!(cache.built(used, 6) && !cache.built(late, 6));
        assert_eq!(created(&mut cache, 8), [late]);
        assert!(cache.take_lost(), "the layouts ask again, once");
        assert!(!cache.take_lost());
    }

    #[test]
    fn every_pipeline_is_built_once_a_frame_drew_after_the_newest_one_came() {
        let mut cache = PipelineCache::default();
        let mut list = DrawList::with_capacity(256);
        assert!(
            cache.every_built(3),
            "a cache without pipelines has none to build"
        );
        cache.id(lit(0).in_pass(TARGETS));
        cache.create_new(&mut list, 5).unwrap();
        cache.note_list(5, &list);
        assert!(cache.every_built(0), "before the first frame, frames wait");
        assert!(!cache.every_built(4));
        assert!(cache.every_built(5));
        list.clear();
        cache.note_list(6, &list);
        assert!(
            cache.every_built(5),
            "a list that creates nothing changes nothing"
        );
        cache.id(lit(vertex::UV0).in_pass(TARGETS));
        cache.create_new(&mut list, 8).unwrap();
        cache.note_list(8, &list);
        assert!(
            !cache.every_built(7),
            "a frame built before the newest pipeline came may skip its draws"
        );
        assert!(cache.every_built(8));
        cache.forget();
        list.clear();
        cache.create_new(&mut list, 11).unwrap();
        cache.note_list(11, &list);
        assert!(
            !cache.every_built(10),
            "a new device builds each pipeline again"
        );
        assert!(cache.every_built(11));
    }

    #[test]
    fn a_compute_pipeline_that_a_pass_creates_counts_as_the_newest_pipeline() {
        let mut cache = PipelineCache::default();
        cache.id(lit(0).in_pass(TARGETS));
        let mut list = DrawList::with_capacity(256);
        cache.create_new(&mut list, 5).unwrap();
        cache.note_list(5, &list);
        // A later frame gains a pass whose compute pipeline is created outside the cache, as the
        // light clustering's is in the frame after the first.
        let mut later = DrawList::with_capacity(64);
        later.push(Op::CreateComputePipeline, &[1, 2, 0]).unwrap();
        cache.note_list(9, &later);
        assert!(
            !cache.every_built(8),
            "a frame built before the compute pipeline came may skip its dispatches"
        );
        assert!(cache.every_built(9));
        // Commands that another list recorded carry their creations with them.
        let mut joined = DrawList::with_capacity(64);
        joined.append(later.words()).unwrap();
        cache.note_list(12, &joined);
        assert!(!cache.every_built(11));
    }

    #[test]
    fn a_pipeline_created_in_the_last_frame_of_the_count_draws_once_the_first_frame_is_built() {
        use null3d_core::frames::{FIRST_FRAME, previous_frame};
        let last = previous_frame(FIRST_FRAME);
        assert!(built_by(last, FIRST_FRAME));
        assert!(!built_by(FIRST_FRAME, last));
        assert!(built_by(FIRST_FRAME, 2));
        let mut cache = PipelineCache::default();
        let mut list = DrawList::with_capacity(256);
        let id = cache.id(lit(0).in_pass(TARGETS));
        cache.create_new(&mut list, last).unwrap();
        assert!(!cache.built(id, previous_frame(last)));
        assert!(cache.built(id, last));
        assert!(
            cache.built(id, FIRST_FRAME),
            "frame 1 follows the last frame"
        );
        let late = cache.id(lit(vertex::UV0).in_pass(TARGETS));
        cache.create_new(&mut list, FIRST_FRAME).unwrap();
        assert!(
            !cache.built(late, last),
            "the last frame comes before frame 1"
        );
        assert!(cache.built(late, FIRST_FRAME));
    }

    #[test]
    fn released_templates_destroy_their_pipelines_once_and_never_reuse_their_ids() {
        let custom = |vertex_format| DrawKey {
            template: template::CUSTOM_FIRST,
            ..lit(vertex_format)
        };
        let mut cache = PipelineCache::default();
        let mut list = DrawList::with_capacity(256);
        let kept = cache.id(lit(0).in_pass(TARGETS));
        let gone = cache.id(custom(0).in_pass(TARGETS));
        cache.create_new(&mut list, 1).unwrap();
        // A key asked for after the last list, which the GPU never had.
        cache.id(custom(vertex::UV0).in_pass(TARGETS));
        cache.release(|t| t == template::CUSTOM_FIRST);
        list.clear();
        assert_eq!(
            cache.create_new(&mut list, 1),
            Ok(0),
            "nothing new is created"
        );
        assert_eq!(commands(&list), [(Op::DestroyPipeline, vec![gone])]);
        list.clear();
        cache.create_new(&mut list, 1).unwrap();
        assert!(
            commands(&list).is_empty(),
            "each pipeline is destroyed once"
        );
        assert_eq!(cache.id(lit(0).in_pass(TARGETS)), kept);
        let back = cache.id(custom(0).in_pass(TARGETS));
        assert_eq!(back, 4, "the template comes back under a new id");
        cache.forget();
        list.clear();
        assert_eq!(
            cache.create_new(&mut list, 1),
            Ok(2),
            "a new device skips released keys"
        );
    }

    #[test]
    fn draw_keys_sort_by_template_then_permutation_then_vertex_format() {
        let mut keys = [
            DrawKey {
                permutation: permutation::VERTEX_COLOR,
                ..lit(0)
            },
            DrawKey {
                template: template::INSTANCED_UNLIT,
                ..lit(0)
            },
            lit(vertex::UV0),
            lit(0),
        ];
        keys.sort();
        assert_eq!(
            keys,
            [
                lit(0),
                lit(vertex::UV0),
                DrawKey {
                    permutation: permutation::VERTEX_COLOR,
                    ..lit(0)
                },
                DrawKey {
                    template: template::INSTANCED_UNLIT,
                    ..lit(0)
                },
            ]
        );
    }

    #[test]
    fn a_lit_pipeline_with_a_lost_build_gives_way_to_the_one_before_it() {
        let key = |template, permutation, state| PipelineKey {
            template,
            permutation,
            vertex_format: 0,
            color_format: format::RGBA8_UNORM,
            depth_format: format::DEPTH32_FLOAT,
            samples: 1,
            state,
            bias: DepthBias::NONE,
        };
        let (receives, areas) = (permutation::RECEIVE_SHADOWS, permutation::AREA_LIGHTS);
        let given_way = |lost, other| {
            let mut cache = PipelineCache::default();
            let id = cache.id(lost);
            cache.lose(id);
            assert_eq!(cache.id(lost), id, "no other pipeline drew the objects");
            assert_eq!(cache.unanswered().count(), 1);
            let kept = cache.id(other);
            cache.note_ids();
            assert_eq!(cache.id(lost), cache.id(lost));
            let noted = cache.take_noted();
            assert_eq!(cache.unanswered().count(), usize::from(noted == [id]));
            cache.lose(kept);
            assert_eq!(cache.id(lost), id, "both are lost");
            noted == [kept]
        };
        for template in [template::INSTANCED_LIT, template::CUSTOM_FIRST] {
            let plain = key(template, 0, 0);
            let shadowed = key(template, receives, 0);
            let clouded = key(template, receives, state_flags::CLOUD_SHADOWS_ONLY);
            let with_areas = key(template, receives | areas, 0);
            for (lost, other) in [
                (shadowed, plain),
                (clouded, plain),
                (plain, shadowed),
                (with_areas, plain),
                (with_areas, shadowed),
            ] {
                assert!(given_way(lost, other));
            }
            assert!(!given_way(shadowed, key(template, permutation::SKIN, 0)));
            // A caster's build takes no light.
            let caster = key(template, permutation::CASTER, 0);
            assert!(!given_way(
                key(template, permutation::CASTER | receives, 0),
                caster
            ));
            // The one with the most of the lost build's lights stands in for it.
            let mut cache = PipelineCache::default();
            let ids = [plain, shadowed, with_areas].map(|key| cache.id(key));
            cache.lose(ids[2]);
            assert_eq!(cache.id(with_areas), ids[1]);
        }
        let unlit = |permutation| key(template::INSTANCED_UNLIT, permutation, 0);
        assert!(!given_way(unlit(receives), unlit(0)));
        let line = |permutation| key(template::LINE_LIT, permutation, 0);
        assert!(given_way(line(areas), line(0)));
    }

    #[test]
    fn cloud_shadows_reach_every_lit_pair_and_leave_unlit_pairs_alone() {
        let key = |template| DrawKey {
            template,
            permutation: 0,
            vertex_format: 0,
            state: state_flags::CULL_NONE,
            bias: DepthBias::NONE,
        };
        for template in [
            template::INSTANCED_LIT,
            template::INSTANCED_STANDARD_MAPS,
            template::CUSTOM_FIRST,
        ] {
            let lit = key(template);
            assert_eq!(
                lit.shadowed(false, false),
                lit,
                "without shadows, no key changes"
            );
            assert!(lit.shadowed(true, false).receives_objects());
            assert_eq!(lit.shadowed(true, true), lit.shadowed(true, false));
            let clouded = lit.shadowed(false, true);
            assert!(!clouded.receives_objects());
            assert_eq!(clouded.permutation, permutation::RECEIVE_SHADOWS);
            assert_eq!(clouded.state, lit.state | state_flags::CLOUD_SHADOWS_ONLY);
        }
        let unlit = key(template::INSTANCED_UNLIT);
        assert_eq!(unlit.shadowed(true, true), unlit);
    }

    #[test]
    fn the_prepass_draws_the_depth_of_pairs_whose_depth_its_template_computes_alike() {
        let bias = DepthBias::from_polygon_offset(1.0, 2.0);
        let base = DrawKey {
            template: template::INSTANCED_STANDARD_MAPS,
            permutation: permutation::VERTEX_COLOR | permutation::RECEIVE_SHADOWS,
            vertex_format: vertex::UV0 | vertex::COLOR,
            state: state_flags::CULL_NONE,
            bias,
        };
        // The depth template keeps the vertex format, the faces and the bias, and writes no color.
        assert_eq!(
            base.prepass(),
            Some(DrawKey {
                template: template::SHADOW_DEPTH,
                permutation: permutation::PREPASS,
                vertex_format: vertex::UV0 | vertex::COLOR,
                state: state_flags::CULL_NONE | state_flags::NO_COLOR_WRITE,
                bias,
            })
        );
        let back_faces = DrawKey {
            state: state_flags::CULL_FRONT,
            ..lit(0)
        };
        assert_eq!(
            back_faces.prepass().map(|key| key.state),
            Some(state_flags::CULL_FRONT | state_flags::NO_COLOR_WRITE)
        );
        // Pairs whose fragments the depth template cannot follow stay out.
        let out = [
            DrawKey {
                state: state_flags::BLEND_NORMAL,
                ..lit(0)
            },
            DrawKey {
                permutation: permutation::ALPHA_MASK,
                ..lit(0)
            },
            DrawKey {
                permutation: permutation::LOD_FADE,
                ..lit(0)
            },
            DrawKey {
                state: state_flags::NO_DEPTH_WRITE,
                ..lit(0)
            },
            DrawKey {
                state: state_flags::NO_DEPTH_TEST,
                ..lit(0)
            },
        ];
        for key in out {
            assert_eq!(key.prepass(), None, "{key:?}");
        }
        // A custom material that may move its vertices and a sprite draw their depth with their
        // own vertex shader on every path, with the depth key's faces and state.
        for template in [
            template::CUSTOM_FIRST + 3,
            template::SPRITE,
            template::SPRITE_MAP,
        ] {
            let key = DrawKey { template, ..base };
            assert!(key.places_own_vertices());
            let mut cache = PipelineCache::default();
            let (shading, depth) = cache.opaque(key, TARGETS, Prepass::DepthTemplate);
            let [shading, depth] = [shading, depth].map(|id| cache.keys()[id as usize - 1]);
            assert_eq!(depth.template, template);
            assert_eq!(
                depth.permutation,
                shading.permutation | permutation::PREPASS
            );
            assert_eq!(depth.state, key.prepass().unwrap().state);
        }
        assert!(!base.places_own_vertices());
        // After the prepass, the pair draws only at the depth the prepass found, and writes none.
        assert_eq!(
            base.after_prepass().state,
            state_flags::CULL_NONE | state_flags::DEPTH_EQUAL | state_flags::NO_DEPTH_WRITE
        );
    }

    #[test]
    fn custom_materials_that_keep_their_vertices_share_the_depth_template_on_webgpu() {
        let custom = |n: u32| DrawKey {
            template: template::CUSTOM_FIRST + n,
            permutation: permutation::RECEIVE_SHADOWS,
            ..lit(vertex::UV0)
        };
        let mask = PassTargets {
            mask_format: format::R8_UNORM,
            ..TARGETS
        };
        // A standard material and two custom ones of the same vertex format draw their depth with
        // one pipeline, with the bounce light's surface term and without it, and one more draws
        // their depth as occluders.
        for targets in [TARGETS, mask] {
            let mut cache = PipelineCache::default();
            let way = Prepass::DepthTemplate;
            let (_, shared) = cache.opaque(lit(vertex::UV0), targets, way);
            assert_eq!(
                cache.keys()[shared as usize - 1].template,
                template::SHADOW_DEPTH
            );
            let shading = [0, 1].map(|n| {
                let (shading, depth) = cache.opaque_with(custom(n), targets, way, KEEPS_VERTICES);
                assert_eq!(depth, shared);
                shading
            });
            assert_ne!(shading[0], shading[1]);
            // Each custom material still shades with its own template, at the prepass's depth.
            assert_eq!(
                cache.keys()[shading[1] as usize - 1],
                custom(1).after_prepass().in_pass(targets)
            );
            let occluder = cache.occluder(lit(vertex::UV0), targets, CustomDepth::default());
            assert_eq!(cache.occluder(custom(0), targets, KEEPS_VERTICES), occluder);
            assert_eq!(cache.occluder(custom(1), targets, KEEPS_VERTICES), occluder);
            assert!(!occluder.1);
        }
        // WebGL2 needs the shading program's own vertex shader, whatever the material says.
        let mut cache = PipelineCache::default();
        let (_, own) =
            cache.opaque_with(custom(0), TARGETS, Prepass::OwnVertexShader, KEEPS_VERTICES);
        assert_eq!(
            cache.keys()[own as usize - 1].template,
            template::CUSTOM_FIRST
        );
    }

    #[test]
    fn only_a_custom_material_that_keeps_its_vertices_leaves_its_depth_to_the_template() {
        let custom = DrawKey {
            template: template::CUSTOM_FIRST,
            ..lit(vertex::UV0)
        };
        assert!(custom.draws_own_depth(CustomDepth::default()));
        assert!(custom.draws_own_depth(CUTS_MASK));
        assert!(!custom.draws_own_depth(KEEPS_VERTICES));
        assert!(!lit(0).draws_own_depth(CustomDepth::default()));
        // A displacement moves the vertices. The depth template has no build for opaque leaf
        // cards, and none that tests a custom material's mask. A sprite turns to face the camera.
        let own = [
            DrawKey {
                permutation: permutation::DISPLACEMENT,
                ..custom
            },
            DrawKey {
                permutation: permutation::CARDS,
                ..custom
            },
            DrawKey {
                permutation: permutation::ALPHA_MASK,
                ..custom
            },
            DrawKey {
                template: template::INSTANCED_STANDARD_MAPS,
                permutation: permutation::DISPLACEMENT,
                ..custom
            },
            DrawKey {
                template: template::SPRITE,
                ..custom
            },
        ];
        for key in own {
            assert!(key.draws_own_depth(KEEPS_VERTICES), "{key:?}");
        }
    }

    #[test]
    fn opaque_pairs_get_a_depth_pipeline_only_with_the_prepass() {
        let targets = PassTargets {
            permutation: permutation::DRAW_INDEX | permutation::TONE_MAP,
            ..TARGETS
        };
        let mut cache = PipelineCache::default();
        assert_eq!(cache.opaque(lit(0), targets, Prepass::Off), (1, 0));
        let (shading, depth) = cache.opaque(lit(0), targets, Prepass::DepthTemplate);
        assert_eq!((shading, depth), (2, 3));
        let keys = cache.keys();
        assert_eq!(keys[1], lit(0).after_prepass().in_pass(targets));
        // The depth pipeline draws into the pass's targets, with the draw index but no tone mapping.
        let depth = keys[2];
        assert_eq!(depth.template, template::SHADOW_DEPTH);
        assert_eq!(
            depth.permutation,
            permutation::PREPASS | permutation::DRAW_INDEX
        );
        assert_eq!(
            (depth.color_format, depth.depth_format, depth.samples),
            (TARGETS.color_format, TARGETS.depth_format, TARGETS.samples)
        );
        // A masked pair shades as it would without the prepass.
        let masked = DrawKey {
            permutation: permutation::ALPHA_MASK,
            ..lit(0)
        };
        let (shading, depth) = cache.opaque(masked, targets, Prepass::DepthTemplate);
        assert_eq!(depth, 0);
        assert_eq!(cache.keys()[shading as usize - 1], masked.in_pass(targets));
        assert_eq!(cache.alone(shading, depth), shading);
    }

    #[test]
    fn a_view_without_the_prepass_draws_the_same_build_and_writes_its_own_depth() {
        let mut cache = PipelineCache::default();
        let (shading, depth) = cache.opaque(lit(0), TARGETS, Prepass::OwnVertexShader);
        let alone = cache.alone(shading, depth);
        let keys = cache.keys();
        assert_eq!(
            keys[alone as usize - 1],
            PipelineKey {
                state: lit(0).state | state_flags::DEPTH_OR_EQUAL,
                ..keys[shading as usize - 1]
            }
        );
    }

    #[test]
    fn occluders_draw_depth_alone_of_one_sample() {
        let mut cache = PipelineCache::default();
        let (depth, own) = cache.occluder(lit(0), TARGETS, CustomDepth::default());
        assert!(!own);
        let keys = cache.keys();
        let depth = keys[depth as usize - 1];
        assert_eq!(depth.template, template::SHADOW_DEPTH);
        assert_eq!(
            (depth.color_format, depth.depth_format, depth.samples),
            (format::NONE, TARGETS.depth_format, 1)
        );
    }

    #[test]
    fn the_webgl2_prepass_draws_with_the_shading_pipelines_own_build() {
        let targets = PassTargets {
            permutation: permutation::DRAW_INDEX | permutation::TONE_MAP,
            ..TARGETS
        };
        let key = DrawKey {
            permutation: permutation::RECEIVE_SHADOWS,
            state: state_flags::CULL_NONE,
            bias: DepthBias::from_polygon_offset(2.0, 1.0),
            ..lit(0)
        };
        let mut cache = PipelineCache::default();
        let (shading, depth) = cache.opaque(key, targets, Prepass::OwnVertexShader);
        assert_eq!((shading, depth), (1, 2));
        let (shading, depth) = (cache.keys()[0], cache.keys()[1]);
        assert_eq!(shading, key.after_prepass().in_pass(targets));
        // The same template and bits, so the same vertex shader, with the faces and the bias of
        // the pair. The build's fragment shader writes nothing, so its pipeline names no color
        // target: the prepass draws into the opaque pass's color, or into a depth-only pass of its
        // own, and one pipeline fits both (D-269).
        assert_eq!(
            depth,
            PipelineKey {
                color_format: format::NONE,
                permutation: shading.permutation | permutation::PREPASS,
                state: state_flags::CULL_NONE | state_flags::NO_COLOR_WRITE,
                ..shading
            }
        );
        assert_eq!(Prepass::OwnVertexShader.if_on(false), Prepass::Off);
        let masked = DrawKey {
            permutation: permutation::ALPHA_MASK,
            ..lit(0)
        };
        assert_eq!(cache.opaque(masked, targets, Prepass::OwnVertexShader).1, 0);
    }

    #[test]
    fn the_depth_template_prepass_keeps_the_color_that_webgpu_attaches() {
        let key = DrawKey {
            template: template::CUSTOM_FIRST,
            ..lit(0)
        };
        let mut cache = PipelineCache::default();
        let (_, depth) = cache.opaque(key, TARGETS, Prepass::DepthTemplate);
        // The pair draws with its own vertex shader, but the depth template's pass keeps the
        // scene's color on WebGPU, so the pipeline names it.
        let depth = cache.keys()[depth as usize - 1];
        assert_eq!(depth.color_format, TARGETS.color_format);
        assert_eq!(
            depth.state & state_flags::NO_COLOR_WRITE,
            state_flags::NO_COLOR_WRITE
        );
    }

    #[test]
    fn the_surface_mask_makes_the_prepass_write_the_mask() {
        let targets = PassTargets {
            mask_format: format::R8_UNORM,
            ..TARGETS
        };
        let mut cache = PipelineCache::default();
        // The depth template's prepass writes the surface term into the r8 target, so it keeps its
        // color instead of writing none.
        let (_, depth) = cache.opaque(lit(0), targets, Prepass::DepthTemplate);
        let depth = cache.keys()[depth as usize - 1];
        assert_eq!(depth.color_format, format::R8_UNORM);
        assert_eq!(depth.state & state_flags::NO_COLOR_WRITE, 0);
        // The shading template's own prepass build writes it too, where the pair places its own
        // vertices.
        let mut cache = PipelineCache::default();
        let (_, own) = cache.opaque(lit(0), targets, Prepass::OwnVertexShader);
        let own = cache.keys()[own as usize - 1];
        assert_eq!(own.color_format, format::R8_UNORM);
        assert_eq!(own.state & state_flags::NO_COLOR_WRITE, 0);
        // The occluders' pass of occlusion culling still draws depth alone.
        let (occluders, _) = cache.occluder(lit(0), targets, CustomDepth::default());
        let occluders = cache.keys()[occluders as usize - 1];
        assert_eq!(occluders.color_format, format::NONE);
    }

    #[test]
    fn alpha_to_coverage_turns_on_where_the_pass_can_turn_alpha_into_coverage() {
        let covered = DrawKey {
            permutation: permutation::ALPHA_MASK,
            state: state_flags::ALPHA_TO_COVERAGE,
            ..lit(0)
        };
        let fade = permutation::ALPHA_COVERAGE;
        let own = permutation::SAMPLE_MASK;
        let pass = |key: DrawKey, color_format, samples| {
            let pass = key.in_pass(PassTargets {
                color_format,
                samples,
                ..TARGETS
            });
            (
                pass.state & state_flags::ALPHA_TO_COVERAGE != 0,
                pass.permutation & (fade | own),
            )
        };
        // A multisampled target with alpha turns it on in the pipeline, over the faded alpha.
        assert_eq!(pass(covered, format::CANVAS, 4), (true, fade));
        assert_eq!(pass(covered, format::RGBA16_FLOAT, 4), (true, fade));
        // One without alpha takes the builds that write the samples themselves.
        assert_eq!(
            pass(covered, format::RG11B10_UFLOAT, 4),
            (false, fade | own)
        );
        // With one sample it is a plain mask.
        assert_eq!(pass(covered, format::CANVAS, 1), (false, 0));
        assert_eq!(pass(covered, format::RG11B10_UFLOAT, 1), (false, 0));
        // Without the masked build there is no alpha to fade.
        let unmasked = DrawKey {
            permutation: 0,
            ..covered
        };
        assert_eq!(pass(unmasked, format::CANVAS, 4), (false, 0));
        // Every pipeline key holds the bits that its bits need.
        let key = covered.in_pass(PassTargets {
            color_format: format::RG11B10_UFLOAT,
            ..TARGETS
        });
        assert!(permutation::buildable(key.permutation));
        // A masked pair never joins the prepass through the depth template.
        assert_eq!(covered.prepass(), None);
    }

    #[test]
    fn a_masked_custom_pair_joins_the_prepass_with_a_build_that_tests_its_mask() {
        let masked = DrawKey {
            template: template::CUSTOM_FIRST,
            permutation: permutation::ALPHA_MASK | permutation::RECEIVE_SHADOWS,
            state: state_flags::CULL_NONE | state_flags::ALPHA_TO_COVERAGE,
            ..lit(vertex::UV0)
        };
        assert!(masked.mask_prepass_fits());
        let mut cache = PipelineCache::default();
        let (shading, depth) =
            cache.opaque_with(masked, TARGETS, Prepass::DepthTemplate, CUTS_MASK);
        assert_eq!((shading, depth), (1, 2));
        let keys = cache.keys();
        // The opaque pass writes depth as it does without a prepass, and draws at the prepass's
        // depth or nearer, which keeps a partly covered edge's samples.
        let ready = masked.in_pass(TARGETS);
        assert_eq!(
            keys[0],
            PipelineKey {
                state: ready.state | state_flags::DEPTH_OR_EQUAL,
                ..ready
            }
        );
        assert!(keys[0].state & state_flags::DEPTH_OR_EQUAL != 0);
        assert!(keys[0].state & state_flags::NO_DEPTH_WRITE == 0);
        // The prepass draws the pair's own template's build with the PREPASS bit, keeps the mask's
        // bits, and writes depth alone, for every sample of a fragment that the mask keeps whole.
        let depth = keys[1];
        assert_eq!(depth.template, template::CUSTOM_FIRST);
        assert_eq!(depth.permutation, ready.permutation | permutation::PREPASS);
        assert!(depth.permutation & permutation::ALPHA_COVERAGE != 0);
        assert_eq!(
            depth.state,
            state_flags::CULL_NONE | state_flags::NO_COLOR_WRITE
        );
        assert_eq!(
            (depth.color_format, depth.samples),
            (format::CANVAS, TARGETS.samples)
        );
        // Without a build that tests the mask, or where the pair keeps out, nothing draws depth.
        assert_eq!(
            cache
                .opaque_with(masked, TARGETS, Prepass::Off, CUTS_MASK)
                .1,
            0
        );
        assert_eq!(
            cache
                .opaque_with(
                    masked,
                    TARGETS,
                    Prepass::DepthTemplate,
                    CustomDepth::default()
                )
                .1,
            0
        );
        let stays_out = [
            DrawKey {
                state: state_flags::BLEND_NORMAL,
                ..masked
            },
            DrawKey {
                state: state_flags::NO_DEPTH_WRITE,
                ..masked
            },
            DrawKey {
                state: state_flags::NO_DEPTH_TEST,
                ..masked
            },
            DrawKey {
                permutation: permutation::ALPHA_MASK | permutation::TRANSMISSION,
                ..masked
            },
        ];
        for key in stays_out {
            assert!(!key.mask_prepass_fits(), "{key:?}");
            assert_eq!(
                cache
                    .opaque_with(key, TARGETS, Prepass::DepthTemplate, CUTS_MASK)
                    .1,
                0,
                "{key:?}"
            );
        }
    }

    #[test]
    fn a_masked_custom_pair_keeps_its_cutout_when_it_writes_the_surface_mask() {
        let masked = DrawKey {
            template: template::CUSTOM_FIRST,
            permutation: permutation::ALPHA_MASK | permutation::RECEIVE_SHADOWS,
            state: state_flags::CULL_NONE | state_flags::ALPHA_TO_COVERAGE,
            ..lit(vertex::UV0)
        };
        let targets = PassTargets {
            mask_format: format::R8_UNORM,
            ..TARGETS
        };
        let mut cache = PipelineCache::default();
        let (_, depth) = cache.opaque_with(masked, targets, Prepass::DepthTemplate, CUTS_MASK);
        let depth = cache.keys()[depth as usize - 1];
        assert_eq!(
            depth.color_format,
            format::R8_UNORM,
            "the prepass writes the mask"
        );
        assert_eq!(
            depth.state & state_flags::NO_COLOR_WRITE,
            0,
            "it keeps its color for the mask"
        );
        // The build keeps the alpha mask and the prepass bit, so the backend still chooses its
        // coverage fragment: a hole is discarded instead of writing depth and a mask through it.
        assert_ne!(depth.permutation & permutation::ALPHA_MASK, 0);
        assert_ne!(depth.permutation & permutation::PREPASS, 0);
    }

    #[test]
    fn every_engine_template_that_cuts_in_the_prepass_has_a_mask_entry() {
        // A masked or fading pair of these templates draws its prepass with the mask entry of its
        // shading build, so each template's shader must name that entry. The relief bits join too:
        // the entry runs the same vertices and the same relief as the shading.
        let toml = include_str!("../../null3d-shaders/shaders.toml");
        for (entry, template) in [
            ("lit", template::INSTANCED_LIT),
            ("standard_maps", template::INSTANCED_STANDARD_MAPS),
            ("unlit", template::INSTANCED_UNLIT),
            ("unlit_map", template::INSTANCED_UNLIT_MAP),
        ] {
            let header = format!("[shaders.{entry}]\n");
            let start = toml.find(&header).expect("the manifest has the entry") + header.len();
            let body = &toml[start..];
            let body = &body[..body.find("\n[").unwrap_or(body.len())];
            assert!(
                body.contains("pipelines.mask = { vertex = \"vs\", fragment = \"fs_mask\" }"),
                "{entry} names no mask entry"
            );
            for cut in [
                permutation::ALPHA_MASK,
                permutation::LOD_FADE,
                permutation::ALPHA_MASK | permutation::DISPLACEMENT | permutation::PARALLAX,
            ] {
                let key = DrawKey {
                    template,
                    permutation: cut,
                    ..lit(0)
                };
                assert!(key.builtin_cutout_prepass_fits(), "{entry} {cut:#x}");
            }
        }
    }

    #[test]
    fn a_cut_out_engine_pair_draws_its_prepass_with_the_build_that_shades_it() {
        let targets = PassTargets {
            color_format: format::RG11B10_UFLOAT,
            permutation: permutation::TONE_MAP,
            ..TARGETS
        };
        let masked = DrawKey {
            template: template::INSTANCED_STANDARD_MAPS,
            permutation: permutation::ALPHA_MASK
                | permutation::RECEIVE_SHADOWS
                | permutation::AREA_LIGHTS
                | permutation::LOD_FADE
                | permutation::CARDS,
            state: state_flags::CULL_NONE | state_flags::ALPHA_TO_COVERAGE,
            ..lit(vertex::UV0)
        };
        assert!(masked.builtin_cutout_prepass_fits());
        assert!(!masked.mask_prepass_fits());
        assert!(masked.cuts_in_prepass(false));
        let mut cache = PipelineCache::default();
        let (shading, depth) =
            cache.opaque_with(masked, targets, Prepass::DepthTemplate, CUTS_MASK);
        assert_eq!((shading, depth), (1, 2));
        let keys = cache.keys();
        let ready = masked.in_pass(targets);
        // Alpha to coverage leaves an edge part covered, which the prepass leaves out: the opaque
        // pass draws at the prepass's depth or nearer and writes depth as it would without one.
        assert_eq!(
            ready.permutation & (permutation::ALPHA_COVERAGE | permutation::SAMPLE_MASK),
            permutation::ALPHA_COVERAGE | permutation::SAMPLE_MASK
        );
        assert_eq!(
            keys[0],
            PipelineKey {
                state: ready.state | state_flags::DEPTH_OR_EQUAL,
                ..ready
            }
        );
        // The prepass draws the shading build itself, every bit kept, with the PREPASS bit that
        // sends the backend to its mask entry, and writes depth alone.
        let depth = keys[1];
        assert_eq!(depth.template, template::INSTANCED_STANDARD_MAPS);
        assert_eq!(depth.permutation, ready.permutation | permutation::PREPASS);
        assert_eq!(
            depth.state,
            state_flags::CULL_NONE | state_flags::NO_COLOR_WRITE
        );
        assert_eq!(
            (depth.color_format, depth.samples),
            (targets.color_format, targets.samples)
        );
        // While the prepass writes the bounce light's surface term, the entry draws into it.
        let surface = PassTargets {
            mask_format: format::R8_UNORM,
            ..targets
        };
        let (_, depth) = cache.opaque_with(masked, surface, Prepass::DepthTemplate, CUTS_MASK);
        let depth = cache.keys()[depth as usize - 1];
        assert_eq!(depth.color_format, format::R8_UNORM);
        assert_eq!(depth.state & state_flags::NO_COLOR_WRITE, 0);
        // A cut that keeps a fragment whole or not at all draws only at the prepass's depth, as an
        // opaque pair does, so a pixel where the two disagree would show.
        let plain = DrawKey {
            template: template::INSTANCED_LIT,
            permutation: permutation::ALPHA_MASK,
            ..lit(0)
        };
        let (shading, depth) = cache.opaque_with(plain, targets, Prepass::DepthTemplate, CUTS_MASK);
        let shading = cache.keys()[shading as usize - 1];
        assert_eq!(shading, plain.after_prepass().in_pass(targets));
        let depth = cache.keys()[depth as usize - 1];
        assert_eq!(depth.template, template::INSTANCED_LIT);
        assert_eq!(
            depth.permutation,
            shading.permutation | permutation::PREPASS
        );
        // A pair that fades its level of detail without a mask joins as well.
        let fading = DrawKey {
            permutation: permutation::LOD_FADE | permutation::RECEIVE_SHADOWS,
            ..plain
        };
        assert!(fading.builtin_cutout_prepass_fits());
        assert_eq!(fading.prepass(), None);
        let (_, depth) = cache.opaque_with(fading, targets, Prepass::DepthTemplate, CUTS_MASK);
        let depth = cache.keys()[depth as usize - 1];
        assert_eq!(
            depth.permutation,
            permutation::LOD_FADE
                | permutation::RECEIVE_SHADOWS
                | permutation::TONE_MAP
                | permutation::PREPASS
        );
        let solid = DrawKey {
            permutation: permutation::RECEIVE_SHADOWS,
            ..plain
        };
        assert!(!solid.builtin_cutout_prepass_fits());
        // A displaced pair with parallax joins with its relief bits, so its prepass moves the
        // vertices and shifts the maps as its shading does.
        let displaced = DrawKey {
            permutation: permutation::ALPHA_MASK
                | permutation::DISPLACEMENT
                | permutation::PARALLAX
                | permutation::VERTEX_TANGENT,
            ..masked
        };
        assert!(displaced.builtin_cutout_prepass_fits());
        let (_, depth) = cache.opaque_with(displaced, targets, Prepass::DepthTemplate, CUTS_MASK);
        let depth = cache.keys()[depth as usize - 1];
        let relief = permutation::DISPLACEMENT | permutation::PARALLAX;
        assert_eq!(depth.permutation & relief, relief);
        // WebGL2's prepass draws the same build, and names no color where it writes no surface
        // term (D-269).
        for key in [plain, fading, displaced] {
            let (shading, depth) =
                cache.opaque_with(key, targets, Prepass::OwnVertexShader, CUTS_MASK);
            let shading = cache.keys()[shading as usize - 1];
            let depth = cache.keys()[depth as usize - 1];
            assert_eq!(
                depth.permutation,
                shading.permutation | permutation::PREPASS
            );
            assert_eq!(depth.color_format, format::NONE, "{key:?}");
            assert_eq!(
                cache.opaque_with(key, targets, Prepass::Off, CUTS_MASK).1,
                0
            );
        }
        // The basic material joins with and without its map.
        for template in [template::INSTANCED_UNLIT, template::INSTANCED_UNLIT_MAP] {
            let key = DrawKey { template, ..masked };
            assert!(key.builtin_cutout_prepass_fits(), "template {template}");
            let (_, depth) = cache.opaque_with(key, targets, Prepass::DepthTemplate, CUTS_MASK);
            let depth = cache.keys()[depth as usize - 1];
            assert_eq!(depth.template, template);
            assert_ne!(depth.permutation & permutation::PREPASS, 0);
        }
        // A pair of a template that has no mask entry stays out, and so does a masked pair that
        // blends.
        let texcoords = DrawKey {
            template: template::INSTANCED_TEXCOORDS,
            ..masked
        };
        assert!(!texcoords.builtin_cutout_prepass_fits());
        let blended = DrawKey {
            state: state_flags::BLEND_NORMAL,
            ..plain
        };
        assert!(!blended.builtin_cutout_prepass_fits());
        assert_eq!(
            cache
                .opaque_with(blended, targets, Prepass::DepthTemplate, CUTS_MASK)
                .1,
            0
        );
    }

    #[test]
    fn a_mirrored_pair_keeps_its_mark_and_turns_its_back_faces_over_with_it() {
        let base = DrawKey {
            template: template::INSTANCED_STANDARD_MAPS,
            permutation: 0,
            vertex_format: 0,
            state: state_flags::MIRRORED,
            bias: DepthBias::NONE,
        };
        let prepass = base
            .prepass()
            .expect("a mirrored lit pair takes the depth template");
        assert_eq!(
            prepass.state,
            state_flags::MIRRORED | state_flags::NO_COLOR_WRITE
        );
        let glass = DrawKey {
            state: state_flags::CULL_NONE | state_flags::MIRRORED | state_flags::BLEND_NORMAL,
            ..base
        };
        assert_eq!(
            glass.faces(false).state,
            state_flags::CULL_FRONT | state_flags::MIRRORED | state_flags::BLEND_NORMAL
        );
        assert_eq!(
            glass.faces(true).state,
            state_flags::MIRRORED | state_flags::BLEND_NORMAL
        );
        assert_eq!(
            base.after_prepass().state & state_flags::MIRRORED,
            state_flags::MIRRORED
        );
        assert_eq!(
            base.shadowed(true, false).state & state_flags::MIRRORED,
            state_flags::MIRRORED
        );
        assert_eq!(
            base.weighted().state & state_flags::MIRRORED,
            state_flags::MIRRORED
        );
        assert_eq!(
            base.moment().state & state_flags::MIRRORED,
            state_flags::MIRRORED
        );
        assert_eq!(base.with_mirror(true), base);
        assert_eq!(base.with_mirror(false).state, 0);
    }

    #[test]
    fn a_double_sided_pair_that_blends_splits_into_its_back_and_front_faces() {
        let glass = DrawKey {
            state: state_flags::CULL_NONE | state_flags::BLEND_NORMAL,
            ..lit(0)
        };
        assert!(glass.blends_both_faces());
        assert_eq!(
            glass.faces(false).state,
            state_flags::CULL_FRONT | state_flags::BLEND_NORMAL
        );
        assert_eq!(glass.faces(true).state, state_flags::BLEND_NORMAL);
        let one_sided = DrawKey {
            state: state_flags::BLEND_NORMAL,
            ..lit(0)
        };
        let opaque = DrawKey {
            state: state_flags::CULL_NONE,
            ..lit(0)
        };
        assert!(!one_sided.blends_both_faces());
        assert!(!opaque.blends_both_faces());
        for faces_camera in [
            template::SPRITE,
            template::SPRITE_MAP,
            template::LINE,
            template::LINE_LIT,
            template::PARTICLE,
            template::PARTICLE_MAP,
            template::PARTICLE_LIT,
            template::PARTICLE_LIT_MAP,
            template::PARTICLE_STRIP,
            template::PARTICLE_STRIP_LIT,
        ] {
            let quad = DrawKey {
                template: faces_camera,
                ..glass
            };
            assert!(!quad.blends_both_faces(), "template {faces_camera}");
        }
    }

    /// Every shader that reads the clock from the frame's values must have its templates in
    /// `reads_frame_clock`, or a still view of it would rest while its image still changes. A
    /// shader that reads a clock from its own block, which the frame uploads each frame, needs
    /// nothing: the comparison sees that block change.
    #[test]
    fn only_the_shaders_that_reads_frame_clock_names_read_the_frame_clock() {
        fn walk(dir: &std::path::Path, found: &mut Vec<String>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, found);
                } else if path.extension().is_some_and(|e| e == "wgsl")
                    && std::fs::read_to_string(&path)
                        .unwrap()
                        .contains("frame.clock")
                {
                    found.push(path.file_name().unwrap().to_string_lossy().into_owned());
                }
            }
        }
        let wgsl = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../null3d-shaders/wgsl");
        let mut found = Vec::new();
        walk(&wgsl, &mut found);
        found.sort();
        // The physical sky draws with its own template; the frame values that custom materials
        // read come from the builtins. A sky layer moves its clouds with the clock, so the layer
        // shader reads it too. A particle's field gust travels on the clock, so its shader reads it.
        // The lit channels read the channel that the frame's clock carries.
        assert_eq!(
            found,
            [
                "background_layer.wgsl",
                "builtins.wgsl",
                "lit.wgsl",
                "particle.wgsl",
                "sky_physical.wgsl"
            ]
        );
        assert!(reads_frame_clock(template::BACKGROUND_ATMOSPHERE));
        assert!(reads_frame_clock(template::BACKGROUND_ATMOSPHERE_STARS));
        assert!(reads_frame_clock(template::DEBUG_LIT_CHANNEL));
        assert!(reads_frame_clock(template::DEBUG_LIT_CHANNEL_MAPS));
        assert!(reads_frame_clock(template::CUSTOM_FIRST));
        assert!(!reads_frame_clock(template::FINAL));
    }
}
