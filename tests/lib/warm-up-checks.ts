// Checks of the warm-up page's result, shared by the Playwright test and the real-browser runner:
// the first frame builds the pipelines that it draws with, play builds none, and an object added
// during play shows once its warm-up has built its pipeline.

/** What the warm-up page publishes. */
export interface WarmUpResult {
	tier: string;
	/** True when the device culls on the CPU and draws each bucket directly. */
	directDraws: boolean;
	/**
	 * True when the engine reused a stored calibration. Its rounds therefore did not draw, so play
	 * builds the pipelines those rounds would have. The page forces a fresh check; a result that
	 * still names a reused one comes from a page that did not. The page reports it beside `mode` so
	 * the checker need not know the mode's shape.
	 */
	reusedCheck?: boolean;
	/** Pipelines that the first frame built. */
	firstFramePipelines: number | null;
	/** The preset in force when the first frame was drawn, which the check may have lowered since. */
	firstFramePreset: string | null;
	/** The preset in force while the sketch added the object and warmed it up. */
	playPreset: string | null;
	/** Time from the first build's start until none was building. */
	warmUpMs: number | null;
	/** Pipelines built while the scene played. */
	playPipelines: number;
	/** Pipelines built while the sketch added an object and warmed it up. */
	addedPipelines: number;
	/**
	 * The depth prepass setting while the object warmed up: on for WebGL2 and off for the other
	 * paths at every preset, and off for WebGL2 in the lowest tier (D-382). The screen texture draws
	 * the prepass wherever it reads depth, whatever the setting says.
	 */
	depthPrepass?: boolean;
	/** The GPU occlusion culling setting, which phones and tablets keep off at every preset (D-22). */
	gpuOcclusion?: boolean;
	/** Pipelines built after that. */
	afterPipelines: number;
	/** Pixels of the added object's color in the capture. */
	magenta: number;
	/** Draws that the first frame skipped, or null when the page measured no first frame. */
	firstFrameSkippedDraws: number | null;
	failures: string[];
}

/**
 * The pipelines that the first frame builds, by the path and the preset it drew at. The page draws
 * that frame at the preset the engine starts with, and the engine's own calibration may step down
 * afterwards, so the count follows the preset in the result's `firstFramePreset` rather than the one
 * the page ends on.
 *
 * The six that the preset adds are the bounce light's screen texture: its depth copy, the horizon
 * search, the denoise, the camera's colour copy, and the light's trace and denoise. The preset table
 * turns the light on at High and above, so WebGPU and WebGL2 pay the six from High up. Compatibility mode draws the 8-bit path, which the light leaves out
 * at every preset.
 *
 * WebGL2 also builds each scene pipeline with a prepass pair, so ten materials give twenty; WebGPU
 * builds them once each, with a depth pipeline for each of the scene's four vertex formats where the
 * screen texture reads depth, and the GPU-driven path's culling step with the three passes that
 * order its copies. The light clustering's four
 * compute pipelines and its depth reduction's four build behind the first frame, because this scene
 * holds no point, spot or area light. Every path also builds the final pass's full-precision build;
 * its 8-bit upscale variant comes after the first frame when the frame draws at the whole scale and
 * does not sharpen, which this scene does. A frame whose render scale drops before it ends builds
 * the upscale too, which the check's one-more allowance covers (D-402). GPU occlusion culling, which
 * WebGPU draws from High up, adds seven more there, and one to each object that warms up later.
 *
 * A WebGPU device that draws directly culls on the CPU: it builds no culling pipeline, and the
 * engine turns GPU occlusion culling off for it, which the High and Ultra presets otherwise add
 * seven pipelines for. Its first frame therefore builds 11 pipelines at Low and Medium and 21 at
 * High and Ultra. The indirect count at High is 29 on a desktop GPU, whose device kind allows GPU
 * occlusion culling; a phone or tablet keeps that off at High, so it builds 22, and a direct device
 * builds 21 either way. Safari 26 on an Apple GPU takes the direct path: its first frame builds 21
 * at High and 11 at Medium.
 */
const DIRECT_FIRST_FRAME_PIPELINES: Readonly<Record<string, number>> = {
	low: 11,
	medium: 11,
	high: 21,
	ultra: 21,
};
const FIRST_FRAME_PIPELINES: Readonly<Record<string, Readonly<Record<string, number>>>> = {
	webgl2: { low: 21, medium: 21, high: 27, ultra: 27 },
	webgpu: { low: 12, medium: 12, high: 29, ultra: 29 },
	'webgpu-compat': { low: 12, medium: 12, high: 12, ultra: 12 },
};
/** The pipelines that GPU occlusion culling adds to the first frame from High up. */
const OCCLUSION_PIPELINES = 7;
/** Pixels the added quad covers at the least, in the page's 320 x 180 capture. */
const ADDED_PIXELS = 100;
/** True at High and Ultra. */
const highUp = (preset: string): boolean => preset === 'high' || preset === 'ultra';
/**
 * True where the screen texture reads depth at this path and preset: the bounce light, which the
 * preset table turns on at High and above. Compatibility mode's 8-bit path
 * leaves the light out at every preset. The engine draws the depth prepass wherever the screen
 * texture reads depth, whatever the prepass setting says.
 */
const screenReadsDepth = (tier: string, preset: string): boolean =>
	tier !== 'webgpu-compat' && highUp(preset);

/**
 * What is wrong with a warm-up page's result on a GPU path; empty when nothing is. The first frame
 * builds the pipelines that its path's table names: the direct path has one of its own, which leaves
 * out the culling pipeline and GPU occlusion culling. Play builds none once a fresh check's rounds
 * have drawn; a reused check's play builds are expected, since its rounds did not draw. The object
 * that the sketch adds builds its own pipelines during its warm-up.
 *
 * Each count follows the preset in force when its work drew. The first frame draws before the
 * engine's own calibration can step down, so its count follows the first frame's preset. The added
 * object warms up during play, after the check, so its count follows the play preset. A result that
 * names no preset, or one that the table has no count for, fails by name rather than being judged at
 * another preset's count.
 */
export function warmUpProblems(result: WarmUpResult, gpu: 'webgpu' | 'webgl2'): string[] {
	const problems = result.failures.map((code) => `the engine failed with ${code}`);
	if (result.firstFrameSkippedDraws === null) problems.push('the page measured no first frame');
	else if (result.firstFrameSkippedDraws > 0)
		problems.push(
			`the first frame skipped ${result.firstFrameSkippedDraws} draws, so objects in view were missing`,
		);
	// A page that names no tier of its own is the one that the run asked for.
	const tier = result.tier in FIRST_FRAME_PIPELINES ? result.tier : gpu;
	// A WebGPU device that draws directly culls on the CPU, so it builds the direct path's set.
	const direct = result.directDraws === true && tier === 'webgpu';
	const counts: Readonly<Record<string, number>> = direct
		? DIRECT_FIRST_FRAME_PIPELINES
		: (FIRST_FRAME_PIPELINES[tier] ?? {});
	// GPU occlusion culling draws on WebGPU from High up, where its setting is on and the GPU culls.
	// A page that reports no setting holds a desktop's.
	const occludes = (preset: string) =>
		tier === 'webgpu' && highUp(preset) && !direct && result.gpuOcclusion !== false;
	const tableName = direct ? 'the direct path' : tier;
	const known = (preset: string | null): string | null =>
		preset !== null && preset in counts ? preset : null;
	const firstFramePreset = known(result.firstFramePreset);
	const playPreset = known(result.playPreset);
	const unknown = (work: string, reported: string | null) => {
		const named = reported === null ? 'no preset' : `the preset '${reported}'`;
		problems.push(
			`${work} reported ${named}, which this check has no pipeline count for on ${tableName}; it needs one of ${Object.keys(counts).join(', ')}`,
		);
	};
	if (firstFramePreset === null) unknown('the first frame', result.firstFramePreset);
	else {
		// A WebGL2 or compatibility-mode device that culls on the CPU builds no culling pipeline.
		// The direct WebGPU table already leaves that pipeline out.
		const expected =
			(counts[firstFramePreset] as number) -
			(result.directDraws === true && tier !== 'webgpu' ? 1 : 0) -
			(!direct && tier === 'webgpu' && highUp(firstFramePreset) && !occludes(firstFramePreset)
				? OCCLUSION_PIPELINES
				: 0);
		// A slow device can drop the render scale before the first frame ends, which builds the final
		// pass's 8-bit variant beside its full-precision one: the count may hold one more.
		if (result.firstFramePipelines !== expected && result.firstFramePipelines !== expected + 1)
			problems.push(
				`the first frame built ${result.firstFramePipelines} pipelines at '${firstFramePreset}', not ${expected} or ${expected + 1}`,
			);
	}
	if (playPreset === null) unknown("the object's warm-up", result.playPreset);
	else {
		// The added quad is unlit, and builds its opaque pipeline. Where the depth prepass draws, it
		// builds the prepass's depth pipeline beside it. The prepass draws while its setting is on,
		// and wherever the screen texture reads depth whatever the setting says. A page that reports
		// no setting holds its path's: on for WebGL2, off for the other paths.
		const setting = result.depthPrepass ?? tier === 'webgl2';
		const drawsPrepass = setting || screenReadsDepth(tier, playPreset);
		// GPU occlusion culling builds the quad a depth pipeline for the occluders' pass too, with or
		// without the prepass.
		const perObject = 1 + (drawsPrepass ? 1 : 0) + (occludes(playPreset) ? 1 : 0);
		// A preset that steps down during play can change the render scale, which builds the final
		// pass's 8-bit variant beside its full-precision one: only that case may hold one more.
		const stepping = result.firstFramePreset !== result.playPreset;
		if (
			result.addedPipelines !== perObject &&
			!(stepping && result.addedPipelines === perObject + 1)
		)
			problems.push(
				`the added object built ${result.addedPipelines} pipelines at '${playPreset}', not ${perObject}${stepping ? ` or ${perObject + 1}` : ''}`,
			);
	}
	if (result.warmUpMs === null || result.warmUpMs < 0)
		problems.push('the engine recorded no warm-up time');
	// A fresh check draws its rounds before play, so play must build none. A reused check starts at
	// its stored preset without drawing, so the play phase builds the pipelines those rounds would
	// have; the start is valid, and the play rule judges only a fresh check.
	if (result.reusedCheck !== true && result.playPipelines !== 0)
		problems.push(`play built ${result.playPipelines} pipelines`);
	if (result.afterPipelines !== 0)
		problems.push(`play after the warm-up built ${result.afterPipelines} pipelines`);
	if (result.magenta < ADDED_PIXELS)
		problems.push('the added object does not show after its warm-up');
	return problems;
}
