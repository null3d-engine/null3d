// The rows of the engine's quality preset table that the asset tool also reads: the settings that
// decide where a frame draws a depth prepass or occlusion culling's depth, and the engine memory's
// maximum. The engine's table
// (`src/quality/presets.ts`) takes these rows from here, and the asset tool's `assets budget`
// reads them to count a scene's pipelines and engine memory on each preset, so the two never
// disagree. The other rows stay in the engine's table.
//
// The module imports nothing and runs no code at its load, so Node runs it as it stands in the
// asset tool.

/**
 * The presets from the lightest to the heaviest.
 *
 * @type {import('./settings').QualityPresets}
 */
export const QUALITY_PRESETS = ['low', 'medium', 'high', 'ultra'];

/**
 * The shared rows of the preset table, each with its value on each preset, on WebGL2 where it
 * differs, when it can change and which values it takes.
 *
 * @type {import('./settings').SharedSettings}
 */
export const SHARED_SETTINGS = {
	// The size of ambient occlusion's targets, as a share of the render size each way: half on High
	// and Ultra, and 0 on Low and Medium, where ambient occlusion draws nothing even when the sketch
	// turns it on. A share above 0 draws a corner of the same targets, so it changes during play
	// with no new GPU object; a change to or from 0 adds or removes its passes, as `post.set` does.
	aoScale: {
		presets: [0, 0, 0.5, 0.5],
		changes: 'live',
		values: [0, 0.25, 0.5],
	},
	// The steps of each march of the sun's contact shadows, which ambient occlusion's last step
	// takes at its half size. 0 draws none. Contact shadows read the depth prepass, which WebGL2
	// draws on every preset, so its Medium takes the fewest steps. On WebGPU they would turn the
	// prepass on, so Medium leaves them off there. The steps live in a uniform block, so a change
	// makes no GPU object; a change to or from 0 adds or removes the steps' passes (D-135).
	contactShadowSteps: {
		presets: [0, 0, 8, 16],
		webgl2: [0, 4, 8, 16],
		changes: 'live',
		values: [0, 4, 8, 16],
	},
	// The size of screen-space reflections' grid, as a share of the render size each way: 0 on Low,
	// which phones run, where reflective surfaces keep the environment's light. A share above 0 draws
	// a corner of the same targets, so it changes during play with no new GPU object; a change to or
	// from 0 adds or removes the reflections' passes. The reflections share ambient occlusion's grid,
	// at the larger of the two scales (D-134).
	ssrScale: {
		presets: [0, 0.25, 0.5, 0.5],
		changes: 'live',
		values: [0, 0.25, 0.5],
	},
	// The rays that each texel of screen-space bounce light casts over its hemisphere, which draws
	// one bounce of the indirect light that the camera's view showed. 0 draws none: Low and Medium
	// keep the environment's light alone, and High and Ultra draw 4 and 8 rays. The light draws on
	// ambient occlusion's grid at half the render size, so its cost follows the render scale. At
	// 1920 x 1080 on a Mac's M5 Max it added 2.5 ms at High and 1.3 ms at Ultra on WebGPU, and
	// 0.8 ms at WebGL2's Medium. D-284 gives the figures.
	bounceRays: {
		presets: [0, 0, 4, 8],
		webgl2: [0, 4, 4, 8],
		changes: 'live',
		values: [0, 4, 8, 16],
	},
	// The depth prepass trades a second pass over the opaque objects' vertices for shading each
	// pixel once. WebGL2 draws it on every preset: on Apple GPUs, WebGL2 shades hidden pixels that
	// the prepass's early depth rejection skips. The other paths leave it off: there the GPU removes
	// hidden surfaces itself, and the second pass only adds time (D-43). The lowest quality tier
	// turns it off on WebGL2, and it changes during play with no new pipelines where ambient
	// occlusion, contact shadows, the bounce light and screen-space reflections draw it anyway.
	depthPrepass: {
		presets: [false, false, false, false],
		webgl2: [true, true, true, true],
		changes: 'live',
		values: 'flag',
	},
	// Two-phase occlusion culling on WebGPU: objects that large opaque objects hide do not draw. It
	// costs a depth-only draw of the occluders, a depth pyramid and a second culling dispatch, and
	// a check during play turns those passes off while they hide too little or make the GPU's frame
	// longer, as another program's GPU work can. High and Ultra, which desktops run, turn it on.
	// Phones and tablets keep it off on every preset until it passes on the phone GPUs whose
	// drivers other engines block for GPU culling (chooser.ts, D-22).
	gpuOcclusion: {
		presets: [false, false, true, true],
		changes: 'start',
		values: 'flag',
	},
	// The shared memory's maximum, from 256 MiB to the 4 GiB that the threaded core declares. Every
	// preset keeps the loader's default (D-04). A phone filled the whole 4 GiB in one tab; the
	// tablet's limit is not measured yet, and may lower the lighter presets' values (D-12).
	memoryMaximumMiB: {
		presets: [1024, 1024, 1024, 1024],
		changes: 'load',
		values: { min: 256, max: 4096, whole: true },
	},
};

/**
 * The most GPU memory in MiB that textures take on phones and tablets, whatever preset runs: half
 * the GPU texture memory at which a tablet's tab died (D-12). A page's own `textureMemoryMiB`
 * option still gives its value.
 */
export const MOBILE_TEXTURE_MEMORY_MIB = 1008;

/**
 * A row's value on a preset: its WebGL2 value on WebGL2 where the row gives one, or else its value
 * on every path.
 *
 * @template V
 * @param {{ readonly presets: readonly [V, V, V, V], readonly webgl2?: readonly [V, V, V, V] }} setting
 * @param {import('./settings').QualityPreset} preset
 * @param {boolean} webgl2 True on WebGL2.
 * @returns {V}
 */
export function settingValue(setting, preset, webgl2) {
	const values = (webgl2 && setting.webgl2) || setting.presets;
	return /** @type {V} */ (values[QUALITY_PRESETS.indexOf(preset)]);
}
