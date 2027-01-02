//! The output transform: how the scene's linear color reaches the canvas.
//!
//! Where the device can, scene passes draw linear HDR color into a float target, the scene color.
//! The final pass then applies the tone mapping, encodes sRGB and dithers. Scene shaders do that
//! themselves into an 8-bit target of the canvas's format, the 8-bit path, where
//! the anti-aliasing mode needs what the float target cannot do: MSAA in WebGPU's compatibility
//! mode, and on WebGL2 devices whose float targets fail the engine's test for that mode. The page
//! can force the 8-bit path too. With MSAA, while the render scale cannot drop below 1, the 8-bit
//! target resolves straight into the canvas and the frame has no final pass. Otherwise the final
//! pass copies it into the canvas (see [`crate::frame_graph`]).
//!
//! # Exposure
//!
//! The scene color holds exposed color: the exposure scales every light at its source, not the
//! scene color at the end, as Filament and Godot do. The core multiplies it into the lights, the
//! background color and the fog color on the CPU, and the scene shaders multiply it into the
//! colors that come from materials and textures: emissive light, light maps, unlit colors and the
//! background texture. Everything before the tone mapping is linear, so the picture is the same as
//! with the exposure at the end. Values stay near 1 even in scenes in real units, such as a sun of
//! 100,000 lux at the exposure of EV100 15, which would pass the largest 16-bit float otherwise.
//! The final pass applies an exposure of 1, and bloom's threshold takes the exposure, so a
//! threshold keeps its meaning before the exposure, as three.js's `UnrealBloomPass` has it.
//!
//! The background is part of the scene: exposure and tone mapping change it as they change the
//! objects, as in three.js's WebGPURenderer. The HDR path clears the scene color to the exposed
//! linear background. The 8-bit path clears its target to the background after the output
//! transform, which this module computes on the CPU with the shaders' formulas.
//!
//! The tone mapping operators follow three.js's formulas, as `null3d::color` in the shader library
//! writes them. Their codes are the same in the core, `null3d::tonemap` and the TypeScript API.
//!
//! The anti-aliasing mode is fixed when the frame builder starts. MSAA draws the scene with 4
//! samples per pixel. FXAA and no anti-aliasing draw it with one, and the final pass runs FXAA on
//! the scene color before the output transform. On the 8-bit path with one sample, the final pass
//! reads the scene color as display color and only copies it, or runs FXAA on it.

use null3d_gpu::drawlist::{format, permutation, sizes::OUTPUT_UNIFORM_BYTES};

use crate::frame::linear_to_srgb;

/// The brightest linear color that the scene color stores, as `null3d::color` has it. The scene
/// shaders limit what they write to it, because some GPUs store a larger value as infinity, which
/// the tone mapping curves turn into black.
const HDR_LIMIT: f32 = 65_472.0;

/// Linear color in the scene's units, such as the fog's or the background's color, times
/// `exposure`: the exposed color that the scene color holds. Each channel is no brighter than
/// `HDR_LIMIT`, as the scene shaders limit theirs, and one below it keeps its value.
pub(crate) fn exposed(c: [f32; 3], exposure: f32) -> [f32; 3] {
    c.map(|v| (v * exposure).min(HDR_LIMIT))
}

/// How the output maps HDR color to the display, named after three.js's operators.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u32)]
pub enum ToneMapping {
    /// ACES filmic, three.js's `ACESFilmicToneMapping`, kept for ports of three.js scenes that set
    /// it. It shifts the hues of bright colors, so new scenes use AgX.
    Aces = 0,
    /// AgX, three.js's `AgXToneMapping`: it keeps the hues of bright colors on their way to white.
    Agx = 1,
    /// Khronos PBR Neutral, three.js's `NeutralToneMapping`.
    Neutral = 2,
    /// No curve: the exposed color, clipped at 1, as three.js's `LinearToneMapping` gives it.
    None = 3,
    /// AgX with Filament's punchy look, and the engine's default: more contrast and color after
    /// AgX's curve, with AgX's hues.
    #[default]
    AgxPunchy = 4,
}

impl ToneMapping {
    /// Every operator, in code order.
    pub const ALL: [Self; 5] = [
        Self::Aces,
        Self::Agx,
        Self::Neutral,
        Self::None,
        Self::AgxPunchy,
    ];

    /// The operator's code, which the shaders and the TypeScript API share.
    pub const fn code(self) -> u32 {
        self as u32
    }

    /// The operator of a code, or `None` for a code that names none.
    pub fn from_code(code: u32) -> Option<Self> {
        Self::ALL.into_iter().find(|mode| mode.code() == code)
    }

    /// The operator's constant's name in the shader library.
    pub const fn shader_name(self) -> &'static str {
        match self {
            Self::Aces => "ACES",
            Self::Agx => "AGX",
            Self::Neutral => "NEUTRAL",
            Self::None => "NONE",
            Self::AgxPunchy => "AGX_PUNCHY",
        }
    }

    /// Exposed linear color after the operator: linear color from 0 to 1, as the shaders compute it.
    pub fn apply(self, c: [f32; 3]) -> [f32; 3] {
        match self {
            Self::Aces => aces(c),
            Self::Agx => agx(c, false),
            Self::AgxPunchy => agx(c, true),
            Self::Neutral => neutral(c),
            Self::None => c.map(|v| v.clamp(0.0, 1.0)),
        }
    }
}

/// The exposure and the tone mapping that the output applies.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Output {
    pub tone_mapping: ToneMapping,
    /// Scales linear scene color before the tone mapping, at each light's source (see the module
    /// documentation).
    pub exposure: f32,
}

impl Default for Output {
    fn default() -> Self {
        Self {
            tone_mapping: ToneMapping::default(),
            exposure: 1.0,
        }
    }
}

impl Output {
    /// Linear color in the scene's units, such as a background color, times the exposure: the
    /// exposed color that the scene color holds, no brighter than its limit.
    pub fn expose(self, c: [f32; 3]) -> [f32; 3] {
        exposed(c, self.exposure)
    }

    /// The block that the scene shaders read, with no flags and no render size.
    pub fn uniform(self) -> OutputUniform {
        OutputUniform {
            exposure: self.exposure,
            tone_mapping: self.tone_mapping.code(),
            flags: 0,
            render_size: 0,
        }
    }
}

/// The output settings as the shaders' `Output` block lays them out. Scene shaders read the
/// exposure, which they multiply into the colors of materials and textures, and the tone mapping.
/// Only the final pass reads the flags and the render size, and its exposure is 1.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct OutputUniform {
    pub exposure: f32,
    pub tone_mapping: u32,
    /// Flags: [`OutputUniform::DISPLAY_COLOR`], [`OutputUniform::VIGNETTE`], [`OutputUniform::LUT`],
    /// [`OutputUniform::GRADE`], [`OutputUniform::OUTLINE`], [`OutputUniform::AUTO_EXPOSURE`],
    /// [`OutputUniform::SHARPEN`] and [`OutputUniform::UNMAPPED`], which the final pass reads, and
    /// [`OutputUniform::SMALL_SCENE_COLOR`] and [`OutputUniform::SCENE_COLOR_TRUNCATES`], which the
    /// scene shaders read.
    pub flags: u32,
    /// The part of the scene color that the scene drew, from its top-left corner: the width in
    /// pixels in the low 16 bits, and the height in the high 16 bits.
    pub render_size: u32,
}

const _: () = assert!(std::mem::size_of::<OutputUniform>() == OUTPUT_UNIFORM_BYTES as usize);

impl OutputUniform {
    /// The flag that says the scene color holds display color, which the scene shaders tone
    /// mapped and encoded already, so the final pass leaves the color as it is.
    pub const DISPLAY_COLOR: u32 = 1;
    /// The flag that turns the final pass's vignette on.
    pub const VIGNETTE: u32 = 2;
    /// The flag that turns the final pass's color grading table on.
    pub const LUT: u32 = 4;
    /// The flag that makes the final pass draw the outline's line.
    pub const OUTLINE: u32 = 8;
    /// The flag that makes the final pass multiply HDR color by the automatic exposure's texel.
    pub const AUTO_EXPOSURE: u32 = 16;
    /// The flag that makes the pass the first of two steps below the whole canvas's render scale:
    /// it draws one texel for each render pixel into a target of the render size, and leaves the
    /// dither to the second step.
    pub const RESOLVE: u32 = 32;
    /// The flag that makes the pass dither even where it holds display color. The second step sets
    /// it when the first step's target came from high dynamic range color.
    pub const DITHER: u32 = 64;
    /// The flag that sharpens the display color at the whole canvas's render scale. The second step
    /// sets it while the sketch asks for sharpening.
    pub const SHARPEN: u32 = 128;
    /// The flag that grades the display color with the built-in grading table, which a job worker
    /// baked from the sketch's grading values.
    pub const GRADE: u32 = 256;
    /// The flag that makes the pass leave the tone curve off each pixel whose surface keeps its
    /// display color, which the mask's blue channel marks.
    pub const UNMAPPED: u32 = 512;
    /// The flag that tells the scene shaders that they write the packed small float format, whose
    /// steps a dithered write hides. A value cleared or written by the final pass ignores it.
    pub const SMALL_SCENE_COLOR: u32 = 1 << 10;
    /// The flag that tells the scene shaders that the device writes the packed small float format
    /// by rounding toward zero. The dither then adds the half step that the conversion takes away.
    pub const SCENE_COLOR_TRUNCATES: u32 = 1 << 11;
    /// The flag that makes the final pass bring each pixel's surroundings toward middle gray by
    /// local exposure.
    pub const LOCAL_EXPOSURE: u32 = 1 << 12;
    /// The flag that lets the final pass show light past white brighter than the screen's white.
    pub const BRIGHT_SCREEN: u32 = 1 << 13;
    /// The tone-mapping code of a reflection probe's capture view on the 8-bit path, past every
    /// operator's: the scene shaders write the exposed light itself, encoded by
    /// [`encode_radiance`], in place of the display's color. The probe's filter decodes it back
    /// into light, so a surface that reflects the probe takes the tone curve once.
    pub const CAPTURE_RADIANCE: u32 = 5;
    /// The tone-mapping code of an overlay's frame (see [`crate::overlay`]): a custom material
    /// writes its own color encoded as sRGB, with no curve, vignette or dither.
    pub const OVERLAY: u32 = 6;

    /// Sets the size the scene drew at, in pixels. Each side keeps its low 16 bits, which hold any
    /// texture size a GPU makes.
    pub fn set_render_size(&mut self, (width, height): (u32, u32)) {
        self.render_size = (width & 0xffff) | (height & 0xffff) << 16;
    }

    /// The block as bytes, for an upload.
    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: the struct is `repr(C)` and made only of 4-byte fields, so it has no padding, and
        // any bytes of it are initialized.
        unsafe {
            std::slice::from_raw_parts(
                (self as *const Self).cast::<u8>(),
                std::mem::size_of::<Self>(),
            )
        }
    }
}

/// How the engine smooths the edges of what it draws. Each mode works on every GPU path.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(u32)]
pub enum Antialias {
    /// No anti-aliasing: one sample per pixel, and no smoothing.
    None = 0,
    /// FXAA in the final pass, over a scene drawn with one sample per pixel.
    Fxaa = 1,
    /// MSAA with 4 samples per pixel, the engine's default.
    #[default]
    Msaa = 2,
}

impl Antialias {
    /// Every mode, in code order.
    pub const ALL: [Self; 3] = [Self::None, Self::Fxaa, Self::Msaa];

    /// The mode's code, which the TypeScript API shares.
    pub const fn code(self) -> u32 {
        self as u32
    }

    /// The mode of a code, or `None` for a code that names none.
    pub fn from_code(code: u32) -> Option<Self> {
        Self::ALL.into_iter().find(|mode| mode.code() == code)
    }

    /// Samples per pixel of the scene's color and depth targets.
    pub const fn samples(self) -> u32 {
        match self {
            Self::Msaa => 4,
            Self::None | Self::Fxaa => 1,
        }
    }
}

/// The target that scene passes draw into.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SceneColor {
    format: u32,
    /// True when the device converts a value written to the packed small float format by rounding
    /// toward zero, as the start-up probe measured, and false otherwise or when it was unmeasured.
    truncates: bool,
    /// The bits of the brightest linear value that the canvas shows, where 1 is white. The bits
    /// keep the type's equality whole.
    brightest: u32,
}

impl SceneColor {
    /// The 8-bit path: a target of the canvas's format, which the scene shaders tone map into.
    pub const EIGHT_BIT: Self = Self {
        format: format::CANVAS,
        truncates: false,
        brightest: 1.0f32.to_bits(),
    };

    /// The scene color in a format: `RGBA16_FLOAT` or `RG11B10_UFLOAT` for HDR color, and the
    /// 8-bit path for any other.
    pub const fn from_format(code: u32) -> Self {
        match code {
            format::RGBA16_FLOAT | format::RG11B10_UFLOAT => Self {
                format: code,
                truncates: false,
                brightest: 1.0f32.to_bits(),
            },
            _ => Self::EIGHT_BIT,
        }
    }

    /// The color with the device's conversion into the packed small float format, as measured.
    pub const fn rounding(mut self, truncates: bool) -> Self {
        self.truncates = truncates;
        self
    }

    /// The color for a canvas that shows light up to `brightest` times white. Only HDR color
    /// holds such light, so the 8-bit path keeps white as its brightest value, and so does a value
    /// below 1 or one that is no number.
    pub fn brightest(mut self, brightest: f32) -> Self {
        if self.is_hdr() && brightest.is_finite() {
            self.brightest = brightest.max(1.0).to_bits();
        }
        self
    }

    /// The brightest linear value that the canvas shows: 1 for white, and more on a screen that
    /// shows brighter light.
    pub fn brightest_value(self) -> f32 {
        f32::from_bits(self.brightest)
    }

    /// The target's format.
    pub const fn format(self) -> u32 {
        self.format
    }

    /// True for HDR color, which the final pass tone maps.
    pub const fn is_hdr(self) -> bool {
        self.format != format::CANVAS
    }

    /// True when the scene color is the packed small float format and the device writes it by
    /// rounding toward zero, so the scene shaders dither their writes into it.
    pub const fn rounds_toward_zero(self) -> bool {
        self.truncates && self.format == format::RG11B10_UFLOAT
    }

    /// True when a reflection probe's capture views store their light encoded by
    /// [`encode_radiance`] in an 8-bit target: on the 8-bit path, whose pipelines every view
    /// shares. The probe's filter decodes it.
    pub const fn encodes_captures(self) -> bool {
        !self.is_hdr()
    }

    /// The permutation bits of the scene pipelines: the 8-bit path's shaders tone map themselves.
    pub const fn permutation(self) -> u32 {
        if self.is_hdr() {
            0
        } else {
            permutation::TONE_MAP
        }
    }

    /// The color that clears the scene color: the exposed linear background for HDR color, and
    /// on the 8-bit path the background after the output transform, encoded as sRGB, or for a
    /// reflection probe's capture view (`capture`) the light encoded by [`encode_radiance`] as
    /// sRGB, as its scene shaders store it. Both paths take the exposed background no brighter
    /// than `HDR_LIMIT`, as `expose` gives it. `None` for no background clears to transparent black
    /// on a transparent canvas, and to opaque black elsewhere.
    pub fn clear_color(
        self,
        background: Option<[f32; 3]>,
        transparent: bool,
        output: Output,
        capture: bool,
    ) -> [f32; 4] {
        let Some(background) = background else {
            return [0.0, 0.0, 0.0, if transparent { 0.0 } else { 1.0 }];
        };
        let exposed = output.expose(background);
        let [r, g, b] = if self.is_hdr() {
            exposed
        } else if capture {
            exposed.map(encode_radiance).map(linear_to_srgb)
        } else {
            output.tone_mapping.apply(exposed).map(linear_to_srgb)
        };
        [r, g, b, 1.0]
    }
}

/// The stops of light that [`encode_radiance`] spreads its values over, so that its top value
/// holds `HDR_LIMIT`, the most light that the scene shaders give.
const RADIANCE_STOPS: f32 = 20.0;
/// The scale of the light under the logarithm of [`encode_radiance`], which gives dark light the
/// codes that a step of the logarithm alone would leave too coarse.
const RADIANCE_SCALE: f32 = 16.0;

/// Exposed linear light `v`, from 0 up, as a value from 0 to 1 that an 8-bit target holds: how a
/// probe's capture view on the 8-bit path stores light, as `null3d::tonemap` encodes it, and
/// `(2^(20 e) - 1) / 16` gives it back. The logarithm spreads the codes evenly over the light's
/// stops up to `HDR_LIMIT`, and the sRGB code on top gives dark light finer ones.
/// A filter or MSAA that averages two values gives light between the two lights.
pub fn encode_radiance(v: f32) -> f32 {
    ((1.0 + RADIANCE_SCALE * v.max(0.0)).log2() / RADIANCE_STOPS).min(1.0)
}

impl Default for SceneColor {
    fn default() -> Self {
        Self::EIGHT_BIT
    }
}

/// A 3 x 3 matrix by columns, as the shaders declare them.
type Mat3 = [[f32; 3]; 3];

fn mul(m: &Mat3, v: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|row| m[0][row] * v[0] + m[1][row] * v[1] + m[2][row] * v[2])
}

const ACES_INPUT: Mat3 = [
    [0.59719, 0.07600, 0.02840],
    [0.35458, 0.90834, 0.13383],
    [0.04823, 0.01566, 0.83777],
];
const ACES_OUTPUT: Mat3 = [
    [1.60475, -0.10208, -0.00327],
    [-0.53108, 1.10813, -0.07276],
    [-0.07367, -0.00605, 1.07602],
];

fn aces(c: [f32; 3]) -> [f32; 3] {
    let fitted = mul(&ACES_INPUT, c.map(|v| v / 0.6)).map(|v| {
        let a = v * (v + 0.024_578_6) - 0.000_090_537;
        let b = v * (0.983_729 * v + 0.432_951) + 0.238_081;
        a / b
    });
    mul(&ACES_OUTPUT, fitted).map(|v| v.clamp(0.0, 1.0))
}

const LINEAR_REC2020_TO_LINEAR_SRGB: Mat3 = [
    [1.6605, -0.1246, -0.0182],
    [-0.5876, 1.1329, -0.1006],
    [-0.0728, -0.0083, 1.1187],
];
const LINEAR_SRGB_TO_LINEAR_REC2020: Mat3 = [
    [0.6274, 0.0691, 0.0164],
    [0.3293, 0.9195, 0.0880],
    [0.0433, 0.0113, 0.8956],
];
const AGX_INSET: Mat3 = [
    [0.856_627_17, 0.137_318_97, 0.111_898_21],
    [0.095_121_24, 0.761_242, 0.076_799_415],
    [0.048_251_607, 0.101_439_04, 0.811_302_36],
];
const AGX_OUTSET: Mat3 = [
    [1.127_100_6, -0.141_329_77, -0.141_329_77],
    [-0.110_606_64, 1.157_823_7, -0.110_606_64],
    [-0.016_493_939, -0.016_493_939, 1.251_936_4],
];
const AGX_MIN_EV: f32 = -12.47393;
const AGX_MAX_EV: f32 = 4.026069;

/// The punchy look's power and saturation, as `null3d::color` has them.
const AGX_PUNCHY_POWER: f32 = 1.35;
const AGX_PUNCHY_SATURATION: f32 = 1.4;

/// AgX, with the punchy look after the contrast curve when `punchy` is true.
fn agx(c: [f32; 3], punchy: bool) -> [f32; 3] {
    let inset = mul(&AGX_INSET, mul(&LINEAR_SRGB_TO_LINEAR_REC2020, c));
    let mut curved = inset.map(|v| {
        let x = ((v.max(1e-10).log2() - AGX_MIN_EV) / (AGX_MAX_EV - AGX_MIN_EV)).clamp(0.0, 1.0);
        let x2 = x * x;
        let x4 = x2 * x2;
        15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x
            - 0.00232
    });
    if punchy {
        let looked = curved.map(|v| v.max(0.0).powf(AGX_PUNCHY_POWER));
        let luma = 0.2126 * looked[0] + 0.7152 * looked[1] + 0.0722 * looked[2];
        curved = looked.map(|v| luma + AGX_PUNCHY_SATURATION * (v - luma));
    }
    let rec2020 = mul(&AGX_OUTSET, curved).map(|v| v.max(0.0).powf(2.2));
    mul(&LINEAR_REC2020_TO_LINEAR_SRGB, rec2020).map(|v| v.clamp(0.0, 1.0))
}

fn neutral(c: [f32; 3]) -> [f32; 3] {
    const START_COMPRESSION: f32 = 0.8 - 0.04;
    const DESATURATION: f32 = 0.15;
    let x = c[0].min(c[1]).min(c[2]);
    let toe = if x < 0.08 { x - 6.25 * x * x } else { 0.04 };
    let shifted = c.map(|v| v - toe);
    let peak = shifted[0].max(shifted[1]).max(shifted[2]);
    if peak < START_COMPRESSION {
        return shifted;
    }
    let d = 1.0 - START_COMPRESSION;
    let new_peak = 1.0 - d * d / (peak + d - START_COMPRESSION);
    let g = 1.0 - 1.0 / (DESATURATION * (peak - new_peak) + 1.0);
    shifted.map(|v| {
        let scaled = v * (new_peak / peak);
        scaled + (new_peak - scaled) * g
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Values from three.js's formulas, ported to JavaScript in double precision, at an exposure
    /// of 1.
    const THREE: [(ToneMapping, [f32; 3], [f32; 3]); 12] = [
        (
            ToneMapping::Aces,
            [0.18, 0.18, 0.18],
            [0.213_105, 0.213_105, 0.213_103],
        ),
        (
            ToneMapping::Aces,
            [1.0, 0.5, 0.25],
            [0.789_263, 0.569_175, 0.364_231],
        ),
        (
            ToneMapping::Aces,
            [8.0, 2.0, 0.1],
            [1.0, 0.905_924, 0.583_989],
        ),
        (
            ToneMapping::Agx,
            [0.18, 0.18, 0.18],
            [0.214_549, 0.214_502, 0.214_499],
        ),
        (
            ToneMapping::Agx,
            [1.0, 0.5, 0.25],
            [0.607_567, 0.424_799, 0.305_538],
        ),
        (
            ToneMapping::Agx,
            [8.0, 2.0, 0.1],
            [1.0, 0.772_171, 0.541_901],
        ),
        (ToneMapping::Neutral, [0.18, 0.18, 0.18], [0.14, 0.14, 0.14]),
        (
            ToneMapping::Neutral,
            [1.0, 0.5, 0.25],
            [0.869_091, 0.422_529, 0.199_248],
        ),
        (
            ToneMapping::Neutral,
            [8.0, 2.0, 0.1],
            [0.992_258, 0.626_549, 0.510_742],
        ),
        (ToneMapping::None, [0.18, 0.18, 0.18], [0.18, 0.18, 0.18]),
        (ToneMapping::None, [1.0, 0.5, 0.25], [1.0, 0.5, 0.25]),
        (ToneMapping::None, [8.0, 2.0, 0.1], [1.0, 1.0, 0.1]),
    ];

    #[test]
    fn each_operator_gives_three_js_values() {
        for (mode, input, expected) in THREE {
            let found = mode.apply(input);
            for (channel, (&got, &want)) in found.iter().zip(&expected).enumerate() {
                assert!(
                    (got - want).abs() < 2e-4,
                    "{mode:?} of {input:?}, channel {channel}: {got}, and three.js gives {want}"
                );
            }
        }
    }

    #[test]
    fn the_punchy_look_deepens_contrast_and_color_and_keeps_grays_gray() {
        let gray = ToneMapping::AgxPunchy.apply([0.18; 3]);
        let plain = ToneMapping::Agx.apply([0.18; 3]);
        assert!((gray[0] - gray[1]).abs() < 1e-4 && (gray[1] - gray[2]).abs() < 1e-4);
        assert!(
            gray[0] < plain[0],
            "midtones darken: {gray:?} against {plain:?}"
        );
        let spread = |c: [f32; 3]| c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2]);
        let warm = [1.0, 0.4, 0.1];
        assert!(spread(ToneMapping::AgxPunchy.apply(warm)) > spread(ToneMapping::Agx.apply(warm)));
        assert!(
            ToneMapping::AgxPunchy
                .apply([1e6; 3])
                .iter()
                .all(|&v| v > 0.99)
        );
    }

    #[test]
    fn codes_name_each_operator_once_and_the_shader_library_agrees() {
        let library = include_str!("../../null3d-shaders/wgsl/lib/tonemap.wgsl");
        for mode in ToneMapping::ALL {
            assert_eq!(ToneMapping::from_code(mode.code()), Some(mode));
            let line = format!("const {}: u32 = {}u;", mode.shader_name(), mode.code());
            assert!(library.contains(&line), "tonemap.wgsl lacks {line}");
        }
        assert_eq!(
            ToneMapping::from_code(OutputUniform::CAPTURE_RADIANCE),
            None
        );
        let line = format!(
            "const RADIANCE: u32 = {}u;",
            OutputUniform::CAPTURE_RADIANCE
        );
        assert!(library.contains(&line), "tonemap.wgsl lacks {line}");
        assert_eq!(ToneMapping::default(), ToneMapping::AgxPunchy);
        assert_eq!(Output::default().tone_mapping, ToneMapping::AgxPunchy);
    }

    #[test]
    fn exposure_scales_the_color_before_the_tone_mapping() {
        let brighter = Output {
            tone_mapping: ToneMapping::Aces,
            exposure: 2.0,
        };
        assert_eq!(brighter.expose([0.5, 0.25, 0.1]), [1.0, 0.5, 0.2]);
        let [r, g, b, _] =
            SceneColor::EIGHT_BIT.clear_color(Some([0.5, 0.25, 0.1]), false, brighter, false);
        let expected = ToneMapping::Aces.apply([1.0, 0.5, 0.2]).map(linear_to_srgb);
        assert_eq!([r, g, b], expected);
        let hdr = SceneColor::from_format(format::RGBA16_FLOAT);
        let [r, g, b, _] = hdr.clear_color(Some([0.5, 0.25, 0.1]), false, brighter, false);
        assert_eq!([r, g, b], [1.0, 0.5, 0.2]);
        let uniform = brighter.uniform();
        assert_eq!((uniform.exposure, uniform.tone_mapping), (2.0, 0));
        assert_eq!((uniform.flags, uniform.render_size), (0, 0));
        assert_eq!(uniform.as_bytes().len(), OUTPUT_UNIFORM_BYTES as usize);
    }

    #[test]
    fn a_background_brighter_than_the_scene_color_holds_clears_to_the_shaders_limit() {
        let library = include_str!("../../null3d-shaders/wgsl/lib/color.wgsl");
        assert!(library.contains(&format!("const HDR_LIMIT: f32 = {HDR_LIMIT:.1};")));
        let brighter = Output {
            tone_mapping: ToneMapping::Aces,
            exposure: 4.0,
        };
        let background = Some([1.6, 65_504.0, 0.25]);
        let hdr = SceneColor::from_format(format::RGBA16_FLOAT);
        assert_eq!(
            hdr.clear_color(background, false, brighter, false),
            [6.4, HDR_LIMIT, 1.0, 1.0]
        );
        let [r, g, b, _] = SceneColor::EIGHT_BIT.clear_color(background, false, brighter, false);
        let expected = ToneMapping::Aces
            .apply([6.4, HDR_LIMIT, 1.0])
            .map(linear_to_srgb);
        assert_eq!([r, g, b], expected);
    }

    #[test]
    fn the_final_pass_reads_the_render_size_from_the_last_word() {
        let mut uniform = Output::default().uniform();
        uniform.set_render_size((1001, 600));
        assert_eq!(uniform.render_size & 0xffff, 1001);
        assert_eq!(uniform.render_size >> 16, 600);
        // The shader library's block has the same words in the same order.
        let library = include_str!("../../null3d-shaders/wgsl/lib/tonemap.wgsl");
        let block =
            "    exposure: f32,\n    tone_mapping: u32,\n    flags: u32,\n    render_size: u32,\n";
        assert!(
            library.contains(block),
            "tonemap.wgsl's Output block differs"
        );
    }

    #[test]
    fn only_msaa_draws_more_than_one_sample_and_codes_name_each_mode_once() {
        for mode in Antialias::ALL {
            assert_eq!(Antialias::from_code(mode.code()), Some(mode));
        }
        assert_eq!(Antialias::from_code(3), None);
        assert_eq!(Antialias::default(), Antialias::Msaa);
        assert_eq!(Antialias::Msaa.samples(), 4);
        assert_eq!(Antialias::Fxaa.samples(), 1);
        assert_eq!(Antialias::None.samples(), 1);
    }

    #[test]
    fn the_background_clears_linear_for_hdr_and_after_the_output_on_the_8_bit_path() {
        let hdr = SceneColor::from_format(format::RGBA16_FLOAT);
        let eight_bit = SceneColor::from_format(format::CANVAS);
        assert!(hdr.is_hdr() && !eight_bit.is_hdr());
        assert_eq!(
            SceneColor::from_format(format::RGBA8_UNORM),
            SceneColor::EIGHT_BIT
        );
        assert_eq!(hdr.permutation(), 0);
        assert_eq!(eight_bit.permutation(), permutation::TONE_MAP);

        let output = Output::default();
        let background = Some([0.5, 0.2, 0.1]);
        assert_eq!(
            hdr.clear_color(background, false, output, false),
            [0.5, 0.2, 0.1, 1.0]
        );
        let [r, g, b, a] = eight_bit.clear_color(background, false, output, false);
        let expected = output
            .tone_mapping
            .apply([0.5, 0.2, 0.1])
            .map(linear_to_srgb);
        assert_eq!([r, g, b], expected);
        assert_eq!(a, 1.0);
        // Without a background the canvas shows black, or nothing when it is transparent. Every
        // operator maps black to black, so both paths agree.
        for scene_color in [hdr, eight_bit] {
            assert_eq!(
                scene_color.clear_color(None, false, output, false),
                [0.0, 0.0, 0.0, 1.0]
            );
            assert_eq!(scene_color.clear_color(None, true, output, false), [0.0; 4]);
        }
        for mode in ToneMapping::ALL {
            assert_eq!(mode.apply([0.0; 3]), [0.0; 3], "{mode:?}");
        }
    }

    #[test]
    fn a_capture_view_on_the_8_bit_path_clears_to_the_background_light_encoded() {
        let hdr = SceneColor::from_format(format::RGBA16_FLOAT);
        let eight_bit = SceneColor::EIGHT_BIT;
        assert!(eight_bit.encodes_captures() && !hdr.encodes_captures());
        let output = Output {
            exposure: 2.0,
            ..Output::default()
        };
        let background = Some([0.5, 0.2, 3.0]);
        assert_eq!(
            hdr.clear_color(background, false, output, true),
            hdr.clear_color(background, false, output, false)
        );
        let [r, g, b, a] = eight_bit.clear_color(background, false, output, true);
        let expected = [1.0f32, 0.4, 6.0].map(|v| linear_to_srgb((1.0 + 16.0 * v).log2() / 20.0));
        assert_eq!([r, g, b], expected);
        assert_eq!(a, 1.0);
        assert_eq!(eight_bit.clear_color(None, true, output, true), [0.0; 4]);
    }

    /// The light that `encode_radiance` stored as `e`, as the probe filter decodes it.
    fn decoded(e: f32) -> f32 {
        (((RADIANCE_STOPS * e).exp2() - 1.0) / RADIANCE_SCALE).min(HDR_LIMIT)
    }

    /// The linear value of sRGB code `v`, as a sampler of an sRGB texture reads it.
    fn srgb_to_linear(v: f32) -> f32 {
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    }

    #[test]
    fn stored_light_comes_back_up_to_the_scene_shaders_limit() {
        for v in [0.0f32, 0.001, 0.5, 1.0, 16.0, 100.0, 5_000.0, HDR_LIMIT] {
            let e = encode_radiance(v);
            assert!((0.0..=1.0).contains(&e), "{v}");
            assert!(
                (decoded(e) - v).abs() <= v * 1e-4 + 1e-6,
                "{v}: {}",
                decoded(e)
            );
        }
        assert_eq!(encode_radiance(1e9), 1.0);
        assert_eq!(encode_radiance(-1.0), 0.0);
    }

    #[test]
    fn an_average_of_two_stored_codes_gives_light_between_their_lights() {
        // MSAA's resolve and the filter's taps average stored codes, as at a lamp's edge.
        let code = |v: f32| (linear_to_srgb(encode_radiance(v)) * 255.0).round() / 255.0;
        let light = |stored: f32| decoded(srgb_to_linear(stored));
        for (dark, bright) in [
            (0.0f32, 5_000.0f32),
            (0.02, 1.0),
            (1.0, 500.0),
            (50.0, HDR_LIMIT),
        ] {
            let (low, high) = (light(code(dark)), light(code(bright)));
            let mixed = light((code(dark) + code(bright)) / 2.0);
            assert!(
                low < mixed && mixed < high,
                "{dark} {bright}: {low} {mixed} {high}"
            );
        }
    }
}
