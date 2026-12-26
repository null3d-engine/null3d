//! The pool of ground maps for the places of laid leaves. Leaves lie and tremble without a map, and
//! only a leaf that the wind lifts needs one. So the places nearest to the camera hold the maps, and
//! the pool never grows, however many places the scene has.

use crate::ground::{away, look, place_at, survey};
use crate::layout::*;
use crate::math::V3;
use crate::motion::{leaf_at, list_place};

/// How much nearer than the farthest place with a map another place has to be to take that map over,
/// in meters. A camera that moves to and fro then does not fill the same maps again and again.
const NEARER: f32 = 4.0;

/// Where the block keeps which place holds a map of the pool, with the maps counted from 0.
fn holder_at(block: &[f32], map: usize) -> usize {
    block[H_POOL_AT] as usize + map
}

/// The place that holds a map, or none for a free one.
fn holder(block: &[f32], map: usize) -> Option<usize> {
    (block[holder_at(block, map)] as usize).checked_sub(1)
}

/// Gives a map to a place, for the page to fill.
fn give(block: &mut [f32], place: usize, map: usize) {
    let holder = holder_at(block, map);
    block[holder] = (place + 1) as f32;
    let at = place_at(block, place);
    block[at + P_MAP] = (map + 1) as f32;
    let samples = (block[H_POOL_SIDE] as usize).pow(2);
    let squares = (block[H_POOL_SIDE] as usize).div_ceil(SQUARE);
    // The current has two numbers for each sample, and every other list of a map has one.
    let floats = samples * 8 + squares * squares * GUST;
    let mut from = block[H_POOL_MAPS] as usize + map * floats;
    for (n, list) in MAP.into_iter().enumerate() {
        let floats = match list {
            H_HEIGHT_AT | H_WET_AT | H_SHELTER_AT | H_NEAR_AT | H_FILL_AT | H_HEAD_AT => samples,
            H_FLOW_AT => samples * 2,
            H_GUST_AT => squares * squares * GUST,
            _ => continue,
        };
        block[at + n] = from as f32;
        from += floats;
    }
}

/// Takes the map from a place that holds one. Its leaves stay as they lie.
pub fn release(block: &mut [f32], place: usize) {
    let at = place_at(block, place);
    let Some(map) = (block[at + P_MAP] as usize).checked_sub(1) else {
        return;
    };
    let holder = holder_at(block, map);
    block[holder] = 0.0;
    block[at + P_MAP] = 0.0;
    block[at + P_READY] = 0.0;
}

/// True while a leaf of a place moves by the place's map.
fn moves(block: &[f32], place: usize) -> bool {
    let from = block[H_ACTIVE_AT] as usize;
    block[from..from + block[H_ACTIVE] as usize]
        .iter()
        .any(|&leaf| block[leaf_at(block, leaf as usize) + L_HOME] as usize == place)
}

/// Finds the place whose map the page has to fill next: the one that it fills already, or else the
/// nearest place in use without a map that has a leaf for the wind to lift. In a full pool, that place
/// takes the map of the farthest one that is still.
pub fn next(block: &mut [f32], camera: V3) -> Option<usize> {
    let maps = block[H_POOL] as usize;
    if maps == 0 {
        return None;
    }
    let ready = |place: usize| block[place_at(block, place) + P_READY] > 0.0;
    let filling = (0..maps)
        .filter_map(|map| holder(block, map))
        .find(|&place| !ready(place));
    if filling.is_some() {
        return filling;
    }
    let mut wants = (f32::MAX, None);
    for place in usize::from(block[H_OWN] > 0.0)..block[H_PLACES] as usize {
        let own = &block[place_at(block, place)..][..PLACE];
        if own[P_IN_USE] > 0.0 && own[P_MAP] == 0.0 && own[P_LEAST] < f32::MAX {
            let away = away(block, place, camera);
            if away < wants.0 {
                wants = (away, Some(place));
            }
        }
    }
    let (near, Some(place)) = wants else {
        return None;
    };
    let mut far = (near + NEARER, None);
    for map in 0..maps {
        let Some(holder) = holder(block, map) else {
            far.1 = Some(map);
            break;
        };
        let away = away(block, holder, camera);
        if away > far.0 && !moves(block, holder) {
            far = (away, Some(map));
        }
    }
    let map = far.1?;
    if let Some(holder) = holder(block, map) {
        release(block, holder);
    }
    give(block, place, map);
    Some(place)
}

/// Takes a map into use once the page has filled it with the ground and the water.
pub fn filled(block: &mut [f32], place: usize) {
    let at = place_at(block, place);
    block[at + P_READY] = 1.0;
    // The header may still hold this place's numbers from before it had this map.
    block[H_LOOKS] = 0.0;
    look(block, place);
    survey(block);
    list_place(block, place);
}
