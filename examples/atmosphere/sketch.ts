// Atmosphere: a day passes over a valley of ridges in a minute, under the physical sky. The air
// scatters the sun's light by Rayleigh and Mie, so the sky turns from deep blue at noon to gold and
// rose at sunset, and the earth's shadow rises in the east. The same air hazes each ridge by its
// distance, bluer and paler the farther it lies, and warm toward the sun. timeOfDay gives the sun,
// the moon and the stars, and the sky's environment lights the valley and shows in the lake. Pines
// made in code at four levels of detail stand in groves on the valley's floor. At night the moon
// lights the air and the stars come out.
import {
	defineSketch,
	emptyTimeOfDay,
	math,
	type TimeOfDayOptions,
	timeOfDay,
} from '@null3d/engine';
import { dayClock, followDay } from '../lib/day';
import { interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { heightAt, LAKE, valley } from './valley';

/** How the day passes: its slower dusk puts the start at about 17:15. */
const DAY = { seconds: 60, start: 16 / 24, linger: 0.75 };
/** `?hour=` on the sketch's address holds one hour, for a picture of it. */
const HELD = Number(new URL(import.meta.url).searchParams.get('hour'));
/** The sun's path turned about +Y, so that the evening sun lights the ridges from the right. */
const HEADING = -2.63;
/**
 * How much brighter than each hour's own exposure: by day, at dusk and dawn, and under the moon. An eye
 * that has got used to the dark sees the ridges by moonlight.
 */
const [NOON, DUSK, NIGHT] = [1.5, 2.2, 5];
/** The hours over which the last light goes, counted from midday. */
const GONE = [6.2, 7.6] as const;
/** Where the camera stands and looks. */
const EYE = [0, 230, 5200] as const;
const TARGET = [0, 300, 0] as const;

export default defineSketch(async (ctx) => {
	const { scene, assets, post, time, quality } = ctx;
	reportLoading(ctx);
	// The flat cloud layer draws the evening sky without the volumetric march, which costs more than
	// the whole frame's budget at this size; the air, the haze and the ridges stay as they are.
	quality.set({ cloudSteps: 0 });
	// The air of a clear evening: a little haze, high clouds, and twice the real air between the
	// camera and the land, so that the ridges fade in fewer kilometres.
	const air = { haze: 1.2, cloudCoverage: 0.32, cloudElevation: 0.8, aerialPerspective: 2 };
	// The day's settings, which each frame's call fills in place, and the sky's, which the frame's
	// numbers go into: a day that passes makes no garbage. A call with no `out` would make an
	// object tree in every frame.
	const day = emptyTimeOfDay();
	const dayOptions: TimeOfDayOptions = { heading: HEADING, model: 'physical' };
	const sky = {
		...air,
		sunPosition: day.atmosphere.sunPosition,
		moonPosition: day.atmosphere.moonPosition,
		sunIntensity: 0,
		moonIntensity: 0,
		stars: 0,
		time: 0,
	};
	const environment = await assets.skyEnvironment();
	scene.setEnvironment(environment);
	const finish = {
		exposure: 1,
		bloom: { intensity: 0.2, threshold: 1 },
		localExposure: {},
		vignette: { intensity: 0.35 },
	};
	const sun = scene.createDirectionalLight({
		castShadows: true,
		shadow: { distance: 3000, angularSize: 0.0093 },
	});
	const camera = scene.createPerspectiveCamera({ fov: 42, near: 2, far: 60000, position: EYE });
	camera.lookAt(...TARGET);
	scene.setActiveCamera(camera);
	// The pointer points at an upright plane across the valley: left is morning, right evening.
	const view = interact(ctx, camera, {
		target: TARGET,
		planeZ: 0,
		floor: (x, z) => Math.max(heightAt(x, z), LAKE) + 30,
		maxTargetRadius: 6000,
		bounds: [-6e3, -1e4, -1, 6e3, 1e4, 1],
	});

	const live = await valley(ctx, camera);

	return {
		onUpdate(dt) {
			live.update();
			view.update(dt);
			// The pointer picks an hour from 4:00 at the left to 20:00 at the right.
			const clock = HELD || dayClock(time.now, DAY);
			const hour = math.lerp(clock, 12 + view.point[0] * 1.3e-3, view.steering);
			timeOfDay(hour, dayOptions, day);
			sky.sunIntensity = day.atmosphere.sunIntensity;
			sky.moonIntensity = day.atmosphere.moonIntensity;
			sky.stars = day.atmosphere.stars;
			sky.time = time.now;
			scene.setBackground({ atmosphere: sky });
			followDay(sun, day);
			const away = Math.abs(hour - 12);
			const night = math.smoothstep(away, GONE[0], GONE[1]);
			const low = math.smoothstep(away, 3.5, 5.8);
			finish.exposure = day.exposure * math.lerp(math.lerp(NOON, DUSK, low), NIGHT, night);
			post.set(finish);
		},
	};
});
