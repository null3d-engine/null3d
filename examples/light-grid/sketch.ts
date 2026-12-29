// The light grid: probes that hold how the court around them sends light on. The sun lights the clay
// floor, and the floor lights the hall behind the arches, warm from below, while the red wall tints
// the arch beside it. The bake runs once, at the start. It holds no light of its own, only where light
// goes, so the shade follows the sun as the hour turns. The Light grid button and the G key turn it
// off, and the hall falls back to the sky's even blue light, as if no roof covered it.
import { bakeProbes, defineSketch, type TimeOfDay, timeOfDay } from '@null3d/engine';
import { followDay } from '../lib/day';
import { interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { BOX, createCourt, PROPS } from './court';

/** How much brighter than the day's own exposure: sunlit plaster is then near white. */
const BRIGHT = 3.2;
/** The hour at a sketch time: from the morning to the late afternoon and back, in 80 seconds. */
const hourAt = (seconds: number) => 12.9 + 3.1 * Math.sin((seconds / 80) * Math.PI * 2 - 0.2);
/** The sun crosses the south side, so it looks over the camera at the arches. */
const DAY = { model: 'physical', noonSide: 'south', heading: -0.35 } as const;

export default defineSketch<{ grid?: string }>(async (ctx) => {
	const { scene, assets, textures, post, time, page, input } = ctx;
	reportLoading(ctx);
	const day: TimeOfDay = timeOfDay(hourAt(0), DAY);
	const sky = { atmosphere: { ...day.atmosphere, cloudCoverage: 0.2 } };
	scene.setBackground(sky);
	const skyLight = assets.skyEnvironment();
	const sun = scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 34, angularSize: 0.0093 },
	});
	const albedoOf = await createCourt(ctx);
	const environment = await skyLight;
	scene.setEnvironment(environment);

	// One probe for each meter. The bake casts its rays at the scene's own meshes, and asks for the
	// color that each surface sends back.
	page.post('loading', 'Baking the light grid');
	const baked = bakeProbes(scene, {
		box: BOX,
		spacing: 1,
		samples: 128,
		liveBounce: true,
		albedo: albedoOf,
	}).finish();
	const grid = {
		texture: baked.toTexture(textures),
		origin: baked.origin,
		spacing: baked.spacing,
		counts: baked.counts,
	};
	// `?grid=off` on the sketch's address starts without it.
	const asked = new URL(import.meta.url).searchParams.get('grid');
	let on = ctx.data?.grid !== 'Off' && asked !== 'off';
	const show = () => scene.setLightProbeGrid(on ? grid : null);
	show();
	const turn = (value: boolean) => {
		on = value;
		show();
		page.post('toast', `Light grid: ${on ? 'on' : 'off'}`);
	};
	input.actions.define({ grid: ['KeyG'] });
	page.onMessage((name, value) => {
		if (name === 'grid') turn(value === 'On');
	});

	const target: [number, number, number] = [0.7, 1.95, -8];
	const camera = scene.createPerspectiveCamera({
		fov: 52,
		near: 0.1,
		far: 400,
		position: [-3.4, 1.65, 0.6],
		target,
		layers: 1 | PROPS,
	});
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, {
		target,
		minDistance: 2,
		maxDistance: 12,
		// The court is open to its front alone, so the camera stays before the arches.
		maxPolarAngle: 1.62,
		minAzimuthAngle: -0.75,
		maxAzimuthAngle: 0.5,
		enablePan: false,
	});
	const finish = {
		exposure: day.exposure * BRIGHT,
		ao: { radius: 0.5 },
		localExposure: {},
		bloom: { intensity: 0.12, threshold: 1 },
		vignette: { intensity: 0.35 },
		sharpen: 0.3,
	};
	post.set(finish);
	return {
		onUpdate(dt) {
			timeOfDay(hourAt(time.now), DAY, day);
			Object.assign(sky.atmosphere, day.atmosphere);
			scene.setBackground(sky);
			followDay(sun, day);
			finish.exposure = day.exposure * BRIGHT;
			post.set(finish);
			if (!view.userCamera) {
				camera.setPosition(-3.4 + 1.6 * Math.sin(time.now * 0.07), 1.65, 0.6);
				camera.lookAt(...target);
			}
			view.update(dt);
			if (input.wasPressed('grid')) turn(!on);
		},
	};
});
