// An object that only casts shadows shows in no picture of the scene: not in the camera's view, a
// mirror, the water or a reflection probe. Its shadow shows in each of them, as that of an object
// that the views draw does.
import { expect, type Page, test } from '@playwright/test';
import { type Image, imageOf } from '../lib/frame-pixels.ts';

test.describe.configure({ mode: 'parallel' });

const SKETCH = './sketches/shadow-only-sketch.ts';
/** The least change of a pixel, from 0 to 1, that counts as the boxes' color or their shadow. */
const CHANGE = 0.06;

/** What the boxes add to a half of the picture: pixels of their own color, and darker ones. */
interface Added {
	color: number;
	shadow: number;
}

/** The room above the floor, then its reflection, as `image` changes them from the empty room. */
function added(image: Image, empty: Image): { room: Added; reflection: Added } {
	const halves: [Added, Added] = [
		{ color: 0, shadow: 0 },
		{ color: 0, shadow: 0 },
	];
	const pixels = image.width * image.height;
	for (let p = 0; p < pixels; p++) {
		const [r, g, b] = [0, 1, 2].map(
			(c) => (image.rgb[3 * p + c] ?? 0) - (empty.rgb[3 * p + c] ?? 0),
		) as [number, number, number];
		const half = p < pixels / 2 ? halves[0] : halves[1];
		if ((r + b) / 2 - g > CHANGE) half.color++;
		else if (Math.max(r, g, b) < -CHANGE) half.shadow++;
	}
	return { room: halves[0], reflection: halves[1] };
}

/**
 * The picture of the scene that `scene` names, with the boxes that `casters` names. Point lights cast
 * shadows, which the presets of some GPU paths leave off.
 */
const image = (page: Page, gpu: string, scene: string, casters: string) =>
	imageOf(
		page,
		`scene.html?gpu=${gpu}&preset=high&hold=3&pointLightShadows&sketch=${encodeURIComponent(`${SKETCH}?${scene}&casters=${casters}`)}`,
	);

/** The scenes, by what shows no box in them. */
const SCENES = {
	mirror: 'floor=mirror',
	water: 'floor=water',
	probe: 'floor=probe',
	'mirror under a point light': 'floor=mirror&light=point',
	'mirror under a spot light': 'floor=mirror&light=spot',
	'mirror with a morph target': 'floor=mirror&kind=morph',
	'mirror with a custom shader': 'floor=mirror&kind=custom',
};

for (const gpu of ['webgpu', 'compat', 'webgl2'] as const)
	for (const [name, scene] of Object.entries(SCENES))
		test(`an object that only casts shadows shows in no ${name}, on ${gpu}`, async ({ page }) => {
			test.setTimeout(240_000);
			const empty = await image(page, gpu, scene, 'none');
			const seen = added(await image(page, gpu, scene, 'seen'), empty);
			const only = added(await image(page, gpu, scene, 'only'), empty);
			for (const half of ['room', 'reflection'] as const) {
				const found = `${half}: ${JSON.stringify({ seen: seen[half], only: only[half] })}`;
				// The picture of the boxes that show proves that this half would show them.
				expect(seen[half].color, found).toBeGreaterThan(200);
				expect(seen[half].shadow, found).toBeGreaterThan(200);
				expect(only[half].color, found).toBe(0);
				expect(only[half].shadow, found).toBeGreaterThanOrEqual(0.98 * seen[half].shadow);
			}
		});
