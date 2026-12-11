// The sky of a report of grain at the soft edges of distant clouds: the physical sky's volumetric
// clouds at 32 steps, a sun just below the horizon, ACES at a low exposure, fog that the sky takes
// half of, and bloom and sharpening on. The camera looks toward the sun from 3 to 20 degrees above
// the horizon, where the clouds' edges stood thinnest and the grain showed most. One unit is an
// inch. `?clouds=off` draws the same sky without clouds, which marks where the clouds stand, and
// `?scale=` fixes the render scale, 1 unless it is given. `?cover=` stands a dark wall in front
// of the camera over that share of the view's width, as buildings would, so a timing sees the
// clouds behind scenery. The page's 'clouds' message turns the clouds on or off, and its 'turn'
// message starts or stops a slow sweep of the camera's heading, which keeps the cloud march
// running for a timing. A 'turn' of a number of frames sweeps for those frames and then holds the
// view where the sweep stopped. The 'drift' message moves the clouds at the default cloud speed,
// as a sketch that sets the sky's time in every frame does, while the camera holds still: true
// drifts on and on, false stops and puts the clouds back, and a number of frames drifts forward for
// a quarter of them, back for half and forward again, and stops where it started. `?drift-rate=`
// scales the time that each frame adds, 1 for a frame of 60 per second.
import { defineSketch } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;
const clouds = params.get('clouds') !== 'off';
const scale = Number(params.get('scale') ?? 1);
const cover = Number(params.get('cover') ?? 0);

/** The camera's height above the ground, in inches. */
const EYE = 60;
/** The view's middle, in degrees above the horizon. */
const PITCH = 11.5;

/** The sweep's widest turn to each side of the sun, in radians, and its turn per frame. */
const SWEEP = 0.06;
const SWEEP_STEP = 0.002;

/** How far the wall of `?cover=` stands from the camera, in inches. */
const WALL = 1000;

/** The engine's default cloud speed, which the drift moves the clouds at. */
const CLOUD_SPEED = 0.00002;
/** The sky time that each frame of the drift adds, in seconds. */
const DRIFT_STEP = Number(params.get('drift-rate') ?? 1) / 60;

export default defineSketch(({ scene, geometry, materials, quality, post, page }) => {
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
	if (cover > 0) {
		// The view's half width at the wall, for a 16:9 canvas, and room for the sweep each way.
		const half = WALL * Math.tan((22 * Math.PI) / 360) * (16 / 9);
		const room = WALL * SWEEP;
		const width = 2 * half * cover + room;
		const across = -half + half * cover - room / 2;
		const wall = scene.createMesh({
			mesh: geometry.box({ width, height: WALL, depth: 10 }),
			material: materials.standard({ color: '#3a3632', roughness: 0.9 }),
		});
		wall.setPosition(
			Math.sin(heading) * WALL + Math.cos(heading) * across,
			EYE + WALL * rise,
			Math.cos(heading) * WALL - Math.sin(heading) * across,
		);
		wall.setRotationEuler(0, heading, 0);
	}
	let coverage = clouds ? 0.32 : 0;
	let skyTime = 0;
	const sky = () =>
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
					cloudSpeed: CLOUD_SPEED,
					time: skyTime,
					showSunDisc: false,
					metersPerUnit: 0.0254,
					aerialPerspective: 0,
				},
			},
			{ intensity: 20 },
		);
	sky();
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
	let drifting: 'off' | 'on' | 'sweep' = 'off';
	let driftFrame = 0;
	let driftFrames = 0;
	page.onMessage((message, data) => {
		if (message === 'clouds') {
			coverage = data ? 0.32 : 0;
			sky();
		}
		if (message === 'turn') {
			sweeping = data === true || typeof data === 'number';
			frames = typeof data === 'number' ? data : Number.POSITIVE_INFINITY;
			frame = 0;
			if (!sweeping) aim(0);
		}
		if (message === 'drift') {
			drifting = data === true ? 'on' : typeof data === 'number' ? 'sweep' : 'off';
			driftFrames = typeof data === 'number' ? data : 0;
			driftFrame = 0;
			skyTime = 0;
			sky();
		}
	});
	return {
		onUpdate() {
			if (drifting === 'on') {
				skyTime += DRIFT_STEP;
				sky();
			} else if (drifting === 'sweep' && driftFrame < driftFrames) {
				driftFrame++;
				// A triangle wave: the time runs forward for a quarter of the frames, back past the
				// start for half of them, and forward to the start again, one step in each frame.
				const at = driftFrame / driftFrames;
				skyTime = (at < 0.25 ? at : at < 0.75 ? 0.5 - at : at - 1) * driftFrames * DRIFT_STEP;
				sky();
			}
			if (!sweeping || frame >= frames) return;
			frame++;
			// A triangle wave: the heading sweeps from one side of the sun to the other and back.
			const span = (4 * SWEEP) / SWEEP_STEP;
			const at = (frame % span) * SWEEP_STEP;
			aim(at < 2 * SWEEP ? at - SWEEP : 3 * SWEEP - at);
		},
	};
});
