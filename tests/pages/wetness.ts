// Captures the wetness wall in the light that ?light= names: `sky`, the default, shows how the water
// darkens, and `sun`, at the mirror angle, shows how it glosses. It publishes the frame, and what is
// wrong with the mean colors inside the panels.
import { createEngine } from '@null3d/engine';
import { run, toBase64 } from './lib/result';
import { CAMERA_Y, PANELS, type Panel, PLACES, panelX, VIEW_HEIGHT } from './lib/wetness';

type Place = keyof typeof PLACES;
type Frame = { width: number; height: number; pixels: Uint8Array };

/** How far two colors that must agree may differ, in levels of 255. */
const TOLERANCE = 4;

/** The mean color round a place of the wall. */
function meanColor(frame: Frame, x: number, y: number): number[] {
	const scale = frame.height / VIEW_HEIGHT;
	const px = Math.round(frame.width / 2 + x * scale);
	const py = Math.round(frame.height / 2 - (y - CAMERA_Y) * scale);
	const reach = Math.max(3, Math.round(scale * 0.03));
	const sum = [0, 0, 0];
	for (let row = py - reach; row <= py + reach; row++)
		for (let col = px - reach; col <= px + reach; col++)
			for (let c = 0; c < 3; c++)
				sum[c] = (sum[c] ?? 0) + (frame.pixels[(row * frame.width + col) * 4 + c] ?? 0);
	return sum.map((value) => value / (2 * reach + 1) ** 2);
}

/** What is wrong with the wall in the light of the sky, or of the sun. */
function faultsOf(frame: Frame, light: string): string[] {
	const color = (panel: Panel, place: Place) => {
		const [step, y] = PLACES[place];
		return meanColor(frame, panelX(PANELS.indexOf(panel)) + step, y);
	};
	const lit = (panel: Panel, place: Place) => {
		const [r = 0, g = 0, b = 0] = color(panel, place);
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};
	/** The light of the checker or the normals' two texels, and how far the two differ. */
	const mean = (panel: Panel) => (lit(panel, 'left') + lit(panel, 'right')) / 2;
	const contrast = (panel: Panel) => Math.abs(lit(panel, 'left') - lit(panel, 'right'));
	const alike = (a: Panel, b: Panel, places: readonly Place[]) =>
		places.every((place) => {
			const other = color(b, place);
			return color(a, place).every((value, c) => Math.abs(value - (other[c] ?? 0)) <= TOLERANCE);
		});
	const faults: string[] = [];
	const check = (right: boolean, fault: string) => {
		if (!right) faults.push(fault);
	};
	if (light === 'sun') {
		// The water leaves the color alone at porosity 0, so only the lower roughness brightens it.
		check(mean('porosity 0') > mean('dry') * 1.15, 'the wet film does not gloss a matte wall');
		// A wall smoother than the film keeps its highlight, and its normals.
		check(
			Math.abs(mean('smooth wet') - mean('smooth dry')) <= 10,
			'the film roughens a smooth wall',
		);
		check(contrast('smooth dry') > 4, 'the normal map shows nothing');
		check(contrast('smooth wet') > contrast('smooth dry') * 0.4, 'the film hides the normal map');
		return faults;
	}
	check(mean('wet') < mean('dry') * 0.85, 'rain does not darken the wall');
	check(lit('wet', 'far') < lit('dry', 'far') * 0.85, 'rain stops at a height');
	check(contrast('dry') > 30, 'the checker shows nothing');
	check(contrast('wet') > contrast('dry') * 0.4, 'rain hides the checker');
	check(alike('porosity 0', 'dry', ['left', 'right']), 'porosity 0 darkens');
	check(mean('porosity 1') < mean('wet') * 0.98, 'porosity 1 darkens no more than the own one');
	check(lit('waterline', 'below') < lit('dry', 'below') * 0.85, 'the wall under water is dry');
	check(lit('waterline', 'damp') < lit('dry', 'damp') * 0.95, 'the band above the water is dry');
	check(lit('waterline', 'damp') > lit('waterline', 'below'), 'the band is as wet as the water');
	check(alike('waterline', 'dry', ['far']), 'the wall far above the water is wet');
	check(
		alike('by weather', 'by hand', ['left', 'right', 'below', 'damp', 'far']),
		'the weather add-on gives another wetness than the same values set by hand',
	);
	check(mean('custom wet') < mean('custom dry') * 0.97, 'a custom surface stays dry');
	return faults;
}

run('wetness', async () => {
	const canvas = document.querySelector('canvas');
	if (!canvas) throw new Error('the page has no canvas');
	const light = new URLSearchParams(location.search).get('light') ?? 'sky';
	const sketch = new URL('./sketches/wetness-sketch.ts', import.meta.url);
	sketch.searchParams.set('light', light);
	const engine = await createEngine({ canvas, sketch, maxPixelRatio: 1 });
	const failures: string[] = [];
	engine.onFailure((error) => failures.push(error.code));
	await engine.firstFrame;
	await engine.presetChecked;
	const frame = await engine.captureFrame();
	await engine.destroy();
	return {
		tier: engine.capabilities.tier,
		mode: engine.mode,
		failures,
		faults: faultsOf(frame, light),
		width: frame.width,
		height: frame.height,
		pixels: toBase64(frame.pixels),
	};
});
