// Ocean: an open sea whose waves come from three bands of spectra, transformed on the GPU and read
// by one surface material. A wooden boat (boat.ts) rides the same heights, which `heightAt` gives the
// sketch. The camera circles it low over the swell in the evening sun: foam breaks on the crests, the
// sky and the sails mirror in the slopes, and the sun shines green through the tops of the waves.
import { defineSketch, timeOfDay } from '@null3d/engine';
import { createOcean } from '@null3d/water';
import { addressFlight } from '../lib/cinematic';
import { grounded, interact } from '../lib/interact';
import { reportLoading } from '../lib/progress';
import { createBoat } from './boat';

// A cost page spells one change at a time on the sketch's address: ?still holds the camera at one
// point of its circle, so a pair of pages can price what a moving view draws.
const params = new URL(import.meta.url).searchParams;
const STILL = params.has('still');
/** The camera's flight, when the page address gives one with `?route=`. */
const flight = addressFlight(params);
/** The hour of the day that lights the sea. `?hour=` sets another one, such as a low evening sun. */
const HOUR = Number(params.get('hour')) || 16.75;

/** Where the camera starts on its circle: toward the sun, a little to one side. */
const START = 1.72;

export default defineSketch(async (ctx) => {
	const { scene, assets, post, time } = ctx;
	reportLoading(ctx);
	const day = timeOfDay(HOUR, { heading: -2, model: 'physical' });
	scene.setBackground({
		atmosphere: { ...day.atmosphere, cloudCoverage: 0.42, aerialPerspective: 2 },
	});
	scene.setEnvironment(await assets.skyEnvironment());
	// No fog color, so the far sea fades into the sky's own color and the horizon meets the sky.
	scene.setFog({ density: 0.0007, sunGlow: day.fog.sunGlow });
	post.set({
		exposure: day.exposure * 1.7,
		ao: { radius: 0.4 },
		localExposure: {},
		bloom: { intensity: 0.16, threshold: 1 },
		vignette: { intensity: 0.35 },
		sharpen: 0.3,
	});
	scene.createDirectionalLight({
		...day.light,
		castShadows: true,
		shadow: { distance: 70, angularSize: 0.0093 },
	});
	const target = [0, 3.2, 0] as const;
	const camera = scene.createPerspectiveCamera({
		fov: 46,
		near: 0.2,
		far: 5000,
		position: [0, 4, 20],
		target,
	});
	scene.setActiveCamera(camera);
	const view = interact(ctx, camera, {
		target,
		minDistance: 6,
		...grounded(120),
		maxPolarAngle: 1.62,
		floor: () => 2.2,
	});
	const ocean = createOcean(ctx, {
		camera,
		// A fresh evening breeze: a long swell, steep wind waves, and chop that breaks into foam.
		bands: [
			{ tile: 420, height: 1.9, wind: 11, direction: 0.6, seed: 1 },
			{ tile: 96, height: 1.25, wind: 9, direction: 0.8, seed: 2 },
			{ tile: 24, height: 0.62, wind: 6, direction: 1.1, seed: 3 },
		],
		foam: 0.42,
		glow: 0.32,
		body: { color: [0.016, 0.046, 0.066], distance: 1.4 },
		material: { attenuationColor: '#2f8fa8', attenuationDistance: 2.5 },
	});
	const boat = createBoat(ctx, ocean, 0.9);
	return {
		onUpdate(dt) {
			const angle = STILL ? 1.57 : START + time.now * 0.045;
			if (flight) flight(time.now, camera);
			else if (!view.userCamera) {
				const [far, wave] = [21 + 4 * Math.sin(time.now * 0.13), Math.sin(time.now * 0.21)];
				camera.setPosition(Math.cos(angle) * far, 3.6 + 1.2 * wave, Math.sin(angle) * far);
				camera.lookAt(...target);
			}
			view.update(dt);
			ocean.update();
			boat.update(dt);
		},
	};
});
