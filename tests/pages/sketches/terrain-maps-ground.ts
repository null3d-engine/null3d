// The ground and the light of the terrain add-on's material-map scenes: a shore under a cliff, with
// rolling land above it. The picture test and the cost page draw the same ground.
import type { Scene } from '@null3d/engine';

/** The ground's width and depth in meters. */
export const SIZE = 256;
/** The height of the water line. */
export const WATER = 1;

/** The height of the ground: a beach that climbs from the water to a cliff, then rolling land. */
export function ground(x: number, z: number): number {
	const shore = z + 10 * Math.sin(x * 0.045) + 3 * Math.sin(x * 0.13);
	const beach = 5 - shore * 0.11;
	const cliff = 22 / (1 + Math.exp((shore + 24) * 0.55));
	const knolls = 1.6 * Math.sin(x * 0.09 + 1) * Math.cos(z * 0.11);
	return beach + cliff + knolls * Math.min(1, Math.max(0, (12 - shore) / 30));
}

const step = (value: number, low: number, high: number) => {
	const t = Math.min(Math.max((value - low) / (high - low), 0), 1);
	return t * t * (3 - 2 * t);
};

/** Grass on the land, soil toward the cliff's edge, rock on the cliff and sand on the beach. */
export function splat(x: number, z: number, out: number[]): void {
	const rise = Math.abs(ground(x, z + 0.5) - ground(x, z - 0.5));
	const rock = step(rise, 0.5, 1.1);
	const sand = 1 - step(ground(x, z), 3.4, 5);
	const soil = step(rise, 0.16, 0.4);
	out[0] = (1 - rock) * (1 - sand) * (1 - soil);
	out[1] = (1 - rock) * (1 - sand) * soil;
	out[2] = rock;
	out[3] = (1 - rock) * sand;
}

/** A low sun that rakes the ground, so its relief shows, and a pale sky. */
export function light(scene: Scene): void {
	scene.setBackground('#a9c1d6');
	scene.createDirectionalLight({
		direction: [0.8, -0.72, -0.5],
		color: '#ffe9c8',
		intensity: 5,
		castShadows: true,
	});
	scene.createAmbientLight({ color: '#b9cfe8', intensity: 1 });
}
