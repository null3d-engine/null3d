// The environment demo's dusk: a sky that the sketch computes as an image of linear light, for
// assets.environmentFromData. Deep blue overhead turns rose and then amber toward the horizon, a
// low sun glows gold through a haze of its own light, and long clouds catch its light. Below the
// horizon a calm sea mirrors the sky, dimmer as it nears the viewer, with the sun's path of light
// on it. The image is equirectangular, as an HDR file holds one: the top row looks straight up,
// the middle column faces +X and the column three quarters across faces +Z.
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
/** The colors of the sky from the horizon up, as linear light. */
const HORIZON = [2.4, 0.95, 0.35];
const ROSE = [0.9, 0.35, 0.45];
const ZENITH = [0.06, 0.09, 0.26];
/** The clouds' colors away from the sun, and their gold toward it. */
const DUSKY = [0.32, 0.2, 0.34];
const GOLD = [3.6, 1.6, 0.6];
/** The sun's gold, which its glow, its glare and its path on the sea share. */
const SUN = [1, 0.5, 0.18];

/** A value from 0 to 1 that rises from `from` to `to`. */
const ramp = (value: number, from: number, to: number) =>
	Math.min(1, Math.max(0, (value - from) / (to - from)));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The dusk's light, three numbers per pixel, red, green and blue. */
export function duskSky(): EnvironmentData {
	const data = new Float32Array(WIDTH * HEIGHT * 3);
	const noise = new Noise(7);
	const sunTurn = SUN_TURN * 2 * Math.PI;
	const sunAcross = Math.sqrt(1 - SUN_UP * SUN_UP);
	const sunHeight = Math.asin(SUN_UP);
	// Each row of the sky and the row of the sea that mirrors it, from the top down to the horizon.
	for (let y = 0; y < HEIGHT / 2; y++) {
		// The height of the direction, from 1 straight up to 0 at the horizon, and its angle.
		const up = Math.cos(((y + 0.5) / HEIGHT) * Math.PI);
		const across = Math.sqrt(1 - up * up);
		const angleUp = Math.asin(up);
		// Amber at the horizon, rose a little above it, and deep blue overhead.
		const height = Math.sqrt(up);
		const low = ramp(height, 0, 0.45);
		const high = ramp(height, 0.35, 1);
		// The clouds lie in a band low over the horizon, and thin out at its edges.
		const band = ramp(up, 0.03, 0.08) * (1 - ramp(up, 0.3, 0.5));
		const degrees = (angleUp * 180) / Math.PI;
		// The sea mirrors less of the sky as it looks further down, as water does. Away from the
		// horizon, its swell catches some of the horizon's amber.
		const mirror = 0.55 + 0.35 * (1 - up) ** 2;
		const swell = 0.15 * ramp(up, 0, 0.25);
		// The sun's path on the sea: long below the sun, and wider as it nears the viewer.
		const pathLength = Math.exp(-(((angleUp - sunHeight) / 0.3) ** 2));
		const pathWidth = 0.025 + 0.2 * angleUp;
		let sky = y * WIDTH * 3;
		let sea = (HEIGHT - 1 - y) * WIDTH * 3;
		for (let x = 0; x < WIDTH; x++) {
			const turn = ((x + 0.5) / WIDTH) * 2 * Math.PI;
			const toSun = Math.cos(turn - sunTurn) * across * sunAcross + up * SUN_UP - 1;
			// A soft core with no edge, wide enough that no texel of the map shows in it, its warm
			// glare, and a wide glow that warms its side of the sky.
			const core = 40 * Math.exp(toSun * 3000);
			const glare = 3.5 * Math.exp(toSun * 60);
			const glow = Math.exp(toSun * 3);
			const offset = Math.abs(turn - sunTurn);
			const aside = Math.min(offset, 2 * Math.PI - offset) / pathWidth;
			const path = 3 * pathLength * Math.exp(-aside * aside);
			const field =
				band > 0
					? noise.fbm2((x / WIDTH) * CLOUD_CELLS, degrees / CLOUD_DEGREES, 4, CLOUD_CELLS)
					: 0;
			const cloud = band * ramp(field, 0.02, 0.3);
			for (let c = 0; c < 3; c++) {
				const horizon = HORIZON[c] as number;
				const tint = mix(mix(horizon, ROSE[c] as number, low), ZENITH[c] as number, high);
				// Clouds shine gold toward the sun, and dusky away from it.
				const lit = mix(DUSKY[c] as number, GOLD[c] as number, glow ** 2);
				const light = mix(tint * (0.55 + 0.45 * glow), lit, cloud) + glare * (SUN[c] as number);
				data[sky++] = light + core * (SUN[c] as number);
				data[sea++] = light * mirror + swell * horizon + path * (SUN[c] as number);
			}
		}
	}
	return { width: WIDTH, height: HEIGHT, data };
}
