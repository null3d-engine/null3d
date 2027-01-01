// What flies in Skyway's air besides the rain and the cars: the light trails that the hero car's
// engine leaves, and the sparks of a broken sign beside the route, which light the wall and the rain
// next to them.

import type { Object3D, SketchContext } from '@null3d/engine';
import { createParticles, type ParticleSystem } from '@null3d/particles';
import { EFFECT_LAYER } from '../../lib/layers';
import type { Blade } from './skyline';

/** The systems of the scene's air. */
export interface AirEffects {
	/** Moves the particles. Call once per frame, in the late update. */
	update(): void;
	/** Shows or hides the trails and the sparks, such as when the lowest quality tier leaves them out. */
	setVisible(on: boolean): void;
}

/**
 * Makes the trails behind `nozzles` and the sparks of `sign`. `without` names the parts that a
 * measurement leaves out; a visitor's address names none. `make` builds each particle system, and
 * a test gives its own in place of the particles add-on.
 */
export async function createAirEffects(
	ctx: SketchContext,
	nozzles: readonly Object3D[],
	sign: Blade | undefined,
	without: ReadonlySet<string>,
	make: typeof createParticles = createParticles,
): Promise<AirEffects> {
	const made: Promise<ParticleSystem>[] = [];
	if (!without.has('trails'))
		for (const [k, follow] of nozzles.entries())
			made.push(
				make(ctx, {
					follow,
					// One strip of light: a birth each 12 ms, joined to the one before it.
					joined: true,
					rate: 80,
					lifetime: 0.3,
					speed: 0,
					size: [0.26, 0.26],
					sizeOverLife: [1, 0.55, 0.1],
					colors: '#4fb8ff',
					alphaOverLife: [0.5, 0.2, 0],
					intensity: 2.2,
					blending: 'additive',
					seed: 3 + k,
					layers: EFFECT_LAYER,
				}),
			);
	if (sign && !without.has('sparks'))
		made.push(
			make(ctx, {
				position: [sign.x, sign.y - sign.height / 2, sign.z],
				shape: { type: 'sphere', radius: 0.15 },
				speed: [2, 8],
				gravity: [0, -9.8, 0],
				drag: 0.5,
				lifetime: [0.5, 1.7],
				// The cable arcs in twos: a shower, and a smaller one that answers it.
				bursts: [
					{ time: 0.4, count: 46, interval: 3.6 },
					{ time: 0.75, count: 18, interval: 3.6 },
				],
				capacity: 72,
				size: [0.05, 0.1],
				facing: 'velocity',
				stretch: 0.05,
				colors: ['#ffd9a0', '#ff9a3c'],
				alphaOverLife: [1, 1, 0],
				intensity: 9,
				blending: 'additive',
				lights: { count: 3, intensity: 900, range: 26 },
				seed: 11,
				layers: EFFECT_LAYER,
			}),
		);
	const systems = await Promise.all(made);
	return {
		update() {
			for (const system of systems) system.update();
		},
		setVisible(on) {
			for (const system of systems) system.object.setVisible(on);
		},
	};
}
