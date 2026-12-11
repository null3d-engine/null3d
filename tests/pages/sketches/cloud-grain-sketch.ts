// The sky of a report of grain at the soft edges of distant clouds: the physical sky's volumetric
// clouds at 32 steps, a sun just below the horizon, ACES at a low exposure, fog that the sky takes
// half of, and bloom and sharpening on. The camera looks toward the sun from 3 to 20 degrees above
// the horizon, where the clouds' edges stood thinnest and the grain showed most. One unit is an
// inch. `?clouds=off` draws the same sky without clouds, which marks where the clouds stand, and
// `?scale=` fixes the render scale, 1 unless it is given. The
// page's 'clouds' message turns the clouds on or off, and its 'turn' message starts or stops a slow
// sweep of the camera's heading, which keeps the cloud march running for a timing. A 'turn' of a
// number of frames sweeps for those frames and then holds the view where the sweep stopped.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const clouds = params.get('clouds') !== 'off';
const scale = Number(params.get('scale') ?? 1);

/** The camera's height above the ground, in inches. */
const EYE = 60;
/** The view's middle, in degrees above the horizon. */
const PITCH = 11.5;

/** The sweep's widest turn to each side of the sun, in radians, and its turn per frame. */
const SWEEP = 0.06;
const SWEEP_STEP = 0.002;

export default defineSketch(({ scene, quality, post, page }) => {
	const sun: [number, number, number] = [0.1444, -0.0272, 0.9892];
	const heading = Math.atan2(sun[0], sun[2]);
	const rise = Math.tan((PITCH * Math.PI) / 180);
	const camera = scene.createPerspectiveCamera({ fov: 22, near: 1, far: 5000 });
	const aim = (turn: number) => {
		camera.setPosition(0, EYE, 0);
		camera.lookAt(Math.sin(heading + turn), EYE + rise, Math.cos(heading + turn));
	};
	aim(0);
	scene.setActiveCamera(camera);
	const sky = (coverage: number) =>
		scene.setBackground(
			{
				atmosphere: {
					sunPosition: sun,
					sunIntensity: 6,
					rayleigh: 2,
					haze: 1.8,
					cloudCoverage: coverage,
					cloudDensity: 0.22,
					cloudElevation: 0.55,
					cloudScale: 0.00015,
					cloudSpeed: 0,
					time: 0,
					showSunDisc: false,
					metersPerUnit: 0.0254,
					aerialPerspective: 0,
				},
			},
			{ intensity: 20 },
		);
	sky(clouds ? 0.32 : 0);
	scene.setFog({ color: '#c9d3dc', density: 0.0002, background: 0.5 });
	quality.set({ minRenderScale: scale, maxRenderScale: scale, cloudSteps: 32 });
	post.set({
		toneMapping: 'aces',
		exposure: 0.42,
		bloom: { intensity: 0.05, threshold: 1 },
		sharpen: 0.3,
	});
	let sweeping = false;
	let frame = 0;
	let frames = Number.POSITIVE_INFINITY;
	page.onMessage((message, data) => {
		if (message === 'clouds') sky(data ? 0.32 : 0);
		if (message === 'turn') {
			sweeping = data === true || typeof data === 'number';
			frames = typeof data === 'number' ? data : Number.POSITIVE_INFINITY;
			frame = 0;
			if (!sweeping) aim(0);
		}
	});
	return {
		onUpdate() {
			if (!sweeping || frame >= frames) return;
			frame++;
			// A triangle wave: the heading sweeps from one side of the sun to the other and back.
			const span = (4 * SWEEP) / SWEEP_STEP;
			const at = (frame % span) * SWEEP_STEP;
			aim(at < 2 * SWEEP ? at - SWEEP : 3 * SWEEP - at);
		},
	};
});
