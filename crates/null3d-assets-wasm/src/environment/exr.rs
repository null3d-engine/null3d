//! OpenEXR files (`.exr`), through the `exr` crate, which decodes OpenEXR's compressions with no
//! unsafe code.
//!
//! The crate sizes each block's buffer, and the reader its image, from the header before any data
//! arrives, so the header is checked first: each side within [`MAX_SIDE`], the table of blocks
//! within the file, and texels that the file's bytes can hold at the most that a compression
//! expands its data. A small file that names a vast image is refused before it allocates.

use std::io::Cursor;

use exr::compression::Compression;
use exr::meta::{BlockDescription, MetaData};
use exr::prelude::{ReadChannels, ReadLayers, ReadSpecificChannel, read};

use super::equirect::{Equirect, MAX_SIDE};

/// The most times that a compression expands its data, with room: deflate's limit is 1,032, and
/// B44's is under 11. A file whose texels need more bytes than this many times its own size cannot
/// hold them, whatever compression its header names.
const MOST_EXPANSION: usize = 4096;

/// Whether `bytes` start as an OpenEXR file.
pub fn is_exr(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0x76, 0x2f, 0x31, 0x01])
}

/// The R, G and B channels of the first layer of an OpenEXR file, at full resolution.
///
/// # Errors
/// When the file is not one the reader takes, or it has no R, G and B channels.
pub fn read_exr(bytes: &[u8]) -> Result<Equirect, String> {
    check_header(bytes)?;
    let image = read()
        .no_deep_data()
        .largest_resolution_level()
        .specific_channels()
        .required("R")
        .required("G")
        .required("B")
        .collect_pixels(
            |size, _| {
                let (width, height) = (size.width(), size.height());
                let count = if width <= MAX_SIDE && height <= MAX_SIDE {
                    width * height
                } else {
                    0
                };
                (width, height, vec![[0.0f32; 3]; count])
            },
            |(width, _, texels), at, (r, g, b): (f32, f32, f32)| {
                if let Some(texel) = texels.get_mut(at.y() * *width + at.x()) {
                    *texel = [r, g, b];
                }
            },
        )
        .first_valid_layer()
        .all_attributes()
        .non_parallel()
        .from_buffered(Cursor::new(bytes))
        .map_err(|e| format!("the OpenEXR file could not be read: {e}"))?;
    let (width, height, texels) = image.layer_data.channel_data.pixels;
    if texels.len() != width * height {
        return Equirect::new(width, height, Vec::new());
    }
    Equirect::new(width, height, texels)
}

/// Refuses a file whose header names an image or a block larger than the reader takes, more blocks
/// than its table can list, or more texels than its bytes can hold.
fn check_header(bytes: &[u8]) -> Result<(), String> {
    let meta = MetaData::read_from_buffered(Cursor::new(bytes), false)
        .map_err(|e| format!("the OpenEXR file could not be read: {e}"))?;
    for header in &meta.headers {
        let size = header.layer_size;
        let tile = match header.blocks {
            BlockDescription::Tiles(tiles) => tiles.tile_size,
            BlockDescription::ScanLines => size,
        };
        if size
            .width()
            .max(size.height())
            .max(tile.width())
            .max(tile.height())
            > MAX_SIDE
        {
            return Err(format!(
                "the OpenEXR file's image is {} x {} texels, in blocks of {} x {}, and the tool reads images and blocks from 1 to {MAX_SIDE} texels on each side",
                size.width(),
                size.height(),
                tile.width(),
                tile.height()
            ));
        }
        // Each block has an offset of 8 bytes in the table after the header.
        if header.chunk_count.saturating_mul(8) > bytes.len() {
            return Err(format!(
                "the OpenEXR file names {} blocks, and its {} bytes cannot hold their table",
                header.chunk_count,
                bytes.len()
            ));
        }
        let texels = size.area().saturating_mul(header.channels.bytes_per_pixel);
        let most = if header.compression == Compression::Uncompressed {
            1
        } else {
            MOST_EXPANSION
        };
        if texels > most.saturating_mul(bytes.len()) {
            return Err(format!(
                "the OpenEXR file's {} bytes cannot hold the {texels} bytes of its {} x {} texels",
                bytes.len(),
                size.width(),
                size.height()
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use exr::prelude::{Encoding, SpecificChannels, Vec2, WritableImage};

    #[test]
    fn reads_the_channels_of_a_compressed_file() {
        let (width, height) = (8, 4);
        let channels =
            SpecificChannels::rgb(|at: Vec2<usize>| (at.x() as f32, at.y() as f32, 0.25f32));
        let image = exr::prelude::Image::from_encoded_channels(
            (width, height),
            Encoding::SMALL_LOSSLESS,
            channels,
        );
        let mut file = Cursor::new(Vec::new());
        image
            .write()
            .non_parallel()
            .to_buffered(&mut file)
            .expect("a file");
        let bytes = file.into_inner();
        assert!(is_exr(&bytes));
        let read = read_exr(&bytes).expect("an image");
        assert_eq!((read.width, read.height), (width, height));
        assert_eq!(read.texels[2 * width + 5], [5.0, 2.0, 0.25]);
    }

    #[test]
    fn a_broken_file_gives_a_message() {
        assert!(read_exr(&[0x76, 0x2f, 0x31, 0x01, 2, 0, 0, 0]).is_err());
    }

    /// A file of 3 KB that the fuzz harness found, whose header names blocks so wide that the
    /// crate's B44 decoder asked for 64 GB before it read a byte of them. The reader refuses it
    /// from its header.
    #[test]
    fn a_file_that_names_a_vast_image_is_refused_before_it_allocates() {
        let file = include_bytes!(
            "../../../../tests/fixtures/fuzz/environment-source/refused-vast-block.exr"
        );
        let message = read_exr(file).err().expect("a refusal");
        assert!(message.contains("texels on each side"), "{message}");
    }

    /// The fuzz harness's DWA seeds hold DWAA and DWAB data, as the asset tool's reader takes,
    /// and each decodes to the image that its writer made.
    #[test]
    fn the_dwa_seeds_decode_as_dwa() {
        let folder = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tests/fixtures/fuzz/environment-source"
        );
        for (name, expected) in [
            ("exr-dwaa-half.exr", Compression::DWAA(Some(45.0))),
            ("exr-dwab-half.exr", Compression::DWAB(Some(45.0))),
        ] {
            let bytes = std::fs::read(format!("{folder}/{name}")).expect("a seed file");
            let meta = MetaData::read_from_buffered(Cursor::new(bytes.as_slice()), false)
                .expect("a header");
            assert_eq!(meta.headers[0].compression, expected, "{name}");
            let image = read_exr(&bytes).expect("an image");
            assert_eq!((image.width, image.height), (21, 37), "{name}");
        }
    }

    /// Writes the fuzz harness's DWA seeds, which the asset tool's reader takes and the engine's
    /// panorama reader refuses. Run it with
    /// `cargo test -p null3d-assets-wasm -- --ignored write_dwa_seeds`.
    #[test]
    #[ignore = "writes the fuzz harness's DWA seeds"]
    fn write_dwa_seeds() {
        use exr::prelude::{Blocks, Compression, LineOrder, f16};
        let folder = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tests/fixtures/fuzz/environment-source"
        );
        std::fs::create_dir_all(folder).expect("the seeds' folder");
        for (name, compression) in [
            ("exr-dwaa-half.exr", Compression::DWAA(Some(45.0))),
            ("exr-dwab-half.exr", Compression::DWAB(Some(45.0))),
        ] {
            let encoding = Encoding {
                compression,
                blocks: Blocks::ScanLines,
                line_order: LineOrder::Increasing,
            };
            let size = (21, 37);
            let light = |at: Vec2<usize>, c| fixture_light(at.x(), at.y(), c);
            let half = SpecificChannels::rgba(|at: Vec2<usize>| {
                let h = |c| f16::from_f32(light(at, c));
                (h(0), h(1), h(2), f16::ONE)
            });
            exr::prelude::Image::from_encoded_channels(size, encoding, half)
                .write()
                .non_parallel()
                .to_file(format!("{folder}/{name}"))
                .expect("a DWA file");
        }
    }

    /// The light of the engine's OpenEXR reader fixtures at a texel: smooth waves with one bright
    /// texel. `packages/engine/src/scene/panorama-files.test.ts` computes the same values.
    fn fixture_light(x: usize, y: usize, channel: usize) -> f32 {
        if x == 7 && y == 3 {
            return 5000.0 + channel as f32;
        }
        let wave = (x as f32 * 0.37 + y as f32 * 0.21 + channel as f32)
            .sin()
            .abs();
        wave * 4.0 + 0.01 * (channel + 1) as f32
    }

    /// Writes the engine's OpenEXR reader fixtures: one image of 21 x 37 texels, so chunks of 16
    /// and 32 rows end part full, in R, G, B and A, as half floats in every compression the crate
    /// writes and as floats in the compressions that treat floats apart. Run it with
    /// `cargo test -p null3d-assets-wasm -- --ignored write_reader_fixtures`.
    #[test]
    #[ignore = "writes the engine's test fixtures"]
    fn write_reader_fixtures() {
        use exr::prelude::{Blocks, Compression, LineOrder, f16};
        let folder = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tests/pages/assets/environments"
        );
        std::fs::create_dir_all(folder).expect("the fixtures' folder");
        let files = [
            ("none", Compression::Uncompressed, true),
            ("rle", Compression::RLE, false),
            ("zips", Compression::ZIP1, false),
            ("zip", Compression::ZIP16, true),
            ("piz", Compression::PIZ, true),
            ("pxr24", Compression::PXR24, true),
            ("b44", Compression::B44, false),
            ("b44a", Compression::B44A, false),
        ];
        for (name, compression, floats) in files {
            let encoding = Encoding {
                compression,
                blocks: Blocks::ScanLines,
                line_order: LineOrder::Increasing,
            };
            let size = (21, 37);
            let light = |at: Vec2<usize>, c| fixture_light(at.x(), at.y(), c);
            let half = SpecificChannels::rgba(|at: Vec2<usize>| {
                let h = |c| f16::from_f32(light(at, c));
                (h(0), h(1), h(2), f16::ONE)
            });
            exr::prelude::Image::from_encoded_channels(size, encoding, half)
                .write()
                .non_parallel()
                .to_file(format!("{folder}/exr-{name}-half.exr"))
                .expect("a half float file");
            if floats {
                let float = SpecificChannels::rgba(|at: Vec2<usize>| {
                    (light(at, 0), light(at, 1), light(at, 2), 1.0f32)
                });
                exr::prelude::Image::from_encoded_channels(size, encoding, float)
                    .write()
                    .non_parallel()
                    .to_file(format!("{folder}/exr-{name}-float.exr"))
                    .expect("a float file");
            }
        }
    }
}
