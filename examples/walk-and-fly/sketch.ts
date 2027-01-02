// First-person and fly controls: a walk through a ruined temple at golden hour. A scripted walk
// goes up the aisle and back until the user's first key, click or drag. Then first-person controls
// take the camera from where the walk left it: the keys walk, a drag looks, and a click asks the
// page for the pointer lock, so the mouse looks as in a game. Space switches to fly controls, which
// move along the camera's own axes and roll, and back. At High and Ultra the braziers' lights throw
// soft, flickering shadows across the stone. The temple is in temple.ts.
import { createFirstPersonControls, createFlyControls } from '@null3d/controls';
import { defineSketch, math, quat, timeOfDay, vec3 } from '@null3d/engine';
import { createFire } from '../lib/fire';
import { reportLoading } from '../lib/progress';
import { BRAZIERS, createTemple, FLOOR } from './temple';

/** The eye's height over the temple's floor. */
const EYE = FLOOR + 1.7;
/** Seconds that the scripted walk takes up the aisle and back. */
const WALK = 48;
/** How much brighter than the day's own exposure. */
const BRIGHT = 2.3;
/** The keys that hand the camera from the scripted walk to the controls. */
const KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'Space'];
const WALKING = { movementSpeed: 3, lookSpeed: 0.1, enabled: false };
const FLYING = { movementSpeed: 8, rollSpeed: 0.5, dragToLook: true, enabled: false };

export default defineSketch(async (ctx) => {
	const { scene, assets, post, input, time, page } = ctx;
	reportLoading(ctx);
	const day = timeOfDay(17.1, { heading: 0.3, model: 'physical' });
	scene.setBackground({ atmosphere: { ...day.atmosphere, cloudCoverage: 0.35 } });
	const skyLight = assets.skyEnvironment();
	scene.setFog({
		color: day.fog.color,
		density: 0.01,
		sunGlow: day.fog.sunGlow,
		volumetric: { intensity: 2, anisotropy: 0.7, distance: 45 },
	});
	post.set({
		exposure: day.exposure * BRIGHT,
		bloom: { intensity: 0.18, threshold: 1 },
		ao: { radius: 0.5 },
		localExposure: {},
		vignette: { intensity: 0.35 },
		sharpen: 0.3,
	});
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 60, angularSize: 0.0093 },
	});
	const camera = scene.createPerspectiveCamera({ fov: 60, near: 0.08, far: 1500 });
	scene.setActiveCamera(camera);
	const temple = await createTemple(ctx, camera);
	const fires = await Promise.all(
		BRAZIERS.map(([x, z]) =>
			createFire(ctx, {
				at: [x, FLOOR + 1, z],
				radius: 0.17,
				color: '#ffa35c',
				intensity: 0.9,
				range: 9,
				castShadows: true,
			}),
		),
	);

	const walk = createFirstPersonControls(ctx, camera, WALKING);
	const fly = createFlyControls(ctx, camera, FLYING);
	const [eye, ahead, turn] = [vec3.create(), vec3.create(), quat.create()];
	let flying = false;
	scene.setEnvironment(await skyLight);
	return {
		onUpdate(dt) {
			const { pointer } = input;
			const t = time.now;
			temple.update();
			for (const fire of fires) fire.flicker(t);
			if (!walk.enabled && !fly.enabled) {
				// The scripted walk: up the aisle and back, turning at each end, glancing from side
				// to side, with a slight bob of the head.
				const phase = (2 * Math.PI * t) / WALK + 0.6;
				const back = math.smoothstep(-Math.sin(phase), -0.25, 0.25);
				const yaw = Math.PI * back + 0.35 * Math.sin(t * 0.4);
				const z = 3 + 10 * Math.cos(phase);
				vec3.set(eye, 0.6 * Math.sin(t * 0.3), EYE + 0.03 * Math.sin(t * 6), z);
				vec3.set(ahead, eye[0] - Math.sin(yaw), eye[1] - 0.08, eye[2] - Math.cos(yaw));
				camera.setPosition(eye[0], eye[1], eye[2]);
				camera.lookAt(ahead[0], ahead[1], ahead[2]);
				// The user's first key, click, drag or touch hands the camera to the controls.
				let moved = pointer.buttons !== 0 || pointer.locked || input.touches.length > 0;
				for (const key of KEYS) moved ||= input.isDown(key);
				if (moved) walk.lookAt(ahead[0], ahead[1], ahead[2]);
				walk.enabled = moved;
				return;
			}
			if (input.wasPressed('Space')) {
				flying = !flying;
				page.post('toast', `Camera: ${flying ? 'flying' : 'walking'}`);
				[fly.enabled, walk.enabled] = [flying, !flying];
				// Walking takes the view's direction from the camera, and drops the roll.
				camera.getRotation(turn);
				camera.getPosition(eye);
				vec3.add(ahead, eye, vec3.transformQuat(ahead, [0, 0, -1], turn));
				if (!flying) walk.lookAt(ahead[0], ahead[1], ahead[2]);
			}
			if (flying && pointer.locked) {
				// Fly controls steer by the pointer's place, which a lock holds still: the mouse
				// turns the camera about its own axes instead.
				camera.getRotation(turn);
				quat.rotateY(turn, turn, -pointer.dx * 0.002);
				quat.rotateX(turn, turn, -pointer.dy * 0.002);
				camera.setRotation(turn[0], turn[1], turn[2], turn[3]);
			}
			(flying ? fly : walk).update(dt);
			// Walking keeps the eye at its height over the floor.
			camera.getPosition(eye);
			if (!flying) camera.setPosition(eye[0], math.damp(eye[1], EYE, 6, dt), eye[2]);
		},
		onLateUpdate() {
			for (const fire of fires) fire.update();
		},
	};
});
