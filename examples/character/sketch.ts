// A character: the KayKit Knight walks a circle in the snowy yard of a small keep, at a speed that
// rises and falls. A 1D blend mixes its idle, walk and run clips by speed, in step, and a masked
// second layer swings the sword now and then. The engine samples and blends the clips on its job
// workers, so the sketch only sets the speed. Each step presses a boot into the snow, which slowly
// fills the print again, and the Knight's capsule shadow darkens the shade at its feet. The
// pointer leads the Knight.
import { defineSketch, math, timeOfDay, vec3 } from '@null3d/engine';
import { createGroundMarks } from '../addons/ground-marks/index';
import { grounded, interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { sampleUrl } from '../lib/samples';
import { createSteps, earlierWalk, GAIT, knightCapsule } from './steps';
import { createYard } from './yard';

/** The Knight's file, and the accessories it hides: it carries one sword and one round shield. */
const KNIGHT = sampleUrl('sources/characters/kaykit-knight/Knight.glb');
const HIDDEN = ['1H_Sword_Offhand', '2H_Sword', 'Badge_Shield', 'Rectangle_Shield', 'Spike_Shield'];
/** The walk's radius, in meters. */
const RADIUS = 2.5;
/** The highest speed, in meters per second, and how fast the speed rises and falls. */
const TOP = 5;
const RATE = 0.4;
/** A led walk's speed for each meter left to walk, up to the highest speed. */
const EAGERNESS = 1.5;
/** The room that the Knight keeps from the middle of the yard's plinth, in meters. */
const PLINTH = 1.35;
/** Seconds between two sword swings. */
const SWING_EVERY = 4;
const SWING = '1H_Melee_Attack_Chop';
/** Frozen options are read once, so starting a swing allocates nothing. */
const SWING_OPTIONS = Object.freeze({ layer: 1, fade: 0.15, loop: false });
const FADE_OUT = Object.freeze({ fade: 0.25 });
/** A winter afternoon: the sun is low at the front left. */
const DAY = { model: 'physical', noonSide: 'south', heading: 0.75 } as const;
const HOUR = 15.9;
/** How much brighter than the day's own exposure. Snow sends back most of its light. */
const BRIGHT = 1.6;
/** How much shallower a print gets each second, in meters: a minute and a half fills it. */
const FILL = 0.0006;

export default defineSketch(async (ctx) => {
	const { scene, assets, post, time } = ctx;
	reportLoading(ctx);
	const day = timeOfDay(HOUR, DAY);
	scene.setBackground({
		atmosphere: { ...day.atmosphere, cloudCoverage: 0.35, aerialPerspective: 1 },
	});
	const skyLight = assets.skyEnvironment();
	// No fog color, so the haze beyond the keep takes the sky's color.
	scene.setFog({ density: 0.008, sunGlow: 0.5 });
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 45, angularSize: 0.0093 },
	});
	post.set({
		exposure: day.exposure * BRIGHT,
		ao: { radius: 0.5 },
		localExposure: {},
		bloom: { intensity: 0.12, threshold: 1 },
		vignette: { intensity: 0.35 },
		sharpen: 0.3,
	});

	const camera = scene.createPerspectiveCamera({ fov: 45, far: 900, position: [0.6, 2.2, 7.4] });
	camera.lookAt(0, 0.7, 0);
	scene.setActiveCamera(camera);
	const limits = { minDistance: 3, ...grounded(20) };
	const lead = { groundY: 0, bounds: [-5.6, 0, -5.6, 5.6, 0, 5.6] } as const;
	const view = interact(ctx, camera, { target: [0, 0.7, 0], ...limits, ...lead });
	const marks = createGroundMarks(ctx, {
		size: 16,
		texels: 1024,
		heal: FILL,
		start: earlierWalk(RADIUS),
	});
	const [yard, knight] = await Promise.all([
		createYard(ctx, camera, marks),
		assets.loadGltf(KNIGHT),
	]);
	const walker = scene.instantiate(knight, { dynamic: true, castShadows: true });
	for (const name of HIDDEN) walker.find(name)?.setVisible(false);
	const animator = walker.animator();
	animator.playBlend(Object.fromEntries(GAIT.map(({ clip, speed }) => [clip, speed])));
	const steps = createSteps(marks);
	animator.setLayerMask(1, 'spine');
	animator.onEvent('finished', (event) => {
		if (event.clip === SWING) animator.stop(SWING, FADE_OUT);
	});

	// The Knight's place on the circle, and its led walk: where it is, the way it faces, its speed.
	const [at, led] = [vec3.create(), vec3.create()];
	const capsule = new Float32Array(7);
	let [heading, pace, swings] = [0, 0, 0];
	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			// The speed eases between 0 and TOP. The distance walked is its integral, so every frame
			// at the same time puts the Knight in the same place.
			const t = time.now;
			const speed = (TOP / 2) * (1 - Math.cos(RATE * t));
			const angle = ((TOP / 2) * (t - Math.sin(RATE * t) / RATE)) / RADIUS;
			vec3.set(at, Math.cos(angle) * RADIUS, 0, -Math.sin(angle) * RADIUS);
			view.update(dt);
			const { point, steering } = view;
			if (steering === 0) {
				// A led walk starts from the Knight's place on the circle. The Knight faces +Z.
				vec3.copy(led, at);
				heading = angle + Math.PI;
				pace = speed;
			} else {
				const [dx, dz] = [point[0] - led[0], point[2] - led[2]];
				const left = Math.hypot(dx, dz);
				pace = Math.min(TOP, left * EAGERNESS);
				if (left > 0.1) {
					heading = Math.atan2(dx, dz);
					const step = (pace * dt) / left;
					led[0] += dx * step;
					led[2] += dz * step;
					// The plinth in the middle turns the Knight aside.
					const away = Math.max(Math.hypot(led[0], led[2]), 1e-3);
					const push = Math.max(PLINTH / away, 1);
					led[0] *= push;
					led[2] *= push;
				}
			}
			// Blend from the circle to the led walk, turning the shorter way.
			const turn = heading - angle - Math.PI;
			const shorter = turn - Math.round(turn / (2 * Math.PI)) * 2 * Math.PI;
			vec3.lerp(at, at, led, steering);
			walker.setPosition(at[0], at[1], at[2]);
			knightCapsule(at, capsule);
			scene.setCapsuleShadows(capsule, 1);
			const [faces, gait] = [
				angle + Math.PI + shorter * steering,
				math.lerp(speed, pace, steering),
			];
			walker.setRotationEuler(0, faces, 0);
			animator.setBlend(gait);
			steps.step(dt, gait, at[0], at[2], faces);
			marks.update(dt, yard.snow);
			yard.update();
			if (Math.floor(t / SWING_EVERY) > swings) {
				swings = Math.floor(t / SWING_EVERY);
				animator.play(SWING, SWING_OPTIONS);
			}
		},
	};
});
