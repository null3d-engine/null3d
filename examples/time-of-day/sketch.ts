// Time of day: a day passes over a lighthouse in 40 seconds. timeOfDay(hour) gives each hour's sky,
// sun or moon, fog and exposure. The sky's environment follows the sky, so every surface takes the
// hour's light. At dusk the windows and the lamp light up and its beams sweep the sea. The sun moves
// in every frame, and each frame's settings fill one object that the day reuses. The island is in
// island.ts.
import { defineSketch, emptyTimeOfDay, math, timeOfDay, vec3 } from '@null3d/engine';
import { dayClock, followDay } from '../lib/day';
import { grounded, interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { createIsland } from './island';

/** How the day passes: it starts at about 15:00. */
const DAY = { seconds: 40, start: 14 / 24, linger: 0.7 };
/** `?hour=` on the sketch's address holds one hour, for a picture of it. */
const HELD = Number(new URL(import.meta.url).searchParams.get('hour'));
/** The sun's path turned about +Y, so that it sets ahead of the camera, well right of the island. */
const PATH = { heading: -1.45, model: 'physical' } as const;
/** What the camera looks at, and the box that the pointed point stays in. */
const TARGET = [0, 9, 0] as const;
const BOUNDS = [-30, -100, -1, 30, 100, 1] as const;
/** How much brighter than each hour's own exposure: by day, and at night. */
const [BRIGHT, NIGHT] = [2.7, 4];

// The lamp's beams: light added to what lies behind, fading from the lamp and toward the edges.
const ADDED = { alphaMode: 'blend', blending: 'additive', depthWrite: false, fog: false } as const;
const beam = /* wgsl */ `
struct Uniforms { strength: f32 }
fn surface(input: SurfaceInput) -> Surface {
    var s = defaultSurface(input);
    s.baseColor = vec3f(0.0);
    s.reflection = vec4f(0.0, 0.0, 0.0, 1.0);
    let facing = abs(dot(input.normal, input.viewDirection));
    // The exposure changes a hundredfold over the day, and the beam keeps its place in the picture.
    s.emissive = vec3f(1.0, 0.85, 0.55) * material.strength * pow(input.uv.y, 4.0) * facing * facing
        / engine_frame.output.exposure;
    return s;
}
`;

export default defineSketch(async (ctx) => {
	const { scene, assets, materials, post, time } = ctx;
	reportLoading(ctx);
	const day = timeOfDay(15, PATH, emptyTimeOfDay());
	const sky = { atmosphere: { ...day.atmosphere, cloudCoverage: 0.35, aerialPerspective: 1 } };
	scene.setBackground(sky);
	const skyLight = assets.skyEnvironment();
	const finish = {
		exposure: 1,
		bloom: { intensity: 0.2, threshold: 1 },
		ao: { radius: 0.6 },
		localExposure: {},
		vignette: { intensity: 0.35 },
		sharpen: 0.25,
	};
	post.set(finish);
	const sun = scene.createDirectionalLight({
		castShadows: true,
		shadow: { distance: 190, angularSize: 0.0093 },
	});
	const camera = scene.createPerspectiveCamera({
		fov: 34,
		near: 0.5,
		far: 6000,
		position: [49, 12, 64],
	});
	camera.lookAt(...TARGET);
	scene.setActiveCamera(camera);
	// The pointer points at an upright plane through the lighthouse: left is morning, right evening.
	const view = interact(ctx, camera, {
		target: TARGET,
		planeZ: 0,
		bounds: BOUNDS,
		minDistance: 45,
		...grounded(240),
	});
	const glow = (color: string) => materials.standard({ color: '#202020', emissive: color });
	const [windows, lantern] = [glow('#ffb35c'), glow('#ffc66b')];
	const light = materials.shader({ wgsl: beam, uniforms: { strength: 0 }, ...ADDED });
	const island = await createIsland(ctx, camera, { lantern, windows, beam: light });
	const eye = vec3.create();
	camera.getPosition(eye);
	island.update(eye);
	await island.ready;
	const environment = await skyLight;
	scene.setEnvironment(environment);
	return {
		onUpdate(dt) {
			view.update(dt);
			camera.getPosition(eye);
			island.update(eye);
			// The pointer picks an hour from 4:00 at the left to 20:00 at the right. Lamps light at dusk.
			const clock = HELD || dayClock(time.now, DAY);
			const hour = math.lerp(clock, 12 + view.point[0] * 0.27, view.steering);
			const night = hour > 12 ? math.smoothstep(hour, 17.2, 19) : 1 - math.smoothstep(hour, 5.2, 7);
			timeOfDay(hour, PATH, day);
			finish.exposure = day.exposure * math.lerp(BRIGHT, NIGHT, night);
			post.set(finish);
			lantern.set({ emissiveIntensity: (0.3 + 9 * night) / finish.exposure });
			windows.set({ emissiveIntensity: (3.2 * night) / finish.exposure });
			light.set({ strength: 0.5 * night });
			island.beams.setRotationEuler(0, time.now * 0.9, 0);
			Object.assign(sky.atmosphere, day.atmosphere);
			scene.setBackground(sky);
			followDay(sun, day);
			// No fog color: the haze takes the hour's sky color, so the sea meets each hour's sky.
			scene.setFog({
				density: 0.0008,
				height: 0,
				heightFalloff: 0.05,
				sunGlow: day.fog.sunGlow,
			});
		},
	};
});
