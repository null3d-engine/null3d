// A residency group that streams in after the first frame, made hidden, warmed up and shown once its
// textures are on the GPU, draws whole at its reveal, on both GPU paths. The test runs on the dev
// server and in the production build project. The later group holds a downloaded model whose file
// gives some meshes instancing of their own, a sphere with a clear coat, whose shaders load on first
// use, mapped with a texture that takes many frames to upload, and a batch of boxes made in code,
// which hides by its active row count. Over the frames from the reveal on, no draw is skipped and no
// pipeline builds. The settled picture after the reveal matches the reference with no changed
// pixel after the scene settles: the same scene built whole in the setup, whose first frame waits
// for every texture. The page settles the picture by a watch of ten frames after the reveal, then
// two identical readbacks in a row, within a time limit. The group is
// invisible while it waits: its picture matches the scene before the stream, its instance-batch rows
// and its code-made batch included. The scene before the stream differs from the reference, so the
// comparison can fail. Two control modes break the pattern: objects that show before any frame built
// their pipelines build pipelines after the reveal, and objects that show before their textures are
// on the GPU draw another picture at the reveal.
import { expect, type Page, test } from '@playwright/test';
import { pageResult } from '../lib/page-result.ts';

/** A capture as the page reports it, with its pixels in base64. */
interface Picture {
	width: number;
	height: number;
	frame: number;
	pixels: string;
}

/** A step that the sketch reported: its frame and the textures that still waited to upload. */
interface Step {
	frame: number;
	waiting: number;
}

interface LaterResult {
	error?: string;
	tier: string;
	mode: string;
	settledPipelines: number;
	failures: string[];
	reference?: Picture;
	ready?: Step;
	revealed?: Step;
	framesAfter?: number;
	settledOk?: boolean;
	settleCaptures?: number;
	settleMs?: number;
	builds?: { before: number | null; after: number | null };
	textureWatch?: { pending?: number; restedFrame?: number; fullFrame?: number; atSettle?: number };
	wholeSettled?: {
		frames: number;
		captures: number;
		ms: number;
		settledOk: boolean;
		textureAtCapture?: number;
	};
	skippedDraws?: number;
	pipelines?: number;
	memory?: { before: number | null; after: number | null; peak: number };
	before?: Picture;
	hidden?: Picture;
	after?: Picture;
	settled?: Picture;
}

/** A channel difference that counts a pixel as changed. */
const CHANGED = 24;

/** The share of pixels that may differ for two pictures to match: none. */
const MATCH = 0;

/** The share of pixels that must differ for a control to show that its break moved the picture. */
const DIFFERS = 0.01;

/** The share of pixels whose largest channel difference reaches `CHANGED`. */
function changedShare(a: Picture, b: Picture): number {
	expect([a.width, a.height]).toEqual([b.width, b.height]);
	const one = Buffer.from(a.pixels, 'base64');
	const two = Buffer.from(b.pixels, 'base64');
	let changed = 0;
	for (let at = 0; at < one.length; at += 4) {
		const most = Math.max(
			Math.abs((one[at] as number) - (two[at] as number)),
			Math.abs((one[at + 1] as number) - (two[at + 1] as number)),
			Math.abs((one[at + 2] as number) - (two[at + 2] as number)),
		);
		if (most >= CHANGED) changed++;
	}
	return changed / (one.length / 4);
}

/** Starts the page in `mode` on `gpu`, and gives its result once the start passed. */
async function start(page: Page, gpu: string, mode: string): Promise<LaterResult> {
	// ?tier=off keeps the governor out of the lowest quality tier, whose sun-shadow cut would clear
	// the scene's shadows and rebuild pipelines during the measurement. The test then measures the
	// presets alone, with the sun's shadows and the automatic shadow fit on.
	await page.goto(`later-groups.html?gpu=${gpu}&mode=${mode}&shader-tools&tier=off`);
	const result = await pageResult<LaterResult>(page, 150_000);
	expect(result.error, mode).toBeUndefined();
	expect(result.failures, mode).toEqual([]);
	expect(result.mode, mode).toBe(mode);
	expect(result.tier, mode).toBe(gpu);
	return result;
}

/** The figures of a streamed start, for the log. */
function figures(result: LaterResult, reference: Picture) {
	const {
		before,
		hidden,
		after,
		settled,
		ready,
		revealed,
		framesAfter,
		skippedDraws,
		pipelines,
		memory,
	} = result;
	return {
		ready,
		revealed,
		builds: result.builds,
		textureWatch: result.textureWatch,
		capturedFrame: after?.frame,
		settledFrame: settled?.frame,
		framesAfter,
		skippedDraws,
		pipelines,
		memory,
		beforeChanged: before && changedShare(before, reference),
		hiddenChangedFromBefore: before && hidden && changedShare(hidden, before),
		settledOk: result.settledOk,
		settleCaptures: result.settleCaptures,
		settleMs: result.settleMs,
		afterChanged: after && changedShare(after, reference),
		settledChanged: settled && changedShare(settled, reference),
	};
}

for (const gpu of ['webgpu', 'webgl2'])
	test(`a later group shown after its warm-up and residency draws whole at its reveal on ${gpu}`, async ({
		page,
	}, testInfo) => {
		test.setTimeout(600_000);
		const whole = await start(page, gpu, 'whole');
		console.log('WHOLE_PROBE', JSON.stringify(whole.wholeSettled));
		expect(whole.wholeSettled?.settledOk, 'the whole start settled before its capture').toBe(true);
		expect(whole.wholeSettled?.frames, 'frames drawn before the reference').toBeGreaterThanOrEqual(
			10,
		);
		const reference = whole.reference as Picture;
		const streamed = await start(page, gpu, 'streamed');
		expect(streamed.settledPipelines, 'the engine settled before the stream').toBe(0);
		// The sketch waits for the group's textures as well as its pipelines, and no texture still
		// waits when it reports that the group is ready.
		expect(streamed.ready?.waiting, 'the group is resident at the reveal').toBe(0);
		// The group is invisible until the reveal, its instance-batch rows included.
		expect(
			changedShare(streamed.hidden as Picture, streamed.before as Picture),
			'the hidden group changed the picture',
		).toBeLessThanOrEqual(MATCH);
		// The reveal draws whole: no skipped draw, and no pipeline built after it, counted both in
		// the measured windows and by the live state's cumulative count, which misses no frame.
		expect(streamed.skippedDraws, 'draws skipped at the reveal').toBe(0);
		expect(streamed.pipelines, 'pipelines built after the reveal').toBe(0);
		const builds = streamed.builds;
		expect(builds?.before, 'the live loading state reports its builds').toBeGreaterThanOrEqual(0);
		expect(
			(builds as { after: number; before: number }).after -
				(builds as { after: number; before: number }).before,
			'pipelines built after the reveal, by the live state',
		).toBe(0);
		expect(streamed.framesAfter, 'frames measured after the reveal').toBeGreaterThanOrEqual(10);
		// The picture is compared only once two readbacks in a row are identical, within the page's limit.
		expect(streamed.settledOk, 'the scene settled after the reveal').toBe(true);
		// The picture check compares the settled picture: once the scene has settled after the
		// reveal, the streamed reveal matches the whole start at 0 changed pixels on both GPU paths,
		// on a real GPU and on a software path. The reveal frame's own checks are above.
		const settledShare = changedShare(streamed.settled as Picture, reference);
		if (settledShare > MATCH) {
			// A failure gives the pair: the whole start's reference and the streamed settled picture.
			const settled = streamed.settled as Picture;
			await testInfo.attach('whole-reference', {
				body: Buffer.from(reference.pixels, 'base64'),
				contentType: 'application/octet-stream',
			});
			await testInfo.attach('streamed-settled', {
				body: Buffer.from(settled.pixels, 'base64'),
				contentType: 'application/octet-stream',
			});
			await testInfo.attach('pictures.json', {
				body: JSON.stringify({
					width: reference.width,
					height: reference.height,
					shared: settledShare,
					whole: whole.wholeSettled,
					streamed: {
						settledFrame: settled.frame,
						afterFrame: streamed.after?.frame,
						textureWatch: streamed.textureWatch,
					},
				}),
				contentType: 'application/json',
			});
		}
		expect(settledShare, 'the settled reveal differs from the whole start').toBeLessThanOrEqual(
			MATCH,
		);
		// The comparison can fail: the scene before the stream lacks the group.
		const beforeShare = changedShare(streamed.before as Picture, reference);
		expect(beforeShare, 'the scene before the stream matches the whole start').toBeGreaterThan(
			DIFFERS,
		);
		const controls: Record<string, unknown> = {};
		// Objects that show before any frame built their pipelines build them after the reveal.
		const noWarmUp = await start(page, gpu, 'no-warm-up');
		controls['no-warm-up'] = figures(noWarmUp, reference);
		expect(
			noWarmUp.builds?.before,
			'the live loading state reports the control builds',
		).toBeGreaterThanOrEqual(0);
		const noWarmBuilds = noWarmUp.builds as { after: number; before: number };
		expect(
			noWarmBuilds.after - noWarmBuilds.before,
			'a group shown without a warm-up builds no pipeline after the reveal',
		).toBeGreaterThan(0);
		// Objects that show before their textures are resident draw another picture.
		const noWait = await start(page, gpu, 'no-wait');
		controls['no-wait'] = figures(noWait, reference);
		expect(noWait.ready?.waiting, 'the group was resident before its reveal').toBeGreaterThan(0);
		expect(
			changedShare(noWait.after as Picture, reference),
			'a group shown before its textures are resident draws the reference',
		).toBeGreaterThan(DIFFERS);
		console.log(
			`${gpu}: ${JSON.stringify(
				{
					tier: whole.tier,
					streamed: figures(streamed, reference),
					...controls,
				},
				null,
				1,
			)}`,
		);
	});
