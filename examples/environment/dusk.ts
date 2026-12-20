// The environment demo's dusk: a sky that the sketch computes as an image of linear light, for
// assets.environmentFromData. Deep blue overhead turns rose and then amber toward the horizon, a
// low sun burns through a haze of its own glow, and long clouds catch its light. Below the horizon
// lies a dark sea. The image is equirectangular, as an HDR file holds one: the top row looks
// straight up, the middle column faces +X and the column three quarters across faces +Z.
import type { EnvironmentData } from '@null3d/engine';
import { Noise } from '../lib/procedural';

/** The image's size: twice as wide as it is high, so that each pixel spans a square of angle. */
const WIDTH = 1024;
const HEIGHT = 512;
/** The sun's place: its share of a turn across the image, and the sine of its height. */
const SUN_TURN = 0.21;
const SUN_UP = 0.05;
/** The clouds' cells around the horizon, and their height in degrees of the sky. */
const CLOUD_CELLS = 12;
const CLOUD_DEGREES = 3;
/** The colors of the sky from the horizon up, and of the sea, as linear light. */
const HORIZON = [2.4, 0.95, 0.35];
const ROSE = [0.9, 0.35, 0.45];
const ZENITH = [0.06, 0.09, 0.26];
const SEA = [0.012, 0.016, 0.03];
/** The clouds' colors away from the sun, and their gold toward it. */
const DUSKY = [0.32, 0.2, 0.34];
const GOLD = [3.6, 1.6, 0.6];

/** A value from 0 to 1 that rises from `from` to `to`. */
const ramp = (value: number, from: number, to: number) =>
	Math.min(1, Math.max(0, (value - from) / (to - from)));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The dusk's light, three numbers per pixel, red, green and blue. */
export function duskSky(): EnvironmentData {
	const data = new Float32Array(WIDTH * HEIGHT * 3);
	const noise = new Noise(7);
	const sunAcross = Math.sqrt(1 - SUN_UP * SUN_UP);
	const sun = [
		-Math.cos(SUN_TURN * 2 * Math.PI) * sunAcross,
		SUN_UP,
		-Math.sin(SUN_TURN * 2 * Math.PI) * sunAcross,
	] as const;
	let at = 0;
	for (let y = 0; y < HEIGHT; y++) {
		// The height of the direction, from 1 straight up to -1 straight down.
		const up = Math.cos(((y + 0.5) / HEIGHT) * Math.PI);
		const across = Math.sqrt(Math.max(0, 1 - up * up));
		// Amber at the horizon, rose a little above it, and deep blue overhead.
		const height = Math.sqrt(Math.max(up, 0));
		const low = ramp(height, 0, 0.45);
		const high = ramp(height, 0.35, 1);
		// The clouds lie in a band low over the horizon, and thin out at its edges.
		const band = ramp(up, 0.03, 0.08) * (1 - ramp(up, 0.3, 0.5));
		const degrees = (Math.asin(Math.max(up, 0)) * 180) / Math.PI;
		for (let x = 0; x < WIDTH; x++) {
			const angle = ((x + 0.5) / WIDTH) * 2 * Math.PI;
			const toSun =
				-Math.cos(angle) * across * sun[0] + up * sun[1] - Math.sin(angle) * across * sun[2];
			// The sun's disc, its tight glare, and a wide glow that warms its side of the sky.
			const disc = toSun > 0.99993 ? 300 : 0;
			const glare = 6 * Math.exp((toSun - 1) * 60);
			const glow = Math.exp((toSun - 1) * 3);
			const field =
				band > 0
					? noise.fbm2((x / WIDTH) * CLOUD_CELLS, degrees / CLOUD_DEGREES, 4, CLOUD_CELLS)
					: 0;
			const cloud = band * ramp(field, 0.02, 0.3);
			for (let c = 0; c < 3; c++) {
				const horizon = HORIZON[c] as number;
				const sky = mix(mix(horizon, ROSE[c] as number, low), ZENITH[c] as number, high);
				// Clouds shine gold toward the sun, and dusky away from it.
				const lit = mix(DUSKY[c] as number, GOLD[c] as number, glow ** 2);
				const above = mix(sky * (0.55 + 0.45 * glow), lit, cloud) + glare + disc;
				// The sea's far edge fades into the haze of the horizon above it.
				const below = mix(horizon * (0.5 + 0.5 * glow), SEA[c] as number, ramp(-up, 0, 0.1));
				data[at++] = up >= 0 ? above : below;
			}
		}
	}
	return { width: WIDTH, height: HEIGHT, data };
}
