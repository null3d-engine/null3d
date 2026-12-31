//! The physical sky's layered clouds: up to four layers of cloud at real heights above the ground,
//! each of a kind, which a page chooses in place of the clouds of the sky's five flat keys.
//!
//! The camera marches them in kilometres, from its own place and height, so it can stand under a
//! layer, inside it or over it. The layers drift with the wind, and their fine detail churns apart
//! from the drift. Towers rise from the layers that hold them: each cell of a grid over the ground
//! may hold one, a heap of round heads that swell and shrink as the tower grows, stands, frays and
//! is replaced on its own clock.
//!
//! The renderer works out each layer's values for the frame here, in double precision: the noise
//! field's place under the camera wraps at the field's period, and the grid's cell under the camera
//! is a whole number, so a camera far from the origin, or a long drift, loses no precision on the
//! GPU. The physical sky's uniform block carries the values ([`LayersUniform`]).

/// The most layers.
pub const MOST_LAYERS: usize = 4;

/// The extinction of a layer at a density of 1, per kilometre: 0.012 per metre. The shadows and the
/// light under the clouds count it. The march shows the eye a multiple of it, so that a cloud has a
/// surface.
pub(crate) const EXTINCTION_PER_DENSITY: f32 = 12.0;

/// The farthest that the layered clouds draw along a ray, in kilometres, as the shaders' march
/// and planes reach.
pub(crate) const FARTHEST: f32 = 320.0;

/// The texels across a side of the noise field, which its coordinates repeat over.
const FIELD_SIZE: f64 = 64.0;

/// The field's texels across one feature of a layer's size: a cell of its shape's lowest octave.
const TEXELS_PER_SIZE: f64 = 8.0;

/// The coverage field's scale against the shape's. The ratio is no simple fraction, so the two
/// patterns never repeat together.
const WEATHER_SCALE: f64 = 0.157;

/// The detail's scale against the shape's.
const DETAIL_SCALE: f64 = 6.0;

/// The width of a tower's cell, as a multiple of the layer's size.
const CELL_SIZES: f32 = 2.0;

/// The tower cells across a side of the grid that their pattern repeats over, a power of two. The
/// shaders wrap a cell's place into it, so the cells' numbers stay small.
const CELL_PERIOD: f64 = 4096.0;

/// The seeds, which the uniform block keeps small.
const SEEDS: u32 = 4096;

/// How fast a layer's shapes rise through the field at a boil of 1, in kilometres a second: a
/// cumulus updraft's speed.
const UPDRAFT: f64 = 0.003;

/// How much faster the detail rises than the shape. The shape itself does not rise: the towers'
/// thermals give it its life, while the detail churns through the cloud at this multiple of the
/// updraft, so fine texture turns over in about a second without the whole body climbing.
const DETAIL_RISE: f64 = 1.0;

/// The kinds of layer, in the order of the page's names.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CloudKind {
    Stratus,
    Stratocumulus,
    #[default]
    Cumulus,
    Cumulonimbus,
    Altocumulus,
    Cirrus,
}

impl CloudKind {
    /// How far an old tower's top spreads into an anvil.
    pub(crate) fn anvil(self) -> f32 {
        self.profile()[3]
    }

    /// The kind at `index` in the page's order, or cumulus for an index past the last.
    pub fn of(index: u32) -> Self {
        match index {
            0 => Self::Stratus,
            1 => Self::Stratocumulus,
            3 => Self::Cumulonimbus,
            4 => Self::Altocumulus,
            5 => Self::Cirrus,
            _ => Self::Cumulus,
        }
    }

    /// The shape of the kind's body: the share of its depth over which its base fades in, the
    /// share at which its top starts to fade, how much the detail erodes its edge, and how far an
    /// old tower's top spreads into an anvil.
    fn profile(self) -> [f32; 4] {
        match self {
            Self::Stratus => [0.12, 0.6, 0.15, 0.0],
            Self::Stratocumulus => [0.15, 0.45, 0.3, 0.0],
            Self::Cumulus => [0.05, 0.2, 0.45, 0.0],
            Self::Cumulonimbus => [0.04, 0.3, 0.35, 1.0],
            Self::Altocumulus => [0.25, 0.5, 0.4, 0.0],
            Self::Cirrus => [0.0, 1.0, 0.6, 0.0],
        }
    }
}

/// One layer, with the names of the page's options: heights and sizes in metres.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CloudLayer {
    pub kind: CloudKind,
    /// The height of the base above the ground.
    pub base: f32,
    /// The depth of the body above the base: 0 for a sheet.
    pub thickness: f32,
    /// The share of the sky that the layer covers, from 0 to 1.
    pub coverage: f32,
    /// The factor of the extinction.
    pub density: f32,
    /// The width of the main features.
    pub size: f32,
    /// The share of the grid's cells that hold a tower.
    pub towers: f32,
    /// The height of the tallest tops.
    pub top: f32,
    /// A tower's average life, in seconds of the sky's time.
    pub lifetime: f32,
    /// A sheet's opacity.
    pub opacity: f32,
}

impl Default for CloudLayer {
    fn default() -> Self {
        Self {
            kind: CloudKind::Cumulus,
            base: 1200.0,
            thickness: 700.0,
            coverage: 0.5,
            density: 1.0,
            size: 2500.0,
            towers: 0.3,
            top: 4500.0,
            lifetime: 1500.0,
            opacity: 1.0,
        }
    }
}

/// The layered clouds, with the names of the page's options.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CloudLayers {
    /// True while the layers draw in place of the clouds of the five flat keys.
    pub on: bool,
    /// The layers that draw, from the first.
    pub count: u32,
    /// The wind at the lowest heights, in metres a second, and the direction it blows toward, in
    /// degrees: 0 toward -Z and 90 toward +X.
    pub wind: f32,
    pub wind_direction: f32,
    /// How far along the wind's direction the pattern has already moved, in metres. A scene that
    /// scrubs or changes the wind integrates this itself, so the pattern never jumps when the speed
    /// changes. The wind's speed carries it on from there.
    pub wind_offset: f32,
    /// How fast the shapes change apart from the drift, and the factor on the towers' clock.
    pub boil: f32,
    pub growth: f32,
    /// How far the grid's towers differ from each other, from 0 for alike to 1 for the widest
    /// spread, and how often neighbouring towers grow together into one mass.
    pub variety: f32,
    /// How solid the clouds look, from 0 for a soft, spraying edge to 1 for a crisp one.
    pub definition: f32,
    /// Places the pattern and the towers.
    pub seed: u32,
    pub layers: [CloudLayer; MOST_LAYERS],
}

impl CloudLayers {
    /// The layers that draw.
    pub fn drawn(&self) -> &[CloudLayer] {
        let count = if self.on { self.count as usize } else { 0 };
        &self.layers[..count.min(MOST_LAYERS)]
    }

    /// True when `other` draws the same layers, with each value within `drift` of ours relative
    /// to the larger, and its pattern within `cells` features of ours over the `seconds` of
    /// `time` between the two: the wind carries it and the boil raises it, and the towers change
    /// over a tenth of their life about as much as a drift of a feature.
    pub(crate) fn near(&self, other: &Self, drift: f32, seconds: f32, cells: f32) -> bool {
        let within = |a: f32, b: f32| (a - b).abs() <= drift * a.abs().max(b.abs());
        let (ours, theirs) = (self.drawn(), other.drawn());
        let carried = (self.wind_offset - other.wind_offset).abs();
        let moved = |layer: &CloudLayer| {
            let size = layer.size.max(1.0);
            seconds.abs()
                * (self.wind * 2.0 / size
                    + self.boil * UPDRAFT as f32 * 1e3 / size
                    + self.growth * 10.0 / layer.lifetime.max(1.0))
                + carried * 2.0 / size
        };
        self.seed == other.seed
            && ours.len() == theirs.len()
            && within(self.wind, other.wind)
            && within(self.wind_direction, other.wind_direction)
            && within(self.boil, other.boil)
            && within(self.growth, other.growth)
            && within(self.variety, other.variety)
            && within(self.definition, other.definition)
            && ours.iter().zip(theirs).all(|(a, b)| {
                a.kind == b.kind
                    && a.numbers()
                        .iter()
                        .zip(b.numbers())
                        .all(|(&x, y)| within(x, y))
                    && moved(a) <= cells
            })
    }

    /// True when the layers of `next` differ from these by more than a `share` of a full step: of a
    /// kilometre or the value itself for heights and sizes, and of 1 for the other values. A layer
    /// that is absent, or whose kind changes, counts by how much of the sky it hides, so one that
    /// fades in from nothing takes no leap.
    pub(crate) fn leaps_to(&self, next: &Self, share: f32) -> bool {
        let hides = |layer: &CloudLayer| layer.coverage * layer.opacity > share;
        let (from, to) = (self.drawn(), next.drawn());
        self.seed != next.seed
            || (0..from.len().max(to.len())).any(|k| match (from.get(k), to.get(k)) {
                (Some(a), Some(b)) => {
                    a.kind != b.kind && (hides(a) || hides(b))
                        || (a.numbers().iter().zip(b.numbers()))
                            .zip(CloudLayer::STEPS)
                            .any(|((&x, y), step)| leaps(x, y, step, share))
                }
                (a, b) => a.or(b).is_some_and(hides),
            })
    }
}

/// True when `from` and `to` differ by more than a `share` of `step`, or of the larger of the two
/// where that is more than the step.
pub(crate) fn leaps(from: f32, to: f32, step: f32, share: f32) -> bool {
    (from - to).abs() > share * from.abs().max(to.abs()).max(step)
}

/// The flat keys' cloud values that stand in for layered clouds where the analytic sky draws in
/// the physical sky's place: coverage, density, elevation, scale and speed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FlatClouds {
    pub coverage: f32,
    pub density: f32,
    pub elevation: f32,
    pub scale: f32,
    pub speed: f32,
}

impl CloudLayers {
    /// The flat layer that stands in for these layers: the layer that hides the most of the sky,
    /// at its coverage, with its depth as the density, its height as the elevation, its size as
    /// the scale and the wind as the speed. None while no layer draws.
    pub fn flat(&self) -> Option<FlatClouds> {
        let hides = |layer: &CloudLayer| layer.coverage * layer.opacity;
        let layer = self
            .drawn()
            .iter()
            .max_by(|a, b| hides(a).total_cmp(&hides(b)))?;
        let depth = if layer.thickness > 0.0 {
            layer.density * layer.thickness * 1e-3
        } else {
            layer.opacity * 0.5
        };
        // The flat keys' defaults stand for a cumulus layer's size in a 5 m/s wind.
        Some(FlatClouds {
            coverage: layer.coverage,
            density: depth.clamp(0.05, 1.0),
            elevation: (1.0 - layer.base * 1e-4).clamp(0.0, 1.0),
            scale: 0.0002 * 2500.0 / layer.size.max(1.0),
            speed: 0.00002 * self.wind / 5.0,
        })
    }
}

impl CloudLayer {
    /// The width of the grid's cells that may hold a tower, in kilometres.
    pub(crate) fn tower_cell(&self) -> f32 {
        CELL_SIZES * self.size.max(1.0) * 1e-3
    }

    /// The full step of each of [`Self::numbers`].
    const STEPS: [f32; 9] = [1e3, 1e3, 1.0, 1.0, 1e3, 1.0, 1e3, 1.0, 1.0];

    /// The layer's numbers, in the order of the page's options.
    fn numbers(&self) -> [f32; 9] {
        [
            self.base,
            self.thickness,
            self.coverage,
            self.density,
            self.size,
            self.towers,
            self.top,
            self.lifetime,
            self.opacity,
        ]
    }
}

/// One layer's values in the physical sky's uniform block, laid out as `CloudLayerValues` in
/// `null3d::sky_scattering`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct LayerUniform {
    /// The base, the top of the body and the top of the tallest towers, in kilometres above the
    /// ground, and the coverage.
    heights: [f32; 4],
    /// The extinction per kilometre at full density, the field's texels per kilometre, the
    /// tower cells per kilometre, and the share of cells that hold a tower.
    shape: [f32; 4],
    /// The field's place under the camera in texels, across and up, and a sheet's opacity.
    place: [f32; 4],
    /// The tower cell under the camera: its column and row as whole numbers, then the camera's
    /// place in it, as shares of a cell.
    cells: [f32; 4],
    /// The kind's profile.
    profile: [f32; 4],
    /// The coverage field's place under the camera in texels, the detail's rise in texels, and the
    /// towers' clock in lifetimes.
    weather: [f32; 4],
}

/// The layered clouds' values in the physical sky's uniform block, laid out as the end of
/// `SkyValues` in `null3d::sky_scattering`.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct LayersUniform {
    /// 1 while the layers draw, the number of layers, the camera's height above the ground in
    /// kilometres, and the seed's pattern, a whole number.
    layered: [f32; 4],
    /// The wind's unit direction across the ground, on x and z, the factor of the air between the
    /// camera and the clouds, and the towers' variety.
    motion: [f32; 4],
    layers: [LayerUniform; MOST_LAYERS],
}

/// `value` wrapped into the field's period.
fn wrap(value: f64) -> f32 {
    value.rem_euclid(FIELD_SIZE) as f32
}

impl LayersUniform {
    /// The values of `layers` at the sky's `time`, hazed by the air at the factor `haze`, for a
    /// camera at `camera`: its place across the ground and its height above it, in kilometres.
    pub(crate) fn of(layers: &CloudLayers, time: f32, haze: f32, camera: [f64; 3]) -> Self {
        let drawn = layers.drawn();
        if !layers.on {
            return Self::default();
        }
        let time = f64::from(time);
        let heading = f64::from(layers.wind_direction).to_radians();
        let wind = [heading.sin(), -heading.cos()];
        let mut out = Self {
            layered: [
                1.0,
                drawn.len() as f32,
                camera[1] as f32,
                (layers.seed % SEEDS) as f32,
            ],
            motion: [wind[0] as f32, wind[1] as f32, haze, layers.variety],
            layers: [LayerUniform::default(); MOST_LAYERS],
        };
        for (layer, values) in drawn.iter().zip(out.layers.iter_mut()) {
            *values = LayerUniform::of(layer, layers, time, wind, camera);
        }
        out
    }
}

/// The most that a slow change of the clouds moves them from one frame to the next: the places in
/// their patterns in the field's texels, the towers' clock in lifetimes, the camera's height in
/// kilometres, and the coverage and the extinction as shares.
const SLOW_TEXELS: f32 = 0.5;
const SLOW_LIFE: f32 = 0.01;
const SLOW_CLIMB: f32 = 0.05;
const SLOW_COVER: f32 = 0.02;

/// True where `a` and `b`, two places in a pattern that repeats over [`FIELD_SIZE`], lie within `most`.
fn close(a: f32, b: f32, most: f32) -> bool {
    let period = FIELD_SIZE as f32;
    let apart = (a - b).rem_euclid(period);
    apart.min(period - apart) <= most
}

impl LayersUniform {
    /// True where the light in the clouds of `other` differs from the light in these by no more than
    /// the share `share` of a slow change, as the wind, the towers' lives, the weather and a camera on
    /// its way give from one frame to the next.
    pub(crate) fn near(&self, other: &Self, share: f32) -> bool {
        let ([on, count, height, seed], [on2, count2, height2, seed2]) =
            (self.layered, other.layered);
        [on, count, seed] == [on2, count2, seed2]
            && (height - height2).abs() <= SLOW_CLIMB * share
            && self.motion[3] == other.motion[3]
            && self
                .layers
                .iter()
                .zip(&other.layers)
                .all(|(a, b)| a.near(b, share))
    }
}

impl LayerUniform {
    /// The part of one layer in [`LayersUniform::near`]. The detail's rise counts for nothing, as the
    /// stored light holds no detail.
    fn near(&self, other: &Self, share: f32) -> bool {
        let [base, body, top, cover] = self.heights;
        let [density, texels, cell, towers] = self.shape;
        let pattern = [
            self.place[0],
            self.place[1],
            self.weather[0],
            self.weather[1],
        ];
        let others = [
            other.place[0],
            other.place[1],
            other.weather[0],
            other.weather[1],
        ];
        [base, body, top] == other.heights[..3]
            && [texels, cell, towers] == other.shape[1..]
            && self.profile == other.profile
            && (cover - other.heights[3]).abs() <= SLOW_COVER * share
            && (density - other.shape[0]).abs() <= SLOW_COVER * share * density
            && pattern
                .iter()
                .zip(&others)
                .all(|(a, b)| close(*a, *b, SLOW_TEXELS * share))
            && (self.weather[3] - other.weather[3]).abs() <= SLOW_LIFE * share
    }

    fn of(
        layer: &CloudLayer,
        layers: &CloudLayers,
        time: f64,
        wind: [f64; 2],
        camera: [f64; 3],
    ) -> Self {
        let base = layer.base * 1e-3;
        let body = base + layer.thickness * 1e-3;
        let top = (layer.top * 1e-3).max(body);
        let size = f64::from(layer.size.max(1.0)) * 1e-3;
        // The wind blows faster with height, up to twice as fast at 10 km.
        let middle = f64::from(base + body) * 0.5;
        let faster = 1.0 + middle.clamp(0.0, 10.0) / 10.0;
        let travel = f64::from(layers.wind) * time + f64::from(layers.wind_offset);
        let drift = [
            wind[0] * travel * 1e-3 * faster,
            wind[1] * travel * 1e-3 * faster,
        ];
        // The pattern stands still in the moving air, so the camera's place in it is its place on
        // the ground less the drift. The seed moves the pattern by whole periods of each field.
        let seed = f64::from(layers.seed % SEEDS);
        let at = [camera[0] - drift[0], camera[2] - drift[1]];
        let texels = TEXELS_PER_SIZE / size;
        let weather = texels * WEATHER_SCALE;
        // The boil raises the detail through the cloud; the shape itself holds still.
        let rise = f64::from(layers.boil) * UPDRAFT * time;
        let cell = f64::from(CELL_SIZES) * size;
        let cells = [at[0] / cell + seed * 17.0, at[1] / cell + seed * 29.0];
        Self {
            heights: [base, body, top, layer.coverage],
            shape: [
                layer.density * EXTINCTION_PER_DENSITY,
                texels as f32,
                (1.0 / cell) as f32,
                layer.towers,
            ],
            place: [
                wrap(at[0] * texels + seed * 13.0),
                wrap(at[1] * texels + seed * 7.0),
                0.0,
                layer.opacity,
            ],
            cells: [
                cells[0].floor().rem_euclid(CELL_PERIOD) as f32,
                cells[1].floor().rem_euclid(CELL_PERIOD) as f32,
                cells[0].rem_euclid(1.0) as f32,
                cells[1].rem_euclid(1.0) as f32,
            ],
            profile: layer.kind.profile(),
            weather: [
                wrap(at[0] * weather + seed * 3.0),
                wrap(at[1] * weather + seed * 5.0),
                // The largest heaps read the detail at half its scale, so it repeats over two periods.
                (-rise * DETAIL_RISE * texels * DETAIL_SCALE).rem_euclid(2.0 * FIELD_SIZE) as f32,
                (time * f64::from(layers.growth) / f64::from(layer.lifetime.max(1.0))) as f32,
            ],
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layers() -> CloudLayers {
        CloudLayers {
            on: true,
            count: 1,
            wind: 10.0,
            wind_direction: 90.0,
            wind_offset: 0.0,
            boil: 1.0,
            growth: 1.0,
            variety: 0.6,
            definition: 0.5,
            seed: 0,
            layers: [CloudLayer::default(); MOST_LAYERS],
        }
    }

    #[test]
    fn the_block_holds_nothing_while_the_flat_keys_draw() {
        let off = CloudLayers {
            on: false,
            ..layers()
        };
        assert_eq!(
            LayersUniform::of(&off, 100.0, 1.0, [1.0, 2.0, 3.0]),
            LayersUniform::default()
        );
        assert!(off.drawn().is_empty());
    }

    #[test]
    fn the_shader_reads_the_layers_at_the_sizes_the_block_gives_them() {
        // `SkyValues` in the WGSL ends with two vectors and four layers of six vectors each.
        assert_eq!(std::mem::size_of::<LayerUniform>(), 6 * 16);
        assert_eq!(
            std::mem::size_of::<LayersUniform>(),
            2 * 16 + MOST_LAYERS * 6 * 16
        );
    }

    #[test]
    fn the_wind_carries_the_pattern_toward_its_direction() {
        // A wind toward +X moves the pattern's place under a still camera toward -X, so the clouds
        // pass the camera toward +X.
        let at = |time: f32| LayersUniform::of(&layers(), time, 1.0, [0.0, 2.0, 0.0]).layers[0];
        let (before, after) = (at(0.0), at(10.0));
        let moved = (after.place[0] - before.place[0] + 64.0).rem_euclid(64.0) - 64.0;
        let speed = 10.0e-3 * (1.0 + 1.55 / 10.0);
        let expected = -(speed * 10.0) as f32 * after.shape[1];
        assert!(
            (moved - expected).abs() < 1e-3,
            "{moved} against {expected}"
        );
        assert!((after.place[1] - before.place[1]).abs() < 1e-6);
    }

    #[test]
    fn a_camera_far_from_the_origin_keeps_its_place_in_the_pattern() {
        // The places wrap at the field's period on the CPU, in double precision, so a camera a
        // hundred thousand kilometres out still steps through the pattern by a hundredth of a
        // texel, and its tower cell's number stays within the cells' period.
        let far = 100_000.0;
        let a = LayersUniform::of(&layers(), 0.0, 1.0, [far, 2.0, 0.0]).layers[0];
        let b = LayersUniform::of(&layers(), 0.0, 1.0, [far + 0.01 / 3.2, 2.0, 0.0]).layers[0];
        let step = (b.place[0] - a.place[0]).rem_euclid(64.0);
        assert!((step - 0.01).abs() < 1e-3, "{step}");
        assert!(a.place[0] >= 0.0 && a.place[0] < 64.0);
        assert_eq!(
            a.cells[0],
            (far / 5.0).floor().rem_euclid(CELL_PERIOD) as f32
        );
        assert!(a.cells[0] < CELL_PERIOD as f32);
    }

    #[test]
    fn a_sky_map_draws_again_once_a_layer_changes_or_drifts_a_tenth_of_a_feature() {
        let ours = layers();
        let mut thicker = ours;
        thicker.layers[0].coverage *= 1.1;
        assert!(ours.near(&ours, 0.02, 1.0, 0.1));
        assert!(!ours.near(&thicker, 0.02, 0.0, 0.1));
        assert!(ours.near(&thicker, 0.2, 0.0, 0.1));
        // A 10 m/s wind carries a 2.5 km feature a tenth of its width in a few seconds.
        assert!(!ours.near(&ours, 0.02, 60.0, 0.1));
        assert!(ours.near(&ours, 0.0, 60.0, f32::INFINITY));
        // A sky whose winds and towers hold still still boils, so its map must redraw.
        let mut boiling = ours;
        boiling.wind = 0.0;
        boiling.growth = 0.0;
        assert!(boiling.near(&boiling, 0.0, 1.0, 0.1));
        assert!(!boiling.near(&boiling, 0.0, 300.0, 0.1));
        let mut off = ours;
        off.on = false;
        assert!(!ours.near(&off, 0.02, 0.0, 0.1));
    }

    #[test]
    fn a_sky_with_every_clock_stopped_draws_the_same_with_time() {
        let mut still = layers();
        still.wind = 0.0;
        still.boil = 0.0;
        still.growth = 0.0;
        let a = LayersUniform::of(&still, 0.0, 1.0, [1.0, 2.0, 3.0]);
        let b = LayersUniform::of(&still, 1000.0, 1.0, [1.0, 2.0, 3.0]);
        assert_eq!(a, b);
    }

    #[test]
    fn a_layer_keeps_its_heights_in_kilometres() {
        let block = LayersUniform::of(&layers(), 0.0, 1.0, [0.0, 3.0, 0.0]);
        assert_eq!(block.layered[..3], [1.0, 1.0, 3.0]);
        let heights = block.layers[0].heights;
        for (got, want) in heights.iter().zip([1.2, 1.9, 4.5, 0.5]) {
            assert!((got - want).abs() < 1e-6, "{heights:?}");
        }
        // Towers never stand lower than the body's top.
        let mut low = layers();
        low.layers[0].top = 100.0;
        let block = LayersUniform::of(&low, 0.0, 1.0, [0.0, 3.0, 0.0]);
        assert_eq!(block.layers[0].heights[2], block.layers[0].heights[1]);
    }

    #[test]
    fn the_detail_rises_without_a_jump_for_the_heaps_at_half_its_scale() {
        let mut one = layers();
        one.boil = 4.0;
        let half = |time| {
            let rise = LayersUniform::of(&one, time, 1.0, [0.0; 3]).layers[0].weather[2];
            f64::from(rise) * 0.5
        };
        let mut last = half(0.0);
        for second in 1..2000 {
            let now = half(second as f32);
            let apart = (now - last).rem_euclid(FIELD_SIZE);
            let step = apart.min(FIELD_SIZE - apart);
            assert!(step < 4.0, "the heaps jump {step} texels at {second} s");
            last = now;
        }
    }
}
