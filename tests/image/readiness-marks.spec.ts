// The readiness marks: a timing tool reads a start's steps from the canvas's data attributes alone,
// without the app's code, and finds each in the order of the start. The engine test page's textured
// sketch awaits two texture loads in its setup, so its start takes every step that a mark names.
// The preset is fixed, so no calibration runs, and the sketch draws no effect that reads the
// frame before. No frame then draws while the textures upload, and the first frame waits for them.
// The test compares the marks with the engine's own measurement of the start, as well as their
// order. The production build project runs this file too, against the built page. A second test
// adds a texture in a later residency group, whose file the test holds until the first frame:
// upload-done then comes with the first view's textures, and textures-resident after the frame.
import { writeFile } from 'node:fs/promises';
import { expect, type Locator, test } from '@playwright/test';
import { ENGINE_MODES } from '../lib/engine-checks.ts';
import { modeCells } from '../lib/matrix.ts';
import { pageResult } from '../lib/page-result.ts';

test.describe.configure({ mode: 'parallel' });

/** The marks that a timing tool reads, by the attribute's name without `data-null3d-`. */
const MARKS = [
	'engine-start',
	'core-ready',
	'setup-start',
	'decode-done',
	'setup-end',
	'pipelines-ready',
	'upload-done',
	'textures-resident',
	'first-frame',
] as const;

type Mark = (typeof MARKS)[number];

/**
 * The order of a start whose first frame waits for its textures, as the testing guide gives it:
 * each pair's first mark comes no later than its second. The pipelines and the uploads end after
 * the setup, in either order, and the uploads end with residency.
 */
const ORDER: readonly (readonly [Mark, Mark])[] = [
	['engine-start', 'core-ready'],
	['core-ready', 'setup-start'],
	['setup-start', 'decode-done'],
	['decode-done', 'setup-end'],
	['setup-end', 'pipelines-ready'],
	['setup-end', 'upload-done'],
	['pipelines-ready', 'first-frame'],
	['textures-resident', 'first-frame'],
];

/** The figures of the engine's own measurement that the marks repeat. */
interface LoadFigures {
	coreMs: number;
	firstFrameDoneMs: number | null;
	firstFramePipelines: number | null;
}

/**
 * The most that a mark may differ from the engine's figure, in milliseconds: the attribute rounds
 * its time to a tenth, and a span between two marks holds two roundings.
 */
const ROUNDING_MS = 0.05;

/** The cells with every thread in its own place, and with one thread alone. */
const cells = modeCells({ compat: false }).filter(
	({ mode }) => mode.name === 'pipelined' || mode.name === 'single-threaded',
);

/** The form of a mark's time: milliseconds with one decimal. */
const TIME = /^\d+\.\d$/;

/** The canvas's readiness attributes by their names, and each mark's time. */
async function readMarks(
	canvas: Locator,
): Promise<{ attributes: Record<string, string>; marks: Record<Mark, number> }> {
	const attributes = await canvas.evaluate((element) =>
		Object.fromEntries(
			[...element.attributes]
				.filter((attribute) => attribute.name.startsWith('data-null3d-'))
				.map((attribute) => [attribute.name, attribute.value]),
		),
	);
	const marks = Object.fromEntries(
		MARKS.map((name) => [name, Number(attributes[`data-null3d-${name}`])]),
	) as Record<Mark, number>;
	return { attributes, marks };
}

for (const { gpu, mode } of cells)
	test(`a start writes its readiness marks on the canvas, in order, ${mode.name} on ${gpu}`, async ({
		page,
	}, testInfo) => {
		await page.goto(
			`engine.html?gpu=${gpu}&preset=medium&sketch=textured&seconds=0.5&${mode.query}`,
		);
		const canvas = page.locator('canvas');
		// The last two marks come once the GPU has finished the first frame and holds every
		// texture; the others are in place by then.
		for (const last of ['first-frame', 'textures-resident'])
			await expect(canvas).toHaveAttribute(`data-null3d-${last}`, TIME, {
				timeout: 30_000,
			});
		const { attributes, marks } = await readMarks(canvas);
		// The marks that the page wrote, in the test's output folder, as a timing tool reads them.
		await writeFile(
			testInfo.outputPath('readiness-marks.json'),
			JSON.stringify(attributes, null, '\t'),
		);
		for (const name of MARKS) {
			expect(attributes[`data-null3d-${name}`], name).toMatch(TIME);
			expect(marks[name], name).toBeGreaterThan(0);
		}
		for (const [before, after] of ORDER)
			expect(marks[before], `${before} by ${after}`).toBeLessThanOrEqual(marks[after]);
		expect(marks['upload-done'], 'upload-done with textures-resident').toBe(
			marks['textures-resident'],
		);
		// The count of the first frame's pipelines is a whole number of its own.
		expect(attributes['data-null3d-pipelines-count']).toMatch(/^\d+$/);
		expect(Number(attributes['data-null3d-pipelines-count'])).toBeGreaterThan(0);

		// The page's performance timeline holds a mark of the same name at each time.
		// The built and settled scene marks come after the start, whenever the scene's later work
		// ends, and may come between the reads of the canvas and of the timeline, so the start's
		// marks leave them out.
		const entries = await page.evaluate(() =>
			performance
				.getEntriesByType('mark')
				.filter(
					(entry) =>
						entry.name.startsWith('null3d-') &&
						entry.name !== 'null3d-scene-built' &&
						entry.name !== 'null3d-settled',
				)
				.map((entry) => [entry.name, entry.startTime] as const),
		);
		expect(entries.map(([name]) => name).sort()).toEqual(
			MARKS.map((name) => `null3d-${name}`).sort(),
		);
		for (const [name, startTime] of entries)
			expect(startTime.toFixed(1), name).toBe(attributes[`data-${name}`]);

		// The marks hold the engine's own figures, not only an order.
		const result = await pageResult<{ error?: string; stats?: { load: LoadFigures } }>(
			page,
			60_000,
		);
		expect(result.error).toBeUndefined();
		const load = result.stats?.load;
		expect(load?.firstFrameDoneMs).toEqual(expect.any(Number));
		expect(Math.abs(marks['first-frame'] - (load?.firstFrameDoneMs as number))).toBeLessThanOrEqual(
			ROUNDING_MS + 1e-9,
		);
		expect(
			Math.abs(marks['core-ready'] - marks['engine-start'] - (load?.coreMs as number)),
		).toBeLessThanOrEqual(2 * ROUNDING_MS + 1e-9);
		expect(attributes['data-null3d-pipelines-count']).toBe(String(load?.firstFramePipelines));
	});

const pipelined = ENGINE_MODES.find(({ name }) => name === 'pipelined');

for (const gpu of ['webgpu', 'webgl2'] as const)
	test(`upload-done comes with the first view's textures, before a later residency group's, on ${gpu}`, async ({
		page,
	}) => {
		// The later group's file waits until the first frame is on the canvas, so its texture is on
		// the GPU only after the first view's and after the first frame.
		let release: () => void = () => {};
		const released = new Promise<void>((resolve) => {
			release = resolve;
		});
		let held = 0;
		await page.route(/\/budget-checker[^/]*\.png/, async (route) => {
			held++;
			await released;
			await route.continue();
		});
		await page.goto(
			`engine.html?gpu=${gpu}&preset=medium&sketch=textured&later&seconds=0.5&${pipelined?.query}`,
		);
		const canvas = page.locator('canvas');
		await expect(canvas).toHaveAttribute('data-null3d-first-frame', TIME, { timeout: 30_000 });
		await expect(canvas).toHaveAttribute('data-null3d-upload-done', TIME);
		await expect.poll(() => held, { timeout: 10_000 }).toBe(1);
		await expect(canvas).not.toHaveAttribute('data-null3d-textures-resident');
		release();
		await expect(canvas).toHaveAttribute('data-null3d-textures-resident', TIME, {
			timeout: 30_000,
		});
		const { marks } = await readMarks(canvas);
		// The decodes that the mark counts are the first view's, which the setup awaits.
		expect(marks['decode-done'], 'decode-done by setup-end').toBeLessThanOrEqual(
			marks['setup-end'],
		);
		expect(marks['upload-done'], 'upload-done by first-frame').toBeLessThanOrEqual(
			marks['first-frame'],
		);
		expect(marks['first-frame'], 'first-frame before textures-resident').toBeLessThan(
			marks['textures-resident'],
		);
		const result = await pageResult<{ error?: string }>(page, 60_000);
		expect(result.error).toBeUndefined();
	});
