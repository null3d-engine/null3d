//! OpenEXR files (`.exr`), through the `exr` crate, which decodes OpenEXR's compressions with no
//! unsafe code.
//!
//! The crate sizes each block's buffer, and the reader its image, from the header before any data
//! arrives, so the header is checked first: each side within [`MAX_SIDE`], the table of blocks
//! within the file, and texels that the file's bytes can hold at the most that a compression
//! expands its data. A small file that names a vast image is refused before it allocates.
//!
//! A DWAA or DWAB block starts with counters of its own: the bytes that each of its sections
//! decodes to. The crate sizes its buffers from them too, so the block headers are checked as well,
//! before the crate decodes any block. Each counter is held to what the block's texels can need,
//! and to what its compressed section can decode to.

use std::io::Cursor;

use exr::block::chunk::{CompressedBlock, CompressedScanLineBlock, CompressedTileBlock};
use exr::block::reader::ChunksReader;
use exr::compression::Compression;
use exr::meta::header::Header;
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

/// The width and height that an OpenEXR file's first layer names, before any texel is decoded. A
/// caller that has a lower limit can refuse the file before the reader allocates its image.
///
/// # Errors
/// When the file is not one the reader takes, or it names no layer.
pub fn exr_size(bytes: &[u8]) -> Result<(usize, usize), String> {
    let meta = MetaData::read_from_buffered(Cursor::new(bytes), false).map_err(unreadable)?;
    let header = meta
        .headers
        .first()
        .ok_or("the OpenEXR file names no layer")?;
    Ok((header.layer_size.width(), header.layer_size.height()))
}

/// The R, G and B channels of the first layer of an OpenEXR file, at full resolution, with the
/// values that the file holds: negative, not finite and above 1 are kept. Row 0 is the image's top
/// row, whatever order the file stores its scan lines in.
///
/// # Errors
/// When the file is not one the reader takes, it has no R, G and B channels, or its texels do not
/// fill its size.
pub fn read_exr_raw(bytes: &[u8]) -> Result<(usize, usize, Vec<[f32; 3]>), String> {
    check_header(bytes)?;
    check_dwa_blocks(bytes)?;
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
        .map_err(unreadable)?;
    let (width, height, texels) = image.layer_data.channel_data.pixels;
    if width == 0 || height == 0 || width > MAX_SIDE || height > MAX_SIDE {
        return Err(format!(
            "the OpenEXR file's image is {width} x {height} texels, and the tool reads images from 1 to {MAX_SIDE} texels on each side"
        ));
    }
    if texels.len() != width * height {
        return Err(format!(
            "the OpenEXR file's pixels hold {} texels, and its {width} x {height} image needs {}",
            texels.len(),
            width * height
        ));
    }
    Ok((width, height, texels))
}

/// The R, G and B channels of the first layer of an OpenEXR file, at full resolution, with each
/// negative or non-finite value read as 0.
///
/// # Errors
/// When the file is not one the reader takes, or it has no R, G and B channels.
pub fn read_exr(bytes: &[u8]) -> Result<Equirect, String> {
    let (width, height, texels) = read_exr_raw(bytes)?;
    Equirect::new(width, height, texels)
}

/// Refuses a file whose header names an image or a block larger than the reader takes, more blocks
/// than its table can list, or more texels than its bytes can hold.
fn check_header(bytes: &[u8]) -> Result<(), String> {
    let meta = MetaData::read_from_buffered(Cursor::new(bytes), false).map_err(unreadable)?;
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

/// The refusal of a file that the crate cannot read.
fn unreadable(error: exr::error::Error) -> String {
    format!("the OpenEXR file could not be read: {error}")
}

/// Whether a layer's blocks are DWAA or DWAB data, which start with counters of their own.
fn is_dwa(header: &Header) -> bool {
    matches!(
        header.compression,
        Compression::DWAA(_) | Compression::DWAB(_)
    )
}

/// Refuses a file with a DWA block whose counters ask for more bytes than the block can decode to.
/// Each block of the file is read once more for its counters, and only when a layer is DWA data.
fn check_dwa_blocks(bytes: &[u8]) -> Result<(), String> {
    let reader = exr::block::read(Cursor::new(bytes), false).map_err(unreadable)?;
    if !reader.headers().iter().any(is_dwa) {
        return Ok(());
    }
    let mut chunks = reader
        .filter_chunks(false, |_, _, _| true)
        .map_err(unreadable)?;
    while let Some(chunk) = chunks.next() {
        let chunk = chunk.map_err(unreadable)?;
        let Some(header) = chunks.headers().get(chunk.layer_index) else {
            continue;
        };
        let (CompressedBlock::ScanLine(CompressedScanLineBlock {
            compressed_pixels_le: data,
            ..
        })
        | CompressedBlock::Tile(CompressedTileBlock {
            compressed_pixels_le: data,
            ..
        })) = &chunk.compressed_block
        else {
            continue;
        };
        if !is_dwa(header) {
            continue;
        }
        let block = header
            .get_block_data_indices(&chunk.compressed_block)
            .and_then(|tile| header.get_absolute_block_pixel_coordinates(tile))
            .map_err(unreadable)?;
        let texel_bytes = block
            .size
            .area()
            .saturating_mul(header.channels.bytes_per_pixel);
        let tiles = block
            .size
            .width()
            .div_ceil(8)
            .saturating_mul(block.size.height().div_ceil(8))
            .saturating_mul(header.channels.list.len());
        check_dwa_block(data, texel_bytes, tiles)?;
    }
    Ok(())
}

/// The counters at the start of a DWA block, as OpenEXR writes them: the version, then the
/// compressed and decoded bytes of its sections, then the AC and DC value counts, then the AC
/// section's coder.
const DWA_COUNTERS: usize = 11;

/// Refuses a DWA block of `data` whose counters ask for more than the block can need. Its texels
/// take `texel_bytes`, and `tiles` counts their 8 x 8 tiles over all channels. The bounds:
///
/// - the unknown section and the RLE section's raw bytes: the texels' bytes;
/// - the RLE section's tokens: twice the texels' bytes, since a token takes at most two bytes for
///   each raw byte;
/// - the AC section: 64 values of 2 bytes for each tile, its 63 coefficients and an end mark;
/// - the DC section: one value of 2 bytes for each tile.
///
/// Each section also decodes to at most [`MOST_EXPANSION`] times its compressed bytes.
fn check_dwa_block(data: &[u8], texel_bytes: usize, tiles: usize) -> Result<(), String> {
    // The crate takes a block of no bytes, or of the texels' own size, as it stands, and refuses a
    // block too short for its counters before it reads them.
    if data.is_empty() || data.len() == texel_bytes {
        return Ok(());
    }
    let Some(head) = data.get(..DWA_COUNTERS * 8) else {
        return Ok(());
    };
    let mut counters = [0u64; DWA_COUNTERS];
    for (counter, word) in counters.iter_mut().zip(head.as_chunks::<8>().0) {
        *counter = u64::from_le_bytes(*word);
    }
    let [
        _version,
        unknown_decoded,
        unknown_compressed,
        ac_compressed,
        dc_compressed,
        rle_compressed,
        rle_decoded,
        rle_raw,
        ac_count,
        dc_count,
        _ac_coder,
    ] = counters;
    let (texel_bytes, tiles) = (texel_bytes as u64, tiles as u64);
    let block_bytes = data.len() as u64;
    let expanded = |compressed: u64| {
        compressed
            .min(block_bytes)
            .saturating_mul(MOST_EXPANSION as u64)
    };
    let sizes = [
        (
            "unknown section",
            unknown_decoded,
            expanded(unknown_compressed).min(texel_bytes),
        ),
        (
            "AC section",
            ac_count.saturating_mul(2),
            expanded(ac_compressed).min(tiles.saturating_mul(128)),
        ),
        (
            "DC section",
            dc_count.saturating_mul(2),
            expanded(dc_compressed).min(tiles.saturating_mul(2)),
        ),
        (
            "RLE section",
            rle_decoded,
            expanded(rle_compressed).min(texel_bytes.saturating_mul(2)),
        ),
        ("RLE section's raw data", rle_raw, texel_bytes),
    ];
    for (name, size, most) in sizes {
        if size > most {
            return Err(format!(
                "the OpenEXR file has a DWA block whose {name} takes {size} bytes, and the block's texels and compressed bytes allow at most {most}"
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

    /// A DWAB file of 5 KB that the fuzz harness found, whose block's counters say that its RLE
    /// section inflates to 520 MB, which the crate asked for before it inflated a byte. The reader
    /// refuses it from the block's counters.
    #[test]
    fn a_dwa_block_whose_counters_pass_its_bytes_is_refused_before_it_allocates() {
        let file = include_bytes!(
            "../../../../tests/fixtures/fuzz/environment-source/refused-dwa-counters.exr"
        );
        let message = read_exr(file).err().expect("a refusal");
        assert!(
            message.contains("DWA block whose RLE section takes"),
            "{message}"
        );
    }

    /// A DWA block's counters give each section at most what the block's texels need and what
    /// its compressed bytes decode to. A block of no bytes, or of the texels' own size, holds no
    /// counters.
    #[test]
    fn a_dwa_block_is_held_to_its_texels_and_its_compressed_bytes() {
        let block = |counters: [u64; DWA_COUNTERS], sections: usize| -> Vec<u8> {
            let mut data: Vec<u8> = counters.iter().flat_map(|c| c.to_le_bytes()).collect();
            data.resize(data.len() + sections, 0);
            data
        };
        // 16 compressed bytes in each of the four sections.
        let small = |unknown: u64, ac: u64, dc: u64, rle: u64, raw: u64| {
            [2, unknown, 16, 16, 16, 16, rle, raw, ac, dc, 1]
        };
        let expanded = 16 * MOST_EXPANSION as u64;
        // Texels that need more than the compressed sections can give.
        let (texels, tiles) = (1 << 20, 1 << 16);
        assert!(
            check_dwa_block(
                &block(
                    small(expanded, expanded / 2, expanded / 2, expanded, 4096),
                    64
                ),
                texels,
                tiles
            )
            .is_ok()
        );
        for (counters, words) in [
            (small(expanded + 1, 0, 0, 0, 0), "unknown section takes"),
            (small(0, expanded / 2 + 1, 0, 0, 0), "AC section takes"),
            (small(0, 0, u64::MAX, 0, 0), "DC section takes"),
            (small(0, 0, 0, expanded + 1, 0), "RLE section takes"),
            (
                small(0, 0, 0, 0, texels as u64 + 1),
                "RLE section's raw data takes",
            ),
        ] {
            let message = check_dwa_block(&block(counters, 64), texels, tiles).expect_err(words);
            assert!(message.contains(words), "{message}");
        }
        // A 255 x 255 block of four half channels, with 60,000 compressed bytes in each section:
        // its texels bound each counter well below what its compressed bytes could decode to.
        let (texels, tiles) = (255 * 255 * 8, 32 * 32 * 4);
        let large = |unknown: u64, ac: u64, dc: u64, rle: u64| {
            [
                2, unknown, 60_000, 60_000, 60_000, 60_000, rle, 1, ac, dc, 1,
            ]
        };
        let fits = large(
            texels as u64,
            64 * tiles as u64,
            tiles as u64,
            2 * texels as u64,
        );
        assert!(check_dwa_block(&block(fits, 240_000), texels, tiles).is_ok());
        for (counters, words) in [
            (large(texels as u64 + 1, 0, 0, 0), "unknown section takes"),
            (large(0, 64 * tiles as u64 + 1, 0, 0), "AC section takes"),
            (large(0, 0, tiles as u64 + 1, 0), "DC section takes"),
            (
                large(0, 0, 0, 245_760_000),
                "RLE section takes 245760000 bytes",
            ),
        ] {
            let message =
                check_dwa_block(&block(counters, 240_000), texels, tiles).expect_err(words);
            assert!(message.contains(words), "{message}");
        }
        let raw = block(small(u64::MAX, 0, 0, 0, 0), 64);
        assert!(check_dwa_block(&raw, raw.len(), tiles).is_ok());
        assert!(check_dwa_block(&[], texels, tiles).is_ok());
        assert!(check_dwa_block(&[0; DWA_COUNTERS * 8 - 1], texels, tiles).is_ok());
    }

    /// A DWAB seed whose first block's RLE counter asks for one byte more than twice the block's
    /// texels, which its compressed bytes could still decode to, is refused before the crate
    /// decodes it.
    #[test]
    fn a_dwa_file_whose_rle_counter_passes_its_texels_is_refused() {
        let mut bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../tests/fixtures/fuzz/environment-source/exr-dwab-half.exr"
        ))
        .expect("the DWAB seed");
        // The first offset of the block table, which follows the header.
        let mut cursor = Cursor::new(bytes.as_slice());
        let meta = MetaData::read_from_buffered(&mut cursor, false).expect("a header");
        let header = &meta.headers[0];
        let table = cursor.position() as usize;
        let at = |k: usize, bytes: &[u8]| {
            u64::from_le_bytes(bytes[k..k + 8].try_into().expect("8 bytes")) as usize
        };
        // A scan line block holds its row and its size, then the DWA counters.
        let counters = at(table, &bytes) + 8;
        assert_eq!(at(counters, &bytes), 2, "the block's DWA version");
        let lines = header
            .compression
            .scan_lines_per_block()
            .min(header.layer_size.height());
        let texel_bytes = header.layer_size.width() * lines * header.channels.bytes_per_pixel;
        let rle = counters + 6 * 8;
        let rle_compressed = at(counters + 5 * 8, &bytes);
        assert!(rle_compressed * MOST_EXPANSION > 2 * texel_bytes + 1);
        bytes[rle..rle + 8].copy_from_slice(&(2 * texel_bytes as u64 + 1).to_le_bytes());
        let message = read_exr(&bytes).err().expect("a refusal");
        assert!(message.contains("RLE section takes"), "{message}");
    }

    /// Noise fills every coefficient of every 8 x 8 tile, and odd sides leave part tiles, so its
    /// DWA blocks need the most that the counters' bounds allow. Each reads.
    #[test]
    fn dwa_blocks_of_noise_read() {
        use exr::prelude::{Blocks, Compression, LineOrder, f16};
        let mut state = 0x2545_f491_u32;
        let mut noise = Vec::new();
        let (width, height) = (61, 45);
        for _ in 0..width * height * 4 {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            noise.push(f16::from_f32((state >> 8) as f32 / 4096.0));
        }
        for compression in [Compression::DWAA(Some(45.0)), Compression::DWAB(Some(45.0))] {
            let encoding = Encoding {
                compression,
                blocks: Blocks::ScanLines,
                line_order: LineOrder::Increasing,
            };
            let texels = SpecificChannels::rgba(|at: Vec2<usize>| {
                let k = (at.y() * width + at.x()) * 4;
                (noise[k], noise[k + 1], noise[k + 2], noise[k + 3])
            });
            let mut file = Cursor::new(Vec::new());
            exr::prelude::Image::from_encoded_channels((width, height), encoding, texels)
                .write()
                .non_parallel()
                .to_buffered(&mut file)
                .expect("a DWA file");
            let image = read_exr(&file.into_inner()).expect("an image");
            assert_eq!((image.width, image.height), (width, height));
        }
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
