import { describe, expect, it } from 'bun:test';
import { type WarmUpResult, warmUpProblems } from './warm-up-checks.ts';

/**
 * A warm-up page's result in which only the pipelines that the two presets imply were built, with
 * the depth prepass setting that the page reports outside the lowest tier.
 */
function result(
	directDraws: boolean,
	firstFramePipelines: number,
	preset = 'high',
	tier = 'webgpu',
	playPreset = preset,
): WarmUpResult {
	const direct = directDraws && tier === 'webgpu';
	const high = playPreset === 'high' || playPreset === 'ultra';
	// The added object builds its opaque pipeline, the prepass depth pipeline where the screen
	// reads depth, and the occluder pipeline on the GPU-driven path at High and above. A device that
	// draws directly culls on the CPU, so it builds no occluder pipeline.
	const addedPipelines = direct
		? high
			? 2
			: 1
		: tier === 'webgl2'
			? 2
			: tier === 'webgpu' && high
				? 3
				: 1;
	return {
		tier,
		firstFramePreset: preset,
		playPreset,
		directDraws,
		firstFramePipelines,
		warmUpMs: 1,
		playPipelines: 0,
		addedPipelines,
		depthPrepass: tier === 'webgl2',
		afterPipelines: 0,
		magenta: 100,
		firstFrameSkippedDraws: 0,
		failures: [],
	};
}

describe('warmUpProblems', () => {
	it('accepts the GPU-driven pipelines on the indirect path', () => {
		expect(warmUpProblems(result(false, 29), 'webgpu')).toEqual([]);
	});

	it('follows the preset the first frame drew at, not the one the page ends on', () => {
		// At Medium the WebGPU path draws no bounce, so it builds no screen work.
		expect(warmUpProblems(result(false, 12, 'medium'), 'webgpu')).toEqual([]);
		// WebGL2 pays the six from High up too, and only 21 at Low and Medium.
		expect(warmUpProblems(result(false, 27, 'high', 'webgl2'), 'webgl2')).toEqual([]);
		expect(warmUpProblems(result(false, 21, 'medium', 'webgl2'), 'webgl2')).toEqual([]);
		expect(warmUpProblems(result(false, 21, 'low', 'webgl2'), 'webgl2')).toEqual([]);
		// Compatibility mode draws the 8-bit path, which has no bounce at any preset.
		expect(warmUpProblems(result(false, 12, 'high', 'webgpu-compat'), 'webgpu')).toEqual([]);
	});

	it("judges the added quad at the preset in force when it warmed up, not the first frame's", () => {
		// The check stepped from High to Medium after the first frame: the frame's 29 pipelines are
		// High's, and the quad warms up at Medium and builds its depth pipeline there or not at all.
		expect(warmUpProblems(result(false, 29, 'high', 'webgpu', 'medium'), 'webgpu')).toEqual([]);
		// Had it warmed up at High, its depth pipeline would be one of the three it builds.
		expect(warmUpProblems({ ...result(false, 29), addedPipelines: 1 }, 'webgpu')).toEqual([
			"the added object built 1 pipelines at 'high', not 3",
		]);
	});

	it('counts the depth pipeline wherever the screen texture reads depth, whatever the setting', () => {
		// WebGPU's setting is off at every preset, and the bounce light's screen texture draws the
		// prepass at High: the quad builds its opaque, prepass and occluder pipelines.
		expect(warmUpProblems({ ...result(false, 29), depthPrepass: false }, 'webgpu')).toEqual([]);
		expect(
			warmUpProblems({ ...result(false, 29), depthPrepass: false, addedPipelines: 1 }, 'webgpu'),
		).toEqual(["the added object built 1 pipelines at 'high', not 3"]);
		// The lowest tier turns WebGL2's setting off. At Low and Medium nothing else reads depth, so
		// the quad builds its opaque pipeline alone.
		for (const preset of ['low', 'medium']) {
			const lowest = { ...result(false, 21, preset, 'webgl2'), depthPrepass: false };
			expect(warmUpProblems({ ...lowest, addedPipelines: 1 }, 'webgl2')).toEqual([]);
			expect(warmUpProblems(lowest, 'webgl2')).toEqual([
				`the added object built 2 pipelines at '${preset}', not 1`,
			]);
		}
		// From High up, the bounce light still draws the prepass in the lowest tier.
		const lit = { ...result(false, 27, 'high', 'webgl2'), depthPrepass: false };
		expect(warmUpProblems(lit, 'webgl2')).toEqual([]);
		expect(warmUpProblems({ ...lit, addedPipelines: 1 }, 'webgl2')).toEqual([
			"the added object built 1 pipelines at 'high', not 2",
		]);
	});

	it('counts no occlusion culling on a phone, which keeps its setting off', () => {
		const phone = { ...result(false, 22), gpuOcclusion: false, addedPipelines: 2 };
		expect(warmUpProblems(phone, 'webgpu')).toEqual([]);
		// The calibration raised a phone from Low to High after the first frame.
		const raised = { ...phone, firstFramePreset: 'low', firstFramePipelines: 12 };
		expect(warmUpProblems(raised, 'webgpu')).toEqual([]);
		expect(warmUpProblems({ ...phone, addedPipelines: 3 }, 'webgpu')).toEqual([
			"the added object built 3 pipelines at 'high', not 2",
		]);
		expect(warmUpProblems({ ...phone, firstFramePipelines: 29 }, 'webgpu')).toEqual([
			"the first frame built 29 pipelines at 'high', not 22 or 23",
		]);
	});

	it('allows one more pipeline when the preset steps down during play', () => {
		// The software GPU steps High to Medium; the scale change builds the final pass's 8-bit
		// variant, so the object's measure holds two where its path builds one.
		expect(
			warmUpProblems(
				{ ...result(false, 29, 'high', 'webgpu', 'medium'), addedPipelines: 2 },
				'webgpu',
			),
		).toEqual([]);
		expect(
			warmUpProblems(
				{ ...result(false, 29, 'high', 'webgpu', 'medium'), addedPipelines: 3 },
				'webgpu',
			),
		).toEqual(["the added object built 3 pipelines at 'medium', not 1 or 2"]);
		// A warm-up at the same preset stays exact.
		expect(warmUpProblems({ ...result(false, 29), addedPipelines: 4 }, 'webgpu')).toEqual([
			"the added object built 4 pipelines at 'high', not 3",
		]);
	});

	it('accepts the smaller set of a device that draws directly', () => {
		// The direct path builds no culling pipeline and no GPU occlusion culling: 21 at High and
		// Ultra, 11 at Low and Medium. Its added object builds no occluder pipeline either.
		expect(warmUpProblems(result(true, 21), 'webgpu')).toEqual([]);
		expect(warmUpProblems(result(true, 21, 'ultra'), 'webgpu')).toEqual([]);
		expect(warmUpProblems(result(true, 11, 'medium'), 'webgpu')).toEqual([]);
		expect(warmUpProblems(result(true, 11, 'low'), 'webgpu')).toEqual([]);
	});

	it('holds a direct-draw device to the pipelines that its path builds', () => {
		expect(warmUpProblems(result(true, 16), 'webgpu')).toEqual([
			"the first frame built 16 pipelines at 'high', not 21 or 22",
		]);
		// The indirect path's count is wrong for the direct path, and the reverse.
		expect(warmUpProblems(result(true, 29), 'webgpu')).toEqual([
			"the first frame built 29 pipelines at 'high', not 21 or 22",
		]);
		expect(warmUpProblems(result(false, 21), 'webgpu')).toEqual([
			"the first frame built 21 pipelines at 'high', not 29 or 30",
		]);
		expect(warmUpProblems(result(false, 13), 'webgpu')).toEqual([
			"the first frame built 13 pipelines at 'high', not 29 or 30",
		]);
	});

	it('subtracts the culling pipeline on a compatibility-mode direct path', () => {
		expect(warmUpProblems(result(true, 11, 'high', 'webgpu-compat'), 'webgpu')).toEqual([]);
		expect(warmUpProblems(result(true, 13, 'high', 'webgpu-compat'), 'webgpu')).toEqual([
			"the first frame built 13 pipelines at 'high', not 11 or 12",
		]);
	});

	it('does not give a direct-draw device the occluder pipeline', () => {
		// The direct path culls on the CPU, so the added object builds its opaque and prepass
		// pipelines, two at High, where the indirect path builds three.
		expect(warmUpProblems({ ...result(true, 21), addedPipelines: 3 }, 'webgpu')).toEqual([
			"the added object built 3 pipelines at 'high', not 2",
		]);
	});

	it('does not judge play after a reused calibration, whose rounds did not draw', () => {
		// A stored check starts at its preset without drawing the rounds, so play builds the
		// pipelines those rounds would have. The first frame is still judged.
		expect(
			warmUpProblems({ ...result(false, 29), reusedCheck: true, playPipelines: 9 }, 'webgpu'),
		).toEqual([]);
		expect(
			warmUpProblems({ ...result(false, 21), reusedCheck: true, playPipelines: 9 }, 'webgpu'),
		).toEqual(["the first frame built 21 pipelines at 'high', not 29 or 30"]);
		// A fresh check still holds play to none.
		expect(
			warmUpProblems({ ...result(false, 29), reusedCheck: false, playPipelines: 9 }, 'webgpu'),
		).toEqual(['play built 9 pipelines']);
	});

	it("accepts the final pass's 8-bit variant, which a dropped render scale builds", () => {
		expect(warmUpProblems(result(false, 30), 'webgpu')).toEqual([]);
		expect(warmUpProblems(result(true, 22), 'webgpu')).toEqual([]);
	});

	it('names the preset it needs when a page reports none', () => {
		expect(warmUpProblems({ ...result(false, 29), firstFramePreset: null }, 'webgpu')).toEqual([
			'the first frame reported no preset, which this check has no pipeline count for on webgpu; it needs one of low, medium, high, ultra',
		]);
		expect(warmUpProblems({ ...result(false, 29), playPreset: null }, 'webgpu')).toEqual([
			"the object's warm-up reported no preset, which this check has no pipeline count for on webgpu; it needs one of low, medium, high, ultra",
		]);
	});

	it('names a preset that it has no count for instead of judging at another', () => {
		expect(warmUpProblems(result(false, 29, 'cinematic', 'webgpu', 'high'), 'webgpu')).toEqual([
			"the first frame reported the preset 'cinematic', which this check has no pipeline count for on webgpu; it needs one of low, medium, high, ultra",
		]);
		expect(warmUpProblems(result(false, 29, 'high', 'webgpu', 'cinematic'), 'webgpu')).toEqual([
			"the object's warm-up reported the preset 'cinematic', which this check has no pipeline count for on webgpu; it needs one of low, medium, high, ultra",
		]);
	});

	it('refuses a first frame that skipped draws, so objects in view were missing', () => {
		const skipped = { ...result(false, 29), firstFrameSkippedDraws: 3 };
		expect(warmUpProblems(skipped, 'webgpu')).toEqual([
			'the first frame skipped 3 draws, so objects in view were missing',
		]);
		const unmeasured = { ...result(false, 29), firstFrameSkippedDraws: null };
		expect(warmUpProblems(unmeasured, 'webgpu')).toEqual(['the page measured no first frame']);
	});
});
