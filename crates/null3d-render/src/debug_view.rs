//! Debug views: the whole scene drawn with one debug shading in place of each material's, for
//! development builds' `debug.view`. Each mesh and material pair keeps its mesh and its faces, and
//! draws with the debug view template, whose permutation bits pick the view:
//!
//! - normals: the world-space normal as a color, each axis from 0 to 1;
//! - depth: the distance from the camera as a gray, white at the near plane and black at the far
//!   plane, on a logarithmic scale for a perspective camera;
//! - overdraw: each fragment adds a little light, with no depth test, so bright areas show where
//!   many surfaces cover the same pixel;
//! - wireframe: each triangle's edges as lines in the material's color, from an edge index list
//!   per mesh part, as WebGL2 has no line fill mode;
//! - shadows: how much of the main directional light's shadow falls on each surface, as a gray
//!   from black in full shadow to white in full light. The gray is the shadow factor that lit
//!   shading multiplies the sun's light by, so tests can read shadows alone, without the lighting
//!   and the materials. A surface that receives no shadows shows white.
//! - local shadows: the same for the spot and point lights, as the least shadow factor of the
//!   lights that reach a surface and light the side it shows. A surface that no local light lights
//!   shows white.
//! - levels: one color for each level of detail that a draw picks, and a dither of two colors where
//!   two levels hand over in a fading band. A source that the size rule or a draw range hid draws
//!   at its base level in a striped marker color, at the place it would have drawn. Each level is
//!   its own bucket, so the culling carries the level in each entry and the view needs no shader
//!   for each material.
//! - motion: each pixel's whole motion since the last frame as a color: its direction as the hue,
//!   its length as the brightness (see [`crate::motion`]). The scene draws with its materials, so
//!   the depth and the masks are what the motion's readers see, and a full-screen step then draws
//!   the motion over the scene color.
//! - light map, light map direction and light map zero: what a material's light map gives each
//!   surface, before the direction weights it. A pair whose material draws a light map draws with
//!   the light-map view template that binds its maps; every other pair draws one marker color with
//!   the light-map view template that binds none (see [`LightMapUse`]).
//! - light-map weight, environment share and shading normal: the lit shader's own shading, with
//!   one value in place of the color, which the frame's clock names. The shading normal is not a
//!   public view: the pixel probe sets it while it reads the value back.
//!
//! A debug view also clears to black, hides the background texture and draws without the tone
//! mapping and the exposure, so its colors reach the canvas as the shader writes them.
//!
//! The debug switches of the material rows ([`RowSwitches`]) force values in the copy of each row
//! that the GPU reads, such as a light map's intensity, while the core's own rows keep the
//! sketch's values.

use null3d_gpu::drawlist::{permutation, state_flags, template};

use crate::materials::{MATERIAL_FLOATS, NO_MAP, param};
use crate::pipelines::{DepthBias, DrawKey};

/// Debug views, as the TypeScript API numbers them.
pub mod code {
    /// The materials' own shading.
    pub const LIT: u32 = 0;
    pub const NORMALS: u32 = 1;
    pub const DEPTH: u32 = 2;
    pub const OVERDRAW: u32 = 3;
    pub const WIREFRAME: u32 = 4;
    pub const SHADOWS: u32 = 5;
    pub const MOTION: u32 = 6;
    pub const LEVELS: u32 = 7;
    pub const LIGHT_MAP: u32 = 8;
    pub const LIGHT_MAP_DIRECTION: u32 = 9;
    pub const LIGHT_MAP_ZERO: u32 = 10;
    /// The direction weight against the shading normal, drawn as the weight over two.
    pub const LIGHT_MAP_WEIGHT: u32 = 11;
    /// The share of the light that the environment and the reflection probes give a surface.
    pub const ENVIRONMENT_SHARE: u32 = 12;
    /// The shading normal after the normal map, which the pixel probe reads back. It is not one
    /// of the engine's public views: only `debug.probePixel` sets it.
    pub const SHADING_NORMAL: u32 = 13;
    /// The spot and point lights' own shadows, which the local-shadow view draws.
    pub const SHADOWS_LOCAL: u32 = 14;
}

/// How a mesh and material pair draws its light map, which the light-map views show.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LightMapUse {
    /// The material draws no light map on the mesh: it has none, the light map's slot holds
    /// another family's map, its texture is not live, or the mesh has no texture coordinates.
    #[default]
    None,
    /// The material draws its light map on the mesh.
    Mapped,
    /// The material reads its light map on the second texture coordinates, which the mesh lacks,
    /// so the light map reads the first set in their place.
    FellBack,
}

/// How the scene draws: with its materials, or with one debug shading.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum DebugView {
    #[default]
    Lit = code::LIT as isize,
    Normals = code::NORMALS as isize,
    Depth = code::DEPTH as isize,
    Overdraw = code::OVERDRAW as isize,
    Wireframe = code::WIREFRAME as isize,
    Shadows = code::SHADOWS as isize,
    Motion = code::MOTION as isize,
    Levels = code::LEVELS as isize,
    LightMap = code::LIGHT_MAP as isize,
    LightMapDirection = code::LIGHT_MAP_DIRECTION as isize,
    LightMapZero = code::LIGHT_MAP_ZERO as isize,
    LightMapWeight = code::LIGHT_MAP_WEIGHT as isize,
    EnvironmentShare = code::ENVIRONMENT_SHARE as isize,
    ShadingNormal = code::SHADING_NORMAL as isize,
    ShadowsLocal = code::SHADOWS_LOCAL as isize,
}

impl DebugView {
    /// The view of a code in [`code`], or `None` for a code that names none.
    pub fn from_code(view: u32) -> Option<Self> {
        Some(match view {
            code::LIT => Self::Lit,
            code::NORMALS => Self::Normals,
            code::DEPTH => Self::Depth,
            code::OVERDRAW => Self::Overdraw,
            code::WIREFRAME => Self::Wireframe,
            code::SHADOWS => Self::Shadows,
            code::MOTION => Self::Motion,
            code::LEVELS => Self::Levels,
            code::LIGHT_MAP => Self::LightMap,
            code::LIGHT_MAP_DIRECTION => Self::LightMapDirection,
            code::LIGHT_MAP_ZERO => Self::LightMapZero,
            code::LIGHT_MAP_WEIGHT => Self::LightMapWeight,
            code::ENVIRONMENT_SHARE => Self::EnvironmentShare,
            code::SHADING_NORMAL => Self::ShadingNormal,
            code::SHADOWS_LOCAL => Self::ShadowsLocal,
            _ => return None,
        })
    }

    /// True for every view but the materials' own shading.
    pub const fn is_debug(self) -> bool {
        !matches!(self, Self::Lit)
    }

    /// True for the views that show a material's light map, whose keys depend on how each pair
    /// draws it ([`LightMapUse`]).
    pub const fn shows_light_maps(self) -> bool {
        matches!(
            self,
            Self::LightMap | Self::LightMapDirection | Self::LightMapZero
        )
    }

    /// True for the views that draw the lit shader's own shading with one value in place of the
    /// color: the light map's weight, the environment's share of the light, or the shading normal.
    /// Their keys are the lit shading's, with the template and bits of the lit channel's builds.
    pub const fn shows_lit_channels(self) -> bool {
        matches!(
            self,
            Self::LightMapWeight | Self::EnvironmentShare | Self::ShadingNormal
        )
    }

    /// The code that the lit channel's shader reads from the frame's clock, or 0 for a view that
    /// is not a lit channel.
    pub const fn lit_channel(self) -> f32 {
        match self {
            Self::LightMapWeight => 1.0,
            Self::EnvironmentShare => 2.0,
            Self::ShadingNormal => 3.0,
            _ => 0.0,
        }
    }

    /// The key that a mesh and material pair draws with in this view, from the key of its
    /// material's shading. Each debug view keeps the pair's mesh and which faces it culls, and
    /// drops the material's blending, depth options and depth bias. Overdraw adds every fragment
    /// without a depth test, so its pairs draw in the transparent pass. Wireframe draws lines. In
    /// the debug view template, the receive shadows bit picks the shadows views, whose low bit
    /// marks a surface that shows no shadows: [`receiving`] clears it on a receiver. The high bit
    /// with the receive bit, and without the low bit, shows the spot and point lights' coverage.
    /// The high bit alone marks a surface whose shading takes no light, which shows no shadows
    /// even where it receives them.
    ///
    /// The light-map views draw with a template of their own, whose debug view bits pick the
    /// view: none for the radiance, the low bit for the direction and the high bit for the zero
    /// texels. A pair whose material draws a light map (`light_map`) binds its maps through the
    /// template that reads them, and keeps the bits of a material with parallax, whose maps group
    /// has a shape of its own; the zero view of a mesh that fell back from the second texture
    /// coordinates takes both bits, so it shows the fallback. Every other pair draws the view's
    /// marker through the template that binds no maps.
    pub const fn draw_key(self, key: DrawKey, light_map: LightMapUse) -> DrawKey {
        let faces = key.state & (state_flags::CULL_NONE | state_flags::MIRRORED);
        let view = template::DEBUG_VIEW;
        let (template, bits, state) = match self {
            Self::Lit | Self::Motion => return key,
            Self::Normals => (view, 0, faces),
            Self::Depth => (view, permutation::DEBUG_VIEW_LOW, faces),
            Self::Overdraw => (
                view,
                permutation::DEBUG_VIEW_HIGH,
                faces | state_flags::NO_DEPTH_TEST | state_flags::BLEND_ADDITIVE,
            ),
            Self::Wireframe => (
                view,
                permutation::DEBUG_VIEW_LOW | permutation::DEBUG_VIEW_HIGH,
                state_flags::LINE_LIST,
            ),
            // Its buckets list the level code beside each entry, which WebGL2 reads only with the
            // fading bit, so every level draws with it.
            Self::Levels => (
                view,
                permutation::DEBUG_VIEW_LEVELS | permutation::LOD_FADE,
                faces,
            ),
            Self::Shadows if shades_with_lights(key.template) => (
                view,
                permutation::RECEIVE_SHADOWS | permutation::DEBUG_VIEW_LOW,
                faces,
            ),
            Self::Shadows => (
                view,
                permutation::RECEIVE_SHADOWS
                    | permutation::DEBUG_VIEW_LOW
                    | permutation::DEBUG_VIEW_HIGH,
                faces,
            ),
            // The local shadow view reads the high bit, where the sun's view reads neither bit: the
            // fragment then shows the shadow coverage of the spot and point lights. A pair whose
            // material takes no light keeps the low bit too, which shows full light.
            Self::ShadowsLocal if shades_with_lights(key.template) => (
                view,
                permutation::RECEIVE_SHADOWS | permutation::DEBUG_VIEW_HIGH,
                faces,
            ),
            Self::ShadowsLocal => (
                view,
                permutation::RECEIVE_SHADOWS
                    | permutation::DEBUG_VIEW_LOW
                    | permutation::DEBUG_VIEW_HIGH,
                faces,
            ),
            Self::LightMap => light_map_view(0, light_map, key.permutation, faces),
            Self::LightMapDirection => light_map_view(
                permutation::DEBUG_VIEW_LOW,
                light_map,
                key.permutation,
                faces,
            ),
            Self::LightMapZero => light_map_view(
                permutation::DEBUG_VIEW_HIGH,
                light_map,
                key.permutation,
                faces,
            ),
            Self::LightMapWeight | Self::EnvironmentShare | Self::ShadingNormal => {
                lit_channel_key(key.permutation, key.template, faces)
            }
        };
        DrawKey {
            template,
            permutation: bits,
            vertex_format: key.vertex_format,
            state,
            bias: DepthBias::NONE,
        }
    }
}

/// The template, permutation and state of a pair in the light-map view whose debug view bits are
/// `view`, from the permutation of the material's shading: the template that binds the material's
/// maps for a pair that draws its light map, with both bits in the zero view of a mesh that fell
/// back from the second texture coordinates, and the marker's template, which has no view bits,
/// for any other pair. For a material with parallax, the maps template keeps the parallax bit, so
/// the pipeline takes the layout of the parallax maps group that such a material binds, and the
/// displacement bit, which the parallax bit needs. The view's builds move no vertex either way.
const fn light_map_view(
    view: u32,
    light_map: LightMapUse,
    material: u32,
    faces: u32,
) -> (u32, u32, u32) {
    let parallax = if material & permutation::PARALLAX != 0 {
        permutation::DISPLACEMENT | permutation::PARALLAX
    } else {
        0
    };
    match light_map {
        LightMapUse::None => (template::LIGHT_MAP_VIEW, 0, faces),
        LightMapUse::FellBack if view == permutation::DEBUG_VIEW_HIGH => (
            template::LIGHT_MAP_VIEW_MAPS,
            permutation::DEBUG_VIEW_LOW | permutation::DEBUG_VIEW_HIGH | parallax,
            faces,
        ),
        LightMapUse::Mapped | LightMapUse::FellBack => {
            (template::LIGHT_MAP_VIEW_MAPS, view | parallax, faces)
        }
    }
}

/// The template, permutation and state of a pair in a lit channel view, from the permutation of
/// the material's shading and the template that draws it: the lit channel's template, which binds
/// the material's maps for the standard material's maps builds, with the bits that the channel's
/// two builds carry. Its total light is the light that the channel's own build drew, not the
/// frame's: the channel leaves out area lights, a coat and sheen, vertex colours, light through
/// the surface, weighted blending, row values, an alpha test and a light probe grid. A pair whose
/// shading is not the standard material's own, such as an unlit, sprite, particle, decal or custom
/// pair, draws the light-map views' marker, since it has no lit shading for the channel to show.
const fn lit_channel_key(material: u32, source: u32, faces: u32) -> (u32, u32, u32) {
    let lit = matches!(
        source,
        template::INSTANCED_LIT | template::INSTANCED_STANDARD_MAPS
    );
    if !lit {
        return (template::LIGHT_MAP_VIEW, 0, faces);
    }
    let maps = source == template::INSTANCED_STANDARD_MAPS;
    if maps {
        let bits = material
            & (permutation::SKIN
                | permutation::MORPH
                | permutation::INSTANCE_INDEX
                | permutation::VERTEX_TANGENT
                | permutation::DISPLACEMENT
                | permutation::PARALLAX
                | permutation::BUMP);
        return (template::DEBUG_LIT_CHANNEL_MAPS, bits, faces);
    }
    let bits = material & (permutation::SKIN | permutation::MORPH | permutation::INSTANCE_INDEX);
    (template::DEBUG_LIT_CHANNEL, bits, faces)
}

/// Bits of the code that `setDebugRows` takes: what the debug switches force in the material rows
/// that the GPU reads.
pub mod row_switch {
    /// Every material draws without its light map: the light map's intensity is 0.
    pub const NO_LIGHT_MAPS: u32 = 1;
    /// Every light map draws without its direction: the direction names no map.
    pub const NO_LIGHT_MAP_DIRECTIONS: u32 = 2;
    /// Every metal takes an environment strength of 0.
    pub const METAL_ENVIRONMENT_OFF: u32 = 4;
    /// Every metal takes an environment strength of at least 1.
    pub const METAL_ENVIRONMENT_ON: u32 = 8;
    /// Every bit.
    pub const EVERY: u32 =
        NO_LIGHT_MAPS | NO_LIGHT_MAP_DIRECTIONS | METAL_ENVIRONMENT_OFF | METAL_ENVIRONMENT_ON;
}

/// The debug switches of the material rows, as [`row_switch`] bits: what they force in the copy of
/// each row that the GPU reads. A metal is a material whose metalness is above 0. With both metal
/// bits, the environment's strength is 0.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RowSwitches(u32);

impl RowSwitches {
    /// The switches of `code`, without the bits that name none.
    pub const fn from_code(code: u32) -> Self {
        Self(code & row_switch::EVERY)
    }

    /// True while no switch forces a value, so the rows reach the GPU as the core holds them.
    pub const fn forces_nothing(self) -> bool {
        self.0 == 0
    }

    /// Forces the switches' values in `rows`, whole material rows that the GPU reads.
    pub fn apply(self, rows: &mut [f32]) {
        let on = |bit: u32| self.0 & bit != 0;
        for row in rows.as_chunks_mut::<MATERIAL_FLOATS>().0 {
            if on(row_switch::NO_LIGHT_MAPS) {
                row[param::LIGHT_MAP_INTENSITY] = 0.0;
            }
            if on(row_switch::NO_LIGHT_MAP_DIRECTIONS) {
                row[param::LIGHT_MAP_DIRECTION] = NO_MAP;
            }
            if row[param::METALNESS] > 0.0 {
                let strength = &mut row[param::ENV_INTENSITY];
                if on(row_switch::METAL_ENVIRONMENT_OFF) {
                    *strength = 0.0;
                } else if on(row_switch::METAL_ENVIRONMENT_ON) {
                    *strength = strength.max(1.0);
                }
            }
        }
    }
}

/// True for a template whose shading reflects the lights, so shadows fall on it: the standard
/// material's two templates, its two decal templates, and custom materials, which light their
/// surfaces as it does.
pub const fn shades_with_lights(template: u32) -> bool {
    template == template::INSTANCED_LIT
        || template == template::INSTANCED_STANDARD_MAPS
        || template == template::INSTANCED_LIT_LOOKUP
        || template == template::INSTANCED_STANDARD_MAPS_LOOKUP
        || template == template::DECAL
        || template == template::DECAL_MAPS
        || template == template::DEBUG_LIT_CHANNEL
        || template == template::DEBUG_LIT_CHANNEL_MAPS
        || template >= template::CUSTOM_FIRST
}

/// The key of a pair that the shadows views draw, from the key that [`DebugView::draw_key`] gave
/// it and the view that shows: the shadow views read the shadow maps where the pair receives
/// shadows, and show full light elsewhere. A pair whose material takes no light, or whose mesh does
/// not receive shadows, draws white. Every other debug view keeps its key.
pub const fn receiving(key: DrawKey, view: DebugView, receives: bool) -> DrawKey {
    if key.template != template::DEBUG_VIEW || key.permutation & permutation::RECEIVE_SHADOWS == 0 {
        return key;
    }
    let white =
        permutation::RECEIVE_SHADOWS | permutation::DEBUG_VIEW_LOW | permutation::DEBUG_VIEW_HIGH;
    let unlit = permutation::DEBUG_VIEW_LOW | permutation::DEBUG_VIEW_HIGH;
    if key.permutation & unlit == unlit || !receives {
        return DrawKey {
            permutation: white,
            ..key
        };
    }
    // A lit pair that receives shadows shows the sun's shadows or the local lights' coverage, and
    // the view's bit is the one that its key carries.
    let permutation = match view {
        DebugView::Shadows => permutation::RECEIVE_SHADOWS,
        DebugView::ShadowsLocal => permutation::RECEIVE_SHADOWS | permutation::DEBUG_VIEW_HIGH,
        _ => return key,
    };
    DrawKey { permutation, ..key }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BLENDED: DrawKey = DrawKey {
        template: template::INSTANCED_LIT,
        permutation: permutation::VERTEX_COLOR | permutation::ALPHA_MASK,
        vertex_format: 3,
        state: state_flags::CULL_NONE | state_flags::BLEND_NORMAL | state_flags::NO_DEPTH_WRITE,
        bias: DepthBias {
            constant: -2,
            slope_bits: 0,
        },
    };

    #[test]
    fn codes_name_each_view_once() {
        for view in 0..15 {
            assert_eq!(DebugView::from_code(view).map(|v| v as u32), Some(view));
        }
        assert_eq!(DebugView::from_code(15), None);
        assert!(DebugView::Motion.is_debug());
        assert_eq!(
            DebugView::Motion.draw_key(BLENDED, LightMapUse::None),
            BLENDED,
            "materials keep their shading"
        );
        assert!(!DebugView::Lit.is_debug());
        assert!(DebugView::Wireframe.is_debug());
    }

    #[test]
    fn the_lit_view_keeps_the_material_key() {
        assert_eq!(DebugView::Lit.draw_key(BLENDED, LightMapUse::None), BLENDED);
    }

    #[test]
    fn debug_views_keep_the_mesh_and_its_faces_and_drop_the_material() {
        let normals = DebugView::Normals.draw_key(BLENDED, LightMapUse::None);
        assert_eq!(normals.template, template::DEBUG_VIEW);
        assert_eq!(normals.permutation, 0);
        assert_eq!(normals.vertex_format, 3);
        assert_eq!(normals.state, state_flags::CULL_NONE);
        assert_eq!(normals.bias, DepthBias::NONE);
        assert!(!normals.blends());
        let depth = DebugView::Depth.draw_key(BLENDED, LightMapUse::None);
        assert_eq!(depth.permutation, permutation::DEBUG_VIEW_LOW);
        let overdraw = DebugView::Overdraw.draw_key(BLENDED, LightMapUse::None);
        assert_eq!(overdraw.permutation, permutation::DEBUG_VIEW_HIGH);
        assert!(overdraw.blends());
        assert_eq!(
            overdraw.state & !state_flags::BLEND,
            state_flags::CULL_NONE | state_flags::NO_DEPTH_TEST
        );
        let wireframe = DebugView::Wireframe.draw_key(BLENDED, LightMapUse::None);
        assert_eq!(
            wireframe.permutation,
            permutation::DEBUG_VIEW_LOW | permutation::DEBUG_VIEW_HIGH
        );
        assert_eq!(wireframe.state, state_flags::LINE_LIST);
    }

    #[test]
    fn the_levels_view_lists_its_level_and_fades_in_its_own_buckets() {
        let levels = DebugView::Levels.draw_key(BLENDED, LightMapUse::None);
        assert_eq!(levels.template, template::DEBUG_VIEW);
        assert_eq!(
            levels.permutation,
            permutation::DEBUG_VIEW_LEVELS | permutation::LOD_FADE
        );
        // No other view takes that combination, and the shadows view never meets it.
        for view in [
            DebugView::Normals,
            DebugView::Depth,
            DebugView::Overdraw,
            DebugView::Wireframe,
            DebugView::Shadows,
        ] {
            assert_ne!(
                view.draw_key(BLENDED, LightMapUse::None).permutation,
                levels.permutation
            );
        }
        assert_eq!(levels.state, state_flags::CULL_NONE);
        assert!(!levels.blends());
        assert_eq!(
            receiving(levels, DebugView::Levels, true),
            levels,
            "a shadow map adds nothing here"
        );
    }

    #[test]
    fn the_shadows_view_reads_the_shadow_maps_only_on_receivers() {
        let shadows = DebugView::Shadows.draw_key(BLENDED, LightMapUse::None);
        assert_eq!(
            shadows.permutation,
            permutation::RECEIVE_SHADOWS | permutation::DEBUG_VIEW_LOW
        );
        assert_eq!(shadows.state, state_flags::CULL_NONE);
        assert!(!shadows.blends());
        assert_eq!(
            receiving(shadows, DebugView::Shadows, true).permutation,
            permutation::RECEIVE_SHADOWS
        );
        // A pair that receives no shadows shows full light.
        let white = permutation::RECEIVE_SHADOWS
            | permutation::DEBUG_VIEW_LOW
            | permutation::DEBUG_VIEW_HIGH;
        assert_eq!(
            receiving(shadows, DebugView::Shadows, false).permutation,
            white
        );
        // The other debug views keep their keys on a receiver.
        let depth = DebugView::Depth.draw_key(BLENDED, LightMapUse::None);
        assert_eq!(receiving(depth, DebugView::Depth, true), depth);
        let wireframe = DebugView::Wireframe.draw_key(BLENDED, LightMapUse::None);
        assert_eq!(receiving(wireframe, DebugView::Wireframe, true), wireframe);
        // An unlit material shows no shadows.
        let unlit = DebugView::Shadows.draw_key(
            DrawKey {
                template: template::INSTANCED_UNLIT,
                ..BLENDED
            },
            LightMapUse::None,
        );
        assert_eq!(receiving(unlit, DebugView::Shadows, true), unlit);
    }

    #[test]
    fn the_local_shadows_view_reads_the_high_bit_and_marks_an_unlit_pair_white() {
        let local = DebugView::ShadowsLocal.draw_key(BLENDED, LightMapUse::None);
        // The high bit without the low one names the local lights' coverage, and a receiver keeps
        // that key as it is.
        assert_eq!(
            local.permutation,
            permutation::RECEIVE_SHADOWS | permutation::DEBUG_VIEW_HIGH
        );
        assert_eq!(
            receiving(local, DebugView::ShadowsLocal, true).permutation,
            permutation::RECEIVE_SHADOWS | permutation::DEBUG_VIEW_HIGH
        );
        // The sun's view keeps its own key, so the two views never share a bucket.
        let sun = DebugView::Shadows.draw_key(BLENDED, LightMapUse::None);
        assert_ne!(sun.permutation, local.permutation);
        // A pair that receives no shadows, and a material that takes no light, show full light.
        let white = permutation::RECEIVE_SHADOWS
            | permutation::DEBUG_VIEW_LOW
            | permutation::DEBUG_VIEW_HIGH;
        assert_eq!(
            receiving(local, DebugView::ShadowsLocal, false).permutation,
            white
        );
        let unlit = DebugView::ShadowsLocal.draw_key(
            DrawKey {
                template: template::INSTANCED_UNLIT,
                ..BLENDED
            },
            LightMapUse::None,
        );
        assert_eq!(
            unlit.permutation,
            permutation::RECEIVE_SHADOWS
                | permutation::DEBUG_VIEW_LOW
                | permutation::DEBUG_VIEW_HIGH
        );
        assert_eq!(receiving(unlit, DebugView::ShadowsLocal, true), unlit);
    }

    const LIGHT_MAP_VIEWS: [(DebugView, u32); 3] = [
        (DebugView::LightMap, 0),
        (DebugView::LightMapDirection, permutation::DEBUG_VIEW_LOW),
        (DebugView::LightMapZero, permutation::DEBUG_VIEW_HIGH),
    ];

    #[test]
    fn a_light_mapped_pair_binds_its_maps_and_any_other_draws_the_marker() {
        for (view, bits) in LIGHT_MAP_VIEWS {
            assert!(view.is_debug() && view.shows_light_maps(), "{view:?}");
            let mapped = view.draw_key(BLENDED, LightMapUse::Mapped);
            assert_eq!(mapped.template, template::LIGHT_MAP_VIEW_MAPS, "{view:?}");
            assert_eq!(mapped.permutation, bits, "{view:?}");
            // The pair keeps its mesh and its faces, and drops the material's blending and bias.
            assert_eq!(mapped.vertex_format, BLENDED.vertex_format);
            assert_eq!(mapped.state, state_flags::CULL_NONE);
            assert_eq!(mapped.bias, DepthBias::NONE);
            // The marker shows the same color in every light-map view, so its key names no view.
            let marker = view.draw_key(BLENDED, LightMapUse::None);
            assert_eq!(marker.template, template::LIGHT_MAP_VIEW, "{view:?}");
            assert_eq!(marker.permutation, 0, "{view:?}");
            // No light-map view receives shadows.
            assert_eq!(receiving(mapped, view, true), mapped);
            assert_eq!(receiving(marker, view, true), marker);
        }
        assert!(!DebugView::Normals.shows_light_maps());
        assert!(!DebugView::Lit.shows_light_maps());
    }

    /// Two rows: a dielectric with a light map and its direction, and a metal whose environment's
    /// strength is below 1.
    fn two_rows() -> Vec<f32> {
        let mut rows = vec![0.0; MATERIAL_FLOATS * 2];
        rows[param::LIGHT_MAP_INTENSITY] = 0.8;
        rows[param::LIGHT_MAP_DIRECTION] = 4097.0;
        rows[param::ENV_INTENSITY] = 0.5;
        let metal = &mut rows[MATERIAL_FLOATS..];
        metal[param::METALNESS] = 0.25;
        metal[param::LIGHT_MAP_INTENSITY] = 2.0;
        metal[param::LIGHT_MAP_DIRECTION] = 3.0;
        metal[param::ENV_INTENSITY] = 0.5;
        rows
    }

    #[test]
    fn the_row_switches_force_their_values_in_every_row() {
        let rows = two_rows();
        let switched = |code: u32| {
            let mut copy = rows.clone();
            RowSwitches::from_code(code).apply(&mut copy);
            copy
        };
        assert!(RowSwitches::default().forces_nothing());
        assert_eq!(switched(0), rows, "no switch forces nothing");
        let off = switched(row_switch::NO_LIGHT_MAPS);
        for row in off.as_chunks::<MATERIAL_FLOATS>().0 {
            assert_eq!(row[param::LIGHT_MAP_INTENSITY], 0.0);
        }
        let flat = switched(row_switch::NO_LIGHT_MAP_DIRECTIONS);
        for row in flat.as_chunks::<MATERIAL_FLOATS>().0 {
            assert_eq!(row[param::LIGHT_MAP_DIRECTION], NO_MAP);
            assert_ne!(row[param::LIGHT_MAP_INTENSITY], 0.0, "the radiance stays");
        }
        // The metal switches leave the dielectric's environment alone.
        let dark = switched(row_switch::METAL_ENVIRONMENT_OFF);
        assert_eq!(dark[param::ENV_INTENSITY], 0.5);
        assert_eq!(dark[MATERIAL_FLOATS + param::ENV_INTENSITY], 0.0);
        let bright = switched(row_switch::METAL_ENVIRONMENT_ON);
        assert_eq!(bright[param::ENV_INTENSITY], 0.5);
        assert_eq!(bright[MATERIAL_FLOATS + param::ENV_INTENSITY], 1.0);
        // A strength above 1 stays, and with both metal bits the strength is 0.
        let mut strong = rows.clone();
        strong[MATERIAL_FLOATS + param::ENV_INTENSITY] = 3.0;
        RowSwitches::from_code(row_switch::METAL_ENVIRONMENT_ON).apply(&mut strong);
        assert_eq!(strong[MATERIAL_FLOATS + param::ENV_INTENSITY], 3.0);
        let both = switched(row_switch::METAL_ENVIRONMENT_OFF | row_switch::METAL_ENVIRONMENT_ON);
        assert_eq!(both[MATERIAL_FLOATS + param::ENV_INTENSITY], 0.0);
        // A bit that names no switch forces nothing.
        assert!(RowSwitches::from_code(!row_switch::EVERY).forces_nothing());
    }

    /// The light-map views read the material row's flags and the direction's level where the core
    /// writes them, and the light map at the binding where the maps group holds it. The shared
    /// units of WebGL2 come from the standard material's maps code.
    #[test]
    fn the_light_map_views_read_the_rows_values_at_the_cores_places() {
        use crate::materials::{LIGHT_MAP_DIRECTION_SAME, MAP_SLOTS, MapSlot, flag};
        let shader = include_str!("../../null3d-shaders/wgsl/debug_view.wgsl");
        let lines = [
            format!("const SECOND_UV: u32 = {}u;", flag::SECOND_UV),
            format!("const LIGHT_MAP_RGBM: u32 = {}u;", flag::LIGHT_MAP_RGBM),
            format!("const FLAT_SHADING: u32 = {}u;", flag::FLAT_SHADING),
            format!("const LIGHT_SLOT: u32 = {}u;", MapSlot::Light as u32),
            format!("const LIGHT_MAP_DIRECTION_SAME: f32 = {LIGHT_MAP_DIRECTION_SAME:?};"),
            format!(
                "@group(1) @binding({}) var light_map: texture_2d_array<f32>;",
                MapSlot::Light as u32
            ),
            format!(
                "@group(1) @binding({}) var light_sampler: sampler;",
                MAP_SLOTS as u32 + MapSlot::Light as u32
            ),
        ];
        for line in lines {
            assert!(shader.contains(&line), "debug_view.wgsl lacks {line}");
        }
        assert!(shader.contains("#import null3d::material_maps::{unit_0_map"));
    }

    /// A material with parallax binds a maps group of the parallax shape, so its maps pipeline
    /// keeps the bit that picks that layout, and the displacement bit that it needs. A displaced
    /// material without parallax binds the plain shape and keeps neither, and the marker binds no
    /// maps.
    #[test]
    fn a_parallax_pair_keeps_its_parallax_bits_where_it_binds_its_maps() {
        let moved = permutation::DISPLACEMENT | permutation::PARALLAX;
        let pair = |bits: u32| DrawKey {
            template: template::INSTANCED_STANDARD_MAPS,
            permutation: bits | permutation::BUMP,
            ..BLENDED
        };
        let (parallax, displaced) = (pair(moved), pair(permutation::DISPLACEMENT));
        for (view, bits) in LIGHT_MAP_VIEWS {
            let mapped = view.draw_key(parallax, LightMapUse::Mapped);
            assert_eq!(mapped.permutation, bits | moved, "{view:?}");
            let plain = view.draw_key(displaced, LightMapUse::Mapped);
            assert_eq!(plain.permutation, bits, "{view:?}");
            let marker = view.draw_key(parallax, LightMapUse::None);
            assert_eq!(marker.permutation, 0, "{view:?}");
        }
        let fell_back = DebugView::LightMapZero.draw_key(parallax, LightMapUse::FellBack);
        assert_eq!(
            fell_back.permutation,
            permutation::DEBUG_VIEW_LOW | permutation::DEBUG_VIEW_HIGH | moved
        );
    }

    /// A lit channel view draws a standard material's pair through the lit channel's build, with
    /// the bits that place its vertices, and binds the material's maps for a maps build. A pair
    /// whose shading is not the standard material's draws the marker.
    #[test]
    fn a_lit_channel_view_keeps_the_pairs_placement_bits() {
        let lit = DrawKey {
            template: template::INSTANCED_LIT,
            permutation: permutation::SKIN | permutation::TONE_MAP | permutation::TRANSMISSION,
            ..BLENDED
        };
        let maps = DrawKey {
            template: template::INSTANCED_STANDARD_MAPS,
            permutation: permutation::SKIN
                | permutation::VERTEX_TANGENT
                | permutation::DISPLACEMENT
                | permutation::PARALLAX
                | permutation::BUMP
                | permutation::ALPHA_MASK,
            ..BLENDED
        };
        for view in [
            DebugView::LightMapWeight,
            DebugView::EnvironmentShare,
            DebugView::ShadingNormal,
        ] {
            assert!(view.is_debug() && view.shows_lit_channels(), "{view:?}");
            let plain = view.draw_key(lit, LightMapUse::None);
            assert_eq!(plain.template, template::DEBUG_LIT_CHANNEL, "{view:?}");
            assert_eq!(plain.permutation, permutation::SKIN, "{view:?}");
            assert_eq!(plain.state, state_flags::CULL_NONE);
            let mapped = view.draw_key(maps, LightMapUse::None);
            assert_eq!(
                mapped.template,
                template::DEBUG_LIT_CHANNEL_MAPS,
                "{view:?}"
            );
            assert_eq!(
                mapped.permutation,
                permutation::SKIN
                    | permutation::VERTEX_TANGENT
                    | permutation::DISPLACEMENT
                    | permutation::PARALLAX
                    | permutation::BUMP,
                "{view:?}"
            );
            assert_eq!(mapped.vertex_format, BLENDED.vertex_format);
            // The shading views draw no marker of their own: a pair with another shading shows
            // the light-map views' dark blue.
            let unlit = view.draw_key(
                DrawKey {
                    template: template::INSTANCED_UNLIT,
                    ..BLENDED
                },
                LightMapUse::None,
            );
            assert_eq!(unlit.template, template::LIGHT_MAP_VIEW, "{view:?}");
            assert_eq!(unlit.permutation, 0, "{view:?}");
            assert!(view.lit_channel() > 0.0, "{view:?}");
        }
        assert_eq!(DebugView::Lit.lit_channel(), 0.0);
        assert!(!DebugView::LightMap.shows_lit_channels());
    }

    #[test]
    fn only_the_zero_view_marks_a_mesh_that_fell_back_from_the_second_set() {
        let both = permutation::DEBUG_VIEW_LOW | permutation::DEBUG_VIEW_HIGH;
        let zero = DebugView::LightMapZero.draw_key(BLENDED, LightMapUse::FellBack);
        assert_eq!(zero.template, template::LIGHT_MAP_VIEW_MAPS);
        assert_eq!(zero.permutation, both);
        // The other two views show what the fallen-back set samples, as the lit shading does.
        for (view, bits) in &LIGHT_MAP_VIEWS[..2] {
            let key = view.draw_key(BLENDED, LightMapUse::FellBack);
            assert_eq!(
                (key.template, key.permutation),
                (template::LIGHT_MAP_VIEW_MAPS, *bits)
            );
        }
    }

    #[test]
    fn a_mirrored_one_sided_pair_keeps_its_mark_in_a_debug_view() {
        let mirrored = DrawKey {
            template: template::INSTANCED_LIT,
            permutation: 0,
            vertex_format: 0,
            state: state_flags::MIRRORED,
            bias: DepthBias::NONE,
        };
        let normals = DebugView::Normals.draw_key(mirrored, LightMapUse::None);
        assert_eq!(normals.state, state_flags::MIRRORED);
        let both = DebugView::Normals.draw_key(
            DrawKey {
                state: state_flags::CULL_NONE | state_flags::MIRRORED,
                ..mirrored
            },
            LightMapUse::None,
        );
        assert_eq!(both.state, state_flags::CULL_NONE | state_flags::MIRRORED);
    }
}
