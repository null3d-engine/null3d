// The homepage's sketch. It runs in the engine's sketch worker. The page sends the scroll
// position, the drag's offsets and the colour mode; the sketch eases toward them, places the
// camera, and updates each stage. The hero stage builds a plain version before the first frame, so
// the first frame waits for few pipelines. Right after it, the hero's rich parts build, with the
// lit fog, the bloom and the depth of field, and then the other stages. Each step stays hidden
// until its pipelines are ready.
import { defineSketch } from '@null3d/engine';
import { createSound, type Sound } from '@null3d/sound';
import { createPose, poseAt } from '../lib/pose.ts';
import { VIEW } from '../lib/types.ts';
import { clamp } from '../lib/util.ts';
import { isLite } from './lite.ts';
import { createSky } from './sky.ts';
import type { Frame, Stage, StageContext } from './stage.ts';
import { LATER_STAGES } from './stages/index.ts';
import { createHero } from './stages/hero.ts';
import { BEATS, BLOOM, BLUR, NARROW_PX, SHIFT_T, SHIFT_W, STOP, tallZoom, ZOOM_T } from './stops.ts';
import { generateLayout, type Layout } from './world.ts';

/** How long a stage's warm-up may take before the stage shows anyway. */
const WARM_UP_LIMIT_MS = 20_000;
/** The hero's slow turn, in radians per second, while the visitor rests on it. */
const IDLE_SPIN = 0.05;
/** The depth of field's aperture that blurs nothing that the camera sees. */
const NO_BLUR = 64;
/** The frames a second below which the lowest tier shows the posters instead. */
const SLOW_FPS = 12;
/** How long the frames must stay that slow before the posters replace the scene. */
const SLOW_SECONDS = 4;

/** What the page knows before the scene starts: the stop that the address names, and the mode. */
export interface StartData {
	/** The stop's key that the address names, or null for the top of the page. */
	stop: string | null;
	/** True for the day, false for the night. */
	day: boolean;
}

export default defineSketch<StartData>(async (ctx) => {
	const { scene, page, engine, preferences, post, assets, quality, data: start } = ctx;
	const n = BEATS.length;
	const camera = scene.createPerspectiveCamera({ fov: 40, near: 0.5, far: 40000, position: [40, 260, 40], target: [0, 240, 0] });
	scene.setActiveCamera(camera);

	// ---- What the page tells the sketch ---------------------------------------------------------
	const us = new Float32Array(BEATS.map((b) => b.wide));
	const target = new Float32Array(VIEW.length);
	target[VIEW.day] = start?.day === false ? 0 : 1;
	let placed = false;
	const tapAt = new Float32Array(2);
	let tapPending = false;
	const stages: Stage[] = [];

	page.onMessage((type, data) => {
		if (type === 'view') {
			target.set(data as Float32Array);
			if (!placed) {
				placed = true;
				view.set(target);
				page.post('placed');
			}
		} else if (type === 'beats') us.set(data as Float32Array);
		else if (type === 'tap') {
			tapAt.set(data as Float32Array);
			tapPending = true;
		} else if (type === 'poster') {
			// The governor stays out of a poster, which shows the preset's own settings. The lowest
			// tier is the governor's own state, so a poster of it keeps the governor.
			if (!ctx.quality.governor.lowest) void ctx.quality.set({ governor: false });
		} else if (type === 'stage') {
			const { name, type: kind, data: payload } = data as { name: string; type: string; data: unknown };
			for (const s of stages) if (s.name === name) s.message?.(kind, payload);
		}
	});

	// ---- Shared values ---------------------------------------------------------------------------
	// The fog reaches past the city, so the lamps at its streets and bridges light the air over it.
	const sky = await createSky(ctx, { volumetric: { intensity: 1, anisotropy: 0.6, distance: 1500 } });
	const store = assets.cache('null3d-site/scene', import.meta.url);
	const dev = import.meta.env.DEV;
	let layoutPromise: Promise<Layout> | null = null;
	let sound: Sound | null = null;
	/** The light level follows the preset check and the governor, which change during play. */
	const lite = () => isLite(engine.capabilities.tier, quality.preset, quality.governor.lowest);
	const sc: StageContext = {
		ctx,
		camera,
		sun: sky.sun,
		fog: sky.fog,
		get lite() {
			return lite();
		},
		layout: () => (layoutPromise ??= generateLayout()),
		async cached(key, make) {
			const found = dev ? undefined : await store.get(key);
			// The stored bytes can start at any offset of their buffer, and a typed array of wider
			// numbers needs an aligned start, so a hit comes back as a copy of its own.
			if (found) return found.slice();
			const made = await make();
			if (!dev) void store.put(key, made);
			return made;
		},
		sound: async () => (sound ??= createSound(ctx, { listener: camera })),
		shown: (name) => page.post('stage', name),
	};

	page.post('info', { preset: ctx.quality.preset, tier: engine.capabilities.tier, threaded: engine.capabilities.threaded, lite: lite() });
	const hero = await createHero(sc);
	hero.stage.show();
	stages.push(hero.stage);

	// After the first frame, the lit fog, the bloom and the depth of field turn on at nothing, and
	// the hero's rich parts build, so one warm-up builds all of their pipelines. Then the later
	// stages build, one at a time, each hidden until its pipelines are built. A stage that fails to
	// build is reported and left out, and the others still build. A warm-up that does not finish
	// in time shows the stage anyway, so one pipeline that never arrives cannot hold back the rest
	// of the scene.
	let rich = false;
	/** True once every stage has built, so a slow frame after it comes from the scene's cost. */
	let allBuilt = false;
	// The screen-space bounce light and the contact shadows wait for the rich step too, so the first
	// frame builds none of their passes. When the preset check lowers the preset, they stay off:
	// the lighter presets draw little of them, and the device has just missed its frame rate.
	const startPreset = quality.preset;
	const screenLight = { bounceRays: quality.settings.bounceRays, contactShadowSteps: quality.settings.contactShadowSteps };
	const noScreenLight = { bounceRays: 0, contactShadowSteps: 0 } as const;
	const deferScreenLight = screenLight.bounceRays > 0 || screenLight.contactShadowSteps > 0;
	if (deferScreenLight) {
		void quality.set(noScreenLight);
		quality.onChange((q) => {
			if (q.preset !== startPreset) void q.set(noScreenLight);
		});
	}
	void engine.firstFrame.then(async () => {
		rich = true;
		sky.letAirIn();
		post.set(richLook);
		if (deferScreenLight && quality.preset === startPreset) void quality.set(screenLight);
		const steps = [async () => hero.enrich, ...LATER_STAGES];
		for (const load of steps) {
			let stage: Stage;
			try {
				// A host can fail one download now and then, so a stage's code gets a second try.
				const make = await load().catch(() => load());
				stage = await make(sc);
			} catch (error) {
				page.post('error', `A stage failed to build: ${describe(error)}`);
				continue;
			}
			const ready = await Promise.race([
				scene.warmUp().then(
					() => true,
					(error: unknown) => {
						page.post('error', `The ${stage.name} stage's warm-up failed: ${describe(error)}`);
						return true;
					},
				),
				new Promise<false>((done) => setTimeout(() => done(false), WARM_UP_LIMIT_MS)),
			]);
			if (!ready) page.post('error', `The ${stage.name} stage's warm-up took longer than ${WARM_UP_LIMIT_MS / 1000} s.`);
			stage.show();
			stages.push(stage);
			sc.shown(stage.name);
		}
		allBuilt = true;
	});

	// ---- The frame ---------------------------------------------------------------------------------
	const view = new Float32Array(VIEW.length);
	view.set(target);
	// A stop in the address places the first frame on it, so a held frame needs no easing and a
	// poster shows the stop that the page asked for at once.
	if (start?.stop && start.stop in STOP) {
		view[VIEW.u] = BEATS[STOP[start.stop]].wide;
		target[VIEW.u] = view[VIEW.u];
		placed = true;
		page.post('placed');
	}
	const pose = createPose(n);
	const frame: Frame = {
		t: 0,
		dt: 0,
		u: 0,
		day: 1,
		hour: 0,
		pose,
		presence: pose.presence,
		eye: new Float32Array(3),
		reducedMotion: preferences.reducedMotion,
		narrow: false,
	};
	const dofSettings = { aperture: NO_BLUR, focusDistance: 50, maxBlur: 0.02 };
	const bloomSettings = { intensity: 0, threshold: 1.2, knee: 0.6 };
	const richLook = { dof: dofSettings, bloom: bloomSettings };
	const plainLook = { dof: false, bloom: false } as const;
	const eye = frame.eye;
	const ray = { origin: [0, 0, 0], direction: [0, 0, -1] };
	const rayOrigin = new Float32Array(3);
	const rayDirection = new Float32Array(3);
	let spin = 0;
	/** How long the frames have stayed slow, and whether the page has been told to show posters. */
	let slowFor = 0;
	let slowPosted = false;

	function placeCamera() {
		const { width, height } = engine.viewport;
		const aspect = width / Math.max(1, height);
		frame.narrow = width < NARROW_PX;
		const P = frame.presence;
		let sx = 0;
		let sy = 0;
		let zt = 0;
		let blur = 0;
		let bloom = 0;
		for (let i = 0; i < n; i++) {
			sx += P[i] * SHIFT_W[i];
			sy += P[i] * SHIFT_T[i];
			zt += P[i] * ZOOM_T[i];
			blur += P[i] * BLUR[i];
			bloom += P[i] * BLOOM[i];
		}
		// A tall screen widens the lens so the subject fits between the top bar and the cards.
		const zoom = tallZoom(aspect, zt);
		const tanHalf = Math.tan((pose.fov * Math.PI) / 360) / zoom;
		camera.setFov((Math.atan(tanHalf) * 360) / Math.PI);

		// The presets stop holds the camera still, so the preset bands line up with their stills.
		const free = 1 - P[STOP.presets];
		const yaw = pose.yaw + view[VIEW.yaw] * free + spin;
		const pitch = clamp(pose.pitch + view[VIEW.pitch] * free, -0.35, 1.5);
		const d = pose.dist;
		const f = pose.focus;
		eye[0] = f[0] + d * Math.cos(pitch) * Math.sin(yaw);
		eye[1] = f[1] + d * Math.sin(pitch);
		eye[2] = f[2] + d * Math.cos(pitch) * Math.cos(yaw);
		for (const stage of stages) stage.constrain?.(eye);

		// The subject sits beside the text: right of it on wide screens, above it on tall ones. The
		// lens shift moves the picture across the camera's view, so upright lines stay upright; the
		// two fractions are of the view's width and height, and half of each offset is either side
		// of its middle.
		const shiftX = frame.narrow ? 0 : 0.3 * sx;
		const shiftY = frame.narrow ? 0.56 * sy : 0.4 * P[STOP.speed];
		camera.setLensShift(-shiftX / 2, -shiftY / 2);
		camera.setPosition(eye[0], eye[1], eye[2]);
		camera.lookAt(f[0], f[1], f[2]);

		// The blur and the glow come in with the hero's rich look.
		blur *= hero.richness;
		dofSettings.focusDistance = d;
		dofSettings.aperture = blur > 0.01 ? 2.8 / blur : NO_BLUR;
		bloomSettings.intensity = bloom * hero.richness;
		post.set(rich ? richLook : plainLook);
	}

	return {
		onUpdate(dt) {
			const reduced = preferences.reducedMotion;
			frame.reducedMotion = reduced;
			frame.dt = reduced ? 0 : dt;
			frame.t += frame.dt;
			// A device whose frames stay this slow in the lowest tier shows the posters instead, once
			// every stage has built. A frame that is not slow starts the wait again.
			if (allBuilt && !reduced && quality.governor.lowest && !slowPosted) {
				slowFor = dt > 1 / SLOW_FPS ? slowFor + dt : 0;
				if (slowFor >= SLOW_SECONDS) {
					slowPosted = true;
					page.post('slow');
				}
			} else if (!quality.governor.lowest) slowFor = 0;
			// Closes 99.9% of the gap in a second, at any frame rate.
			const k = reduced ? 1 : 1 - 0.001 ** dt;
			for (let i = 0; i < VIEW.length; i++) {
				view[i] += (target[i] - view[i]) * k;
				if (Math.abs(target[i] - view[i]) < 0.0001) view[i] = target[i];
			}
			frame.u = view[VIEW.u];
			frame.day = view[VIEW.day];
			poseAt(BEATS, us, frame.u, pose);
			// The idle turn relaxes away as the visitor scrolls on.
			spin = reduced ? 0 : (spin + IDLE_SPIN * dt * frame.presence[STOP.hero]) * frame.presence[STOP.hero] ** 0.02;
			placeCamera();
			sky.update(frame, hero.richness);
			frame.hour = sky.hour;
			for (const stage of stages) stage.update?.(frame);
			if (tapPending) {
				tapPending = false;
				camera.screenToRay(tapAt[0], tapAt[1], ray);
				rayOrigin.set(ray.origin);
				rayDirection.set(ray.direction);
				for (const stage of stages) if (stage.tap?.(rayOrigin, rayDirection, frame)) break;
			}
		},
		onLateUpdate() {
			for (const stage of stages) stage.lateUpdate?.(frame);
			sound?.update();
		},
	};
});

/** A thrown value as one line of text, for the page's report. */
function describe(error: unknown): string {
	return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
