// Layered clouds whose light a rough march gets wrong. `?scene=` picks one: `rim`, the default, looks
// toward a sun on the horizon, whose light skims the bases of the clouds; `deck` looks up at a dense low
// deck at noon, whose base is an even gray; and `horizon` looks from the ground at clouds that a sun on
// the horizon lights from below.
import { type CloudLayer, defineSketch, timeOfDay } from '@null3d/engine';

const params = new URL(import.meta.url).searchParams;

interface View {
	hour: number;
	/** The way that the camera looks over the horizon, in degrees, and its height in meters. */
	pitch: number;
	height: number;
	fov: number;
	/** The factor of the day's exposure. */
	open: number;
	toneMapping: 'agx' | 'none';
	layer: CloudLayer;
}

const VIEWS: Record<string, View> = {
	rim: {
		hour: 18,
		pitch: 14,
		height: 40,
		fov: 50,
		open: 1.6,
		toneMapping: 'agx',
		layer: {
			kind: 'cumulus',
			base: 1000,
			thickness: 500,
			coverage: 0.45,
			top: 2600,
			towers: Number(params.get('towers') ?? 0),
		},
	},
	deck: {
		hour: 12,
		pitch: 20,
		height: 0,
		fov: 40,
		open: 0.6,
		toneMapping: 'none',
		layer: { kind: 'stratocumulus', coverage: 0.8, density: 2 },
	},
	horizon: {
		hour: 18,
		pitch: 15,
		height: 0,
		fov: 40,
		open: 0.6,
		toneMapping: 'none',
		layer: { kind: 'cumulus', coverage: 0.55, towers: 0 },
	},
};

export default defineSketch(({ scene, post, quality }) => {
	quality.set({ physicalSky: true });
	const view = VIEWS[params.get('scene') ?? 'rim'] as View;
	const { atmosphere, exposure } = timeOfDay(view.hour, { model: 'physical' });
	post.set({ exposure: exposure * view.open, toneMapping: view.toneMapping, bloom: false });
	const [x, , z] = atmosphere.sunPosition;
	const up = (view.pitch * Math.PI) / 180;
	const flat = Math.hypot(x, z);
	// The noon sun may stand straight up, where it gives no way to look.
	const [toX, toZ] = flat > 1e-6 ? [x / flat, z / flat] : [0, 1];
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: view.fov,
			position: [0, view.height, 0],
			target: [toX * Math.cos(up), view.height + Math.sin(up), toZ * Math.cos(up)],
		}),
	);
	const rim = view === VIEWS.rim;
	scene.setBackground({
		atmosphere: {
			...atmosphere,
			...(rim && { ozone: 1.6 }),
			stars: 0,
			clouds: {
				layers: [view.layer],
				...(rim
					? { wind: 6, windDirection: 60, definition: 0.65, seed: 7 }
					: { wind: 0, boil: 0, growth: 0, seed: 0 }),
			},
		},
	});
});
