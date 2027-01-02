// Levels of detail: a forest of umbrella pines, holm oaks and cypresses in the late afternoon.
// Each tree is a model with up to seven levels of detail, and picks its own level in each frame, on
// the GPU or on the job workers: the coarsest whose error covers less than a pixel. Near a switch the
// two levels share the pixels through a dither, so no tree pops, and the shadows draw a coarser level
// still. Past 190 m a tree is one card. The camera flies along a track, from between the trunks up
// over the crowns and down again. Press L to draw every near tree at its full detail, and compare the
// triangles in the stats. The forest itself is in ../lib/pinewood.ts.
import { defineSketch, timeOfDay, vec3 } from '@null3d/engine';
import { interact, overLand } from '../lib/interact';
import { createPinewood, flight, hills, TRACK, WOOD } from '../lib/pinewood';
import { reportLoading } from '../lib/progress';

/** The address's switches, which the demo page forwards. */
const params = new URL(import.meta.url).searchParams;
/**
 * True holds the flight at its opening view, so a governed or settled row compares one view with
 * itself. The demo page forwards the id.
 */
const STILL_ROUTE = params.has('still-route');
/** Where the hero pine stands, beside the track ahead of the opening view. */
const HERO = [Math.cos(4.42) * (TRACK - 9), Math.sin(4.42) * (TRACK - 9)] as const;

export default defineSketch(async (ctx) => {
	const { scene, assets, post, quality, input, time, page } = ctx;
	reportLoading(ctx);
	// The sun of a late afternoon to the side: it falls between the crowns onto the track.
	const day = timeOfDay(15.5, { heading: -0.9, model: 'physical' });
	scene.setBackground({
		atmosphere: { ...day.atmosphere, cloudCoverage: 0.3, aerialPerspective: 3 },
	});
	const skyLight = assets.skyEnvironment();
	// No fog color, so the haze among the trunks and over the far wood takes the sky's color.
	scene.setFog({
		density: 0.0022,
		heightFalloff: 0.035,
		sunGlow: day.fog.sunGlow,
		volumetric: { intensity: 0.7, anisotropy: 0.6, distance: 90 },
	});
	post.set({
		exposure: day.exposure * 3.5,
		bloom: { intensity: 0.14, threshold: 1 },
		ao: { radius: 0.6 },
		localExposure: {},
		vignette: { intensity: 0.35 },
		sharpen: 0.25,
	});
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 170, angularSize: 0.0093 },
	});
	const camera = scene.createPerspectiveCamera({ fov: 50, near: 0.2, far: 6000 });
	scene.setActiveCamera(camera);
	const [eye, look] = [vec3.create(), vec3.create()];
	const start = STILL_ROUTE ? 0 : time.now;
	flight(start, eye, look);
	camera.setPosition(...(eye as unknown as [number, number, number]));
	camera.lookAt(...(look as unknown as [number, number, number]));
	const view = interact(ctx, camera, { target: look, ...overLand(hills, 120, WOOD) });

	const forest = await createPinewood(ctx, camera, { clearing: [...HERO, 10] });
	forest.update(eye);
	await forest.ready;

	// One hero pine stands beside the track: a bias keeps its finer levels where the trees around it
	// turn coarse, and B gives it the threshold of the rest.
	const [hx, hz] = HERO;
	const hero = forest.standAlone('stone-pine', [hx, hills(hx, hz) - 0.15, hz], 1.35);
	const bias = (keen: boolean) => {
		for (const mesh of hero) mesh.setLevelBias(keen ? 0.25 : 1);
	};
	let keen = true;
	bias(keen);
	// L draws every tree's base level, and the preset's threshold again on the next press.
	let threshold = quality.settings.lodThreshold;

	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			if (input.wasPressed('KeyB')) {
				keen = !keen;
				bias(keen);
				page.post('toast', `Hero pine's detail bias: ${keen ? 'on' : 'off'}`);
			}
			if (input.wasPressed('KeyL')) {
				const levels = quality.settings.lodThreshold > 0;
				if (levels) threshold = quality.settings.lodThreshold;
				quality.set({ lodThreshold: levels ? 0 : threshold });
				const now = levels ? 'off, every near tree at its full detail' : 'on';
				page.post('toast', `Levels of detail: ${now}`);
			}
			if (!view.userCamera) {
				flight(STILL_ROUTE ? 0 : time.now, eye, look);
				camera.setPosition(eye[0], eye[1], eye[2]);
				camera.lookAt(look[0], look[1], look[2]);
			}
			view.update(dt);
			camera.getPosition(eye);
			forest.update(eye);
		},
	};
});
