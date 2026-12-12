// A far card must draw the same tree as its mesh. The island's hand-baked cards once measured a
// third to four fifths brighter than their meshes and a third to a half flatter, so the far crowns
// read as another species. This draws one plant as its mesh and as its octahedral card, at one pose
// under one sun, and compares the crown's value and shading spread. The card is baked for the size
// at which the island hands its mesh over, so the comparison stands there: 40 pixels of a 1080-pixel
// view, which the card's own figures give. The limits are set from the island's baked cards: the
// octahedral card measures 7 per cent under its mesh's value and 1.28 times its spread, where the
// pinned two-picture card measured 9 per cent over and 0.69 of it. A card that strays past them
// reads as another tree. The view looks down at the crown by 15 degrees, as the island's camera
// does along its route.
import { expect, test } from '@playwright/test';

/** The least share of its mesh's shading spread that a card's crown may keep. */
const LEAST_SPREAD = 0.75;
/** The most that a card's crown value may stray from its mesh's, as a share either way. */
const MOST_VALUE = 0.1;
/** The view that the card is baked for: the island camera's field of view and 1080 pixels. */
const [FOV, DESIGN_PIXELS, CARD_PIXELS] = [45, 1080, 40];

test('a far card reads as its mesh under one sun', async ({ page, browserName }, info) => {
	test.skip(
		browserName !== 'chromium' || info.project.name !== 'chrome-real-gpu',
		'the island models load slowly on a software GPU',
	);
	test.setTimeout(180_000);
	const response = await page.request.get('/samples/sources/showcase/island/trees-cards.json');
	const figures = (await response.json()) as {
		species: Record<string, { size: [number, number]; roughness: number }>;
	};
	const pine = figures.species['stone-pine'];
	if (!pine) throw new Error('the samples hold no baked card for the stone pine');
	const distance = Math.round(
		(pine.size[1] * DESIGN_PIXELS) / (2 * Math.tan((FOV * Math.PI) / 360) * CARD_PIXELS),
	);
	const read = async (mode: 'mesh' | 'card') => {
		const roughness = mode === 'card' ? `&roughness=${pine.roughness}` : '';
		await page.goto(
			`/tests/pages/card-pair.html?mode=${mode}&kind=stone-pine&dist=${distance}&scale=1&tilt=15${roughness}`,
		);
		await page.waitForFunction(
			() => (globalThis as { __null3dResult?: unknown }).__null3dResult !== undefined,
			undefined,
			{
				timeout: 150_000,
			},
		);
		const result = await page.evaluate(
			() =>
				(
					globalThis as unknown as {
						__null3dResult: { ok: boolean; error?: string; value?: number; spread?: number };
					}
				).__null3dResult,
		);
		if (!result.ok) throw new Error(result.error ?? 'the page failed');
		return result as { value: number; spread: number };
	};
	const mesh = await read('mesh');
	const card = await read('card');
	expect(card.spread / mesh.spread).toBeGreaterThan(LEAST_SPREAD);
	expect(Math.abs(card.value / mesh.value - 1)).toBeLessThanOrEqual(MOST_VALUE);
});
