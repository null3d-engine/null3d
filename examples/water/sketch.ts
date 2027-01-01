// Water: a river that winds down a wooded valley and opens into a lake, drawn by @null3d/water. One
// description gives both bodies, and the add-on draws them with waves the current carries, caustics
// on the gravel, foam around the boulders, a mirror of the reeds and the trees, and shores that fade
// where the bed rises to meet the surface. banks.ts stands what grows beside the water. The camera's
// tour drifts down the river, dips under the lake, where the add-on's underwater view takes over, and
// circles the valley back to its start.
import { defineSketch, timeOfDay } from '@null3d/engine';
import { createUnderwater, createWater, foamMap, type WaterShape } from '@null3d/water';
import { routePosition, routeStart, routeTimeline } from '../lib/cinematic';
import { interact, overLand } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { SEEN } from '../lib/wild';
import { createBanks } from './banks';
import {
	FROM,
	ground,
	halfWidth,
	LAKE,
	middleZ,
	OUT_FROM,
	OUT_TO,
	ROCKS_FROM,
	SHOTS,
	STONES,
	TO,
} from './valley';

export default defineSketch(async (ctx) => {
	const { scene, assets, post, time } = ctx;
	reportLoading(ctx);
	const day = timeOfDay(16.2, { heading: -2.1, model: 'physical' });
	scene.setBackground({
		atmosphere: { ...day.atmosphere, cloudCoverage: 0.35, aerialPerspective: 3 },
	});
	const skyLight = assets.skyEnvironment();
	// No fog color, so the haze takes the sky's color and the far valley meets the sky it stands under.
	scene.setFog({ density: 0.0035, sunGlow: day.fog.sunGlow });
	post.set({
		exposure: day.exposure * 2.4,
		bloom: { intensity: 0.12, threshold: 1 },
		ao: { radius: 0.6 },
		localExposure: {},
		vignette: { intensity: 0.35 },
		sharpen: 0.3,
	});
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 110, normalBias: 0.04, angularSize: 0.0093 },
	});

	const camera = scene.createPerspectiveCamera({
		fov: 48,
		near: 0.05,
		far: 1200,
		layers: SEEN,
		// The tour's first shot: the held frame shows it, and the loop starts and ends there.
		position: [...SHOTS[0].position],
		target: [...SHOTS[0].target],
	});
	scene.setActiveCamera(camera);
	const target: [number, number, number] = [...SHOTS[0].target];
	const view = interact(ctx, camera, { target, ...overLand(ground, 60, 110) });

	const banks = await createBanks(ctx, camera);

	// A stream along the valley's channel, flowing east from `from` to `to`.
	const stream = (from: number, to: number): WaterShape => {
		const middle: [number, number][] = [];
		for (let x = from; x <= to; x += 4) middle.push([x, middleZ(x)]);
		const widths = middle.map(([x]) => halfWidth(x));
		const depth = (x: number, z: number) => Math.max(0, -ground(x, z));
		return { kind: 'river', middle, halfWidth: widths, depth, speed: 0.6 };
	};
	const shore = Array.from({ length: 72 }, (_, i) => {
		const angle = (i / 72) * Math.PI * 2;
		return [LAKE.x + Math.cos(angle) * LAKE.rx, Math.sin(angle) * LAKE.rz] as [number, number];
	});
	// The river runs into the lake, and a stream runs out of its far side, so the channel holds water
	// along the whole valley.
	const shapes: WaterShape[] = [
		stream(FROM, TO),
		{ kind: 'lake', shore, depth: 3.8, shoreWidth: 6 },
		stream(OUT_FROM, OUT_TO),
	];
	const water = createWater(ctx, {
		shapes,
		camera,
		// The mirror leaves out the grass and the low plants, which would draw a second time unseen.
		layers: 1,
		ripple: 0.55,
		waveAmplitude: 0.5,
		// The river is clear: the gravel shows through it, and only the lake's depth turns green.
		material: { attenuationColor: '#6fa89a', attenuationDistance: 2.4 },
		foam: foamMap(ctx, STONES, {
			origin: [ROCKS_FROM, -12],
			size: [TO - ROCKS_FROM + 40, 24],
			width: 2048,
			height: 256,
		}),
	});
	const underwater = createUnderwater(ctx, camera, water);
	const caustics: [number, number, number] = [0.55, 0.5, 0.38];
	water.setCaustics(caustics);
	const air: [number, number, number] = [0.72, 0.84, 1];
	const at = [0, 0, 0] as [number, number, number];
	const route = routeTimeline(SHOTS);
	const pose = new Float32Array(6);
	// `?at=<seconds>` starts the tour that far into its loop.
	const start = routeStart(new URL(import.meta.url).searchParams);

	// The ground's first blocks build for the tour's first view while the setup runs, so the first
	// frame never draws without them.
	routePosition(route, start, pose);
	banks.update(pose);
	await banks.terrain.ready;

	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			const t = time.now;
			// The tour is one loop with no cut, as a function of the time, until the user takes over.
			if (!view.userCamera) {
				routePosition(route, t + start, pose);
				target[0] = pose[3] as number;
				target[1] = pose[4] as number;
				target[2] = pose[5] as number;
				camera.setPosition(pose[0] as number, pose[1] as number, pose[2] as number);
				camera.lookAt(target[0], target[1], target[2]);
			}
			view.update(dt);
			camera.getPosition(at);
			underwater.update(air, caustics);
			banks.update(at);
			water.update();
		},
	};
});
