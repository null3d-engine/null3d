//! The per-frame uniform block, laid out as the shaders' `Frame` structure reads it.

use null3d_gpu::drawlist::sizes::FRAME_UNIFORM_BYTES;

use crate::camera::Mat4;
use crate::environment::EnvironmentUniform;
use crate::fog::FogUniform;
use crate::output::OutputUniform;
use crate::physical_sky::AerialUniform;
use crate::probe_grid::ProbeGridUniform;

/// Per-frame values: the camera, the lights, the output settings and the fog. Colors are linear and
/// include the intensity. Shaders work in positions relative to the camera.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct FrameUniform {
    /// The view-projection matrix for positions relative to the camera.
    pub view_proj: Mat4,
    /// The camera's place in the shaders' space, as a homogeneous point: the origin,
    /// `(0, 0, 0, 1)`, for a perspective camera. An orthographic camera's view rays are parallel,
    /// so its point lies at infinity: `w` is 0, and `(x, y, z)` is the unit direction from the
    /// scene toward the camera. From a position `p`, the direction toward the camera is
    /// `(x, y, z) - p × w`, normalized, for both kinds.
    pub camera_position: [f32; 4],
    /// The direction the sun's light travels, normalized.
    pub sun_direction: [f32; 4],
    /// The sun's exposed color, and in w the number of fill directional lights that light the
    /// frame, from 0 to [`null3d_core::lights::MAX_FILL_DIRECTIONAL_LIGHTS`].
    pub sun_color: [f32; 4],
    /// The directions the fill directional lights travel, in world space, and their exposed
    /// colors after them: one entry of each per fill light, up to
    /// [`null3d_core::lights::MAX_FILL_DIRECTIONAL_LIGHTS`]. The main directional light, which
    /// casts the shadows, is not among them.
    pub fill_direction: [[f32; 4]; null3d_core::lights::MAX_FILL_DIRECTIONAL_LIGHTS],
    pub fill_color: [[f32; 4]; null3d_core::lights::MAX_FILL_DIRECTIONAL_LIGHTS],
    pub ambient: [f32; 4],
    /// The exposure and the tone mapping, which the 8-bit path's fragment shaders apply.
    pub output: OutputUniform,
    /// The scene's fog, seen from the view's camera.
    pub fog: FogUniform,
    /// The row that gives a position's slice depth in the light grid: see
    /// [`crate::light_grid::GridUniform`].
    pub cluster_depth: [f32; 4],
    /// The light grid's tiles across, tiles up, slices and slices per doubling of the slice depth.
    /// The slices are 0 for a view whose grid lists no light.
    pub cluster_grid: [f32; 4],
    /// 1 while the view's slices may be fitted to the measured depth, so a fragment finds its
    /// slice in the grid's header, and 0 while it reads `cluster_depth` and `cluster_grid`.
    pub cluster_fit: [f32; 4],
    /// The sketch time in seconds, the seconds since the frame before, the frame's number as the
    /// bits of a `u32`, and a spare: what custom materials read as `frame`.
    pub clock: [f32; 4],
    /// The camera's position in the world, absolute rather than relative to it, then 1 while the
    /// view's surfaces that let light through sample the copy of its opaque color, else 0 (see
    /// [`crate::transmission`]).
    pub camera_world: [f32; 4],
    /// The size of the render target in pixels, and one over each.
    pub target_size: [f32; 4],
    /// The distances of the camera's near and far planes, then the change in normalized device
    /// coordinates across one CSS pixel of the canvas, along x and along y. In the views of lights
    /// they are the scene camera's.
    pub camera_range: [f32; 4],
    /// Ambient occlusion's strength, 0 when the view draws none, the view's target height in
    /// pixels, which custom materials turn their pixel rows by on WebGL2 and the vignette measures
    /// its distance from, and the texels of its texture per pixel of the scene, across and down.
    pub occlusion: [f32; 4],
    /// The scene's environment: see [`crate::environment`].
    pub environment: EnvironmentUniform,
    /// The scene's light probe grid: see [`crate::probe_grid`].
    pub probe_grid: ProbeGridUniform,
    /// The light that the hemisphere lights add along each world axis, x, y and z, each in the
    /// first three floats: a surface with unit normal `n` gets `ambient` plus `n.x` times the
    /// first, `n.y` times the second and `n.z` times the third (see
    /// [`null3d_core::lights::FrameLights::hemisphere`]).
    pub hemisphere: [[f32; 4]; 3],
    /// The view's camera relative to the camera of the camera's view, and 0. The matrices of the
    /// shadow maps take positions relative to the camera of the camera's view, so shadow lookups
    /// add this to a position relative to the view's camera. It is 0 in the camera's view.
    pub shadow_origin: [f32; 4],
    /// The view matrix for positions relative to the camera, which custom materials read as
    /// `camera.view`: `projection` times it is `view_proj`. In the views of lights it is the scene
    /// camera's, which a material's surface reads.
    pub view: Mat4,
    /// The projection matrix, with reversed depth, which custom materials read as
    /// `camera.projection`. In the views of lights it is the scene camera's.
    pub projection: Mat4,
    /// Takes a position relative to this frame's camera into the clip space of the camera's view
    /// in the frame before, whose color screen-space reflections read (see [`crate::ssr`]).
    pub reflection_reprojection: Mat4,
    /// Screen-space reflections' strength, 0 when the view draws none, the most roughness that
    /// reflects, the most distance of a ray, and the share of the screen over which they fade
    /// toward its edges.
    pub reflection: [f32; 4],
    /// The frame before's drawn corner of the color copy in pixels, the pixels that one world unit
    /// spans at a distance of one unit in its view, along y, and a spare.
    pub reflection_corner: [f32; 4],
    /// The sub-pixel jitter of a still view's accumulated sample, in the clip space of `view_proj`,
    /// which the scene's vertex shaders add to a position's clip position (see [`crate::still`]).
    /// Zero in the views of lights, in views that draw into targets, and while the view moves.
    pub jitter: [f32; 4],
    /// The physical sky's air between the camera and each surface: see
    /// [`crate::physical_sky::AerialUniform`].
    pub aerial: AerialUniform,
    /// The vignette's intensity, size, falloff and roundness, which the 8-bit path's fragment
    /// shaders apply before their tone mapping in the camera's view. Zero elsewhere, which applies
    /// none: on the HDR path the final pass applies the vignette.
    pub vignette: [f32; 4],
    /// The camera's view-projection, and the size of its render target in pixels, for the camera
    /// that a material's surface reads: this view's own camera, and the scene camera in the views of
    /// lights, whose own `view_proj` and `target_size` belong to the light. The target's last two
    /// numbers are one over the size in pixels that the levels of detail pick by. It differs from
    /// the first two only while the temporal upscale rebuilds a larger picture.
    pub camera_view_proj: Mat4,
    pub camera_target: [f32; 4],
    /// The camera's place as a homogeneous point, as `camera_position` holds it in its view, which
    /// a masked custom material's caster reads for the direction toward the camera.
    pub camera_eye: [f32; 4],
    /// Screen-space bounce light's strength, 0 when the view draws none, and spares, which the
    /// opaque pass reads beside the light's layer of the screen texture (see [`crate::bounce`]).
    pub bounce: [f32; 4],
}

const _: () = assert!(std::mem::size_of::<FrameUniform>() == FRAME_UNIFORM_BYTES as usize);

impl FrameUniform {
    /// The byte ranges a frame writes every frame whatever the scene holds: the clock, and the
    /// jitter of a still view. The still-camera accumulation's comparison ignores them, so a view
    /// that keeps drawing the same scene reads as unchanged (see [`crate::still`]). The ranges are
    /// in order and do not overlap.
    pub fn volatile_ranges() -> [std::ops::Range<usize>; 2] {
        let clock = std::mem::offset_of!(FrameUniform, clock);
        let jitter = std::mem::offset_of!(FrameUniform, jitter);
        [clock..clock + 16, jitter..jitter + 16]
    }

    /// The block as bytes, for an upload.
    pub fn as_bytes(&self) -> &[u8] {
        // SAFETY: the struct is `repr(C)` and made only of 4-byte fields, so it has no padding,
        // and any bytes of it are initialized.
        unsafe {
            std::slice::from_raw_parts(
                (self as *const Self).cast::<u8>(),
                std::mem::size_of::<Self>(),
            )
        }
    }
}

/// A light direction scaled to unit length, or straight down when it has no length.
pub fn normalized_direction(direction: [f32; 3]) -> [f32; 4] {
    let length = direction.iter().map(|v| v * v).sum::<f32>().sqrt();
    if length > 0.0 {
        [
            direction[0] / length,
            direction[1] / length,
            direction[2] / length,
            0.0,
        ]
    } else {
        [0.0, -1.0, 0.0, 0.0]
    }
}
