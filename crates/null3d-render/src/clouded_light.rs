//! What the sky's clouds leave of the light that is not a shadow: the sky's own light on every
//! surface, and the sun's share of the light that the probe grid bounces.
//!
//! The sky draws its clouds as bright from below as a thin cloud is, whatever their depth and the
//! sun's height, and the sky's diffuse light takes that brightness as it is. So the shade under a
//! closed sky would be brighter than the open field. While the clouds cast shadows, this module
//! works out the light that would come down through them, and gives its ratio to the light that the
//! drawn sky holds. The ratio takes the clouds that the sky's light already holds into account, so
//! clouds that a scene names for its shadows alone dim the light of a clear sky, and the clouds of
//! the sky never dim it twice.
//!
//! Each ratio is one value for the whole view, worked out from the mean cover and depth of the
//! clouds.

use core::f32::consts::PI;

use crate::cloud_layers::{CloudLayer, CloudLayers, EXTINCTION_PER_DENSITY};
use crate::cloud_shadow::{CloudShadows, crossing, depth_factor, smoothstep, strength_of};
use crate::physical_sky::{Atmosphere, unit};
use crate::sky_maps::MapSky;

/// How many times the light of the clear sky the drawn clouds have over a whole sky: the layered
/// ones, those without a height, and those of the analytic sky.
const DRAWN_LAYERED: f32 = 7.1;
const DRAWN_PLAIN: f32 = 4.7;
const DRAWN_ANALYTIC: f32 = 2.5;
/// The light of the sun on level ground, over the light of the clear sky there, is the sine of the
/// sun's height to the first power times the second.
const SUN_POWER: f32 = 1.88;
const SUN_SHARE: f32 = 10.7;
/// The sine of the height that stands for light from the whole sky in the flux through a cloud.
const DIFFUSE_UP: f32 = 2.0 / 3.0;
/// The mean depth of a cloud as a share of its full depth, and the most that the mean comes near,
/// because light finds the thin places and the sides of a deep cloud.
const MEAN_FILL: f32 = 0.6;
const MOST_DEPTH: f32 = 2.8;
/// The light that level ground sends back up to the clouds, which send most of it down again.
const GROUND: f32 = 0.3;
/// The parts of the sky under cloud over which the clouds stop being bright and separate and
/// become one ceiling. Small clouds stand in the sun and light the ground as they are drawn.
const CLOSES: [f32; 2] = [0.1, 0.9];
/// The optical depth, at a density of 1, of a whole cloud without a height as the sky draws it.
const PLAIN_DEPTH: f32 = 12.0;
/// The share of the light that a droplet scatters does not keep its way, as in the shadow map's
/// shader.
const TURNED_BACK: f32 = 0.135;
/// The mean of a tower's radius over the width of its cell, of its height over the most that it may
/// have, of the share of its life in which it stands, and of the part of its footprint that its
/// lobes leave solid, which the drawn skies gave.
const TOWER_RADIUS: f32 = 0.25;
const TOWER_RISE: f32 = 0.45;
const TOWER_LIVES: f32 = 0.75;
const TOWER_SOLID: f32 = 0.3;
/// The covers between which a layer drawn in depth goes from no shade on the ground to all of it.
const SHADES: [f32; 2] = [0.25, 0.85];
/// The cover of a layer from which all of its towers count.
const TOWER_COVER: f32 = 0.05;

/// The clouds over the scene as one sheet.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Ceiling {
    /// The part of the sky that they hide, from 0 to 1.
    hides: f32,
    /// Their mean optical depth straight up where they are, as their settings give it.
    depth: f32,
}

impl Ceiling {
    /// The layers of `clouds` over a camera `height` kilometres above the ground.
    fn of_layers(clouds: &CloudLayers, height: f32) -> Self {
        let mut open = 1.0;
        let mut depth = 0.0;
        for layer in clouds.drawn() {
            let base = layer.base * 1e-3;
            let top = base + (layer.thickness * 1e-3).max(0.02);
            let above = ((top - height) / (top - base)).clamp(0.0, 1.0);
            let own = mean_depth(full_depth(layer));
            open *= 1.0 - above * layer.coverage.clamp(0.0, 1.0) * (1.0 - (-own).exp());
            depth += above * layer.coverage.clamp(0.0, 1.0) * own;
        }
        Self::of(1.0 - open, depth)
    }

    /// The clouds without a height, of the sky's `coverage` and `density`.
    fn of_plain(coverage: f32, density: f32) -> Self {
        let own = mean_depth(PLAIN_DEPTH * density.max(0.0));
        let cover = coverage.clamp(0.0, 1.0);
        Self::of(cover * (1.0 - (-own).exp()), cover * own)
    }

    /// The clouds of `sky`, over a camera `height` kilometres above the ground.
    fn of_sky(sky: &Atmosphere, height: f32) -> Self {
        if sky.clouds.on {
            Self::of_layers(&sky.clouds, height)
        } else {
            Self::of_plain(sky.cloud_coverage, sky.cloud_density)
        }
    }

    /// The clouds that the sky of a map draws.
    fn drawn_in(sky: &MapSky) -> Self {
        match sky {
            MapSky::Physical { atmosphere, height } => Self::of_sky(atmosphere, *height),
            MapSky::Analytic { sky, .. } => Self::of_plain(sky.cloud_coverage, sky.cloud_density),
        }
    }

    /// How far the clouds act as one ceiling, from 0 to 1.
    fn closed(self) -> f32 {
        smoothstep(CLOSES[0], CLOSES[1], self.hides)
    }

    /// Clouds that hide `hides` of the sky with `depth` spread over all of it.
    fn of(hides: f32, depth: f32) -> Self {
        Self {
            hides,
            depth: if hides > 0.0 { depth / hides } else { 0.0 },
        }
    }
}

/// The part of the ground that the towers of `layer` shade, over a camera `height` kilometres above
/// the ground, under a sun whose height has the sine `up`. Towers stand high over the layer's body,
/// so a sun from the side draws a long shadow of each.
fn towers_of(layer: &CloudLayer, height: f32, up: f32) -> Ceiling {
    let body = (layer.base + layer.thickness) * 1e-3;
    let tall = (layer.top * 1e-3 - body).max(0.0) * TOWER_RISE;
    if layer.thickness <= 0.0 || layer.coverage <= 0.0 || tall <= 0.0 || height > body {
        return Ceiling::default();
    }
    let radius = TOWER_RADIUS / (1.0 + layer.kind.anvil()) * layer.tower_cell();
    let across = (1.0 - up * up).max(0.0).sqrt() / up;
    let shade = PI * radius * radius + 2.0 * radius * tall * across;
    let each = shade / (layer.tower_cell() * layer.tower_cell());
    // A layer of no cover has no towers either.
    let stand = layer.towers.clamp(0.0, 1.0) * (layer.coverage / TOWER_COVER).min(1.0);
    let hides = 1.0 - (-stand * TOWER_LIVES * TOWER_SOLID * each).exp();
    // A flat ray leaves through the tower's side, before it has climbed to the top.
    let climb = (0.5 * PI * radius / across.max(1e-3)).min(tall + layer.thickness * 1e-3);
    let depth = mean_depth(layer.density * EXTINCTION_PER_DENSITY * climb);
    Ceiling::of(hides * (1.0 - (-depth).exp()), hides * depth)
}

/// The optical depth straight up of a whole cloud of `layer`, as its settings give it.
fn full_depth(layer: &CloudLayer) -> f32 {
    if layer.thickness > 0.0 {
        layer.density * EXTINCTION_PER_DENSITY * layer.thickness * 1e-3
    } else {
        -(1.0 - layer.opacity).max(1e-3).ln()
    }
}

/// The part of the ground that a layer of the cover `coverage` shades, with the sky's clouds drawn
/// in depth or, without `marched`, as flat planes. A little cover leaves clouds too small and thin
/// to shade much, and the edges of clouds drawn in depth close their gaps before the cover is full.
/// Both curves follow drawn shadow maps.
fn ground_shaded(coverage: f32, marched: bool) -> f32 {
    let cover = coverage.clamp(0.0, 1.0);
    if marched {
        smoothstep(SHADES[0], SHADES[1], cover)
    } else {
        cover * cover * (1.6 - 0.6 * cover)
    }
}

/// The layers of `clouds` with the part of the ground that each shades as its cover.
fn over_ground(clouds: &CloudLayers, marched: bool) -> CloudLayers {
    let mut clouds = *clouds;
    for layer in &mut clouds.layers {
        layer.coverage = ground_shaded(layer.coverage, marched && layer.thickness > 0.0);
    }
    clouds
}

/// The mean depth of a cloud whose full depth is `depth`.
fn mean_depth(depth: f32) -> f32 {
    MOST_DEPTH * (1.0 - (-depth * MEAN_FILL / MOST_DEPTH).exp())
}

/// The share of its light that a source toward `toward` keeps under clouds that cast `shadows` and
/// leave `left` of it, for a source of the height whose sine `left` takes.
fn shaded(shadows: &CloudShadows, toward: [f32; 3], left: impl Fn(f32) -> f32) -> f32 {
    let up = unit(toward)[1];
    let strength = strength_of(shadows, up);
    if strength > 0.0 {
        1.0 - strength * (1.0 - left(crossing(up)))
    } else {
        1.0
    }
}

/// The share of the diffuse light of `sky`, the sky that a map was filled from, that the clouds of
/// `shadows` leave. `clouded` is the scene's sky as it is now, or none while the scene has another
/// background, whose clouds cast no shadows.
pub(crate) fn sky_left(shadows: &CloudShadows, clouded: Option<&Atmosphere>, sky: &MapSky) -> f32 {
    let height = match sky {
        MapSky::Physical { height, .. } => *height,
        MapSky::Analytic { .. } => clouded.copied().unwrap_or_default().height_of(0.0),
    };
    let drawn = Ceiling::drawn_in(sky);
    let casters = match (&shadows.own, clouded) {
        (Some((clouds, _)), _) => Ceiling::of_layers(clouds, height),
        (None, Some(_)) => drawn,
        (None, None) => Ceiling::default(),
    };
    // Frames change the light of a physical sky's map as its sun moves, but its clouds stay those
    // of the map until it fills again.
    let sun_of = |held: &Atmosphere| clouded.unwrap_or(held).sun_position;
    let (brightness, sun) = match sky {
        MapSky::Physical { atmosphere: a, .. } if a.clouds.on => (DRAWN_LAYERED, sun_of(a)),
        MapSky::Physical { atmosphere: a, .. } => (DRAWN_PLAIN, sun_of(a)),
        MapSky::Analytic { sky, .. } => (DRAWN_ANALYTIC, sky.sun_position),
    };
    let depth = casters.depth * depth_factor(shadows);
    shaded(shadows, sun, |up| {
        let passes = SUN_SHARE * up.powf(SUN_POWER) * onto_ground(depth, up)
            + onto_ground(depth, DIFFUSE_UP);
        let wanted = 1.0 + casters.hides * (passes - 1.0);
        let held = 1.0 + drawn.hides * (brightness - 1.0);
        1.0 - casters.closed() * (1.0 - wanted / held).max(0.0)
    })
}

/// The share of the light toward `light`, which casts the shadows, that the clouds of `shadows`
/// leave on ground `height` kilometres above the sky's own, for the light that the ground sends on.
/// `clouded` is the scene's sky with the clouds that cast them, unless `shadows` has its own.
/// `scattered` is how much of the light that the clouds scatter the ground takes from the sky,
/// which counts there and not here. `marched` tells that the sky's clouds are drawn in depth.
/// Clouds that the scene names for its shadows alone draw as flat planes everywhere.
pub(crate) fn sun_left(
    shadows: &CloudShadows,
    clouded: Option<&Atmosphere>,
    light: [f32; 3],
    height: f32,
    scattered: f32,
    marched: bool,
) -> f32 {
    let layers = match (&shadows.own, clouded) {
        (Some((clouds, _)), _) => Some(clouds),
        (None, sky) => sky.map(|sky| &sky.clouds).filter(|clouds| clouds.on),
    };
    let sheet = match (layers, clouded) {
        (Some(clouds), _) => {
            let marched = marched && shadows.own.is_none();
            Ceiling::of_layers(&over_ground(clouds, marched), height)
        }
        (None, Some(sky)) => Ceiling::of_sky(sky, height),
        (None, None) => Ceiling::default(),
    };
    let factor = depth_factor(shadows);
    shaded(shadows, light, |up| {
        let open = |shade: Ceiling| {
            let depth = shade.depth * factor;
            let passes = cloud_passes(depth, up);
            1.0 - shade.hides * (1.0 - passes - (sun_through(depth, up) - passes) * scattered)
        };
        let towers = layers.map_or(&[][..], |clouds| clouds.drawn());
        towers.iter().fold(open(sheet), |left, layer| {
            left * open(towers_of(layer, height, up))
        })
    })
}

/// How much of the light that the clouds of `sky` over a place `height` kilometres above the ground
/// scatter down the light of that sky holds, from 0 to 1. The shadows leave that part out: it comes
/// from the whole sky, so nothing under those clouds casts a sharp shadow in it. The camera's own
/// height changes nothing here. Clouds without a height of their own hang over every place.
pub(crate) fn scattered_in(sky: &MapSky, height: f32) -> f32 {
    match sky {
        MapSky::Physical { atmosphere, .. } => Ceiling::of_sky(atmosphere, height).closed(),
        MapSky::Analytic { .. } => Ceiling::drawn_in(sky).closed(),
    }
}

/// The part of the light, from a height whose sine is `up`, that keeps its way through a cloud of
/// the optical depth `depth` straight up.
fn sun_through(depth: f32, up: f32) -> f32 {
    (-depth * TURNED_BACK * (2.0 - TURNED_BACK) / up).exp()
}

/// The part of the light, from a height whose sine is `up`, that a cloud of the optical depth
/// `depth` straight up passes on, as the shadow map's shader works it out.
fn cloud_passes(depth: f32, up: f32) -> f32 {
    let passed = DIFFUSE_UP + up + (DIFFUSE_UP - up) * sun_through(depth, up);
    passed / (2.0 * DIFFUSE_UP + TURNED_BACK * depth)
}

/// The part of the light above a cloud of the optical depth `depth` that the ground under it gets,
/// from a height whose sine is `up`, with the light that goes back and forth between the two.
fn onto_ground(depth: f32, up: f32) -> f32 {
    let passed = cloud_passes(depth, up);
    passed / (1.0 - GROUND * (1.0 - passed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::background::Sky;
    use crate::physical_sky::BOTTOM_RADIUS;
    use crate::physical_sky_light::AirModel;
    use crate::sky_light::sky_sh;

    fn shadows() -> CloudShadows {
        CloudShadows {
            intensity: 1.0,
            distance: 1000.0,
            height: 1500.0,
            own: None,
        }
    }

    /// A point toward a sun `degrees` high.
    fn toward(degrees: f32) -> [f32; 3] {
        let (up, across) = degrees.to_radians().sin_cos();
        [0.0, up, -across]
    }

    fn sky(degrees: f32) -> Atmosphere {
        Atmosphere {
            sun_position: toward(degrees),
            cloud_coverage: 0.0,
            ..Atmosphere::default()
        }
    }

    /// `sky` under one layer of heaped clouds.
    fn heaped(degrees: f32, coverage: f32, thickness: f32, density: f32) -> Atmosphere {
        let mut sky = sky(degrees);
        sky.clouds.on = true;
        sky.clouds.count = 1;
        sky.clouds.layers[0] = CloudLayer {
            base: 1000.0,
            thickness,
            coverage,
            density,
            ..CloudLayer::default()
        };
        sky
    }

    fn plain(degrees: f32, cloud_coverage: f32, cloud_density: f32) -> Atmosphere {
        Atmosphere {
            cloud_coverage,
            cloud_density,
            ..sky(degrees)
        }
    }

    /// The light of the sky's map on level ground.
    fn held(atmosphere: &Atmosphere) -> f32 {
        let model = AirModel::new(atmosphere.air());
        on_level_ground(&model.sh(atmosphere, BOTTOM_RADIUS + atmosphere.height_of(0.0)))
    }

    /// The light that level ground gets from a sky of the coefficients `sh`.
    fn on_level_ground(sh: &[[f32; 3]; 9]) -> f32 {
        let up = |c: usize| {
            sh[0][c] * 0.886227 + sh[1][c] * 1.023328 - sh[6][c] * 0.247708 - sh[8][c] * 0.429043
        };
        0.2126 * up(0) + 0.7152 * up(1) + 0.0722 * up(2)
    }

    /// The shares of the light that the clouds leave, each 1 for all of it.
    #[derive(Clone, Copy, Debug, PartialEq)]
    struct CloudedLight {
        /// Of the sky's diffuse light.
        sky: f32,
        /// Of the sun's light on the ground at large.
        sun: f32,
    }

    fn left(shadows: &CloudShadows, a: &Atmosphere) -> CloudedLight {
        let map = MapSky::Physical {
            atmosphere: *a,
            height: a.height_of(0.0),
        };
        CloudedLight {
            sky: sky_left(shadows, Some(a), &map),
            sun: sun_left(
                shadows,
                Some(a),
                a.sun_position,
                a.height_of(0.0),
                scattered_in(&map, a.height_of(0.0)),
                true,
            ),
        }
    }

    /// The suns that the tests stand in, in degrees above the horizon, each with the least and the
    /// most light that a closed, deep cloud should leave on level ground.
    const SUNS: [(f32, [f32; 2]); 2] = [(50.0, [0.3, 1.2]), (15.0, [0.09, 0.35])];

    #[test]
    fn a_closed_deep_cloud_leaves_the_light_of_an_overcast_day() {
        for (degrees, [least, most]) in SUNS {
            for sky in [
                heaped(degrees, 1.0, 700.0, 0.4),
                heaped(degrees, 1.0, 2500.0, 0.4),
                plain(degrees, 1.0, 1.0),
            ] {
                let light = held(&sky) * left(&shadows(), &sky).sky;
                assert!((least..most).contains(&light), "{degrees}: {light}");
            }
        }
    }

    #[test]
    fn small_and_thin_clouds_leave_the_light_as_the_sky_draws_it() {
        for (degrees, _) in SUNS {
            for sky in [
                heaped(degrees, 0.08, 700.0, 0.4),
                heaped(degrees, 1.0, 700.0, 0.01),
                plain(degrees, 0.08, 0.4),
                plain(degrees, 1.0, 0.005),
            ] {
                let share = left(&shadows(), &sky).sky;
                assert!((0.99..=1.0).contains(&share), "{degrees}: {share}");
            }
        }
    }

    #[test]
    fn the_light_has_no_step_as_the_sun_the_cover_and_the_depth_move() {
        let smooth = |of: &dyn Fn(f32) -> Atmosphere| {
            let shares: Vec<_> = (0..=1000)
                .map(|k| left(&shadows(), &of(k as f32 / 1000.0)))
                .collect();
            for pair in shares.windows(2) {
                assert!((pair[0].sky - pair[1].sky).abs() < 0.02, "{pair:?}");
                assert!((pair[0].sun - pair[1].sun).abs() < 0.02, "{pair:?}");
            }
            shares
        };
        let day = smooth(&|t| heaped(-20.0 + 60.0 * t, 1.0, 700.0, 0.4));
        // The clouds hold the light back until the sun has set, and the night keeps its light.
        let whole = CloudedLight { sky: 1.0, sun: 1.0 };
        assert!(day[..=130].iter().all(|share| *share == whole));
        assert!(day[334..=600].iter().all(|share| share.sky < 0.3));
        smooth(&|t| heaped(30.0, t, 700.0, 0.4));
        smooth(&|t| heaped(30.0, 1.0, 1.0 + 3000.0 * t, 0.4));
        smooth(&|t| plain(30.0, t, 0.6));
    }

    #[test]
    fn the_light_under_a_closed_sky_falls_as_the_sun_sets() {
        for of in [
            |degrees: f32| heaped(degrees, 0.95, 700.0, 0.4),
            |degrees: f32| plain(degrees, 1.0, 1.0),
        ] {
            let mut before = f32::INFINITY;
            for step in 0..=60 {
                let sky = of(20.0 - 0.5 * step as f32);
                let light = held(&sky) * left(&shadows(), &sky).sky;
                assert!(light < before, "{step}: {before} to {light}");
                before = light;
            }
        }
    }

    #[test]
    fn the_clouds_of_the_sky_dim_its_light_once() {
        for (degrees, _) in SUNS {
            // Naming the sky's own clouds for the shadows changes nothing.
            let cloudy = heaped(degrees, 1.0, 700.0, 0.4);
            let own = CloudShadows {
                own: Some((cloudy.clouds, 0.0)),
                ..shadows()
            };
            assert_eq!(left(&own, &cloudy), left(&shadows(), &cloudy));
            // A clear sky holds no clouds' light to lose, so the same clouds dim it less.
            let over_clear = left(&own, &sky(degrees)).sky;
            assert!(
                over_clear > 1.5 * left(&own, &cloudy).sky,
                "{degrees}: {over_clear}"
            );
        }
        // Under a high sun they pass more light than the clear sky gives, so its light stays.
        let own = CloudShadows {
            own: Some((heaped(50.0, 1.0, 700.0, 0.4).clouds, 0.0)),
            ..shadows()
        };
        assert_eq!(left(&own, &sky(50.0)).sky, 1.0);
    }

    #[test]
    fn a_sky_holds_the_scattered_light_of_the_clouds_that_it_draws() {
        let held = |atmosphere: Atmosphere| {
            let height = atmosphere.height_of(0.0);
            scattered_in(&MapSky::Physical { atmosphere, height }, height)
        };
        assert_eq!(held(sky(50.0)), 0.0);
        assert!(held(heaped(50.0, 0.1, 700.0, 0.4)) < 0.01);
        assert!((0.1..0.6).contains(&held(heaped(50.0, 0.45, 700.0, 0.4))));
        assert!(held(heaped(50.0, 1.0, 2500.0, 0.4)) > 0.95);
    }

    #[test]
    fn a_camera_above_the_clouds_sees_no_sharp_shadow_on_the_ground_under_them() {
        for atmosphere in [heaped(50.0, 1.0, 700.0, 0.4), heaped(50.0, 0.5, 700.0, 0.4)] {
            let held = |height: f32| scattered_in(&MapSky::Physical { atmosphere, height }, 0.0);
            for height in [0.5, 1.3, 2.3, 9.0] {
                assert_eq!(held(height), held(0.0), "{height} km up");
            }
            assert!(held(9.0) > 0.1);
        }
    }

    #[test]
    fn a_place_between_two_layers_counts_only_the_clouds_above_it() {
        let mut both = heaped(50.0, 1.0, 700.0, 0.4);
        both.clouds.count = 2;
        both.clouds.layers[1] = CloudLayer {
            base: 9000.0,
            thickness: 0.0,
            coverage: 1.0,
            opacity: 0.5,
            ..CloudLayer::default()
        };
        let mut high = both;
        high.clouds.layers[0].coverage = 0.0;
        let held = |atmosphere: Atmosphere, height: f32| {
            let map = MapSky::Physical {
                atmosphere,
                height: 3.5,
            };
            scattered_in(&map, height)
        };
        assert!(held(both, 0.0) > 0.95);
        assert_eq!(held(both, 1.0), held(both, 0.0));
        assert_eq!(held(both, 2.5), held(high, 0.0));
        assert!(held(both, 2.5) < 0.6, "{}", held(both, 2.5));
        assert_eq!(held(both, 9.5), 0.0);
    }

    #[test]
    fn a_closed_sky_leaves_the_bounce_to_the_light_that_it_scatters() {
        for (degrees, _) in SUNS {
            let closed = heaped(degrees, 1.0, 2500.0, 0.4);
            let share = |scattered: f32| {
                sun_left(
                    &shadows(),
                    Some(&closed),
                    closed.sun_position,
                    0.0,
                    scattered,
                    true,
                )
            };
            // The ground takes that light from the sky, so it counts here only without the sky's
            // light.
            assert!(
                (0.1..0.4).contains(&share(0.0)),
                "{degrees}: {}",
                share(0.0)
            );
            assert!(share(1.0) < 0.1, "{degrees}: {}", share(1.0));
            assert!((share(0.3) - 0.7 * share(0.0) - 0.3 * share(1.0)).abs() < 0.02);
            assert_eq!(left(&shadows(), &sky(degrees)).sun, 1.0);
        }
    }

    #[test]
    fn broken_clouds_shade_the_part_of_the_ground_that_their_drawn_shadows_do() {
        // The part in shade in drawn pictures of one layer without towers, for each tenth of cover
        // from the first.
        const MARCHED: [f32; 10] = [
            0.0, 0.0, 0.025, 0.115, 0.338, 0.664, 0.876, 0.961, 0.99, 1.0,
        ];
        const FLAT: [f32; 10] = [
            0.012, 0.041, 0.1, 0.19, 0.313, 0.459, 0.614, 0.755, 0.862, 1.0,
        ];
        let lost = |coverage: f32, thickness: f32, marched: bool| {
            let mut sky = heaped(50.0, coverage, thickness, 0.4);
            sky.clouds.layers[0].towers = 0.0;
            1.0 - sun_left(&shadows(), Some(&sky), sky.sun_position, 0.0, 0.0, marched)
        };
        for (drawn, marched) in [(MARCHED, true), (FLAT, false)] {
            for (tenth, shaded) in drawn.iter().enumerate() {
                let coverage = (tenth + 1) as f32 * 0.1;
                let share = lost(coverage, 700.0, marched) / lost(1.0, 700.0, marched);
                assert!(
                    (share - shaded).abs() < 0.05,
                    "cover {coverage}, marched {marched}: {share} for {shaded}"
                );
            }
        }
        // Clouds that a scene names for its shadows alone draw flat everywhere.
        let named = |marched: bool| {
            let mut cloudy = heaped(50.0, 0.7, 700.0, 0.4);
            cloudy.clouds.layers[0].towers = 0.0;
            let own = CloudShadows {
                own: Some((cloudy.clouds, 0.0)),
                ..shadows()
            };
            1.0 - sun_left(&own, None, cloudy.sun_position, 0.0, 0.0, marched)
        };
        assert_eq!(named(true), named(false));
        assert_eq!(named(false), lost(0.7, 700.0, false));
        // A layer without a height is flat on every path.
        assert_eq!(lost(0.4, 0.0, true), lost(0.4, 0.0, false));
    }

    #[test]
    fn towers_shade_the_ground_beside_them_more_under_a_lower_sun() {
        let share = |degrees: f32, towers: f32| {
            let mut sky = heaped(degrees, 0.1, 700.0, 0.4);
            sky.clouds.layers[0].towers = towers;
            sky.clouds.layers[0].top = 4500.0;
            sun_left(&shadows(), Some(&sky), sky.sun_position, 0.0, 0.0, true)
        };
        for degrees in [15.0, 50.0, 90.0] {
            assert!(share(degrees, 1.0) < share(degrees, 0.3), "{degrees}");
            assert!(share(degrees, 0.3) < share(degrees, 0.0), "{degrees}");
        }
        assert!(share(20.0, 1.0) < share(50.0, 1.0) && share(50.0, 1.0) < share(90.0, 1.0));
    }

    /// `a_sunset_under_clouds_dims_the_light_once_for_the_sun_and_once_for_the_clouds` in
    /// tests/sky_maps.rs expects the scene's light to take these shares once.
    #[test]
    fn a_half_closed_sky_leaves_a_known_share_at_sunset() {
        for (degrees, share) in [
            (2.0, 0.682),
            (0.0, 0.682),
            (-2.0, 0.707),
            (-4.0, 0.771),
            (-7.0, 0.892),
        ] {
            let left = left(&shadows(), &plain(degrees, 0.5, 1.0)).sky;
            assert!((left - share).abs() < 1e-3, "{degrees}: {left}");
        }
    }

    #[test]
    fn the_drawn_clouds_are_as_bright_as_the_model_counts_them() {
        // The light over the clear sky's, against the model's for the part of the sky they hide.
        let mut found = Vec::new();
        let counted = |ceiling: Ceiling, brightness: f32| 1.0 + ceiling.hides * (brightness - 1.0);
        for (degrees, _) in SUNS {
            let clear = held(&sky(degrees));
            found.push((
                held(&heaped(degrees, 1.0, 2500.0, 0.4)) / clear,
                counted(
                    Ceiling::of_layers(&heaped(degrees, 1.0, 2500.0, 0.4).clouds, 0.0),
                    DRAWN_LAYERED,
                ),
            ));
            let whole = Ceiling::of_plain(1.0, 1.0);
            found.push((
                held(&plain(degrees, 1.0, 1.0)) / clear,
                counted(whole, DRAWN_PLAIN),
            ));
            let flat = |cloud_coverage: f32| {
                let sky = Sky {
                    sun_position: toward(degrees),
                    cloud_coverage,
                    cloud_density: 1.0,
                    ..Sky::default()
                };
                on_level_ground(&sky_sh(&sky))
            };
            found.push((flat(1.0) / flat(0.0), counted(whole, DRAWN_ANALYTIC)));
        }
        for (brighter, counted) in &found {
            assert!((0.85..1.15).contains(&(brighter / counted)), "{found:?}");
        }
    }

    #[test]
    fn the_intensity_scales_both_shares() {
        let sky = heaped(50.0, 1.0, 700.0, 0.4);
        let at = |intensity: f32| {
            left(
                &CloudShadows {
                    intensity,
                    ..shadows()
                },
                &sky,
            )
        };
        assert_eq!(at(0.0), CloudedLight { sky: 1.0, sun: 1.0 });
        let (half, full, deep) = (at(0.5), at(1.0), at(2.0));
        assert!((half.sky - (1.0 + full.sky) * 0.5).abs() < 1e-6);
        assert!((half.sun - (1.0 + full.sun) * 0.5).abs() < 1e-6);
        assert!(deep.sky < full.sky && deep.sun < full.sun);
    }
}
