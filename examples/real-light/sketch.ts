// Light in real units: one porch at dusk, at night and at noon. The sun and the sky are in lux, the
// lamp gives 800 lumens at every hour, as a common bulb does, and `ev100` sets the camera as a
// photographer would. At noon the sun is a thousand times stronger than the lamp, so the lamp seems
// to be out. At night the same lamp lights the whole table. The Exposure button leaves the camera at
// its noon setting, and the night goes black: only the camera changed, never the lamp.
import { defineSketch, timeOfDay } from '@null3d/engine';
import { createWind } from '@null3d/wind';
import { loadFlora } from '../lib/flora';
import { interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { createSway } from '../lib/sway';
import { createPorch, LAMP, PANES } from './porch';

const DAY = { model: 'physical', noonSide: 'south', heading: -0.7 } as const;
/** The light of the lamp, in lumens: as much as a bulb of 60 watts gives. */
const LUMENS = 800;

/** The noon sun and a full moon, on a surface that faces them, in lux. */
const [SUN_LUX, MOON_LUX] = [100_000, 0.25];
/** The lux in one unit of the engine's light, by day and at night, from the sun and from the moon. */
const DAY_UNIT = SUN_LUX / timeOfDay(12.5, DAY).light.intensity;
const NIGHT_UNIT = MOON_LUX / timeOfDay(23, DAY).light.intensity;

/**
 * Each moment: its hour, the lux in one unit of its light, and the camera's exposure value. `sky` is
 * the light that this sky gives level ground, in lux, as a white plane measures it in the engine.
 */
const MOMENTS = {
	Dusk: { hours: 18.35, unit: DAY_UNIT, sky: '33', ev100: 3.8 },
	Night: { hours: 23, unit: NIGHT_UNIT, sky: '0.014', ev100: 2.6 },
	Noon: { hours: 12.5, unit: DAY_UNIT, sky: '15,000', ev100: 14.4 },
} as const;
type Moment = keyof typeof MOMENTS;

export default defineSketch<{ moment?: string; exposure?: string }>(async (ctx) => {
	const { scene, assets, materials, post, time, page, ui } = ctx;
	reportLoading(ctx);
	// `?moment=Noon` on the sketch's address starts at another moment.
	const asked = new URL(import.meta.url).searchParams.get('moment');
	const named = asked ?? ctx.data?.moment ?? 'Dusk';
	let moment = (named in MOMENTS ? named : 'Dusk') as Moment;
	let suits = ctx.data?.exposure !== 'Noon setting';
	const camera = scene.createPerspectiveCamera({ fov: 46, near: 0.1, far: 600 });
	scene.setActiveCamera(camera);
	const wind = createWind(ctx, { camera, box: 80, air: { speed: 1.6 } });
	const sway = createSway(ctx, { wind, swayDistance: 60 });
	const sun = scene.createDirectionalLight({
		intensityUnit: 'lux',
		castShadows: true,
		shadow: { distance: 60, angularSize: 0.0093 },
	});
	const lamp = scene.createPointLight({
		position: [...LAMP],
		color: '#ffb469',
		intensity: LUMENS,
		intensityUnit: 'lumen',
		range: 14,
		castShadows: true,
	});
	// The panes' glow in nits, from the same lumens: a frosted pane gives π times its nits over its area.
	const glow = materials.standard({
		color: '#000000',
		emissive: '#ffb469',
		emissiveIntensity: LUMENS / (Math.PI * PANES),
	});
	const skyLight = assets.skyEnvironment();
	await createPorch(ctx, await loadFlora(ctx, sway, ['olive', 'cypress', 'oleander']), glow);
	const environment = await skyLight;

	const sign = scene.createGroup({ position: [-1.9, 3.35, 0.1] });
	ui.trackLabel(sign, 'values');
	ui.trackLabel(lamp, 'lamp', { offset: [0, 0.42, 0] });
	page.post('label', { id: 'lamp', text: `${LUMENS} lm at every hour` });
	const show = () => {
		const { hours, unit, sky, ev100 } = MOMENTS[moment];
		const day = timeOfDay(hours, DAY);
		scene.setBackground(
			{ atmosphere: { ...day.atmosphere, cloudCoverage: 0.3 } },
			{ intensity: unit },
		);
		scene.setEnvironment(environment, { intensity: unit });
		sun.setDirection(...day.light.direction);
		sun.setColor(day.light.color);
		sun.setIntensity(day.light.intensity * unit);
		const ev = suits ? ev100 : MOMENTS.Noon.ev100;
		post.set({ ev100: ev });
		const name = moment === 'Night' ? 'Moon' : 'Sun';
		const lux = Number((day.light.intensity * unit).toPrecision(2)).toLocaleString('en-US');
		const text = `${name} ${lux} lx, sky ${sky} lx, EV100 ${ev}`;
		page.post('label', { id: 'values', text });
	};
	page.onMessage((name, value) => {
		if (name === 'moment') moment = String(value) as Moment;
		if (name === 'exposure') suits = value !== 'Noon setting';
		show();
	});
	show();
	post.set({
		ao: { radius: 0.4 },
		localExposure: {},
		bloom: { intensity: 0.14, threshold: 1 },
		vignette: { intensity: 0.35 },
		sharpen: 0.3,
	});

	const target: [number, number, number] = [0.9, 1.5, 0];
	const view = interact(ctx, camera, {
		target,
		minDistance: 1.5,
		maxDistance: 9,
		// The house stands behind the porch, so the camera stays before its front.
		maxPolarAngle: 1.6,
		minAzimuthAngle: -1.2,
		maxAzimuthAngle: 1.2,
		enablePan: false,
	});
	const pose = () => {
		camera.setPosition(-2.7 + 0.8 * Math.sin(time.now * 0.09), 1.6, 5.6);
		camera.lookAt(...target);
	};
	pose();
	return {
		onUpdate(dt) {
			if (!view.userCamera) pose();
			view.update(dt);
			wind.update();
			sway.update();
		},
	};
});
