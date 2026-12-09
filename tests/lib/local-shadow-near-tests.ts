// Shadow acne near a strong local light on each GPU path. The page draws one sphere with a
// double-sided material under a single spot or point light very close to it, and reads the
// shadow-only local view. Nothing else casts a shadow there, so every pixel of the lit side must
// show full light; a darker pixel is the surface shadowing itself. The same case with a
// single-sided material, and a light far enough away, must be clean, so the test tells the
// self-shadow from a fault in the view. The page's fields are in tests/pages/local-shadow-near.ts.
// The cases run in parts, and each part has a spec file of its own, so the shard planner can
// spread them over shards.
import { expect, test } from '@playwright/test';
import { pageResult } from './page-result.ts';

/** What the page publishes. */
export interface LocalShadowResult {
	tier: string;
	width: number;
	height: number;
	kind: string;
	distance: number;
	bias: number;
	normalBias: number;
	acne: {
		litPixels: number;
		darkPixels: number;
		deepPixels: number;
		darkShare: number;
		deepShare: number;
		edgeShare: number;
		brightest: number;
	};
	localShadow: {
		pixels: number;
		darkPixels: number;
		deepPixels: number;
		darkShare: number;
		deepShare: number;
	};
	failures: string[];
	error?: string;
}

/** The most of the lit surface's pixels that the view may show in half shadow or darker. */
const MOST_DEEP = 0.005;
/**
 * The same bound on a software GPU, which compares depths less exactly: more of the terminator
 * where the light meets the sphere at a steep angle lands in half shadow. The fault that this case
 * catches hid the whole lit face, many times either bound.
 */
const MOST_DEEP_SOFTWARE = 0.02;
/** The most of the lit surface's pixels that the lit frame may show much darker than its neighbours. */
const MOST_LIT_DARK = 0.02;

/** A case: what to draw, and a least share when a known caster must darken the surface. */
interface Case {
	name: string;
	kind: string;
	distance: string;
	switches?: Record<string, string>;
	/** The least share of the surface that must show in half shadow, for a known caster. */
	leastDeep?: number;
	/** False when the lit frame cannot judge acne: it is dark by design, shows a caster's shadow, or has a steep falloff across the test's window. */
	lit?: false;
}

/**
 * The cases that must show full light, and the cases that show the fault if the test's own scene
 * is wrong: a single-sided sphere cannot cast onto its lit side, a light far enough away is not
 * close, and a surface outside a spot's cone is lit by nothing there. Each case names the query it
 * needs.
 */
const CLEAN: Case[] = [
	{ name: 'front 0.5', kind: 'point', distance: '0.5' },
	{ name: 'z 0.5', kind: 'point', distance: '0.5', switches: { placement: 'z' } },
	{ name: 'front 0.5 spot', kind: 'spot', distance: '0.5' },
	{
		name: 'outside cone',
		kind: 'spot',
		distance: '0.5',
		switches: { placement: 'corner' },
		lit: false,
	},
	{ name: 'front 0.5 filter 5', kind: 'point', distance: '0.5', switches: { filter: '5' } },
	// The light stands beside the sphere: its falloff across the lit-face test's window can pass
	// the dark ratio without acne, so the view alone judges the steep-angle cases.
	{
		name: 'edge 0.1',
		kind: 'point',
		distance: '0.1',
		switches: { placement: 'edge' },
		lit: false,
	},
	{ name: 'edge 3', kind: 'point', distance: '3', switches: { placement: 'edge' } },
	// A known caster between the light and the sphere: the view must draw its shadow, so a view
	// that always shows full light fails here.
	{
		name: 'caster on',
		kind: 'point',
		distance: '0.5',
		switches: { caster: 'on' },
		leastDeep: 0.005,
		lit: false,
	},
];
/** The controls: each must be clean, and one is clean because its material casts one face only. */
const CONTROLS: Case[] = [
	{
		name: 'edge 0.1 single side',
		kind: 'point',
		distance: '0.1',
		switches: { placement: 'edge', side: 'single' },
		lit: false,
	},
];

/** The parts of the cases, each with the name that its test's title carries. */
export const LOCAL_SHADOW_PARTS = {
	frontA: { title: 'the first front cases', cases: CLEAN.slice(0, 2) },
	frontB: { title: 'the last front cases', cases: CLEAN.slice(2, 4) },
	otherA: { title: 'the first other cases', cases: CLEAN.slice(4, 6) },
	otherB: { title: 'the last other cases', cases: CLEAN.slice(6) },
	known: { title: 'the known shadows', cases: CONTROLS },
} as const;
/** The name of a part of the cases. */
export type LocalShadowPart = keyof typeof LOCAL_SHADOW_PARTS;

/** Runs one case and returns its result. */
async function run(page: import('@playwright/test').Page, gpu: string, c: Case) {
	const query = new URLSearchParams({ gpu, preset: 'high', kind: c.kind, distance: c.distance });
	for (const [name, value] of Object.entries(c.switches ?? {})) query.set(name, value);
	await page.goto(`local-shadow-near.html?${query}`);
	const result = await pageResult<LocalShadowResult>(page, 240_000);
	expect(result.error, `${c.name}: the page started`).toBeUndefined();
	expect(result.failures, `${c.name}: no engine failure`).toEqual([]);
	return result;
}

/**
 * Runs one part of the cases on one GPU path. A software GPU may take a couple of minutes for each
 * case, so the parts keep each test inside its own limit, and each part's spec file registers its
 * own test so that the shard planner can spread the parts over shards.
 */
export async function localShadowTest(
	page: import('@playwright/test').Page,
	testInfo: import('@playwright/test').TestInfo,
	gpu: string,
	tier: string,
	part: LocalShadowPart,
): Promise<void> {
	test.setTimeout(600_000);
	const { cases } = LOCAL_SHADOW_PARTS[part];
	const software = testInfo.project.name === 'chromium-swiftshader';
	const mostDeep = software ? MOST_DEEP_SOFTWARE : MOST_DEEP;
	await page.setViewportSize({ width: 800, height: 600 });
	for (const c of cases) {
		const result = await run(page, gpu, c);
		expect(result.tier, c.name).toBe(tier);
		expect([result.width, result.height], c.name).toEqual([800, 600]);
		// The sphere fills much of the frame, so a mask of it proves the view drew it.
		expect(result.localShadow.pixels, `${c.name}: the sphere's pixels`).toBeGreaterThan(100_000);
		const deep = result.localShadow.deepShare;
		if (c.leastDeep === undefined)
			expect(deep, `${c.name}: the share in half shadow or darker`).toBeLessThanOrEqual(mostDeep);
		else expect(deep, `${c.name}: a known caster's shadow`).toBeGreaterThanOrEqual(c.leastDeep);
		// The lit frame shows the same surface: it must not show the acne that the view would.
		if (c.lit !== false)
			expect(result.acne.darkShare, `${c.name}: the lit frame's dark patches`).toBeLessThanOrEqual(
				MOST_LIT_DARK,
			);
		const share = (value: number) => `${(value * 100).toFixed(2)}%`;
		console.log(
			`${tier} ${c.name}: ${share(result.localShadow.darkShare)} below full, ` +
				`${share(deep)} half or darker of ${result.localShadow.pixels} px, ` +
				`${share(result.acne.darkShare)} dark in the lit frame`,
		);
	}
}
