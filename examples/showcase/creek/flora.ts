// The fireflies that hover over the creek's banks at night. Each bank's are a particle system of the
// particles add-on, whose particles the GPU moves from their birth and age, so a held frame shows
// what the live scene shows at that time and the sketch runs no loop over them.
import type { SketchContext } from '@null3d/engine';
import { createParticles, particleTextures } from '@null3d/particles';
import { EFFECT_LAYER } from '../../lib/layers';
import { streamZ } from './land';

/** Fireflies over each bank at night, and how long each glows. */
const FIREFLIES = 45;
const FIREFLY_LIFE: readonly [number, number] = [6, 12];

/** The fireflies, with what each frame steps. */
export async function createFlora(ctx: SketchContext): Promise<{
	/** Steps the systems, which a frame calls in its late update. */
	update(): void;
	/** Lights the share, from 0 to 1, of the fireflies that the hour's look calls for. */
	nightLights(share: number): void;
}> {
	const { textures } = ctx;
	const effect = { layers: EFFECT_LAYER, prewarm: true } as const;
	// Fireflies: soft dots of light over each bank, which drift and wander and glow through bloom. A dot
	// is far brighter than the night behind it, so it may cover that, and every particle of the garden
	// draws with one GPU program.
	const glow = particleTextures.glow(textures, { size: 32 });
	const fireflies = await Promise.all(
		[-1, 1].map((side, k) =>
			createParticles(ctx, {
				...effect,
				...glow,
				seed: 62 + k,
				position: [0, 1.2, streamZ(0) + side * 6],
				shape: { type: 'box', size: [36, 0.8, 5] },
				rate: FIREFLIES / FIREFLY_LIFE[1],
				lifetime: FIREFLY_LIFE,
				speed: [0, 0.1],
				turbulence: 0.6,
				turbulenceScale: 1.5,
				turbulenceSpeed: 0.3,
				size: [0.05, 0.07],
				colors: [1, 0.83, 0.2],
				intensity: 6,
				alphaOverLife: [0, 1, 1, 0],
				blending: 'normal',
				opacity: 0,
			}),
		),
	);
	/** The fireflies' opacity, written in place, so a change of hour allocates nothing. */
	const lit = { opacity: 0 };
	return {
		nightLights(share) {
			lit.opacity = Math.min(1, Math.max(0, share));
			for (const swarm of fireflies) swarm.set(lit);
		},
		update() {
			for (const swarm of fireflies) swarm.update();
		},
	};
}
