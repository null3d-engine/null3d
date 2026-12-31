// The light reference of a running scene (tests/pages/light-reference.ts), on two small scenes whose
// light is known. The unit tests hold the tracer itself. These hold what only a running engine
// shows: that the survey reads each surface's true color and glow and the sky's light from the engine's
// pictures, that the cards stand and are read where the tracer looks, and that both count light in
// one unit. Creek and Island run through the same page with `tools/light-reference.ts`.
//
// - The red and green room. Its light depends on the walls' colors at every bounce, and the box
//   room's own tracer knows those colors, so equal totals mean that the survey found them.
// - The court, under a sun, a point light, a rectangle light, a glowing panel and leaf cards. The
//   engine works out the direct light of the first three exactly, so the tracer must agree. The panel's
//   light is a sum over its face.
//
// The tracer works in the sketch and reads only colors from the GPU, so WebGL2 alone shows its faults.
// The shader rules of the tracer's surfaces hold on every path through the shader library's cases and
// `light-tracer.test.ts`, and `bounce.spec.ts` draws the screen-space bounce light on WebGPU,
// compatibility mode and WebGL2.
import { expect, type Page, test } from '@playwright/test';
import { COLOURED_ROOM, traceRoom } from '../lib/light-reference.ts';
import { type LightScenePlan, type LightSpot, lightPage } from '../lib/light-reference-scenes.ts';
import { partAt, SOURCES } from '../lib/light-tracer.ts';
import { loadResult } from '../lib/page-result.ts';
import { failureText } from '../lib/runs.ts';
import type { LightResult } from '../pages/lib/light-request.ts';

/**
 * A card's side in meters. The survey, the captures and the card reads scale with the canvas's
 * pixels, so the test draws the smaller canvas that `SIZE` names. A 0.6 m card's middle half then
 * covers the same pixels at 160 x 120 that a 0.4 m card's did at 240 x 180.
 */
const CARD = 0.6;
const PLAN: LightScenePlan = {
	sketch: '/tests/pages/sketches/room-bounce-sketch.ts',
	switches: {},
	solid: 1,
	leaves: 0,
	air: 0,
	reach: 100,
	lampBody: 0,
	flames: false,
	card: CARD,
	spots: {},
};

/** The court's view and its cards. */
const COURT: LightSpot = {
	eye: [0, 2.2, 5],
	target: [0, 0.8, 0],
	fov: 60,
	cards: {
		floor: [0, -0.55, 1],
		'red wall': [-0.72, 0, 1],
		'white wall': [0.33, 0.15, 1],
		'near floor': [0.35, -0.5, 1],
	},
};

/** The time that a test has for each page that it opens. */
const PAGE_MS = 120_000;
/** The longest wait for one page: a little less, so a slow page fails with its last steps. */
const WAIT_MS = 110_000;
/** The canvas in pixels: 44% of the 240 x 180 that D-547's rooms used, so the survey does less work. */
const SIZE = '160x120';

async function measure(page: Page, plan: LightScenePlan, spot: LightSpot, paths: number) {
	const path = lightPage(plan, spot, {
		paths,
		size: SIZE,
		page: { gpu: 'webgl2', preset: 'low' },
	});
	const result = await loadResult(page, path, WAIT_MS);
	expect(result.ok ? [] : [failureText(result)]).toEqual([]);
	return result as unknown as LightResult;
}

/** The light of one source that meets no surface on its way, three numbers. */
const direct = (parts: number[], source: (typeof SOURCES)[number]): number[] => {
	const at = partAt(SOURCES.indexOf(source), 0);
	return parts.slice(at, at + 3);
};
/** The court's hemisphere light, as the radiance of its two halves. */
const FILL = {
	sky: [0.2159, 0.2159, 1].map((c) => (c * 0.5) / Math.PI),
	ground: [1, 0.2159, 0].map((c) => (c * 0.5) / Math.PI),
};
/** Its light on a surface whose normal has the height `up`, which no wall takes from the engine's. */
const fillLight = (up: number, c: number): number =>
	FILL.ground[c]! + (FILL.sky[c]! - FILL.ground[c]!) * (0.5 + 0.5 * up);

/** The red light of the court's glowing panel on a card, summed over the panel's front. */
function panelLight(point: readonly number[], normal: readonly number[]): number {
	const [side, steps, glow] = [0.9, 90, 2];
	let sum = 0;
	for (let i = 0; i < steps; i++)
		for (let j = 0; j < steps; j++) {
			const u = ((i + 0.5) / steps - 0.5) * side;
			const v = ((j + 0.5) / steps - 0.5) * side;
			const way = [0.4 + u - point[0]!, 0.8 + v - point[1]!, -2.575 - point[2]!];
			const square = way.reduce((all, w) => all + w * w, 0);
			const onCard = way.reduce((all, w, c) => all + w * normal[c]!, 0);
			// The front looks along +z, so its light goes against the way to it.
			sum += (Math.max(0, onCard) * Math.max(0, -way[2]!)) / (square * square);
		}
	return (glow * sum * (side / steps) ** 2) / Math.PI;
}
const near = (found: number, expected: number, share: number, what: string) =>
	expect(Math.abs(found - expected), `${what}: ${found} beside ${expected}`).toBeLessThan(
		Math.max(share * expected, 0.004),
	);

test('the survey finds the colors of a red and green room for every bounce', async ({ page }) => {
	test.setTimeout(PAGE_MS);
	const eye = [0, 2.2, 0.01] as const;
	const down = (x: number): [number, number, number] => [x, 0, 2.2];
	const spot: LightSpot = {
		eye,
		target: [0, 0, 0],
		fov: 105,
		cards: { red: down(-2.3), middle: down(0), green: down(2.3) },
	};
	// At 160 x 120 the 0.6 m card's middle half covers about 18 pixels, and its mean lies within
	// 0.6% of the light at the card's centre. The page tracer's standard error at 8,192 paths is
	// 0.7% to 1.1% of the card's light, with a worst fixed-seed deviation of 1.58% against the
	// 3% tolerance. 16,384 paths halve the standard error.
	const { cards, sky, found, unknown } = await measure(
		page,
		{ ...PLAN, switches: { room: 'colour', grid: '0', bounce: '0' } },
		spot,
		16_384,
	);
	// An even white sky holds light in its first harmonic alone.
	near(sky[0] as number, 1 / 0.282095, 0.02, 'the sky');
	for (const k of [3, 6, 9, 12, 24]) near(Math.abs(sky[k] as number), 0, 0, `harmonic ${k / 3}`);
	for (const card of cards) {
		const room = traceRoom(COLOURED_ROOM, card.point[0], card.point[2], 65_536, 9);
		for (let c = 0; c < 3; c++)
			// The room's floor has an albedo of 0.7, and a card is white. The card stands 3 cm up.
			near(card.reference[c]!, room.total[c]! / 0.7, 0.03, `${card.name}, channel ${c}`);
	}
	expect(unknown).toBe(0);
	// Own place, places beside it, own object, all that face the same way: the last two are guesses.
	const [cell, beside, object, facing] = found as [number, number, number, number];
	expect(cell + beside).toBeGreaterThan(3 * (object + facing));
});

/**
 * The light on a card of the court's red wall, with every wall under the map that `mapped` names.
 * 8,192 paths halve the tracer's work. The mapped walls are compared within 3%, and the page's
 * fixed seeds pass at that count.
 */
async function redWall(page: Page, mapped?: 'stone' | 'metal') {
	const { cards } = await measure(
		page,
		{
			...PLAN,
			sketch: '/tests/pages/sketches/light-court-sketch.ts',
			switches: mapped ? { mapped } : {},
		},
		{ ...COURT, cards: { 'red wall': COURT.cards['red wall'] as never } },
		8_192,
	);
	return cards[0]!;
}

test('the survey finds no metal in a wall whose map takes it out', async ({ page }) => {
	test.setTimeout(2 * PAGE_MS);
	const plain = await redWall(page);
	const mapped = await redWall(page, 'stone');
	for (let c = 0; c < 3; c++) near(mapped.reference[c]!, plain.reference[c]!, 0.03, `channel ${c}`);
});

test('the survey finds the metal that a map leaves in a wall', async ({ page }) => {
	test.setTimeout(2 * PAGE_MS);
	// A rough metal sends back about as much light as a matte wall of its color, all of it by its mirror.
	const once = ({ parts }: { parts: number[] }) =>
		SOURCES.reduce((sum, _, source) => sum + parts[partAt(source, 1)]!, 0);
	const plain = once(await redWall(page));
	const metal = once(await redWall(page, 'metal'));
	expect(metal / plain).toBeGreaterThan(0.6);
	expect(metal / plain).toBeLessThan(1.2);
});

test('the tracer and the engine agree on the direct light of a court', async ({ page }) => {
	test.setTimeout(PAGE_MS);
	const { cards, sky, suns, lamps, leafCover, leafColor, hidden } = await measure(
		page,
		{
			...PLAN,
			sketch: '/tests/pages/sketches/light-court-sketch.ts',
			switches: { sky: 'off', leaves: '1', roof: '1' },
			leaves: 1 << 28,
		},
		// The green wall's shadow ends on the last card, right of its middle.
		{ ...COURT, cards: { ...COURT.cards, 'shadow edge': [0.5009, -0.2573, 1] } },
		// The panel's direct glow on a card has a 0.004 tolerance against a standard error of about
		// 0.0011 at this count, so the court's cards keep 16,384 paths.
		16_384,
	);
	// The engine draws neither roof this near, so the sun reaches every card in both figures.
	expect(hidden).toBe(2);
	expect(suns.length).toBe(1);
	expect(lamps).toBe(2);
	// The hemisphere light is the light of a dome: half the sum of its two colors in every direction.
	for (let c = 0; c < 3; c++)
		near(sky[c]!, (FILL.sky[c]! + FILL.ground[c]!) / 2 / 0.282095, 0.03, `the dome, channel ${c}`);
	// Each card has a hole of 0.4 of its side in radius.
	near(leafCover as number, 1 - Math.PI * 0.16, 0.08, 'the cover of a leaf card');
	// The leaves keep their own color, though half of each card shows the white wall behind it, and
	// though they sway: every picture of the survey shows the same moment.
	for (const [c, own] of [0.1, 0.3, 0.05].entries())
		near(leafColor![c]!, own, 0.05, `the color of a leaf, ${leafColor}, channel ${c}`);
	for (const card of cards) {
		const [sun, lamp, glow] = (['sun', 'lamps', 'glow'] as const).map((s) => direct(card.parts, s));
		for (let c = 0; c < 3; c++)
			near(
				sun![c]! + lamp![c]! + fillLight(card.normal[1]!, c),
				card.engine[c]!,
				// The engine softens the edge of a shadow by its own filter, and the tracer by the sun's disc.
				card.name === 'shadow edge' ? 0.15 : 0.05,
				`${card.name}, channel ${c}`,
			);
		near(glow![0]!, panelLight(card.point, card.normal), 0.12, `the panel on ${card.name}`);
	}
	expect(cards.some(({ parts }) => direct(parts, 'glow')[0]! > 0.01)).toBe(true);
});
