// A layer of clouds whose light a rough march gets wrong, seen from the ground. `?scene=deck` looks
// up at a dense low deck at noon, whose base is an even gray, and `?scene=horizon` at clouds that a
// sun on the horizon lights from below.
import { type CloudLayer, defineSketch, timeOfDay } from '@null3d/engine';

interface View {
	hour: number;
	/** How far over the horizon the camera looks, in degrees. */
	pitch: number;
	layer: CloudLayer;
}

const VIEWS: Record<string, View> = {
	deck: { hour: 12, pitch: 20, layer: { kind: 'stratocumulus', coverage: 0.8, density: 2 } },
	horizon: { hour: 18, pitch: 15, layer: { kind: 'cumulus', coverage: 0.55, towers: 0 } },
};
const { hour, pitch, layer } = VIEWS[
	new URL(import.meta.url).searchParams.get('scene') ?? 'deck'
] as View;

export default defineSketch(({ scene, post, quality }) => {
	quality.set({ physicalSky: true });
	const { atmosphere, exposure } = timeOfDay(hour, { model: 'physical' });
	post.set({ exposure: exposure * 0.6, toneMapping: 'none', bloom: false });
	const [x, , z] = atmosphere.sunPosition;
	const up = (pitch * Math.PI) / 180;
	const flat = Math.hypot(x, z);
	// The noon sun may stand straight up, where it gives no way to look.
	const [toX, toZ] = flat > 1e-6 ? [x / flat, z / flat] : [0, 1];
	scene.setActiveCamera(
		scene.createPerspectiveCamera({
			fov: 40,
			position: [0, 0, 0],
			target: [toX * Math.cos(up), Math.sin(up), toZ * Math.cos(up)],
		}),
	);
	scene.setBackground({
		atmosphere: {
			...atmosphere,
			stars: 0,
			clouds: { layers: [layer], wind: 0, boil: 0, growth: 0, seed: 0 },
		},
	});
});
