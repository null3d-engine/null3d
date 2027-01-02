// A wood fire for a demo: flames that fade at their foot, embers that wander up and carry small
// lights of their own, and the light that the fire throws, which flickers in three waves that never
// fall in step. A fire that casts shadows gives its light the angular size of a glowing bed, so its
// shadows soften with distance.
import type { PointLight, SketchContext } from '@null3d/engine';
import { createParticles, particleTextures as maps } from '@null3d/particles';

/** How large a fire burns and where. */
export interface FireOptions {
	/** The fire's foot, in meters. */
	readonly at: readonly [number, number, number];
	/** The radius of its bed, in meters. The default is 0.24. */
	readonly radius?: number;
	/** The light's strength, and how far it reaches, in meters. */
	readonly intensity?: number;
	readonly range?: number;
	/** The light's color. The default is a deep orange, for the dark. */
	readonly color?: string;
	/** True lets the light cast shadows. */
	readonly castShadows?: boolean;
}

/** Lights a fire. Call `flicker` in each update and `update` in each late update. */
export async function createFire(ctx: SketchContext, options: FireOptions) {
	const { at, radius = 0.24, intensity = 13, range = 16, castShadows = false } = options;
	const [x, y, z] = at;
	const grown = radius / 0.24;
	const light: PointLight = ctx.scene.createPointLight({
		color: options.color ?? '#ff7428',
		intensity,
		range,
		decay: 1.2,
		position: [x, y + 0.7 * grown, z],
		castShadows,
		// The bed of coals spans a hand or two, so each shadow's edge widens with its distance.
		...(castShadows ? { shadow: { angularSize: 0.07 } } : {}),
	});
	const flames = await createParticles(ctx, {
		...maps.flame(ctx.textures),
		position: [x, y, z],
		rate: 60,
		lifetime: [0.5, 0.8],
		shape: { type: 'cone', radius, angle: 0.15 },
		size: [0.42 * grown, 0.62 * grown],
		sizeOverLife: [0.9, 1, 0.5, 0.15],
		colors: ['#ff9a48', '#e8601e'],
		intensity: 2.4,
		alphaOverLife: [0, 0.85, 0.55, 0],
		softness: 0.25,
	});
	const embers = await createParticles(ctx, {
		...maps.spark(ctx.textures),
		position: [x, y + 0.15, z],
		rate: 26 * grown,
		lifetime: [1.6, 2.6],
		shape: { type: 'cone', radius, angle: 0.35 },
		speed: [1.2, 2.2],
		turbulence: 0.35,
		facing: 'velocity',
		size: [0.018, 0.03],
		colors: ['#ffb347', '#ff8c30'],
		intensity: 6,
		alphaOverLife: [1, 1, 0],
		// A few of the embers carry point lights, so they light the stones and the ground they pass.
		lights: { count: 3, intensity: 2, range: 4 },
	});
	return {
		light,
		/** Moves the light's strength on to a time in seconds. */
		flicker(time: number): void {
			const t = time + x * 3.1 + z * 1.7;
			const wave = Math.sin(t * 9.1) * 0.08 + Math.sin(t * 17.3) * 0.05 + Math.sin(t * 4.3) * 0.07;
			light.setIntensity(intensity * (1 + wave));
		},
		update(): void {
			flames.update();
			embers.update();
		},
	};
}
