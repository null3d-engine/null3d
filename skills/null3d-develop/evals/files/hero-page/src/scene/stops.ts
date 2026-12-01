// The homepage's camera stops, in the order of the `data-beat` sections in index.html. The page
// and the sketch both import this module: the page writes each stop's scroll position onto its
// section, and the sketch blends the camera poses. The arrays after the table hold one value per
// stop, in the same order. A new stop needs an entry in each.
import { clamp } from '../lib/util.ts';
import { CUBE_Y, ROOM, STREET } from './world.ts';
import type { Beat } from '../lib/types.ts';

export const BEATS: readonly Beat[] = [
	{ key: 'hero', wide: 0, pose: { focus: [0, CUBE_Y + 1.5, 0], dist: 56, yaw: 0.75, pitch: 0.3, fov: 40, arc: 0.1 } },
	{ key: 'city', wide: 0.12, pose: { focus: [-20, 130, -40], dist: 1080, yaw: 1.05, pitch: 0.3, fov: 40, arc: 0.12 } },
	{ key: 'skyway', wide: 0.24, pose: { focus: [-150, 115, -150], dist: 142, yaw: (-3 * Math.PI) / 4, pitch: -0.07, fov: 50, arc: 0.4 } },
	// Straight down on the avenue at z -350, which crosses the split, so every car on it passes from
	// three.js's half into null3D's.
	{ key: 'speed', wide: 0.36, pose: { focus: [-275, 0, -350], dist: 330, yaw: 0, pitch: 1.42, fov: 40, arc: 0 } },
	{ key: 'street', wide: 0.48, pose: { focus: [-262, 5, STREET.z], dist: 44, yaw: -Math.PI / 2, pitch: 0.0, fov: 54, arc: 0.5 } },
	// The add-ons park beyond the south edge, from over the city's edge road, with the hills behind.
	{ key: 'addons', wide: 0.6, pose: { focus: [48, 8, 656], dist: 100, yaw: -2.638, pitch: 0.267, fov: 52, arc: 0.12 } },
	// Inside one lit apartment of a tower, for the quality bands: from its south-east corner, across
	// the room toward the sunny west window. The camera comes in through the south glass.
	{ key: 'presets', wide: 0.72, pose: roomPose([4.1, 1.45, 3.0], [-0.84, -0.12, -0.52], 3.6) },
	// Low over the river at the city's east edge, looking up it, where the lanterns rise.
	{ key: 'agents', wide: 0.84, pose: { focus: [200, 45, 310], dist: 344.3, yaw: 1.857, pitch: -0.044, fov: 52, arc: 0.1 } },
	// The skyline from beyond the city's south edge, above the river, up at the fireworks.
	{ key: 'start', wide: 0.96, pose: { focus: [40, 260, -80], dist: 926, yaw: -0.176, pitch: -0.163, fov: 44, arc: 0.08 } },
];

/** Each stop's index by its key. */
export const STOP = Object.fromEntries(BEATS.map((b, i) => [b.key, i])) as Record<string, number>;

/** How far the subject sits right of the text on wide screens, in steps of 15% of the width. */
export const SHIFT_W = [1, 0.6, 0.5, 0, 0.45, 1.65, 0, 0.5, 1];
/**
 * How far the subject sits above the text on tall screens, in steps of 28% of the height. The
 * presets stop keeps its subject centred, so its preset bands line up with their stills.
 */
export const SHIFT_T = [0.7, 1.05, 0.85, 0.8, 0.75, 0.8, 0, 0.8, 0.7];
/** How far a tall screen zooms out at each stop. */
export const ZOOM_T = [0.28, 0.42, 0.6, 0.8, 0.62, 0.55, 0.5, 0.6, 0.62];
/** How hard it rains: rain falls only at the street stop, which runs its own showers. */
export const RAIN = [0, 0, 0, 0, 1, 0, 0, 0, 0];
/** How strong the depth of field is at each stop. */
export const BLUR = [1.25, 0.3, 0.45, 0.3, 0.35, 0.3, 0.2, 0.3, 0.25];
/** How strong the bloom's glow is at each stop: the lanterns and the fireworks glow the most. */
export const BLOOM = [0.12, 0.1, 0.12, 0.08, 0.16, 0.1, 0.08, 0.22, 0.26];

/** The canvas width below which the cards sit under the scene instead of beside it. */
export const NARROW_PX = 720;

/**
 * How much a tall screen widens the lens at a stop, from its aspect and its `ZOOM_T`: below 1, the
 * lens keeps the same width of the scene at every aspect; at 1, the same height.
 */
export const tallZoom = (aspect: number, zt: number) => (aspect < 0.87 ? clamp((zt * aspect) / 0.46, 0.3, 1) : 1);

/** The scroll position the page sends for a stop, used by `?stop=` and the poster script. */
export const stopProgress = (key: string, us: readonly number[] = BEATS.map((b) => b.wide)) => us[STOP[key] ?? 0] ?? 0;

/** A stop's pose from a camera place in the room and the direction it looks, `dist` short of it. */
function roomPose(eye: readonly [number, number, number], look: readonly [number, number, number], dist: number) {
	const n = Math.hypot(look[0], look[1], look[2]);
	const [lx, ly, lz] = [look[0] / n, look[1] / n, look[2] / n];
	const at = [ROOM.x + eye[0], ROOM.floor + eye[1], ROOM.z + eye[2]];
	return {
		focus: [at[0] + lx * dist, at[1] + ly * dist, at[2] + lz * dist] as const,
		dist,
		yaw: Math.atan2(-lx, -lz),
		pitch: Math.asin(-ly),
		fov: 44,
		arc: 0.06,
	};
}
