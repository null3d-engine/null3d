// Particles: a campfire in an autumn glade at dusk, with flames, embers, smoke, fireflies and leaves
// that settle. Each effect but the leaves is one particle system of @null3d/particles, with a texture
// made in code: the GPU moves every particle in closed form, and the sketch writes only each frame's
// births. The leaves keep their places, so they lie on the ground until a gust lifts them. The flames
// and the embers are in ../lib/fire.ts, and the glade's ground, stones, logs and trees in glade.ts.
import { defineSketch, math, timeOfDay, vec3 } from '@null3d/engine';
import { createLeaves, createParticles, particleTextures as maps } from '@null3d/particles';
import { createWind } from '@null3d/wind';
import { createFire } from '../lib/fire';
import { grounded, interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { CROWN_REACH, createGlade } from './glade';

/** Dusk: the sun has just gone, so the fire lights the glade and the sky fills the shade. */
const HOUR = 17.72;
/** How much brighter than the day's own exposure. */
const BRIGHT = 2.5;

export default defineSketch(async (ctx) => {
	const { scene, assets, textures, post, time, quality } = ctx;
	reportLoading(ctx);
	// Coarser foliage levels and earlier leaf-card thinning keep the wood in a frame's budget.
	quality.set({ lodThreshold: 4, cardThinning: 24 });
	const dusk = timeOfDay(HOUR, { heading: 0.5, model: 'physical' });
	scene.setBackground({ atmosphere: { ...dusk.atmosphere, cloudCoverage: 0.25 } });
	const skyLight = assets.skyEnvironment();
	scene.setFog({ ...dusk.fog, density: 0.018, heightFalloff: 0.12 });
	scene.createDirectionalLight({
		...dusk.light,
		castShadows: true,
		shadow: { distance: 45, angularSize: 0.0093 },
	});
	post.set({
		exposure: dusk.exposure * BRIGHT,
		localExposure: {},
		vignette: { intensity: 0.4 },
	});
	const target = [-0.9, 1.35, -1.2] as const;
	const camera = scene.createPerspectiveCamera({
		fov: 45,
		near: 0.1,
		far: 900,
		position: [3.9, 1.65, 5.1],
		target,
	});
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, {
		target,
		groundY: 0,
		bounds: [-6, 0, -6, 6, 0, 6],
		...grounded(14),
	});
	const wind = createWind(ctx, { camera, air: { speed: 1.4, heading: 0.35 } });
	wind.setSurges({ strength: 2.5 });
	const glade = await createGlade(ctx, camera, wind);
	const eye = vec3.create();
	camera.getPosition(eye);
	glade.update(eye);

	const fire = await createFire(ctx, { at: [0, 0.18, 0], castShadows: true });
	// The smoke takes the scene's own light: the fire's orange from below, the low sun from the side,
	// and the sky's blue where neither reaches it.
	const smoke = await createParticles(ctx, {
		...maps.smoke(textures),
		blending: 'normal',
		position: [0, 0.9, 0],
		rate: 7,
		lifetime: 6,
		shape: { type: 'disc', radius: 0.15 },
		drag: 0.35,
		wind: [0.5, 0.45, 0],
		turbulence: 0.5,
		size: [0.5, 0.7],
		sizeOverLife: [0.4, 1.4, 2.8],
		lit: true,
		roundness: 0.85,
		scattering: 0.4,
		colors: ['#b8b8be', '#96969e'],
		alphaOverLife: [0, 0.65, 0.36, 0],
	});
	// Leaves fall from the birches, lie on the ground, and gather against the fire's ring of stones.
	const leaves = await createLeaves(ctx, {
		from: glade.crowns.map((at) => ({ at, radius: CROWN_REACH })),
		ground: { size: 26, height: () => 0 },
		wind: wind.field,
		stones: [
			{ at: [0, 0.2, 0], radius: 1.05 },
			...glade.crowns.map(([x, y, z]) => ({ at: [x, y, z] as const, radius: 0.18 })),
		],
		count: 1500,
		moving: 256,
		size: [0.06, 0.1],
		shape: 'oval',
		colors: ['#e8701a', '#d9a520', '#b25218', '#76361a'],
		rise: 0.01,
	});
	// Fireflies blink over the glade.
	const fireflies = await createParticles(ctx, {
		...maps.glow(textures),
		position: [-1, 0.9, -1.5],
		rate: 6,
		lifetime: [5, 8],
		shape: { type: 'box', size: [8, 1.2, 5] },
		speed: 0.1,
		turbulence: 0.9,
		turbulenceSpeed: 0.15,
		size: [0.05, 0.08],
		colors: ['#c8ff70', '#a8f050'],
		intensity: 3,
		alphaOverLife: [0, 1, 0.1, 1, 0.2, 1, 0],
	});
	await glade.ready;
	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			fire.flicker(time.now);
			view.update(dt);
			// The pointer's side of the fire sets the wind on the smoke.
			const blow = math.lerp(0.5, math.clamp(view.point[0] * 0.4, -1.2, 1.2), view.steering);
			smoke.set({ wind: [blow, 0.45, 0] });
		},
		onLateUpdate() {
			camera.getPosition(eye);
			glade.update(eye);
			leaves.update();
			fire.update();
			smoke.update();
			fireflies.update();
		},
	};
});
