//! The shadow memory limit: the GPU bytes that the shadow maps may take together, which the quality
//! preset sets.
//!
//! The sun's cascades and the shadow atlas, with its hero layer, share one limit. While they ask for
//! more, the one that takes more bytes draws at half its side, again and again until both fit, so a
//! step costs a quarter of the bytes it had. The cascades and the tiles keep their number, and so
//! every light keeps its shadow and the sun's shadows keep their reach. A side stops at
//! [`LEAST_SIDE`]: maps that take more than the limit there go over it.

/// The fewest texels on each side of a map that the limit leaves. A map that asks for fewer keeps
/// the side it asks for.
pub const LEAST_SIDE: u32 = 256;

/// Maps of one size: their layers, the texels on each side of a layer, and the bytes of a texel.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShadowMaps {
    pub layers: u32,
    pub side: u32,
    pub texel_bytes: u32,
}

impl ShadowMaps {
    /// The GPU bytes that the maps take.
    pub fn bytes(self) -> u64 {
        u64::from(self.layers)
            * u64::from(self.side)
            * u64::from(self.side)
            * u64::from(self.texel_bytes)
    }

    /// True when the limit can take half of each side.
    fn may_halve(self) -> bool {
        self.layers > 0 && self.side / 2 >= LEAST_SIDE
    }
}

/// The sides that a frame's shadow maps draw at, and what they take.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShadowFit {
    /// The texels on each side of the sun's cascades.
    pub sun: u32,
    /// The texels on each side of the atlas's layers.
    pub atlas: u32,
    /// The bytes that the maps take at those sides.
    pub bytes: u64,
    /// The bytes that they take at the sides they ask for.
    pub wanted: u64,
}

/// The sides at which the sun's cascades and the atlas fit `limit` bytes, or 0 for no limit.
#[optimize(size)]
pub fn fit(sun: ShadowMaps, atlas: ShadowMaps, limit: u64) -> ShadowFit {
    let wanted = sun.bytes() + atlas.bytes();
    let (mut sun, mut atlas) = (sun, atlas);
    while limit > 0 && sun.bytes() + atlas.bytes() > limit {
        // The atlas goes first where both take the same: its tiles cover the smaller surfaces.
        let from_atlas = if sun.may_halve() && atlas.may_halve() {
            atlas.bytes() >= sun.bytes()
        } else if sun.may_halve() || atlas.may_halve() {
            atlas.may_halve()
        } else {
            break;
        };
        let maps = if from_atlas { &mut atlas } else { &mut sun };
        maps.side /= 2;
    }
    ShadowFit {
        sun: sun.side,
        atlas: atlas.side,
        bytes: sun.bytes() + atlas.bytes(),
        wanted,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIB: u64 = 1 << 20;

    fn cascades(layers: u32, side: u32) -> ShadowMaps {
        ShadowMaps {
            layers,
            side,
            texel_bytes: 2,
        }
    }

    fn atlas(layers: u32, side: u32) -> ShadowMaps {
        ShadowMaps {
            layers,
            side,
            texel_bytes: 4,
        }
    }

    #[test]
    fn maps_within_the_limit_keep_their_sides() {
        let high = fit(cascades(3, 2048), atlas(16, 1024), 96 * MIB);
        assert_eq!((high.sun, high.atlas), (2048, 1024));
        assert_eq!((high.bytes, high.wanted), (88 * MIB, 88 * MIB));
        // Exactly at the limit is within it.
        assert_eq!(fit(cascades(3, 2048), atlas(16, 1024), 88 * MIB), high);
    }

    #[test]
    fn no_limit_keeps_every_side() {
        let ultra = fit(cascades(4, 4096), atlas(24, 4096), 0);
        assert_eq!((ultra.sun, ultra.atlas), (4096, 4096));
        assert_eq!(ultra.bytes, (128 + 1536) * MIB);
    }

    #[test]
    fn the_maps_that_take_the_most_shrink_first() {
        // 128 MiB of cascades beside 16 MiB of tiles: the cascades halve once, to 32 MiB.
        let sun = fit(cascades(4, 4096), atlas(4, 1024), 96 * MIB);
        assert_eq!((sun.sun, sun.atlas), (2048, 1024));
        assert_eq!((sun.bytes, sun.wanted), (48 * MIB, 144 * MIB));
        // A hero tile of 2,048 texels makes 17 layers of 16 MiB: the atlas halves once.
        let hero = fit(cascades(3, 2048), atlas(17, 2048), 96 * MIB);
        assert_eq!((hero.sun, hero.atlas), (2048, 1024));
        assert_eq!(hero.bytes, 92 * MIB);
        // Two that take the same shrink from the atlas on.
        let same = fit(cascades(2, 1024), atlas(1, 1024), 5 * MIB);
        assert_eq!((same.sun, same.atlas), (1024, 512));
    }

    #[test]
    fn a_side_stops_at_the_least_and_goes_over_the_limit() {
        let small = fit(cascades(4, 512), atlas(24, 512), MIB);
        assert_eq!((small.sun, small.atlas), (256, 256));
        assert!(small.bytes > MIB);
        // Maps that ask for fewer texels than the least keep them.
        let tiny = fit(cascades(1, 128), atlas(0, 0), 1);
        assert_eq!(tiny.sun, 128);
    }
}
