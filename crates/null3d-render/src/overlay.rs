//! Overlays: objects that draw on the canvas itself, over the finished picture.
//!
//! An overlay draws the objects on its layers after the final pass: after the tone curve, and after
//! the upscale from the render scale to the canvas. Its objects show their own display color, and
//! each of their pixels is a pixel of the canvas at every render scale. So a menu that a sketch
//! draws with quads stays sharp while the scene under it draws smaller.
//!
//! # What an overlay draws
//!
//! An object or an instance batch belongs to the overlays when it shares a layer with one of them.
//! No view of the scene draws it then: no camera's view, no shadow, no reflection, no mask and no
//! depth. [`null3d_core::scene::SceneStorage::in_overlay`] and
//! [`null3d_core::instances::BatchTable::in_overlay`] say so, and every layout of the scene asks
//! them. A disabled overlay keeps its objects, so a hidden menu does not fall into the scene.
//!
//! The pairs of an overlay have a layout of their own ([`crate::sorted::SortedLayout::overlays`]),
//! which holds opaque and blended pairs alike. Their rows draw back to front by their render order
//! alone, and rows of the same order keep the order of their objects, then of their batches and
//! rows. They test no depth, so an overlay covers the scene whatever lies where. Only materials
//! that show their own color draw ([`crate::pipelines::DrawKey::overlay`]): lit surfaces,
//! particles, lines and posed meshes draw nothing.
//!
//! # The color
//!
//! The overlay's builds encode the material's color as sRGB and write it, with no exposure, curve,
//! fog, vignette or dither, clipped at white. A blended surface blends with the canvas's encoded
//! values, as a browser blends one element over another. On a screen that shows light past white,
//! the canvas holds white at 1 and brighter light above it, so an overlay's white is the screen's
//! normal white.
//!
//! # The pass
//!
//! One pass draws every overlay, in the order of their creation. It writes the canvas alone, so the
//! render graph joins it to the render pass that the final pass opened (see
//! [`crate::frame_graph`]), and a tile-based GPU keeps the canvas in its tile memory. A frame with
//! no overlay declares no such pass.
//!
//! # The camera
//!
//! An overlay measures in CSS pixels by default: the origin is the canvas's top-left corner, x
//! points right and y points up, as everywhere in the engine, so the canvas lies below the origin
//! at negative y. The lens comes from the canvas's size in device pixels and its pixel ratio in
//! each frame, so a resize needs nothing of the sketch. An overlay can take a camera object of the
//! scene instead.

use null3d_core::cells::CellPosition;
use null3d_core::handle::Handle;
use null3d_core::scene::SceneStorage;

use crate::camera::{Affine, Lens, Orthographic};
use crate::frame_data::FrameUniform;
use crate::output::OutputUniform;
use crate::view::{CameraTransform, View, ViewFrame};

/// The most overlays at once.
pub const MAX_OVERLAYS: usize = 4;

/// How far in front of an overlay in CSS pixels, and behind it, an object may lie along z. An
/// overlay orders its objects by their render order, so z only has to stay inside this range.
const CSS_DEPTH: f32 = 1.0e6;

/// A camera's place at the world's origin, with no turn.
const AT_ORIGIN: Affine = [
    1.0, 0.0, 0.0, 0.0, //
    0.0, 1.0, 0.0, 0.0, //
    0.0, 0.0, 1.0, 0.0,
];

/// How an overlay looks at its objects.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub enum OverlayCamera {
    /// One unit is one CSS pixel, from the canvas's top-left corner, with y up.
    #[default]
    CssPixels,
    /// A camera object of the scene, with its lens.
    Object(Handle, Lens),
}

/// One overlay.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Overlay {
    /// The layers whose objects it draws, in place of the scene's views.
    pub layers: u32,
    pub camera: OverlayCamera,
    /// False while it is hidden. Its objects then draw nowhere.
    pub enabled: bool,
    /// Counts the overlays made before it, which orders the draws: a later one covers an earlier.
    made: u32,
}

/// Why an overlay call failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OverlayError {
    /// Every place is taken.
    Full,
    /// No overlay has this number.
    Unknown,
}

/// The overlays of the scene, each in a place of its own.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Overlays {
    places: [Option<Overlay>; MAX_OVERLAYS],
    made: u32,
    /// Counts the changes to the overlays, so a still frame learns that the next one differs.
    version: u32,
}

impl Overlays {
    /// Makes an overlay of the objects on `layers`, and returns its place.
    ///
    /// # Errors
    /// [`OverlayError::Full`] when [`MAX_OVERLAYS`] exist.
    pub fn create(&mut self, layers: u32, camera: OverlayCamera) -> Result<u32, OverlayError> {
        let free = self.places.iter().position(Option::is_none);
        let place = free.ok_or(OverlayError::Full)?;
        self.places[place] = Some(Overlay {
            layers,
            camera,
            enabled: true,
            made: self.made,
        });
        self.made = self.made.wrapping_add(1);
        self.version = self.version.wrapping_add(1);
        Ok(place as u32)
    }

    /// Changes the overlay at `place`.
    ///
    /// # Errors
    /// [`OverlayError::Unknown`] for a place that holds none.
    pub fn change(
        &mut self,
        place: u32,
        change: impl FnOnce(&mut Overlay),
    ) -> Result<(), OverlayError> {
        let overlay = self
            .places
            .get_mut(place as usize)
            .and_then(Option::as_mut)
            .ok_or(OverlayError::Unknown)?;
        let before = *overlay;
        change(overlay);
        if *overlay != before {
            self.version = self.version.wrapping_add(1);
        }
        Ok(())
    }

    /// Removes the overlay at `place`. Its objects draw in the scene again, on the layers that they
    /// have.
    ///
    /// # Errors
    /// [`OverlayError::Unknown`] for a place that holds none.
    pub fn destroy(&mut self, place: u32) -> Result<(), OverlayError> {
        let overlay = self
            .places
            .get_mut(place as usize)
            .ok_or(OverlayError::Unknown)?;
        overlay.take().ok_or(OverlayError::Unknown)?;
        self.version = self.version.wrapping_add(1);
        Ok(())
    }

    /// The overlay at `place`, or `None` for a place that holds none.
    pub fn get(&self, place: usize) -> Option<&Overlay> {
        self.places.get(place)?.as_ref()
    }

    /// True while an overlay exists, shown or hidden.
    pub fn any(&self) -> bool {
        self.places.iter().any(Option::is_some)
    }

    /// The layers of every overlay, whose objects no view of the scene draws.
    pub fn layers(&self) -> u32 {
        self.places
            .iter()
            .flatten()
            .fold(0, |mask, overlay| mask | overlay.layers)
    }

    /// The places up to the last one in use.
    pub(crate) fn places(&self) -> usize {
        let last = self.places.iter().rposition(Option::is_some);
        last.map_or(0, |last| last + 1)
    }

    /// Counts the changes to the overlays.
    pub fn version(&self) -> u32 {
        self.version
    }

    /// The places of the overlays that draw, first to last: a later overlay covers an earlier one.
    pub fn drawn(&self) -> impl Iterator<Item = usize> + use<> {
        let mut order = [None; MAX_OVERLAYS];
        for (place, overlay) in self.places.iter().enumerate() {
            if let Some(overlay) = overlay
                && overlay.enabled
            {
                order[place] = Some((overlay.made, place));
            }
        }
        // `None` sorts first, and the empty places give nothing.
        order.sort_unstable();
        order.into_iter().flatten().map(|(_, place)| place)
    }
}

impl Overlay {
    /// The camera of this overlay on a canvas of `canvas` device pixels with `pixel_ratio` of them
    /// to one CSS pixel, or `None` while its camera object is gone.
    fn transform(
        &self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        pixel_ratio: f32,
    ) -> Option<CameraTransform> {
        let (width, height) = (canvas.0.max(1) as f32, canvas.1.max(1) as f32);
        match self.camera {
            OverlayCamera::Object(camera, lens) => {
                View::new(camera, lens, self.layers).transform(scene, parity, width / height)
            }
            OverlayCamera::CssPixels => {
                let (width, height) = (width / pixel_ratio, height / pixel_ratio);
                let lens = Lens::Orthographic(Orthographic {
                    height,
                    width: Some(width),
                    center: [width * 0.5, height * -0.5],
                    near: -CSS_DEPTH,
                    far: CSS_DEPTH,
                    shift: [0.0; 2],
                });
                Some(CameraTransform {
                    view_proj: lens.relative_view_projection(&AT_ORIGIN, width / height),
                    view: lens.relative_view(&AT_ORIGIN),
                    projection: lens.projection(width / height),
                    eye: lens.eye(&AT_ORIGIN),
                    cell: CellPosition::default(),
                    depth: lens.depth(&AT_ORIGIN),
                })
            }
        }
    }

    /// What the overlay's draws read in this frame, or `None` while it draws nothing: it is hidden,
    /// or its camera object is gone. `clock` is the frame's time, as the scene's views have it.
    pub(crate) fn frame(
        &self,
        scene: &SceneStorage,
        parity: usize,
        canvas: (u32, u32),
        pixel_ratio: f32,
        clock: [f32; 4],
    ) -> Option<ViewFrame> {
        if !self.enabled {
            return None;
        }
        let camera = self.transform(scene, parity, canvas, pixel_ratio)?;
        let [x, y, z] = camera.cell.absolute().map(|v| v as f32);
        let (width, height) = (canvas.0.max(1) as f32, canvas.1.max(1) as f32);
        let size = [width, height, 1.0 / width, 1.0 / height];
        let uniform = FrameUniform {
            view_proj: camera.view_proj,
            view: camera.view,
            projection: camera.projection,
            camera_position: camera.eye,
            camera_view_proj: camera.view_proj,
            camera_target: size,
            camera_eye: camera.eye,
            output: OutputUniform {
                exposure: 1.0,
                tone_mapping: OutputUniform::OVERLAY,
                flags: 0,
                render_size: 0,
            },
            fog: crate::fog::uniform_of(None, y, 1.0),
            clock,
            camera_world: [x, y, z, 0.0],
            target_size: size,
            camera_range: [
                camera.depth.near,
                camera.depth.far,
                2.0 * pixel_ratio / width,
                2.0 * pixel_ratio / height,
            ],
            // The target's height in pixels, which custom materials turn their rows by on WebGL2.
            occlusion: [0.0, height, 0.0, 0.0],
            ..FrameUniform::default()
        };
        Some(ViewFrame::new(
            uniform,
            camera.cell,
            camera.depth,
            self.layers,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clip(frame: &ViewFrame, x: f32, y: f32) -> [f32; 2] {
        let m = &frame.uniform.view_proj;
        [m[0] * x + m[4] * y + m[12], m[1] * x + m[5] * y + m[13]]
    }

    #[test]
    fn one_unit_is_one_css_pixel_from_the_top_left_corner_at_every_size_and_ratio() {
        let scene = SceneStorage::with_capacity(1);
        let mut overlays = Overlays::default();
        let place = overlays.create(2, OverlayCamera::CssPixels).unwrap();
        let overlay = overlays.get(place as usize).unwrap();
        for (canvas, ratio) in [((800, 600), 1.0), ((1179, 2556), 3.0), ((1501, 901), 1.5)] {
            let frame = overlay.frame(&scene, 0, canvas, ratio, [0.0; 4]).unwrap();
            // A point of the overlay, and the device pixel that it must land on.
            for (x, y) in [(0.0, 0.0), (10.0, -20.0), (250.0, -33.0)] {
                let [cx, cy] = clip(&frame, x, y);
                let pixel = [
                    (cx + 1.0) * 0.5 * canvas.0 as f32,
                    (1.0 - cy) * 0.5 * canvas.1 as f32,
                ];
                assert!(
                    (pixel[0] - x * ratio).abs() < 1e-2,
                    "{pixel:?} for {x} at {ratio}"
                );
                assert!(
                    (pixel[1] + y * ratio).abs() < 1e-2,
                    "{pixel:?} for {y} at {ratio}"
                );
            }
        }
    }

    #[test]
    fn overlays_draw_in_the_order_of_their_creation_and_hidden_ones_keep_their_layers() {
        let mut overlays = Overlays::default();
        assert!(!overlays.any());
        let [a, b, c] = [1 << 1, 1 << 2, 1 << 3]
            .map(|layers| overlays.create(layers, OverlayCamera::CssPixels).unwrap());
        overlays.destroy(a).unwrap();
        // The new one takes the free place, and still draws last.
        let d = overlays.create(1 << 4, OverlayCamera::CssPixels).unwrap();
        assert_eq!(d, a);
        let order: Vec<usize> = overlays.drawn().collect();
        assert_eq!(order, [b, c, d].map(|place| place as usize));
        overlays
            .change(c, |overlay| overlay.enabled = false)
            .unwrap();
        let order: Vec<usize> = overlays.drawn().collect();
        assert_eq!(order, [b, d].map(|place| place as usize));
        assert_eq!(overlays.layers(), 1 << 2 | 1 << 3 | 1 << 4);
    }

    #[test]
    fn a_change_that_changes_nothing_keeps_the_version_and_places_run_out() {
        let mut overlays = Overlays::default();
        for _ in 0..MAX_OVERLAYS {
            overlays.create(2, OverlayCamera::CssPixels).unwrap();
        }
        let full = overlays.create(2, OverlayCamera::CssPixels);
        assert_eq!(full, Err(OverlayError::Full));
        let version = overlays.version();
        overlays
            .change(0, |overlay| overlay.enabled = true)
            .unwrap();
        assert_eq!(overlays.version(), version);
        overlays
            .change(0, |overlay| overlay.enabled = false)
            .unwrap();
        assert_ne!(overlays.version(), version);
        assert_eq!(overlays.destroy(9), Err(OverlayError::Unknown));
    }
}
