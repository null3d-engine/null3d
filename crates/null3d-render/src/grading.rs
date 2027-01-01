//! Color grading and the vignette, which the final pass applies: the vignette to HDR color before
//! the tone mapping, and the table to the canvas color after the tone mapping and the sRGB
//! encoding, as three.js's `LUTPass` does after its `OutputPass`.
//!
//! A color grading table is a 3D texture of the texture store (see [`crate::textures`]): a lookup
//! table whose texel at (r, g, b) holds the graded color of that display color. The final pass
//! reads it with a linear filter between texel centers, as `LUTPass` does, and blends the result
//! with the color by the table's intensity. A table's file may name the range of colors that it
//! covers, its domain, which `LUTPass` leaves out; the final pass maps the color into it.
//!
//! The vignette multiplies each pixel's HDR color by a factor that falls from 1 at the canvas's
//! center toward its edges, as Filament, URP, Bevy and Babylon.js do: darkening before the tone
//! curve keeps bright corners from turning gray. Its default falloff, a power of 2, darkens linear
//! color under ACES about as three.js's `VignetteShader` darkens display color toward black, so a
//! port maps `offset` to the size and `darkness` to the intensity. Under AgX a falloff of 3, with
//! the intensity at 1 or less, matches.
//!
//! Both are values of the final pass's settings, not builds of its shader: the pass binds a blank
//! table of one texel while the sketch sets none, and its flags say what to apply. So turning
//! either on builds no pipeline. The 8-bit path's scene shaders tone map and encode color
//! themselves, so there the final pass grades display color, and multiplies the vignette's factor
//! into the linear value of the display color.
//!
//! The sharpening rides with them because the final pass applies it: the second step of the
//! two-step pass sharpens display color with RCAS at the whole canvas's render scale too (see
//! [`crate::final_pass`]).

use crate::frame::SceneSettings;
use null3d_core::handle::Handle;

/// A color grading table as the sketch sets it: its texture, how much of its color replaces the
/// pixel's, and the colors that its first and last texels stand for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Lut {
    /// The table's 3D texture in the texture store.
    pub texture: Handle,
    /// The share of the graded color, from 0 for none to 1 for all of it, as `LUTPass`'s
    /// intensity.
    pub intensity: f32,
    /// The color that the table's first texel along each axis stands for, red first.
    pub domain_min: [f32; 3],
    /// The color that its last texel along each axis stands for.
    pub domain_max: [f32; 3],
}

impl Lut {
    /// The scale and the offset that place a display color in a table of `size` texels along each
    /// axis, as texture coordinates from 0 to 1: the domain's ends land on the centers of the first
    /// and last texels, as `LUTPass` pulls each sample in by half a texel. The scale's last value
    /// holds the intensity. An axis whose domain gives no finite placement that spreads colors, such
    /// as an empty domain or one too wide or too narrow for 32-bit floats, takes the domain from 0
    /// to 1, so no pixel samples at NaN.
    pub(crate) fn placement(&self, size: [u32; 3]) -> ([f32; 4], [f32; 4]) {
        let mut scale = [0.0, 0.0, 0.0, self.intensity];
        let mut offset = [0.0; 4];
        for axis in 0..3 {
            let texels = size[axis].max(1) as f32;
            let span = self.domain_max[axis] - self.domain_min[axis];
            let inner = 1.0 - 1.0 / texels;
            scale[axis] = inner / span;
            offset[axis] = 0.5 / texels - self.domain_min[axis] * scale[axis];
            let placed = scale[axis] > 0.0 && scale[axis].is_finite() && offset[axis].is_finite();
            if !placed {
                scale[axis] = inner;
                offset[axis] = 0.5 / texels;
            }
        }
        (scale, offset)
    }
}

/// The vignette: at a place `d` from the canvas's center, in canvas widths and heights scaled by
/// the size, the factor is `mix(1 - intensity, 1, (1 - |d|²)^falloff)`, at least 0.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Vignette {
    /// How dark the edges turn: 0 leaves them as they are, and 1 darkens them to black where the
    /// falloff reaches 0. Above 1 they reach black sooner.
    pub intensity: f32,
    /// How much of the picture the darkening covers: it scales the distance from the center. From
    /// the square root of 2, the corners take the full intensity.
    pub size: f32,
    /// The power of the falloff from the center, above 0: higher values darken more of the
    /// picture.
    pub falloff: f32,
    /// The shape: 0 follows the canvas's shape, as three.js's does, and 1 makes a circle.
    pub roundness: f32,
}

impl Vignette {
    /// The vignette's four values as the final pass's settings hold them.
    pub(crate) fn uniform(self) -> [f32; 4] {
        [self.intensity, self.size, self.falloff, self.roundness]
    }
}

/// What the final pass grades a frame with: the table, once its texels are on the GPU, the
/// vignette, the built-in grading table that the sketch's grading values were baked into, and the
/// sharpening.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Grading {
    /// The table's GPU texture id, with its scale and offset (see [`Lut::placement`]).
    pub(crate) lut: Option<(u32, [f32; 4], [f32; 4])>,
    /// The GPU texture id of the built-in grading table, or `None` while the sketch grades with
    /// none. It maps a display color to its graded color.
    pub(crate) grade: Option<u32>,
    pub(crate) vignette: Option<Vignette>,
    /// The sharpening's strength, from 0 for off to 1 for the most, at the whole canvas's render
    /// scale only. The second step of the two-step pass applies it.
    pub(crate) sharpen: Option<f32>,
}

/// What the sketch asks of the color grading, the vignette and the sharpening.
#[derive(Debug, Default)]
pub(crate) struct GradingSettings {
    /// The sketch's color grading table.
    lut: Option<Lut>,
    /// The 3D texture of the built-in grading table, while the sketch grades with it.
    grade: Option<Handle>,
    /// The vignette while the sketch turns it on.
    vignette: Option<Vignette>,
    /// The sharpening's strength while the sketch turns it on.
    sharpen: Option<f32>,
}

impl SceneSettings {
    /// Grades the canvas color with a color grading table, or with none with `None`, from the next
    /// recorded frame on. A table that is not live, or whose texels are not on the GPU yet, grades
    /// nothing.
    pub fn set_lut(&mut self, lut: Option<Lut>) {
        self.grading.lut = lut;
    }

    /// Grades the canvas color with the built-in grading table in 3D texture `texture`, or with
    /// none with `None`, from the next recorded frame on. A job worker bakes the sketch's grading
    /// values into the table's texels. The pass keeps the table's last texels on the GPU while a
    /// later bake uploads, so changing the values leaves no frame ungraded.
    pub fn set_grade(&mut self, texture: Option<Handle>) {
        self.grading.grade = texture;
    }

    /// Turns the vignette on with its settings, or off with `None`, from the next recorded frame
    /// on.
    pub fn set_vignette(&mut self, vignette: Option<Vignette>) {
        self.grading.vignette = vignette;
    }

    /// Sharpens the canvas color with `strength`, from 0 for off to 1 for the most, or turns the
    /// sharpening off with `None`, from the next recorded frame on.
    pub fn set_sharpen(&mut self, sharpen: Option<f32>) {
        self.grading.sharpen = sharpen;
    }

    /// True while the sketch sets a color grading table or the built-in grading, or the vignette on
    /// the HDR path, outside a debug view, whose colors reach the canvas as its shader writes
    /// them. The final pass then runs on every path. On the 8-bit path the scene shaders apply the
    /// vignette.
    pub(crate) fn grades(&self) -> bool {
        (self.grading.lut.is_some()
            || self.grading.grade.is_some()
            || self.final_vignette().is_some())
            && !self.debug_view.is_debug()
    }

    /// The vignette that the final pass applies: the sketch's on the HDR path, none on the 8-bit
    /// path.
    fn final_vignette(&self) -> Option<Vignette> {
        self.grading
            .vignette
            .filter(|_| self.canvas.scene_color.is_hdr())
    }

    /// The vignette's values that the scene shaders apply before their tone mapping: the sketch's
    /// on the 8-bit path outside a debug view, else zeros, which apply none.
    pub(crate) fn scene_vignette(&self) -> [f32; 4] {
        match self.grading.vignette {
            Some(vignette) if !self.canvas.scene_color.is_hdr() && !self.debug_view.is_debug() => {
                vignette.uniform()
            }
            _ => [0.0; 4],
        }
    }

    /// What the final pass grades the frame with: the table once its texels are on the GPU, the
    /// vignette, and the sharpening. Nothing in a debug view.
    pub(crate) fn grading(&self) -> Grading {
        if self.debug_view.is_debug() {
            return Grading::default();
        }
        let lut = self.grading.lut.and_then(|lut| {
            let (texture, size) = self.textures.ready_volume(lut.texture)?;
            let (scale, offset) = lut.placement(size);
            Some((texture, scale, offset))
        });
        let grade = self
            .grading
            .grade
            .and_then(|texture| self.textures.held_volume(texture));
        Grading {
            lut,
            grade,
            vignette: self.final_vignette(),
            sharpen: self.sharpen(),
        }
    }

    /// The sharpening's strength, or `None` while the sketch turns it off.
    pub(crate) fn sharpen(&self) -> Option<f32> {
        self.grading.sharpen.filter(|_| !self.debug_view.is_debug())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lut(min: f32, max: f32) -> Lut {
        Lut {
            texture: Handle::NONE,
            intensity: 0.75,
            domain_min: [min; 3],
            domain_max: [max; 3],
        }
    }

    /// Where a color lands in a table of `size` texels, as texture coordinates.
    fn place(lut: &Lut, size: u32, color: f32) -> f32 {
        let (scale, offset) = lut.placement([size; 3]);
        color * scale[0] + offset[0]
    }

    #[test]
    fn the_domain_s_ends_land_on_the_first_and_last_texel_centers() {
        let size = 33;
        let half = 0.5 / size as f32;
        for (min, max) in [(0.0, 1.0), (-0.25, 2.0)] {
            let table = lut(min, max);
            assert!((place(&table, size, min) - half).abs() < 1e-6);
            assert!((place(&table, size, max) - (1.0 - half)).abs() < 1e-6);
            assert_eq!(table.placement([size; 3]).0[3], 0.75);
        }
    }

    #[test]
    fn a_domain_past_32_bit_floats_places_colors_as_the_unit_domain() {
        let size = 17;
        let unit = lut(0.0, 1.0).placement([size; 3]);
        for (min, max) in [
            (f32::NEG_INFINITY, 1.0),
            (0.0, 1e-40),
            (-3e38, 3e38),
            (1.0, 1.0),
        ] {
            assert_eq!(lut(min, max).placement([size; 3]), unit, "{min} to {max}");
        }
    }

    #[test]
    fn the_unit_domain_matches_three_js_lut_pass() {
        // LUTPass reads halfPixelWidth + color * (1 - pixelWidth).
        let size = 17;
        let table = lut(0.0, 1.0);
        for color in [0.0, 0.3, 0.5, 1.0] {
            let three = 0.5 / size as f32 + color * (1.0 - 1.0 / size as f32);
            assert!((place(&table, size, color) - three).abs() < 1e-6);
        }
    }
}
