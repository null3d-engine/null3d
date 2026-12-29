//! The light tables: three.js's split-sum table (WebGL2 only), the two tables of area lights and
//! the images of lights, kept in the frame group's shared texture array ([`crate::probes`]
//! owns that array; its module notes describe the layers). The array is one 2D array texture of
//! half floats at binding 3 of the frame's group on both GPU paths (`null3d::tables`), which the
//! environment's filtering sampler reads.
//!
//! - Layer 0 holds the map of the clouds' shadows ([`crate::cloud_shadow`]) while the scene has
//!   them, and nothing otherwise. WebGL2 reads the split-sum table beside the material table, and
//!   WebGPU in the materials' custom values, so no layer holds that one.
//! - Layers 1 and 2 ([`AREA_LAYER`]) hold the two tables of area lights in their corner, 64 x 64
//!   texels: the values of the inverse matrices that fit GGX by linearly transformed cosines, and
//!   the scale and bias of their Fresnel terms, with two zeros. They load on first use. Until they
//!   arrive both layers hold zeros, and the core lists no area light
//!   ([`null3d_core::lights::LightTable::set_area_ready`]).
//! - Layer 3 ([`HEIGHT_LAYER`]) holds the height map of the terrain's far sun shadow
//!   ([`crate::land_shadow`]) in its corner, one texel per sample, with the height in the red
//!   channel. It is uploaded when the map changes, and stays empty until a scene sets one.
//! - The reflection probes' maps take the layers from [`FIRST_IMAGE_LAYER`] on, one each.
//! - Each layer after the probes holds a light's image in linear light, in its corner: the
//!   picture that a rectangle light shows over its area, or the map that a spot light projects
//!   over its cone. An image keeps the detail of its picture up to [`MAX_IMAGE_SIZE`] texels a
//!   side, with every mip level; its record names the size along with its layer. A sketch gives
//!   the image sRGB pixels, or a texture that the frame copies into the image once the texture's
//!   texels are on the GPU.
//!
//! The texture starts at 64 x 64 texels and 3 layers with one level, and grows on demand: a probe
//! or a light's first image makes it again at the size and layers that both need. A regrow copies
//! the existing layers into the new texture, so no probe captures again and the images are
//! re-uploaded from engine memory, which costs nothing.
//!
//! The tables are those of three.js 0.186.1's `RectAreaLightTexturesLib`, from Heitz, Dupuy, Hill
//! and Neubelt's fit (`selfshadow/ltc_code`, under the BSD two-clause licence that the engine's
//! third-party notices hold). The engine's package ships them in a file of their own, which the
//! sketch thread reads into [`LightTables::area_texels_mut`].

use null3d_core::handle::Handle;
use null3d_gpu::drawlist::{DrawList, Op};

use crate::frame::{RecordError, address};
use crate::probes::MAX_PROBES;

/// Texels along each side of each area table.
pub const TABLE_SIZE: u32 = 64;
/// The first layer of the area lights' tables.
pub const AREA_LAYER: u32 = 1;
/// Half floats in the two area tables: four per texel.
pub const AREA_HALVES: usize = (4 * TABLE_SIZE * TABLE_SIZE * 2) as usize;
/// The fewest texels along each side of a light's image: a small picture keeps this detail.
pub const IMAGE_SIZE: u32 = 128;
/// The most texels along each side of a light's image: a detailed picture keeps this detail. A
/// larger source is reduced to this size, so its finest lines can alias; the cap is a memory limit,
/// not a sampling choice.
pub const MAX_IMAGE_SIZE: u32 = 512;
/// Mip levels of an image at [`IMAGE_SIZE`], down to one texel.
pub const IMAGE_LEVELS: u32 = 8;
/// Half floats of an image at [`IMAGE_SIZE`] with every level: four per texel.
pub const IMAGE_HALVES: usize = halves(IMAGE_SIZE);
/// The layer that holds the height map of the terrain's far sun shadow.
pub const HEIGHT_LAYER: u32 = 3;
/// The most samples along each side of that height map, and the side of the layer's corner that it
/// uses: the width of the clouds' map, so either feature keeps the shared array wide enough.
pub const HEIGHT_SIZE: u32 = 256;
/// The first layer of the probes' maps, and so of the images that follow them.
pub const FIRST_IMAGE_LAYER: u32 = 4;
/// The most lights with images at once.
pub const MAX_IMAGES: usize = 32;

/// The mip levels of an image of `size` texels a side: every level down to one texel.
pub const fn levels_of(size: u32) -> u32 {
    size.ilog2() + 1
}

/// The half floats of an image of `size` texels a side, with every level: four per texel.
pub const fn halves(size: u32) -> usize {
    let mut total = 0;
    let mut side = size as usize;
    let mut level = 0;
    while level < levels_of(size) {
        total += 4 * side * side;
        side >>= 1;
        level += 1;
    }
    total
}

/// The number that a light's record keeps for its image's size, or `None` for a size that an
/// image cannot take: a power of two from [`IMAGE_SIZE`] to [`MAX_IMAGE_SIZE`]. The record packs
/// it above the image's layer, so the two travel in one float.
pub fn size_index(size: u32) -> Option<u32> {
    (size.is_power_of_two() && (IMAGE_SIZE..=MAX_IMAGE_SIZE).contains(&size))
        .then(|| size.ilog2() - IMAGE_SIZE.ilog2())
}

/// The texels across a side of an image whose record keeps `index` above its layer.
pub const fn size_of_index(index: u32) -> u32 {
    IMAGE_SIZE << index
}

/// Bits of a light's record that hold its image's layer, above the bits that hold the size's
/// number. The record holds the layer plus one, so 0 names an image that the light lacks.
pub const IMAGE_LAYER_BITS: u32 = 6;

// The record keeps the image's layer plus one in the low bits, so the highest image that a scene
// can place, plus one, must be less than the field's size. The layer arithmetic rounds the probe
// count and the image room up to powers of two, so the check uses those rooms, not the caps: with
// MAX_PROBES at 40 and MAX_IMAGES at 20 the rooms are 64 and 32, and the sum outgrows the six
// bits. The build then stops here rather than writing another image's layer into the size's bits.
// The bound is strict for that reason.
const fn layer_room(cap: usize, floor: usize) -> usize {
    let room = cap.next_power_of_two();
    if room < floor { floor } else { room }
}

const _: () = assert!(
    FIRST_IMAGE_LAYER as usize + layer_room(MAX_PROBES, 2) + layer_room(MAX_IMAGES, 4)
        < (1 << IMAGE_LAYER_BITS),
    "the image layer and its size number fit a light record's low bits"
);

/// The size, layers and mip levels that the light tables need of the shared texture, beside the
/// probes' maps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shape {
    /// Texels across a side of each layer.
    pub size: u32,
    /// The layers: the area tables, the probes' maps, then the images' room.
    pub layers: u32,
    /// Mip levels the light images need, or 1 while no image is present.
    pub levels: u32,
}

/// Why [`LightTables::copy_image`] could not give a light its copy of another light's image.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImageCopyError {
    /// Every place for an image is taken, or memory cannot grow for another place.
    Full,
    /// Memory cannot grow by this many bytes for the copy's texels.
    OutOfMemory(u64),
}

/// Where a light's image gets its texels.
#[derive(Debug)]
enum ImageSource {
    /// The half floats of every level, the largest first, which a sketch filled.
    Pixels(Vec<u16>),
    /// A texture that a sketch gave the light, which a frame copies into the image. A cookie is a
    /// snapshot: the copy happens once, and later changes to the texture do not reach the light.
    Texture(Handle),
}

/// A light's image in engine memory.
#[derive(Debug)]
struct Image {
    /// The light's row in the light table, or 0 for a free place.
    light: u32,
    /// The texels across a side of the image's largest level.
    size: u32,
    /// Where the image's texels come from.
    source: ImageSource,
    /// True while the texture lacks the image's texels.
    pending: bool,
    /// True once the array holds the image's texels, so a texture's record may name it.
    shown: bool,
    /// True while the sketch thread writes a picture's texels, so the light shows none of them.
    writing: bool,
    /// True once a light record names a copied texture's texels, so a held frame stops drawing
    /// the frame after the copy.
    named: bool,
}

/// The area lights' tables and the lights' images in engine memory, and the layers of the frame
/// group's shared array that hold them. See the module documentation.
#[derive(Debug, Default)]
pub struct LightTables {
    /// The half floats of layers 1 and 2, texel after texel: empty until the load starts.
    area: Vec<u16>,
    /// True from when the load finishes, so the shaders can read the tables.
    ready: bool,
    /// True while the array lacks the area tables.
    area_pending: bool,
    /// The lights' images, by place: an image's layer is the probes' layers, then its place.
    images: Vec<Image>,
    /// The probe layers that the array holds, from the last frame's shape: the images follow them.
    probe_layers: u32,
    /// True once the scene's clouds cast shadows, whose map takes layer 0.
    cloud_map: bool,
    /// The height map's half floats: four per sample, the height in red. Empty until a scene sets
    /// one.
    height: Vec<u16>,
    /// The samples along each side of `height`, or 0 for none.
    height_resolution: u32,
    /// True while the array lacks the height map's texels.
    height_pending: bool,
    /// True once a scene set a height map, so the array keeps `HEIGHT_SIZE` texels a side after it
    /// goes.
    height_kept: bool,
}

impl LightTables {
    /// Makes the array wide enough for the map of the clouds' shadows
    /// ([`crate::cloud_shadow`]), from the next frame on. It keeps that width, so shadows that go
    /// off and on again do not make the array and the lights' images in it again.
    pub(crate) fn keep_cloud_map(&mut self) {
        self.cloud_map = true;
    }

    /// Sets the height map of the terrain's far sun shadow from `heights`, row by row, or clears it
    /// with `resolution` 0. It holds half floats with the height in the red channel. Returns false
    /// for a resolution outside 2 to [`HEIGHT_SIZE`] or a count that does not match it.
    #[optimize(size)]
    pub(crate) fn set_height(&mut self, resolution: u32, heights: &[f32]) -> bool {
        if resolution == 0 {
            self.height.clear();
            self.height_resolution = 0;
            self.height_pending = false;
            return true;
        }
        let side = resolution as usize;
        if !(2..=HEIGHT_SIZE as usize).contains(&side)
            || heights.len() != side * side
            || heights.iter().any(|height| !height.is_finite())
        {
            return false;
        }
        self.height.clear();
        self.height.resize(side * side * 4, 0);
        for (texel, &value) in heights.iter().enumerate() {
            self.height[texel * 4] = crate::morph::half(value.clamp(-65504.0, 65504.0));
        }
        self.height_resolution = resolution;
        self.height_pending = true;
        self.height_kept = true;
        true
    }

    /// The half floats of the two area tables, for the sketch thread to fill. The first call makes
    /// room for them, outside any frame. Returns `None` when memory cannot grow.
    pub fn area_texels_mut(&mut self) -> Option<&mut [u16]> {
        if self.area.is_empty() {
            self.area.try_reserve_exact(AREA_HALVES).ok()?;
            self.area.resize(AREA_HALVES, 0);
        }
        Some(&mut self.area)
    }

    /// Marks the area tables as filled, so the next frame uploads them. It does nothing before
    /// [`LightTables::area_texels_mut`] makes room for them.
    pub fn finish_area(&mut self) {
        if self.area.len() == AREA_HALVES {
            self.ready = true;
            self.area_pending = true;
        }
    }

    /// True once the area tables have arrived.
    pub fn ready(&self) -> bool {
        self.ready
    }

    /// The half floats of light `light`'s image of `size` texels a side, for the sketch thread to
    /// fill: its own place, or a free one. A new size makes the image's memory again. Returns
    /// `None` when the size is one that no image takes, every place is taken, or memory cannot
    /// grow.
    pub fn image_texels_mut(&mut self, light: u32, size: u32) -> Option<&mut [u16]> {
        let halves = halves(size);
        let place = self.place_for(light, size)?;
        let image = &mut self.images[place];
        let texels = match std::mem::replace(&mut image.source, ImageSource::Pixels(Vec::new())) {
            ImageSource::Pixels(texels) if texels.len() == halves => texels,
            _ => {
                let mut texels = Vec::new();
                texels.try_reserve_exact(halves).ok()?;
                texels.resize(halves, 0);
                texels
            }
        };
        image.source = ImageSource::Pixels(texels);
        image.writing = true;
        image.named = false;
        match &mut image.source {
            ImageSource::Pixels(texels) => Some(texels),
            ImageSource::Texture(_) => None,
        }
    }

    /// Gives light `light` an image of `size` texels a side whose texels come from `texture`: its
    /// own place, or a free one. A frame copies the texture into the image once the texture's
    /// texels are on the GPU. Returns false when the size is one that no image takes, or every
    /// place is taken.
    pub fn image_texture_mut(&mut self, light: u32, size: u32, texture: Handle) -> bool {
        let Some(place) = self.place_for(light, size) else {
            return false;
        };
        let image = &mut self.images[place];
        image.source = ImageSource::Texture(texture);
        image.pending = true;
        image.shown = false;
        image.writing = false;
        image.named = false;
        true
    }

    /// Gives light `to` an image of its own that holds light `from`'s picture from pixels: a place
    /// of its own with the same size and a copy of the texels, which the next frame uploads into
    /// the new place's layer. So a light that `scene.clone` copies shows its picture with no new
    /// resampling. A picture from a texture is not copied here: the copy's light names the texture
    /// again, and a frame copies the texture's texels into its image. Returns false, and changes
    /// nothing, when `from` has no finished picture from pixels.
    ///
    /// # Errors
    ///
    /// [`ImageCopyError::Full`] when every place is taken, and [`ImageCopyError::OutOfMemory`] when
    /// memory cannot grow for the texels. Either way `to` keeps no image.
    pub fn copy_image(&mut self, from: u32, to: u32) -> Result<bool, ImageCopyError> {
        let Some(place) = self.place_of(from) else {
            return Ok(false);
        };
        let image = &self.images[place];
        let ImageSource::Pixels(texels) = &image.source else {
            return Ok(false);
        };
        // A picture that the sketch thread is still writing is not whole yet.
        if image.writing {
            return Ok(false);
        }
        let size = image.size;
        let mut copy = Vec::new();
        copy.try_reserve_exact(texels.len())
            .map_err(|_| ImageCopyError::OutOfMemory(size_of_val(texels.as_slice()) as u64))?;
        copy.extend_from_slice(texels);
        let place = self.place_for(to, size).ok_or(ImageCopyError::Full)?;
        // The copy starts as a finished picture does, so the next frame uploads and names it.
        let image = &mut self.images[place];
        image.source = ImageSource::Pixels(copy);
        image.pending = true;
        image.shown = true;
        image.writing = false;
        image.named = true;
        Ok(true)
    }

    /// The place that light `light`'s image of `size` texels takes, made or found, with its size set.
    fn place_for(&mut self, light: u32, size: u32) -> Option<usize> {
        size_index(size)?;
        let place = match self.place_of(light) {
            Some(place) => place,
            None => {
                let free = self.images.iter().position(|image| image.light == 0);
                let place = match free {
                    Some(place) => place,
                    None if self.images.len() < MAX_IMAGES => {
                        self.images.try_reserve(1).ok()?;
                        self.images.push(Image {
                            light: 0,
                            size,
                            source: ImageSource::Pixels(Vec::new()),
                            pending: false,
                            shown: false,
                            writing: false,
                            named: false,
                        });
                        self.images.len() - 1
                    }
                    None => return None,
                };
                self.images[place].light = light;
                place
            }
        };
        self.images[place].size = size;
        Some(place)
    }

    /// Marks light `light`'s image as filled, so the next frame uploads it, and returns the number
    /// that the light's record keeps for it: its layer in the shared array, and the number of its
    /// size above that (see [`size_index`]). The images follow the probe layers, which
    /// `probe_layers` gives. Returns `None` when the light has no image.
    pub fn finish_image(&mut self, light: u32, probe_layers: u32) -> Option<f32> {
        let place = self.place_of(light)?;
        let image = &mut self.images[place];
        image.pending = true;
        image.shown = true;
        image.writing = false;
        image.named = true;
        image_record(place, image.size, probe_layers)
    }

    /// The texels across a side of the largest image, or [`IMAGE_SIZE`] while no light has one.
    pub fn image_size(&self) -> u32 {
        self.images
            .iter()
            .filter(|image| image.light != 0)
            .map(|image| image.size)
            .max()
            .unwrap_or(IMAGE_SIZE)
    }

    /// The record that each light with an image needs once the array holds `probe_layers` probe
    /// layers: its layer in the shared array, and the number of its size above that (see
    /// [`size_index`]). A probe's layers come before the images', so a probe that a scene adds or
    /// removes moves every image, and the light records name the new place.
    ///
    /// A picture that the sketch thread is still writing shows none, so a light never shows half a
    /// picture. A picture whose texels come from a texture shows none until a frame copies them.
    /// A picture from pixels shows as soon as the sketch finishes it, even after the GPU reset that
    /// a held frame starts with: the frame that names it uploads it before it draws.
    pub fn image_records(&mut self, probe_layers: u32) -> impl Iterator<Item = (u32, f32)> + '_ {
        self.images
            .iter_mut()
            .enumerate()
            .filter(|(_, image)| image.light != 0)
            .map(move |(place, image)| {
                let texture = matches!(image.source, ImageSource::Texture(_));
                let texture_waits = texture && !image.shown;
                let record = if image.writing || texture_waits {
                    0.0
                } else {
                    // A copied texture is named now, so a held frame stops drawing the frame
                    // after its copy.
                    if texture {
                        image.named = true;
                    }
                    image_record(place, image.size, probe_layers).unwrap_or(0.0)
                };
                (image.light, record)
            })
    }

    /// True while a light's picture copied from a texture waits for the light record that names
    /// it, so a held frame draws the frame after the copy and shows the picture. A copy that never
    /// completes keeps this true, so the frame still draws without a picture and the test fails,
    /// rather than passing on a frame that the copy never reached.
    pub fn texture_images_waiting(&self) -> bool {
        self.images.iter().any(|image| {
            image.light != 0 && !image.named && matches!(image.source, ImageSource::Texture(_))
        })
    }

    /// True when the images moved to another place in the array since the last frame recorded
    /// them, so their lights need the records that [`LightTables::image_records`] gives.
    pub fn image_layers_moved(&self, probe_layers: u32) -> bool {
        self.probe_layers != probe_layers && self.images.iter().any(|image| image.light != 0)
    }

    /// Frees light `light`'s image's place for another light. The array keeps its layers.
    pub fn remove_image(&mut self, light: u32) {
        if let Some(place) = self.place_of(light) {
            let image = &mut self.images[place];
            image.light = 0;
            image.source = ImageSource::Pixels(Vec::new());
            image.pending = false;
            image.shown = false;
            image.writing = false;
            image.named = false;
        }
    }

    fn place_of(&self, light: u32) -> Option<usize> {
        (light != 0)
            .then(|| self.images.iter().position(|image| image.light == light))
            .flatten()
    }

    /// The image layers' room: a power of two of at least four once a light has an image, else 0.
    fn image_room(&self) -> u32 {
        if self.images.is_empty() {
            0
        } else {
            self.images.len().next_power_of_two().max(4) as u32
        }
    }

    /// The shape the shared array needs for the light content beside `probe_layers` layers of
    /// `probe_size` texels: the size the larger of the two needs, the layers of the tables, the
    /// probes and the images, and the levels the images need.
    pub fn shape(&self, probe_size: u32, probe_layers: u32) -> Shape {
        let images = self.image_room();
        let image = self.image_size();
        let size = if probe_layers > 0 {
            probe_size.max(image)
        } else if images > 0 {
            image
        } else {
            TABLE_SIZE
        };
        let size = if self.height_kept {
            size.max(HEIGHT_SIZE)
        } else {
            size
        };
        Shape {
            size: if self.cloud_map {
                size.max(crate::cloud_shadow::MAP_SIZE)
            } else {
                size
            },
            layers: FIRST_IMAGE_LAYER + probe_layers + images,
            levels: if images > 0 { levels_of(image) } else { 1 },
        }
    }

    /// Forgets the array, after the GPU is lost: the next frame uploads everything again.
    pub fn reset_gpu(&mut self) {
        self.area_pending = self.ready;
        self.height_pending = self.height_resolution > 0 && !self.height.is_empty();
        for image in &mut self.images {
            image.pending = image.light != 0;
            image.shown = false;
            image.named = false;
        }
    }

    /// Records what the array lacks: the area tables once they arrive, and each image once it is
    /// filled, into `array`, which the probes own. `probe_layers` gives the probe layers that the
    /// images follow, as the frame's shape set them. An image whose texels come from a texture
    /// asks `copy_source` where to copy them from, and waits while it answers `None`.
    pub(crate) fn record(
        &mut self,
        list: &mut DrawList,
        array: u32,
        probe_layers: u32,
        mut copy_source: impl FnMut(Handle) -> Option<(u32, u32)>,
    ) -> Result<bool, RecordError> {
        let moved = self.probe_layers != probe_layers;
        // A probe's layers come before the images', so an image whose place moved uploads again
        // into its new layer.
        if moved {
            for image in &mut self.images {
                image.pending = image.light != 0;
                image.shown = false;
                image.named = false;
            }
        }
        let changed = moved
            || self
                .images
                .iter()
                .any(|image| image.pending && image.light != 0);
        self.probe_layers = probe_layers;
        if self.height_pending && self.height_resolution > 0 && !self.height.is_empty() {
            let bytes = halves_as_bytes(&self.height);
            let side = self.height_resolution;
            list.push(
                Op::WriteTexture,
                &[
                    array,
                    0,
                    0,
                    0,
                    HEIGHT_LAYER,
                    side,
                    side,
                    1,
                    address(bytes),
                    bytes.len() as u32,
                ],
            )?;
            self.height_pending = false;
        }
        if self.area_pending {
            let bytes = halves_as_bytes(&self.area);
            list.push(
                Op::WriteTexture,
                &[
                    array,
                    0,
                    0,
                    0,
                    AREA_LAYER,
                    TABLE_SIZE,
                    TABLE_SIZE,
                    2,
                    address(bytes),
                    bytes.len() as u32,
                ],
            )?;
            self.area_pending = false;
        }
        for (place, image) in self.images.iter_mut().enumerate() {
            if !image.pending || image.light == 0 {
                continue;
            }
            let layer = FIRST_IMAGE_LAYER + probe_layers + place as u32;
            match &image.source {
                ImageSource::Pixels(texels) => {
                    let mut from = 0;
                    for level in 0..levels_of(image.size) {
                        let side = image.size >> level;
                        let halves = (4 * side * side) as usize;
                        let bytes = halves_as_bytes(&texels[from..from + halves]);
                        list.push(
                            Op::WriteTexture,
                            &[
                                array,
                                level,
                                0,
                                0,
                                layer,
                                side,
                                side,
                                1,
                                address(bytes),
                                bytes.len() as u32,
                            ],
                        )?;
                        from += halves;
                    }
                    image.pending = false;
                    image.shown = true;
                }
                ImageSource::Texture(texture) => {
                    let Some((source, source_layer)) = copy_source(*texture) else {
                        continue;
                    };
                    list.push(
                        Op::CopyIntoImage,
                        &[
                            source,
                            source_layer,
                            array,
                            layer,
                            image.size,
                            levels_of(image.size),
                        ],
                    )?;
                    image.pending = false;
                    image.shown = true;
                    // The copy is recorded now, so the light names it in the next frame.
                    image.named = false;
                }
            }
        }
        Ok(changed)
    }
}

/// The number that a light's record keeps for the image in `place` of `size` texels a side, with
/// `probe_layers` probe layers ahead of it: the image's layer in the shared array plus one, and
/// the number of its size above that (see [`size_index`]). `None` for a size that no image takes.
fn image_record(place: usize, size: u32, probe_layers: u32) -> Option<f32> {
    let layer = FIRST_IMAGE_LAYER + probe_layers + place as u32;
    let index = size_index(size)?;
    Some(((layer + 1) | (index << IMAGE_LAYER_BITS)) as f32)
}

/// The bytes of half floats, in the engine's little-endian memory.
fn halves_as_bytes(halves: &[u16]) -> &[u8] {
    // SAFETY: a u16 has no padding bytes, and the slice covers exactly the halves' bytes.
    unsafe { std::slice::from_raw_parts(halves.as_ptr().cast::<u8>(), size_of_val(halves)) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_height_map_takes_layer_three_and_keeps_its_width() {
        let mut tables = LightTables::default();
        assert_eq!(HEIGHT_LAYER, 3);
        assert_eq!(FIRST_IMAGE_LAYER, 4);
        assert!(!tables.set_height(1, &[0.0]), "a side of 1");
        assert!(!tables.set_height(2, &[0.0, 0.0, 0.0]), "too few samples");
        assert!(
            !tables.set_height(2, &[0.0, 0.0, f32::NAN, 0.0]),
            "a sample that is not finite"
        );
        assert!(tables.set_height(2, &[1.0, -2.0, 3.0, 4.0]));
        assert_eq!(tables.shape(64, 0).size, HEIGHT_SIZE);
        assert_eq!(tables.shape(64, 0).layers, FIRST_IMAGE_LAYER);

        let writes = |list: &DrawList| {
            null3d_gpu::drawlist::decode(list.words())
                .filter_map(|command| command.ok())
                .filter(|command| command.op == Op::WriteTexture)
                .map(|command| command.operands.to_vec())
                .collect::<Vec<_>>()
        };
        let mut list = DrawList::with_capacity(64);
        tables.record(&mut list, 7, 0, |_| None).unwrap();
        let first = writes(&list);
        assert_eq!(first.len(), 1);
        assert_eq!(first[0][..8], [7, 0, 0, 0, HEIGHT_LAYER, 2, 2, 1]);
        assert_eq!(first[0][9], 2 * 2 * 4 * 2);
        // Row by row, four half floats a sample, with the height in red. The upload reads the map's
        // own memory, so the list names its non-zero address rather than a copy.
        assert_ne!(first[0][8], 0);
        assert_eq!(tables.height.len(), 16);
        assert_eq!(tables.height[0], crate::morph::half(1.0));
        assert_eq!(tables.height[4], crate::morph::half(-2.0));
        assert_eq!(tables.height[8], crate::morph::half(3.0));
        assert_eq!(tables.height[12], crate::morph::half(4.0));

        // The map uploads once, and again after a lost GPU.
        let mut later = DrawList::with_capacity(64);
        tables.record(&mut later, 7, 0, |_| None).unwrap();
        assert!(writes(&later).is_empty());
        tables.reset_gpu();
        let mut again = DrawList::with_capacity(64);
        tables.record(&mut again, 7, 0, |_| None).unwrap();
        assert_eq!(writes(&again).len(), 1);
        assert!(tables.set_height(0, &[]));
        assert_eq!(tables.shape(64, 0).size, HEIGHT_SIZE);
        let mut cleared = DrawList::with_capacity(64);
        tables.record(&mut cleared, 7, 0, |_| None).unwrap();
        assert!(writes(&cleared).is_empty());
    }

    #[test]
    fn the_area_tables_finish_only_once_they_have_room_and_upload_again_after_a_loss() {
        let mut tables = LightTables::default();
        tables.finish_area();
        assert!(!tables.ready());
        assert_eq!(tables.area_texels_mut().map(|t| t.len()), Some(AREA_HALVES));
        assert!(!tables.ready());
        tables.finish_area();
        assert!(tables.ready() && tables.area_pending);
        tables.area_pending = false;
        tables.reset_gpu();
        assert!(tables.area_pending);
    }

    #[test]
    fn images_take_free_places_and_the_shape_grows_in_steps() {
        let mut tables = LightTables::default();
        assert!(
            tables.image_texels_mut(1, 100).is_none(),
            "a size that no image takes"
        );
        assert_eq!(
            tables.shape(256, 0),
            Shape {
                size: TABLE_SIZE,
                layers: FIRST_IMAGE_LAYER,
                levels: 1,
            }
        );
        assert_eq!(
            tables.image_texels_mut(7, IMAGE_SIZE).map(|t| t.len()),
            Some(IMAGE_HALVES)
        );
        let first = (FIRST_IMAGE_LAYER + 4 + 1) as f32;
        assert_eq!(tables.finish_image(7, 4), Some(first));
        assert_eq!(tables.finish_image(8, 4), None);
        assert_eq!(
            tables.shape(256, 4),
            Shape {
                size: IMAGE_SIZE.max(256),
                layers: FIRST_IMAGE_LAYER + 4 + 4,
                levels: IMAGE_LEVELS,
            }
        );
        // A light keeps its place for a new image, and a freed place goes to the next light.
        tables.image_texels_mut(9, IMAGE_SIZE).unwrap();
        assert_eq!(tables.finish_image(9, 4), Some(first + 1.0));
        tables.image_texels_mut(7, IMAGE_SIZE).unwrap();
        assert_eq!(tables.finish_image(7, 4), Some(first));
        tables.remove_image(7);
        tables.image_texels_mut(11, IMAGE_SIZE).unwrap();
        assert_eq!(tables.finish_image(11, 4), Some(first));
        for light in 20..(20 + MAX_IMAGES as u32 - 2) {
            assert!(tables.image_texels_mut(light, IMAGE_SIZE).is_some());
        }
        assert!(tables.image_texels_mut(99, IMAGE_SIZE).is_none());
        assert_eq!(
            tables.shape(128, 2).layers,
            FIRST_IMAGE_LAYER + 2 + MAX_IMAGES as u32
        );
    }

    #[test]
    fn an_image_keeps_its_own_size_and_its_record_names_it() {
        let mut tables = LightTables::default();
        tables.image_texels_mut(3, IMAGE_SIZE).unwrap();
        let layer = FIRST_IMAGE_LAYER;
        let small = tables.finish_image(3, 0).unwrap();
        // The smallest image's record holds its layer alone, as a light without one holds 0.
        assert_eq!(small, (layer + 1) as f32);
        assert_eq!(tables.image_size(), IMAGE_SIZE);
        assert_eq!(tables.shape(128, 0).size, IMAGE_SIZE);
        assert_eq!(tables.shape(128, 0).levels, levels_of(IMAGE_SIZE));

        // A larger image sets the array's size, and its record packs the number of its size above
        // the layer's bits.
        tables.image_texels_mut(4, MAX_IMAGE_SIZE).unwrap();
        let big = tables.finish_image(4, 0).unwrap();
        assert_eq!(tables.image_size(), MAX_IMAGE_SIZE);
        let index = size_index(MAX_IMAGE_SIZE).unwrap();
        assert_eq!(big, ((layer + 1 + 1) | (index << IMAGE_LAYER_BITS)) as f32);
        assert_eq!((big as u32) & ((1 << IMAGE_LAYER_BITS) - 1), layer + 2);
        assert_eq!(
            size_of_index((big as u32) >> IMAGE_LAYER_BITS),
            MAX_IMAGE_SIZE
        );
        // The smaller image keeps its own size, so the shader reads each one at its own detail.
        assert_eq!(
            size_of_index((small as u32) >> IMAGE_LAYER_BITS),
            IMAGE_SIZE
        );
    }

    #[test]
    fn an_image_size_is_a_power_of_two_from_the_smallest_to_the_largest() {
        assert_eq!(size_index(IMAGE_SIZE), Some(0));
        assert_eq!(size_index(256), Some(1));
        assert_eq!(size_index(MAX_IMAGE_SIZE), Some(2));
        for bad in [0, 1, 100, 192, MAX_IMAGE_SIZE * 2] {
            assert_eq!(size_index(bad), None, "{bad} is not an image size");
        }
        assert_eq!(halves(IMAGE_SIZE), IMAGE_HALVES);
        assert_eq!(halves(256), 4 * (4usize.pow(9) - 1) / 3);
        assert_eq!(halves(MAX_IMAGE_SIZE), 4 * (4usize.pow(10) - 1) / 3);
    }

    #[test]
    fn a_probe_moves_the_images_and_their_records() {
        let mut tables = LightTables::default();
        tables.image_texels_mut(4, 256).unwrap();
        let before = tables.finish_image(4, 0).unwrap();
        assert_eq!((before as u32) & 63, FIRST_IMAGE_LAYER + 1);
        // Two probe layers arrive, so the image moves two layers along and uploads again.
        assert!(tables.image_layers_moved(2));
        let records: Vec<(u32, f32)> = tables.image_records(2).collect();
        assert_eq!(records.len(), 1);
        let (light, after) = records[0];
        assert_eq!(light, 4);
        assert_eq!((after as u32) & 63, FIRST_IMAGE_LAYER + 2 + 1);
        assert_eq!((after as u32) >> IMAGE_LAYER_BITS, size_index(256).unwrap());

        let mut list = DrawList::with_capacity(1024);
        tables.record(&mut list, 7, 2, |_| None).unwrap();
        // The frame's list writes every level of the image into its new layer.
        let writes = null3d_gpu::drawlist::decode(list.words())
            .filter(|command| command.as_ref().map(|c| c.op) == Ok(Op::WriteTexture))
            .count();
        assert_eq!(writes, levels_of(256) as usize);
        assert!(
            !tables.image_layers_moved(2),
            "the records now name the layers"
        );
    }

    #[test]
    fn a_texture_image_copies_once_the_texture_is_ready() {
        let mut tables = LightTables::default();
        assert!(tables.image_texture_mut(5, 256, Handle::from_raw(0x40)));
        // The light shows no picture until the copy runs, so it keeps its color.
        assert_eq!(tables.image_records(0).collect::<Vec<_>>(), vec![(5, 0.0)]);
        assert!(
            tables.texture_images_waiting(),
            "a texture's picture waits until a light record names it"
        );

        let copies = |list: &DrawList| {
            null3d_gpu::drawlist::decode(list.words())
                .filter_map(|command| command.ok())
                .filter(|command| command.op == Op::CopyIntoImage)
                .map(|command| command.operands.to_vec())
                .collect::<Vec<_>>()
        };
        // A frame whose texture is not on the GPU yet copies nothing, and the light keeps its
        // color.
        let mut list = DrawList::with_capacity(1024);
        tables.record(&mut list, 7, 0, |_| None).unwrap();
        assert!(copies(&list).is_empty());
        assert_eq!(tables.image_records(0).collect::<Vec<_>>(), vec![(5, 0.0)]);
        assert!(
            tables.texture_images_waiting(),
            "a copy that cannot run keeps the frame after it waiting, so the picture cannot pass unseen"
        );

        // Once the texture's texels are on the GPU, one copy fills the image's layer.
        tables.record(&mut list, 7, 0, |_| Some((9, 3))).unwrap();
        let recorded = copies(&list);
        assert_eq!(
            recorded,
            vec![vec![9, 3, 7, FIRST_IMAGE_LAYER, 256, levels_of(256)]]
        );
        // The copy is recorded, so a held frame must draw the frame after it, until a light record
        // names the picture.
        assert!(
            tables.texture_images_waiting(),
            "the frame after the copy shows the picture"
        );
        let record = tables.image_records(0).next().unwrap().1;
        assert_eq!((record as u32) & 63, FIRST_IMAGE_LAYER + 1);
        assert_eq!(
            (record as u32) >> IMAGE_LAYER_BITS,
            size_index(256).unwrap()
        );
        assert!(
            !tables.texture_images_waiting(),
            "the record names the picture, so no further frame waits"
        );

        // The copy runs once: a later frame records none.
        let mut later = DrawList::with_capacity(1024);
        tables.record(&mut later, 7, 0, |_| Some((9, 3))).unwrap();
        assert!(copies(&later).is_empty());

        // A probe's layers come before the images', so the picture copies into its new layer.
        tables.record(&mut later, 7, 2, |_| Some((9, 3))).unwrap();
        let moved = copies(&later);
        assert_eq!(moved.len(), 1);
        assert_eq!(moved[0][3], FIRST_IMAGE_LAYER + 2);
        assert!(tables.texture_images_waiting());
        assert_eq!(
            tables.image_records(2).next().unwrap().1 as u32 & 63,
            FIRST_IMAGE_LAYER + 2 + 1
        );
        assert!(!tables.texture_images_waiting());
    }

    #[test]
    fn a_copied_picture_takes_a_place_of_its_own_with_the_same_texels() {
        let mut tables = LightTables::default();
        let texels = tables.image_texels_mut(3, 256).unwrap();
        for (k, texel) in texels.iter_mut().enumerate() {
            *texel = k as u16;
        }
        let source = tables.finish_image(3, 0).unwrap();
        assert_eq!(tables.copy_image(3, 8), Ok(true));
        let records: Vec<(u32, f32)> = tables.image_records(0).collect();
        assert_eq!(records.len(), 2);
        assert_eq!(records[0], (3, source), "the source keeps its own place");
        let (light, copy) = records[1];
        assert_eq!(light, 8);
        assert_eq!((copy as u32) & 63, FIRST_IMAGE_LAYER + 1 + 1);
        assert_eq!((copy as u32) >> IMAGE_LAYER_BITS, size_index(256).unwrap());
        // The next frame uploads every level of the copy's texels into its own layer.
        let mut list = DrawList::with_capacity(1 << 16);
        tables.record(&mut list, 7, 0, |_| None).unwrap();
        let layers: Vec<u32> = null3d_gpu::drawlist::decode(list.words())
            .filter_map(|command| command.ok())
            .filter(|command| command.op == Op::WriteTexture)
            .map(|command| command.operands[4])
            .collect();
        let both = levels_of(256) as usize;
        assert_eq!(layers.len(), 2 * both);
        assert!(
            layers[both..]
                .iter()
                .all(|&layer| layer == FIRST_IMAGE_LAYER + 1)
        );
        let ImageSource::Pixels(copied) = &tables.images[1].source else {
            panic!("the copy holds texels")
        };
        assert!(
            copied
                .iter()
                .enumerate()
                .all(|(k, &texel)| texel == k as u16)
        );
        // Freeing the source's place leaves the copy's picture as it is.
        tables.remove_image(3);
        assert_eq!(tables.image_records(0).collect::<Vec<_>>(), vec![(8, copy)]);
    }

    #[test]
    fn only_a_finished_picture_from_pixels_copies() {
        let mut tables = LightTables::default();
        assert_eq!(tables.copy_image(3, 8), Ok(false), "no picture to copy");
        // A picture from a texture stays with its light: the copy names the texture again.
        assert!(tables.image_texture_mut(4, 256, Handle::from_raw(0x40)));
        assert_eq!(tables.copy_image(4, 9), Ok(false));
        // A picture that the sketch thread is still writing is not whole yet.
        tables.image_texels_mut(5, IMAGE_SIZE).unwrap();
        assert_eq!(tables.copy_image(5, 10), Ok(false));
        assert!(
            tables
                .image_records(0)
                .all(|(light, _)| light != 9 && light != 10)
        );
        // With every place taken, the copy fails and keeps no image.
        tables.finish_image(5, 0).unwrap();
        for light in 20..(20 + MAX_IMAGES as u32 - 2) {
            assert!(tables.image_texels_mut(light, IMAGE_SIZE).is_some());
        }
        assert_eq!(tables.copy_image(5, 11), Err(ImageCopyError::Full));
        assert!(tables.image_records(0).all(|(light, _)| light != 11));
    }

    #[test]
    fn an_image_shows_only_once_its_texels_are_finished() {
        let mut tables = LightTables::default();
        // The sketch thread has the place but is still writing the picture, so the light keeps
        // its color until the finish call.
        tables.image_texels_mut(6, IMAGE_SIZE).unwrap();
        assert_eq!(tables.image_records(0).collect::<Vec<_>>(), vec![(6, 0.0)]);
        let record = tables.finish_image(6, 0).unwrap();
        assert_eq!(
            tables.image_records(0).collect::<Vec<_>>(),
            vec![(6, record)]
        );
    }

    #[test]
    fn the_shaders_find_the_tables_where_this_module_puts_them() {
        let tables = include_str!("../../null3d-shaders/wgsl/lib/tables.wgsl");
        for line in [
            format!("const AREA_SIZE: u32 = {TABLE_SIZE}u;"),
            format!("const IMAGE_SIZE: f32 = {IMAGE_SIZE}.0;"),
            format!(
                "const IMAGE_BASE_LEVELS: f32 = {}.0;",
                levels_of(IMAGE_SIZE)
            ),
            format!("const IMAGE_LAYER_BITS: u32 = {IMAGE_LAYER_BITS}u;"),
            "@group(0) @binding(3) var light_tables: texture_2d_array<f32>;".to_string(),
            format!("table({AREA_LAYER}, uv), table({}, uv).xy", AREA_LAYER + 1),
        ] {
            assert!(tables.contains(&line), "lib/tables.wgsl lacks {line}");
        }
    }

    #[test]
    fn the_light_loop_knows_the_core_s_area_light_kinds() {
        use null3d_core::lights::kind;
        let lights = include_str!("../../null3d-shaders/wgsl/lib/lights.wgsl");
        for line in [
            format!("const KIND_RECT: u32 = {}u;", kind::RECT),
            format!("const KIND_TUBE: u32 = {}u;", kind::TUBE),
        ] {
            assert!(lights.contains(&line), "lib/lights.wgsl lacks {line}");
        }
        // Every kind from RECT on is an area light.
        assert_eq!(kind::LAST, kind::TUBE);
    }

    #[test]
    fn the_light_loops_leave_out_the_area_lights_that_they_cannot_shade() {
        // The light grid lists area lights while the lit templates draw with their `AREA_LIGHTS`
        // builds. Decals, particles, sprites and the fog's light step draw with templates that
        // never take that bit, and a record's fields hold a rectangle's shape and image layer
        // where a point light keeps its decay, cone and shadow tile. So a light loop that has no
        // tables must leave an area light out (D-145).
        let lights = include_str!("../../null3d-shaders/wgsl/lib/lights.wgsl");
        assert_eq!(
            lights.matches("if kind >= KIND_RECT {").count(),
            2,
            "lib/lights.wgsl must test the kind in both arms of its light loop"
        );
        assert!(
            lights.contains("#else\n"),
            "lib/lights.wgsl must give a build without the tables an arm that leaves area lights out"
        );
        let fog = include_str!("../../null3d-shaders/wgsl/fog_light.wgsl");
        assert_eq!(
            fog.matches(">= KIND_RECT {\n            continue;").count(),
            1,
            "fog_light.wgsl must skip an area light rather than read its record as a lamp"
        );
    }
}
