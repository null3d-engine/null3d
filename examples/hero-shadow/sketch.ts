// A hero shadow: a car drives round a sandy yard in the low evening sun. The sun's cascades
// hold the long shadows of the boulders and the trees at a few centimeters per texel, while the
// car's own shadow map fits it tightly and holds its shadow several times finer. The quality preset
// chooses the tile's size, and this page may name one with `?heroTile=`. Every 3 seconds the car's
// hero shadow turns off and on again, so the difference shows. The tires press tracks into the sand.
import { defineSketch, math, timeOfDay } from '@null3d/engine';
import { createGroundMarks } from '../addons/ground-marks/index';
import { grounded, interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { createCar, TIRES } from './car';
import { createYard } from './yard';

/** The seconds of each half cycle of the hero's shadow turning off and on. */
const CYCLE = 3;
/** The hour of the light, a low sun before sunset, and the sun's heading across the yard. */
const DAY = { model: 'physical', noonSide: 'south', heading: -1.1 } as const;
const HOUR = 17.1;
/** How much brighter than the day's own exposure. */
const BRIGHT = 1.9;
/** The ring that the car drives, in meters, its speed in meters per second, and where it starts. */
const RING = 6;
const SPEED = 2.1;
const START = 2.4;
/** A tire's track: half its width and its depth, in meters. */
const TRACK = { radius: 0.09, depth: 0.032 } as const;
/** The radii of the four tires' tracks. An axle's ends turn a little outside the car's own ring. */
const TRACKS = TIRES.map(([along, side]) => Math.hypot(RING + side, along));
/** The hero tile size that the image tests name (`?heroTile=`), or 0 for the preset's default. */
const TILE = Number(new URL(import.meta.url).searchParams.get('heroTile')) as
	| 0
	| 1024
	| 2048
	| 4096;

export default defineSketch(async (ctx) => {
	const { scene, assets, post, time } = ctx;
	reportLoading(ctx);
	const day = timeOfDay(HOUR, DAY);
	scene.setBackground({ atmosphere: { ...day.atmosphere, cloudCoverage: 0.3 } });
	const skyLight = assets.skyEnvironment();
	// No fog color, so the haze over the far hills takes the sky's color.
	scene.setFog({ density: 0.004, sunGlow: 0.6 });
	const sun = scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 60, angularSize: 0.0093, ...(TILE ? { heroTileSize: TILE } : {}) },
	});
	post.set({
		exposure: day.exposure * BRIGHT,
		ao: { radius: 0.5 },
		localExposure: {},
		bloom: { intensity: 0.1, threshold: 1 },
		vignette: { intensity: 0.35 },
		sharpen: 0.3,
	});

	// The camera stands inside the ring and turns with the car, so the shadow crosses the view.
	const { width, height } = ctx.engine.viewport;
	const camera = scene.createPerspectiveCamera({
		fov: width < height ? 62 : 40,
		near: 0.05,
		far: 1500,
	});
	scene.setActiveCamera(camera);
	// The car has gone round before: its earlier laps lie in the sand from the start.
	const marks = createGroundMarks(ctx, {
		size: 15,
		texels: 1024,
		start(x, z) {
			const out = Math.hypot(x, z);
			if (Math.abs(out - RING) > 1.1) return 0;
			let off = 9;
			for (const track of TRACKS) off = Math.min(off, Math.abs(out - track) / TRACK.radius);
			const rib = Math.abs(((Math.atan2(x, z) * RING) / 0.055) % 1) > 0.4 ? 1 : 0.6;
			if (off < 1) return TRACK.depth * rib * math.smoothstep(1 - off, 0, 0.3);
			return off < 1.8 ? -0.3 * TRACK.depth * math.smoothstep(1.8 - off, 0, 0.65) : 0;
		},
	});
	const car = createCar(ctx);
	const yard = await createYard(ctx, camera, marks);
	const environment = await skyLight;
	scene.setEnvironment(environment);

	const target: [number, number, number] = [0, 0.3, 0];
	const view = interact(ctx, camera, { target, ...grounded(30) });

	/** Puts the car where it stands after a way along the ring, with its tires in the sand. */
	const drive = (way: number) => {
		const angle = START + way / RING;
		const [s, c] = [Math.sin(angle), Math.cos(angle)];
		// It drives against the clock seen from above, so its nose looks along the ring.
		car.root.setPosition(s * RING, -0.02, c * RING);
		car.root.setRotationEuler(0, angle, 0);
		car.roll(way);
		for (let k = 0; k < TIRES.length; k++) {
			const [along, side] = TIRES[k] as (typeof TIRES)[number];
			const out = RING + side;
			marks.roll(k, s * out + c * along, c * out - s * along, TRACK);
		}
		if (view.userCamera) return;
		camera.setPosition(-s * 0.4 - c * 2.6, 1.75, -c * 0.4 + s * 2.6);
		target[0] = s * RING * 0.8;
		target[2] = c * RING * 0.8;
		camera.lookAt(...target);
	};

	// The hero shadow starts on, so the picture holds with it: the first half of each cycle draws
	// the car's own tile, and the second half turns it back to the cascades.
	let shown = true;
	sun.setShadow({ hero: car.hero });
	return {
		onUpdate(dt) {
			drive(time.now * SPEED);
			marks.update(dt, yard.sand);
			yard.update();
			view.update(dt);
			const wanted = Math.floor(time.now / CYCLE) % 2 === 0;
			if (wanted !== shown) {
				shown = wanted;
				sun.setShadow({ hero: wanted ? car.hero : null });
			}
		},
	};
});
