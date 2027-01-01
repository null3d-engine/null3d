// The shade at the feet of things, under a sun with an angular size, on every tier. A shadow map
// holds a box that stands on the ground at the ground's own height. A filter that takes it for a low
// thing, which hides only the middle of the sun, lets thin streaks of light into full shade. The
// spec counts them against the same scene with hard edges. It also checks that the ground beside
// low things keeps its light, in the sun and inside the wide edge of a high slab, which a filter that
// shades too much would take. The same scene runs through the sun's hero shadow too, which has a
// filter of its own.
import { expect, type Page, test } from '@playwright/test';
import { type Image, imageOf, luma } from '../lib/frame-pixels.ts';
import { IMAGE_RUNS } from './manifest.ts';

test.describe.configure({ mode: 'parallel' });

const SCENE = 'soft-shadow-feet-sketch.ts';
/** The pixels from a hard edge that a soft one may reach, in this view. */
const EDGE = 5;
/** Shade is darker than this, and sunlight brighter, in brightness from 0 to 1. */
const SHADE = 0.03;
const SUNLIT = 0.15;
/** The share of the pixels that may fail, for the few beside an edge that reaches farther. */
const STRAY = 2e-4;

/** The angle of a sun whose edge from the high slab is wide enough to hold the flat stones. */
const WIDE_SUN = 0.08;
/** Stones inside that edge smudge the ground where they darken it by more than this. */
const SMUDGE = 0.02;
/** The pixels that they may smudge. A filter that takes low things for full shade smudges twice this. */
const SMUDGED = 70;

/** The maps that the spec looks at, and whether it checks the wide edge there, once for each filter. */
const MAPS = [
	{ name: 'map of 2048', query: 'mapSize=2048', wide: true },
	{ name: 'map of 1024', query: 'mapSize=1024', wide: false },
	{ name: "hero's map", query: 'hero=1', wide: true },
];

/** The picture of the scene on the tier of a run's page, at a sun size and with one of the maps. */
const pictureOf = (page: Page, path: string, angle: number, map: string) =>
	imageOf(
		page,
		path.replace(
			/sketches\/[^&]+/,
			`sketches/${SCENE}${encodeURIComponent(`?angle=${angle}&${map}`)}`,
		),
	);

/** The pixels whose whole neighborhood in the picture passes `holds`. */
function inside(image: Image, holds: (light: number) => boolean): number[] {
	const { width, height } = image;
	const passes = Array.from({ length: width * height }, (_, p) => holds(luma(image, p)));
	const found: number[] = [];
	for (let y = EDGE; y < height - EDGE; y++)
		for (let x = EDGE; x < width - EDGE; x++) {
			let all = true;
			for (let dy = -EDGE; all && dy <= EDGE; dy++)
				for (let dx = -EDGE; all && dx <= EDGE; dx++)
					all = passes[(y + dy) * width + x + dx] as boolean;
			if (all) found.push(y * width + x);
		}
	return found;
}

const RUNS = IMAGE_RUNS.filter((run) => run.test === 'soft-shadows');

// One test for each map, so that no test draws more than seven pictures: a software GPU takes up to
// 16 seconds for each.
for (const run of RUNS)
	for (const { name, query, wide } of MAPS)
		test(`${run.id}, ${name}: no light streaks into full shade, and no shade into full sun`, async ({
			page,
		}) => {
			test.setTimeout(240_000);
			const hard = await pictureOf(page, run.path, 0, query);
			const shade = inside(hard, (light) => light < SHADE);
			const sun = inside(hard, (light) => light > SUNLIT);
			expect(shade.length).toBeGreaterThan(2000);
			expect(sun.length).toBeGreaterThan(20_000);
			for (const angle of [0.0093, 0.02]) {
				const soft = await pictureOf(page, run.path, angle, query);
				const streaks = shade.filter((p) => luma(soft, p) > SHADE * 2).length;
				const shaded = sun.filter((p) => luma(soft, p) < luma(hard, p) * 0.9).length;
				console.log(
					`${run.id}, sun of ${angle}, ${name}: ${streaks} of ${shade.length} shade pixels lit, ${shaded} of ${sun.length} sunlit pixels shaded`,
				);
				expect
					.soft(streaks, `sun of ${angle}, ${name}: light in the shade`)
					.toBeLessThanOrEqual(shade.length * STRAY);
				expect
					.soft(shaded, `sun of ${angle}, ${name}: shade in the sun`)
					.toBeLessThanOrEqual(sun.length * STRAY);
			}
			if (!wide) return;
			// The ground that the flat stones darken by themselves, where no wide edge falls on them.
			const edge = async (angle: number) => ({
				stones: await pictureOf(page, run.path, angle, `${query}&edge=stones`),
				bare: await pictureOf(page, run.path, angle, `${query}&edge=bare`),
			});
			const darker = ({ stones, bare }: Awaited<ReturnType<typeof edge>>, p: number) =>
				luma(bare, p) - luma(stones, p);
			const [own, both] = [await edge(0), await edge(WIDE_SUN)];
			const { width, height } = own.bare;
			let [edged, smudged] = [0, 0];
			for (let y = 1; y < height - 1; y++)
				for (let x = 1; x < width - 1; x++) {
					const p = y * width + x;
					// A pixel of a stone's own shade that the slab's edge dims too.
					if (Math.abs(darker(own, p)) > SMUDGE && luma(both.bare, p) < 0.9 * luma(own.bare, p))
						edged++;
					if (darker(both, p) <= SMUDGE) continue;
					let beside = false;
					for (let dy = -1; !beside && dy <= 1; dy++)
						for (let dx = -1; !beside && dx <= 1; dx++)
							beside = Math.abs(darker(own, (y + dy) * width + x + dx)) > SMUDGE;
					if (!beside) smudged++;
				}
			console.log(
				`${run.id}, ${name}: ${smudged} pixels of the wide edge smudged, ${edged} pixels of the stones inside it`,
			);
			expect(edged, `${name}: the slab's wide edge falls on the stones`).toBeGreaterThan(20);
			expect
				.soft(smudged, `${name}: smudges beside the stones inside the wide edge`)
				.toBeLessThanOrEqual(SMUDGED);
		});
