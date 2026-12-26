// Layers of clouds whose light a rough march gets wrong, seen from the ground. `?scene=deck` looks
// up at a dense low deck at noon, whose base is an even gray, and `?scene=horizon` at clouds that a
// sun on the horizon lights from below. `?scene=low-first` and `?scene=high-first` hold the same two
// layers, which overlap, in both orders. `?scene=third` puts a high layer over the two of
// `?scene=pair`. `?scene=over-sheet` holds a thin sheet between a low deck and a high layer,
// `?scene=sheet` leaves out the high layer, and `?scene=no-sheet` leaves out the sheet. `?scene=base`
// looks closely at the bases of towers.
import { type CloudLayer, defineSketch, timeOfDay } from '@null3d/engine';

interface View {
	hour: number;
	/** How far over the horizon the camera looks, in degrees. */
	pitch: number;
	/** The camera's vertical field of view, in degrees: 40 where it is left out. */
	fov?: number;
	/** Which clouds the sky holds: 0 where it is left out. */
	seed?: number;
	/** How crisp the clouds look: the engine's default where it is left out. */
	definition?: number;
	layers: CloudLayer[];
}

const LOW: CloudLayer = { kind: 'stratus', coverage: 0.8, thickness: 1000, density: 0.2 };
const HIGH: CloudLayer = { kind: 'cumulus', coverage: 0.8, towers: 0, thickness: 2500 };
const PAIR: CloudLayer[] = [
	{ kind: 'stratus', coverage: 0.6 },
	{ kind: 'cumulus', coverage: 0.4, towers: 0 },
];
const DECK: CloudLayer = { kind: 'stratus', coverage: 0.6 };
const SHEET: CloudLayer = { kind: 'cirrus', base: 1500, coverage: 0.5 };
const OVER: CloudLayer = { kind: 'altocumulus', base: 2500, coverage: 0.9 };
const TOWERS: CloudLayer = {
	kind: 'cumulus',
	coverage: 0.45,
	thickness: 500,
	towers: 0.5,
	top: 2600,
};
const VIEWS: Record<string, View> = {
	deck: { hour: 12, pitch: 20, layers: [{ kind: 'stratocumulus', coverage: 0.8, density: 2 }] },
	horizon: { hour: 18, pitch: 15, layers: [{ kind: 'cumulus', coverage: 0.55, towers: 0 }] },
	'low-first': { hour: 12, pitch: 20, layers: [LOW, HIGH] },
	'high-first': { hour: 12, pitch: 20, layers: [HIGH, LOW] },
	pair: { hour: 12, pitch: 20, layers: PAIR },
	third: { hour: 12, pitch: 20, layers: [...PAIR, { kind: 'altocumulus', coverage: 0.8 }] },
	sheet: { hour: 12, pitch: 20, layers: [DECK, SHEET] },
	'over-sheet': { hour: 12, pitch: 20, layers: [DECK, SHEET, OVER] },
	'no-sheet': { hour: 12, pitch: 20, layers: [DECK, OVER] },
	base: { hour: 12, pitch: 16, fov: 16, seed: 4, definition: 0.65, layers: [TOWERS] },
};
const {
	hour,
	pitch,
	fov = 40,
	seed = 0,
	definition,
	layers,
} = VIEWS[new URL(import.meta.url).searchParams.get('scene') ?? 'deck'] as View;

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
			fov,
			position: [0, 0, 0],
			target: [toX * Math.cos(up), Math.sin(up), toZ * Math.cos(up)],
		}),
	);
	scene.setBackground({
		atmosphere: {
			...atmosphere,
			stars: 0,
			clouds: { layers, wind: 0, boil: 0, growth: 0, seed, definition },
		},
	});
});
