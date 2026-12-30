// Parity images: hold frames of the benchmark scenes from two kinds of benchmark page, and images of
// the feature scenes from null3D's image tests and their three.js twins, compared with three.js's
// own image rule. Everything here is pure. The parity command (bench/parity.ts), the feature parity
// test (bench/tests/parity.spec.ts) and the runner's parity plan (tests/lib/plans.ts) load the pages
// and write the files.
//
// The rule is the one that three.js's end-to-end test applies to its example screenshots
// (test/e2e/puppeteer.js and test/e2e/image.js in the three.js repository, at the release that the
// benchmark pages use). A pixel differs when the distance between its two RGB colors is more than a
// set share of the distance from black to white. Alpha does not count, and no pixel is excused as
// anti-aliasing. Two images match when strictly less than a set percentage of their pixels differ.
import { percent } from '../../packages/cli/src/compare.js';
import { TIERS, type Tier } from '../../packages/cli/src/page.js';
import { encodePng, type RgbaImage } from '../../packages/cli/src/png.js';
import { STOPS, TONE_MAPPINGS, toneMappingTest } from '../../tests/pages/lib/bright-scene.ts';
import { BACKGROUND_SCENES } from '../scenes/backgrounds.ts';
import { MODEL_NAMES } from '../scenes/gltf-models.ts';

export { encodePng, percent, type RgbaImage, TIERS, type Tier };

/** A pixel differs when its RGB distance is more than this share of the distance from black to white. */
export const PIXEL_THRESHOLD = 0.1;
/** Two images match when strictly less than this percentage of their pixels differ. */
export const MAX_DIFFERENT_PERCENT = 0.1;
/**
 * The limit for scenes with shadows, which three.js's rule would fail on shadow edges alone. three.js
 * softens each edge with five rotated taps of its shadow map, and null3D with a 3 x 3 filter of a
 * cascade whose texels have another size. The shadows fall in the same places, and only the pixels
 * that an edge crosses differ. `.dev/image-tests.md` records the measured shares.
 */
export const SHADOW_MAX_DIFFERENT_PERCENT = 0.5;

/**
 * The shadow-catcher scene's limit in compatibility mode alone, in percent of the pixels. The
 * material draws nothing where the light reaches it, so the sun's shadow fills the frame and its
 * softness sets the material's alpha. Core WebGPU and WebGL2 match three.js closely, under three.js's
 * own rule. On compatibility mode's 8-bit path, FXAA smoothed the shadow's edge after the color was
 * encoded, and that showed across the whole penumbra, where an opaque surface would show only a
 * brightness change: with the 3 x 3 filter, on a Mac's GPU, 0.019% of the pixels differed on core
 * WebGPU, 0.017% on WebGL2 and 2.382% in compatibility mode. The material blends, so the blend rule
 * now draws compatibility mode in HDR color with FXAA, and CI's software GPU measures 0.206% there,
 * against 2.377% on the 8-bit path. `.dev/image-tests.md` records the figures.
 */
export const SHADOW_CATCHER_MAX_DIFFERENT_PERCENT = 2.5;

/**
 * The limit for ambient occlusion. null3D finds the occlusion at half the render size from the depth
 * alone, and three.js at the whole size with a normal pass of its own, so the soft edges of the
 * darkened areas differ a little. With GTAOPass's defaults under 0.1% of the pixels differ, which
 * three.js's own rule passes, and with the wider search under 0.1% too. `.dev/image-tests.md` records
 * the measured shares.
 */
export const AO_MAX_DIFFERENT_PERCENT = 1;

/**
 * The limits for the two bloom scenes, sanity comparisons: null3D draws bloom through its own mip
 * chain, with `UnrealBloomPass`'s settings mapped onto it (D-21). The steadying of small bright
 * lights holds their glow back, the evenness rule lets wide bright areas keep theirs, and the chain
 * mirrors the picture past its edges where three.js's haze fades. The glow therefore falls in the
 * same places with about the same light, a few percent apart around the bright shapes and wider
 * from three.js at the edges. Measured at 640 x 360, pixels that differ by three.js's rule:
 * soft 4.691%, 4.691%, 4.672% on a Mac and 4.742%, 4.742%, 4.760% on SwiftShader; strong 24.830%,
 * 24.830%, 24.831% on a Mac and 24.913%, 24.913%, 24.931% on SwiftShader (WebGPU, compatibility
 * mode, WebGL2). The scenes keep null3D's own references (`bloom-soft`, `bloom-strong`).
 */
export const BLOOM_SOFT_MAX_DIFFERENT_PERCENT = 5.5;
export const BLOOM_STRONG_MAX_DIFFERENT_PERCENT = 28;
/**
 * The transparency scenes' limit in compatibility mode alone, in percent of the pixels. The rough
 * direct light of D-516 moves a few edge pixels across three.js's threshold: 0.113% of
 * transparency and 0.105% of transparency-solids on SwiftShader, against 0.006% or less on WebGPU
 * and WebGL2.
 */
export const TRANSPARENCY_COMPAT_LIMIT = 0.2;

/**
 * The alpha to coverage scene's limit. Coverage takes a whole sample of the pixel's four at each
 * step, so where the two engines' alphas differ in their last bits at a cut edge, a sample flips:
 * isolated edge pixels, 0.113% of the frame with WebGL2 on SwiftShader, where three.js's own two
 * renderers differ by 0.063%, and 0.153% on a Mac's GPU, where they differ by 0.155% (D-82).
 */
export const ALPHA_COVERAGE_MAX_DIFFERENT_PERCENT = 0.25;

/**
 * The alpha hash scene's limit, a sanity comparison. null3D keeps three.js's cells and threshold but
 * hashes each cell with integer math, so every GPU draws one pattern, where three.js's sine hash
 * draws a pattern of each GPU's own (D-82). The two patterns differ in most pixels of the hashed
 * cards: 5.0% of the frame on a Mac. The limit sits just above that. The image tests, against
 * null3D's own references, check the pattern itself.
 */
export const ALPHA_HASH_MAX_DIFFERENT_PERCENT = 6;

/**
 * The glass scene's limit in compatibility mode alone, in percent of the pixels. Measured on a
 * Mac and under SwiftShader: 0.048% and 0.048% of the pixels differ from three.js on core WebGPU,
 * 0.044% on WebGL2, and 0.126% and 0.124% in compatibility mode, whose 8-bit path averages the edge
 * samples of the tinted ball and the wall after it encodes them, all on those edges. Glass lets
 * light through, so compatibility mode now draws it in HDR color with FXAA, where three.js keeps
 * MSAA: 0.736% of the pixels differ on SwiftShader, all on edges (D-499). Under three.js's own rule
 * on the other tiers.
 */
export const TRANSMISSION_MAX_DIFFERENT_PERCENT = 0.8;

/**
 * The outline scenes' limit, in percent of the pixels. The outline is a look of null3D's own, so
 * these scenes are a sanity check: the twin draws the same line from the mask of three.js's
 * OutlinePass. The limit sits above the scene's own edges on SwiftShader's WebGPU, and below what a
 * line around the wrong parts gives.
 */
export const OUTLINE_MAX_DIFFERENT_PERCENT = 0.15;

/**
 * The limit for the vignette, a sanity comparison: null3D multiplies HDR color before the tone curve,
 * with `VignetteShader`'s offset and darkness mapped onto its size, intensity and falloff (D-77),
 * where three.js blends display color toward a gray. Under AgX the mapping matches three.js in all
 * but 0.000% of the grading scene's pixels. A vignette of a size 0.1 off differs in 2.2 to 40%,
 * and a missing one in 52 to 67%.
 */
export const VIGNETTE_MAX_DIFFERENT_PERCENT = 2;

/**
 * The limits of the lit scenes whose curved, glossy surfaces show specular anti-aliasing (D-79), in
 * percent of the pixels. null3D widens a highlight where the normal changes fast across a pixel by
 * Filament's kernel, and three.js by its own term, so the highlights of the smoothest surfaces and
 * the rims of glossy spheres differ. The other lighting terms match. Each limit sits just above the
 * scene's largest share on SwiftShader and on a Mac's GPU, which `.dev/image-tests.md` records.
 * The toy car's chrome trim, window frames and lamp covers are the same case, on a model that also
 * carries a clear coat, a sheen and glass. The thin film and the stretched lobe draw highlights
 * thinner and longer than a round one, so their rims move more pixels than any other scene's.
 * The sunset also reflects three.js's prefiltered environment, which three.js 0.187.0 filters
 * into a cube map, so its smooth spheres' reflections differ more in compatibility mode.
 */
export const SPECULAR_AA_LIMITS = {
	'standard-grid': 0.25,
	'environment-room': 0.4,
	'environment-venice': 0.19,
	'environment-venice-rotated': 0.3,
	'environment-venice-hdr': 0.19,
	'environment-room-hemisphere': 0.4,
	'lights-16': 0.15,
	'lights-fills': 0.15,
	'gltf-metal-rough': 0.34,
	'gltf-specular': 0.16,
	'gltf-ior': 0.21,
	'gltf-iridescence': 0.3,
	'gltf-iridescence-dielectric': 0.6,
	'gltf-iridescence-metallic': 2.7,
	'gltf-iridescence-suzanne': 0.4,
	'gltf-anisotropy': 0.6,
	// The Khronos grid of the stretched lobe, whose highlights cross more of the anti-aliasing
	// kernels than a round one, and whose smooth spheres mirror the environment.
	'gltf-anisotropy-strength': 0.6,
	'gltf-toy-car': 0.32,
} as const;

/**
 * The limits of the scenes whose rough surfaces stand in direct light, in percent of the pixels.
 * null3D spreads that light as a surface of small facets does (D-516), and three.js by Lambert's
 * law, so whole faces differ a little in brightness while every edge falls in the same place. Each
 * limit sits just above the scene's largest share, which `.dev/image-tests.md` records.
 */
export const ROUGH_LIGHT_LIMITS: Readonly<Partial<Record<string, number>>> = {
	's1-static': 2.5,
	s5: 0.5,
	'fog-linear': 0.35,
	'ortho-camera': 4,
};

/**
 * The compatibility tier's share for the environment scenes whose 8-bit path smooths edges with
 * FXAA and averages its samples after encoding them, so they differ from three.js there alone.
 * Measured on a Mac and under SwiftShader: the room 0.51% and 0.50%, and the room with a
 * hemisphere light 0.53% and 0.51%, against 0.20% on the other tiers.
 */
const ENVIRONMENT_COMPAT_LIMITS: Partial<Record<string, number>> = {
	room: 0.7,
	'room-hemisphere': 0.7,
};

/** The squared RGB distance from black to white, which scales a squared distance to [0, 1]. */
const MAX_SQUARED_DISTANCE = 255 * 255 * 3;
/** A diff image shows each matching pixel at this share of the reference pixel's value. */
const DIFF_DIM = 0.2;
const BYTES_PER_PIXEL = 4;
const OPAQUE = 255;

/** A hold frame that a benchmark page published, and what the page drew. */
export interface HoldFrame extends RgbaImage {
	/** The scene's name, such as s1. */
	scene: string;
	/** The object count that the page drew. */
	n: number;
}

export interface ImageComparison {
	/** Pixels whose colors differ by more than the per-pixel threshold. */
	differentPixels: number;
	/** The differing pixels' share of all pixels, from 0 to 1. */
	share: number;
	/** True when the share is under three.js's limit. */
	pass: boolean;
	/** The reference image dimmed, with each differing pixel in pure red. */
	diff: RgbaImage;
}

// The scenes and the pages that draw their hold frames.

/** Every benchmark scene. The benchmark runs, the page tests and the image tests cover each one. */
export const BENCH_SCENES = [
	's1',
	's1-static',
	's1-cells',
	's2',
	's3',
	's4',
	's5',
	's6',
	's7',
] as const;
export type BenchScene = (typeof BENCH_SCENES)[number];

/**
 * Why the parity checks leave a scene out: a feature that its three.js twin draws and null3D does
 * not draw yet, a twin page that cannot draw the scene, or a tier whose frame differs from the
 * twin's by more than the checks allow. Such a scene runs and has image
 * references of its own. The pull request that builds a feature takes it off here, and makes the
 * scene's references again.
 */
export const LEFT_OUT_OF_PARITY: Readonly<Record<BenchScene, readonly string[]>> = {
	s1: [],
	's1-static': [],
	's1-cells': [],
	s2: [],
	// Every check compares with WebGLRenderer's frame, on its tier and in the baseline between
	// three.js's renderers.
	s3: ["WebGLRenderer's shader for 256 point lights, which most GPUs cannot build"],
	s4: [
		"on WebGL2, more pixels that differ from WebGLRenderer's frame than three.js's two renderers differ by",
		// The fog measures the straight-line distance from the camera, and three.js the depth along
		// the view, so the town's far corners take more fog: 2.9% to 3.3% of the pixels differ on a
		// Mac's GPU. The fog scenes compare the same curves by three.js's own rule.
		"on every tier, fog by distance from the camera where three.js's fog follows the depth along the view",
	],
	s5: [],
	// Each engine draws bloom and ambient occlusion with its own technique, as the benchmarks guide
	// says for S6: null3D's mip-chain bloom against UnrealBloomPass, and occlusion that darkens only
	// ambient light against GTAOPass, which darkens the whole image.
	s6: ['on every tier, bloom and ambient occlusion that each engine draws with its own technique'],
	// A sky layer belongs to null3D's sky templates, and three.js has no equivalent: the twin draws
	// the sky without the layer, so the two frames differ by the layer's bands.
	s7: ["on every tier, the sky layer, which three.js's twin does not draw"],
};

/** The benchmark scenes whose hold frames the parity checks compare with three.js's. */
export const PARITY_SCENES: readonly BenchScene[] = BENCH_SCENES.filter(
	(scene) => LEFT_OUT_OF_PARITY[scene].length === 0,
);

/** The GPU interface a tier draws with: compatibility mode is WebGPU within lower limits. */
export function gpuApiOf(tier: Tier): 'webgpu' | 'webgl2' {
	return tier === 'webgl2' ? 'webgl2' : 'webgpu';
}

/**
 * Each kind of benchmark page: its folder, the switches that pick its GPU path and, for the null3D
 * pages that end in -low, the low-latency mode, for those that end in -cells-off, culling with no
 * grid cells skipped, for those that end in -half, color math at half precision, for those that
 * end in -prepass, the depth prepass, for the one that ends in -index, vertex shaders that read
 * instance data by index, for those that end in -one-pass and -two-pass, S2's boxes see-through
 * and double-sided in one draw or in two, for those that end in -hash, S2's boxes with the alpha
 * hash, for those that end in -depth32, shadow cascades in 32-bit float depth, for those that end
 * in -blend-off, S4's shadow cascades with no band between them, for those with -sky, a background
 * behind S1 (the benchmarks guide lists them), for those that end in -first, a background drawn
 * before the objects, for those that end in -box, a small box that writes depth, for those with
 * -skin-, a way of skinning that ?skinning= picks, for those that end in -timed, the time of each
 * WebGL call, for those that end in -synced, that time with a wait for the browser's GPU process
 * after each call, for those that end in -reflection-off, a scene with no environment map, and the
 * GPU interface it draws with.
 */
const PAGES = {
	'threejs-webgl': { folder: 'threejs', switches: 'renderer=webgl', api: 'webgl2' },
	'threejs-webgpu': { folder: 'threejs', switches: 'renderer=webgpu', api: 'webgpu' },
	'null3d-webgl2': { folder: 'null3d', switches: 'gpu=webgl2', api: 'webgl2' },
	'null3d-webgpu': { folder: 'null3d', switches: 'gpu=webgpu', api: 'webgpu' },
	'null3d-compat': { folder: 'null3d', switches: 'gpu=compat', api: 'webgpu' },
	'null3d-webgpu-low': { folder: 'null3d', switches: 'gpu=webgpu&latency=low', api: 'webgpu' },
	'null3d-webgl2-low': { folder: 'null3d', switches: 'gpu=webgl2&latency=low', api: 'webgl2' },
	'null3d-webgpu-cells-off': { folder: 'null3d', switches: 'gpu=webgpu&cells=off', api: 'webgpu' },
	'null3d-webgl2-cells-off': { folder: 'null3d', switches: 'gpu=webgl2&cells=off', api: 'webgl2' },
	'null3d-webgpu-half': { folder: 'null3d', switches: 'gpu=webgpu&half=on', api: 'webgpu' },
	'null3d-webgl2-half': { folder: 'null3d', switches: 'gpu=webgl2&half=on', api: 'webgl2' },
	'null3d-webgpu-prepass': { folder: 'null3d', switches: 'gpu=webgpu&prepass=on', api: 'webgpu' },
	'null3d-webgl2-prepass': { folder: 'null3d', switches: 'gpu=webgl2&prepass=on', api: 'webgl2' },
	'null3d-webgpu-index': {
		folder: 'null3d',
		switches: 'gpu=webgpu&instances=index',
		api: 'webgpu',
	},
	'null3d-webgpu-one-pass': { folder: 'null3d', switches: 'gpu=webgpu&sides=one', api: 'webgpu' },
	'null3d-webgl2-one-pass': { folder: 'null3d', switches: 'gpu=webgl2&sides=one', api: 'webgl2' },
	'null3d-webgpu-two-pass': { folder: 'null3d', switches: 'gpu=webgpu&sides=two', api: 'webgpu' },
	'null3d-webgl2-two-pass': { folder: 'null3d', switches: 'gpu=webgl2&sides=two', api: 'webgl2' },
	'null3d-webgpu-hash': { folder: 'null3d', switches: 'gpu=webgpu&alpha=hash', api: 'webgpu' },
	'null3d-webgl2-hash': { folder: 'null3d', switches: 'gpu=webgl2&alpha=hash', api: 'webgl2' },
	'null3d-webgpu-depth32': {
		folder: 'null3d',
		switches: 'gpu=webgpu&shadowdepth=32',
		api: 'webgpu',
	},
	'null3d-webgl2-depth32': {
		folder: 'null3d',
		switches: 'gpu=webgl2&shadowdepth=32',
		api: 'webgl2',
	},
	'null3d-webgpu-blend-off': {
		folder: 'null3d',
		switches: 'gpu=webgpu&shadowCascadeBlend=0',
		api: 'webgpu',
	},
	'null3d-webgl2-blend-off': {
		folder: 'null3d',
		switches: 'gpu=webgl2&shadowCascadeBlend=0',
		api: 'webgl2',
	},
	'null3d-webgpu-sky': { folder: 'null3d', switches: 'gpu=webgpu&sky', api: 'webgpu' },
	'null3d-webgl2-sky': { folder: 'null3d', switches: 'gpu=webgl2&sky', api: 'webgl2' },
	'null3d-webgpu-sky-clear': { folder: 'null3d', switches: 'gpu=webgpu&sky=clear', api: 'webgpu' },
	'null3d-webgpu-sky-room': { folder: 'null3d', switches: 'gpu=webgpu&sky=room', api: 'webgpu' },
	'null3d-webgpu-sky-texture': {
		folder: 'null3d',
		switches: 'gpu=webgpu&sky=texture',
		api: 'webgpu',
	},
	'null3d-webgpu-first': {
		folder: 'null3d',
		switches: 'gpu=webgpu&backgroundFirst',
		api: 'webgpu',
	},
	'null3d-webgpu-box': { folder: 'null3d', switches: 'gpu=webgpu&extraBox', api: 'webgpu' },
	'null3d-webgpu-sky-room-first': {
		folder: 'null3d',
		switches: 'gpu=webgpu&sky=room&backgroundFirst',
		api: 'webgpu',
	},
	'null3d-webgpu-sky-texture-first': {
		folder: 'null3d',
		switches: 'gpu=webgpu&sky=texture&backgroundFirst',
		api: 'webgpu',
	},
	'null3d-webgpu-skin-compute': {
		folder: 'null3d',
		switches: 'gpu=webgpu&skinning=compute',
		api: 'webgpu',
	},
	'null3d-webgpu-skin-full': {
		folder: 'null3d',
		switches: 'gpu=webgpu&skinning=full',
		api: 'webgpu',
	},
	'null3d-webgpu-skin-skip': {
		folder: 'null3d',
		switches: 'gpu=webgpu&skinning=skip',
		api: 'webgpu',
	},
	'null3d-webgpu-skin-narrow': {
		folder: 'null3d',
		switches: 'gpu=webgpu&skinning=narrow',
		api: 'webgpu',
	},
	'null3d-webgl2-timed': { folder: 'null3d', switches: 'gpu=webgl2&gl-timing', api: 'webgl2' },
	'null3d-webgl2-synced': {
		folder: 'null3d',
		switches: 'gpu=webgl2&gl-timing=sync',
		api: 'webgl2',
	},
	'null3d-webgpu-reflection-off': {
		folder: 'null3d',
		switches: 'gpu=webgpu&reflection=off',
		api: 'webgpu',
	},
	'null3d-webgl2-reflection-off': {
		folder: 'null3d',
		switches: 'gpu=webgl2&reflection=off',
		api: 'webgl2',
	},
} as const satisfies Record<string, { folder: string; switches: string; api: 'webgpu' | 'webgl2' }>;

export type PageKind = keyof typeof PAGES;
export const PAGE_KINDS = Object.keys(PAGES) as PageKind[];

/**
 * The page that runs a scene's shared per-frame code alone, with no engine: the motion and the
 * camera path that every engine's page runs. Its time per frame tells each engine's own work apart
 * from the scene code. It draws nothing, so it has no hold frame.
 */
export const SCENE_CODE = 'scene-code';
/** Every kind of page a benchmark run can time: the engines' pages and the scene code alone. */
export type BenchPageKind = PageKind | typeof SCENE_CODE;
export const BENCH_PAGE_KINDS: readonly BenchPageKind[] = [...PAGE_KINDS, SCENE_CODE];

/**
 * The GPU interface a benchmark page draws with. The scene-code page draws nothing, so it runs
 * wherever the WebGL2 pages run.
 */
export function gpuApiOfPage(kind: BenchPageKind): 'webgpu' | 'webgl2' {
	return kind === SCENE_CODE ? 'webgl2' : PAGES[kind].api;
}

/**
 * True for a null3D page, whose engine takes switches such as `?jobs=`. A kind that the table no
 * longer lists, from the record of an older run, counts by its name.
 */
export function isNull3dPage(kind: BenchPageKind): boolean {
	if (kind === SCENE_CODE) return false;
	return (PAGES[kind]?.folder ?? kind.split('-')[0]) === 'null3d';
}

/** The pages that a sweep of job worker counts runs: both null3D GPU paths, pipelined. */
export const JOBS_PAGES: readonly PageKind[] = ['null3d-webgpu', 'null3d-webgl2'];

/**
 * The job worker counts of a `--jobs` list, such as `1,2,4,8`, each once and in the order given.
 * It throws unless each count is a whole number above 0.
 */
export function readJobCounts(text: string | undefined): number[] {
	const counts = (text ?? '').split(',').filter(Boolean).map(Number);
	if (counts.length === 0 || !counts.every((n) => Number.isSafeInteger(n) && n > 0))
		throw new Error('--jobs: use a comma-separated list of whole numbers above 0, such as 1,2,4,8');
	return [...new Set(counts)];
}

/** Two pages whose frames must match. The diff image dims the reference's frame. */
export interface PagePair {
	candidate: PageKind;
	reference: PageKind;
}

/** On each GPU tier, the null3d page and the three.js page that it must match. */
export const TIER_PAIRS: Readonly<Record<Tier, PagePair>> = {
	webgpu: { candidate: 'null3d-webgpu', reference: 'threejs-webgpu' },
	compat: { candidate: 'null3d-compat', reference: 'threejs-webgpu' },
	webgl2: { candidate: 'null3d-webgl2', reference: 'threejs-webgl' },
};

// The feature scenes and their three.js twins.

/**
 * A feature scene: an image test of the manifest (tests/image/manifest.ts) whose scene a three.js
 * twin page also draws. Both build it from one data module in bench/scenes/.
 */
export interface FeatureScene {
	/** The image test that draws null3D's side. Its name names the scene. */
	test: string;
	/** The twin page's path from the server's root, with its own switches. */
	twin: string;
	/** Switches of the image page for null3D's side, such as `antialias=none`, or none. */
	switches?: string;
	/**
	 * Switches of the test's sketch module for null3D's side, or none: `tone=none` turns off the
	 * engine's default tone mapping, as three.js's twin draws with none. The image test itself keeps
	 * the engine's defaults.
	 */
	sketchSwitches?: string;
	/**
	 * True when only WebGLRenderer draws the twin. Its frame is then the reference on every tier,
	 * and the scene has no baseline between three.js's renderers.
	 */
	webglOnly?: boolean;
	/** The percentage of pixels under which the scene passes, where it is not three.js's limit. */
	limit?: number;
	/**
	 * The percentage in compatibility mode, where it differs from `limit`: its 8-bit path averages
	 * edge samples after it encodes them, and its Medium ceiling smooths edges with FXAA, so some
	 * scenes differ from three.js there alone.
	 */
	compatLimit?: number;
	/**
	 * True when WebGLRenderer's frame is the reference in compatibility mode, where WebGPURenderer
	 * draws the scene unlike every null3D path. The scene then has no baseline in that mode.
	 */
	compatWebgl?: boolean;
}

/** The percentage of pixels under which a feature scene passes on a tier, or on every tier. */
export const sceneLimit = (scene: FeatureScene, tier?: Tier): number | undefined =>
	tier === 'compat' && scene.compatLimit !== undefined ? scene.compatLimit : scene.limit;

const TWINS = '/bench/pages/threejs';
/** The sketch switch that turns off tone mapping, for sketches whose image tests keep the default curve. */
const NO_TONE = 'tone=none';

/**
 * The limits of the glTF model scenes whose images three.js's rule would fail for reasons outside
 * the loader, with the largest share measured on a Mac (`.dev/image-tests.md` records them). The
 * lamp's masked glass keeps its transmission map, so it differs from three.js in 0.095% to 0.148%
 * of its pixels, against the 0.093% to 0.120% by which three.js's two renderers differ, in fine
 * marks on the clear-coated metal rim and the beads, and on the glass's own highlights. The lamp
 * has no light map: the shared lit shader's two-level light map changes every lit material's
 * compiled shader, and its explicit level-0 radiance sample shifts SwiftShader's edge rounding.
 * The scene measures 0.127% on WebGPU, 0.147% in compatibility mode and 0.095% on WebGL2 under
 * SwiftShader, and 0.126%, 0.148% and 0.106% on a Mac's GPU. Its limits sit above those shares:
 * 0.14% on WebGPU and WebGL2, and 0.16% in compatibility mode. The masked glass scene differs in
 * 0.220% on WebGL2, in a one-pixel column at each pane's outer edge, where alpha to coverage takes
 * a whole sample at each step, as the alpha-coverage scene does. The instanced cubes have black
 * faces beside white ones at hundreds of edges, which compatibility mode's 8-bit path averages
 * after it encodes the colors: 0.41% differ there, and none on the other tiers. The same cubes compressed with meshopt
 * take the same limit, for the same edges. The clear coat test's tiles that show the coat alone
 * have the same bright edges on black: 0.14% differ in compatibility mode, under 0.01% elsewhere.
 * The glossy spheres of the metal-rough, specular and IOR scenes take specular anti-aliasing's
 * limits, and the toy car's glossy trim, glass and coat take it too.
 */
const MODEL_LIMITS: Partial<Record<(typeof MODEL_NAMES)[number], number>> = {
	// The centered fade shows its half-pixel edge on the lamp's masked glass: 0.152 to 0.218% of
	// the pixels differ, and compatibility mode takes the larger share.
	ktx2: 0.24,
	// The centered fade is the engine's default, and these models' masked surfaces show its
	// half-pixel edge against three.js's ramp: 0.14 to 0.27% of the alpha-modes model's pixels
	// differ, 0.44% of the transmission-mask model's and 0.253% of the interpolation test's masked
	// sphere. The limits sit above those shares; a future loader option can give a comparison
	// scene three.js's ramp instead.
	'alpha-modes': 0.35,
	'transmission-mask': 0.6,
	'texture-linear-interpolation': 0.3,
	clearcoat: 0.15,
	'metal-rough': SPECULAR_AA_LIMITS['gltf-metal-rough'],
	specular: SPECULAR_AA_LIMITS['gltf-specular'],
	ior: SPECULAR_AA_LIMITS['gltf-ior'],
	iridescence: SPECULAR_AA_LIMITS['gltf-iridescence'],
	'iridescence-dielectric': SPECULAR_AA_LIMITS['gltf-iridescence-dielectric'],
	'iridescence-metallic': SPECULAR_AA_LIMITS['gltf-iridescence-metallic'],
	'iridescence-suzanne': SPECULAR_AA_LIMITS['gltf-iridescence-suzanne'],
	anisotropy: SPECULAR_AA_LIMITS['gltf-anisotropy'],
	'anisotropy-strength': SPECULAR_AA_LIMITS['gltf-anisotropy-strength'],
	'toy-car': SPECULAR_AA_LIMITS['gltf-toy-car'],
};

/**
 * The limits of those model scenes in compatibility mode alone, which are looser than the scene's
 * own: its 8-bit path averages edge samples after it encodes them, so bright edges on black differ
 * from three.js only there. Measured on a Mac and under SwiftShader: the instanced cubes 0.40%
 * and 0.40% against nothing on the other tiers, and meshopt's the same cubes 0.40% and 0.40%.
 *
 * The clear coat, dispersion, iridescence, KTX2, toy car and masked glass models each hold a
 * material that blends or lets light through, so compatibility mode draws them in HDR color with
 * FXAA, where three.js keeps MSAA. They differ from three.js on their edges alone: under SwiftShader
 * every pixel by which they differ lies within one pixel of a step of more than 8 levels in either
 * picture. Each takes its figure with a small margin: the clear coat tiles 0.901%, the clear coat
 * over the environment 0.573%, dispersion 1.240%, the metal iridescence grid 2.706%, the
 * iridescent Suzanne 0.586%, KTX2 0.475%, the toy car 0.380% and the masked glass 0.611%.
 */
const MODEL_COMPAT_LIMITS: Partial<Record<(typeof MODEL_NAMES)[number], number>> = {
	instancing: 0.5,
	'meshopt-ext': 0.5,
	clearcoat: 1,
	'clearcoat-env': 0.7,
	dispersion: 1.4,
	'iridescence-metallic': 3,
	'iridescence-suzanne': 0.7,
	ktx2: 0.6,
	'toy-car': 0.5,
	'transmission-mask': 0.7,
};

/**
 * The glTF model scenes that three.js's WebGPURenderer draws wrong, so its WebGLRenderer's frame is
 * the reference on every tier. In the Khronos meshopt test, it draws the column of cubes with 16-bit
 * attributes black, and its WebGLRenderer draws them as null3D does. It also leaves out color morph
 * targets: r186 packs them into its morph texture, but its vertex stage adds only the positions'
 * and the normals' deltas. On the Khronos metal iridescence grid it draws the film as no colour,
 * and its two renderers then differ in 5.929% of the pixels on a Mac.
 */
const WEBGL_ONLY_MODELS: ReadonlySet<(typeof MODEL_NAMES)[number]> = new Set([
	'meshopt-khr',
	'morph-colors',
	'iridescence-metallic',
]);

/**
 * The glTF model scenes whose parity comparison draws no screen-space bounce light. The light
 * bounces one pass of the indirect light that the camera saw, which three.js does not draw, so a
 * frame with it differs from three.js by a lighting term that neither material feature owns. The
 * image tests keep the preset's light, and their references hold it.
 */
const NO_BOUNCE_MODELS: ReadonlySet<(typeof MODEL_NAMES)[number]> = new Set([
	'iridescence-dielectric',
	'dispersion',
	'emissive-strength',
]);

/**
 * Each feature scene that the exit gate's parity covers: standard materials, the light types
 * (point, spot and hemisphere lights, and the directional and ambient lights of the material
 * scenes), fog, tone mapping, the orthographic camera, glTF sample models through the loader, and
 * shadows at their own limit. The tone mappings compare without
 * anti-aliasing: null3D resolves the samples of an edge before it tone maps them, and three.js's
 * WebGLRenderer after, so a bright edge differs by design. The tone mapping spec compares each
 * tile's color with anti-aliasing on.
 */
export const FEATURE_SCENES: readonly FeatureScene[] = [
	{
		test: 'standard-grid',
		twin: `${TWINS}/standard-grid.html`,
		// Three.js has no screen-space bounce light, so the comparison draws only the terms both
		// engines have; the light is what pushed this row past its October margin.
		sketchSwitches: `${NO_TONE}&bounce=off`,
		limit: SPECULAR_AA_LIMITS['standard-grid'],
	},
	// The grid lit by an environment alone, against three.js's scene.environment from
	// PMREMGenerator: its RoomEnvironment, and an HDR file with a low sun, as it is and turned.
	...(['room', 'venice', 'venice-rotated'] as const).map(
		(env): FeatureScene => ({
			test: `environment-${env}`,
			twin: `${TWINS}/environment.html?env=${env.replace('-rotated', '&rotate')}`,
			sketchSwitches: NO_TONE,
			limit: SPECULAR_AA_LIMITS[`environment-${env}`],
			compatLimit: ENVIRONMENT_COMPAT_LIMITS[env],
		}),
	),
	// The sunset again, from its Radiance file, which the engine filters at load, against three.js's
	// HDRLoader with PMREMGenerator. The studio's OpenEXR file is left out. Its map matches the
	// tool's, but in compatibility mode its bright sphere edges differ from three.js in more pixels
	// than three.js's rule allows, as D-19 records.
	{
		test: 'environment-venice-hdr',
		twin: `${TWINS}/environment.html?env=venice`,
		sketchSwitches: NO_TONE,
		limit: SPECULAR_AA_LIMITS['environment-venice-hdr'],
	},
	// The room with a hemisphere light, whose light adds to the environment's in both engines.
	{
		test: 'environment-room-hemisphere',
		twin: `${TWINS}/environment.html?env=room&hemisphere`,
		sketchSwitches: NO_TONE,
		limit: SPECULAR_AA_LIMITS['environment-room-hemisphere'],
		compatLimit: ENVIRONMENT_COMPAT_LIMITS['room-hemisphere'],
	},
	{ test: 'standard-maps', twin: `${TWINS}/material-maps.html`, sketchSwitches: NO_TONE },
	// Bump maps, displacement maps with the normal or bump map of their heights, and wireframes,
	// which draw as three.js's do. A displaced surface without either map bends its normals by the
	// map's slope, which three.js does not, so relief-heights has no twin (D-136).
	{ test: 'relief', twin: `${TWINS}/relief.html`, sketchSwitches: NO_TONE },
	{ test: 'alpha-mask', twin: `${TWINS}/alpha-mask.html` },
	{
		test: 'alpha-coverage',
		twin: `${TWINS}/alpha-mask.html?mode=coverage`,
		limit: ALPHA_COVERAGE_MAX_DIFFERENT_PERCENT,
	},
	{
		test: 'alpha-hash',
		twin: `${TWINS}/alpha-mask.html?mode=hash`,
		limit: ALPHA_HASH_MAX_DIFFERENT_PERCENT,
	},
	// three.js's shadows ignore vertex alpha, so only the cards that their map cuts cast here.
	{
		test: 'alpha-mask-shadows',
		twin: `${TWINS}/alpha-mask.html?shadows`,
		sketchSwitches: 'ringShadows=off',
		limit: SHADOW_MAX_DIFFERENT_PERCENT,
	},
	// alpha-coverage-shadows has no twin: three.js cuts the shadow of alpha to coverage at 0.5, and
	// null3D at each card's own cutoff, which glTF's alpha mode MASK means (D-82).
	{
		test: 'transparency',
		twin: `${TWINS}/transparency.html`,
		sketchSwitches: NO_TONE,
		compatLimit: TRANSPARENCY_COMPAT_LIMIT,
	},
	{
		test: 'transparency-solids',
		twin: `${TWINS}/transparency.html?solids`,
		compatLimit: TRANSPARENCY_COMPAT_LIMIT,
	},
	// Glass balls against three.js's MeshPhysicalMaterial transmission: each bends the striped wall
	// through each ball, blurs it by its roughness and tints it by its volume, as three.js does.
	{
		test: 'transmission',
		twin: `${TWINS}/transmission.html`,
		sketchSwitches: NO_TONE,
		compatLimit: TRANSMISSION_MAX_DIFFERENT_PERCENT,
	},
	// Sprites blend, so compatibility mode draws them in HDR color with FXAA, where three.js keeps
	// MSAA: 0.337% of the pixels differ on SwiftShader, all on the sprites' edges (D-499).
	{ test: 'sprites', twin: `${TWINS}/sprites.html`, compatLimit: 0.4 },
	// Points against three.js's Points and PointsMaterial, whose WebGPURenderer draws them one pixel
	// wide, so WebGLRenderer's frame is the reference on every tier. WebGPU's samples within a pixel
	// lie mirrored top to bottom against WebGL's. So where a point's top or bottom edge crosses a row
	// of pixels, WebGPU covers other samples: 0.079% of the pixels differ on SwiftShader, and 0.056%
	// on a Mac's GPU. Compatibility mode's 8-bit path also averages edge samples after it encodes
	// them, at the edges of bright points on the wall: 0.119% differ on SwiftShader, and 0.110% on
	// a Mac's GPU. D-37 gives the detail.
	// Points blend, so compatibility mode draws them in HDR color with FXAA: 0.904% differ on
	// SwiftShader, all on the points' edges (D-499).
	{ test: 'points', twin: `${TWINS}/points.html`, webglOnly: true, limit: 0.15, compatLimit: 1 },
	// WebGPURenderer draws the two wide translucent bars greyer than WebGLRenderer, which every
	// null3D path matches off the edges, so compatibility mode compares with WebGLRenderer. Its
	// bars blend in HDR color with FXAA: 1.422% differ on SwiftShader, all on edges (D-499).
	{ test: 'lines', twin: `${TWINS}/lines.html`, compatWebgl: true, compatLimit: 1.5 },
	{ test: 'lines-basic', twin: `${TWINS}/lines.html?basic` },
	{ test: 'texture-background', twin: `${TWINS}/texture-background.html` },
	// three.js's sky, a blurred environment background and a cube map of six pictures.
	...BACKGROUND_SCENES.map(
		(bg): FeatureScene => ({
			test: `background-${bg}`,
			twin: `${TWINS}/backgrounds.html?bg=${bg}`,
			// three.js draws the flat cloud layer, and the volumetric tier has no twin there: the
			// comparison pins the engine's sky to the layer that three.js draws.
			sketchSwitches: 'cloudSteps=0',
		}),
	),
	{
		test: 'lights-16',
		twin: `${TWINS}/lights.html?lights=16`,
		// The bounce light moves the floor's picture, and three.js draws none of it.
		sketchSwitches: `${NO_TONE}&bounce=off`,
		limit: SPECULAR_AA_LIMITS['lights-16'],
	},
	// Three directional lights: the first lights the floor and the other two fill and rim it, as
	// three.js's three DirectionalLights do.
	{
		test: 'lights-fills',
		twin: `${TWINS}/lights.html?scene=fills`,
		sketchSwitches: NO_TONE,
		limit: SPECULAR_AA_LIMITS['lights-fills'],
	},
	{ test: 'lights-spot', twin: `${TWINS}/lights.html?scene=spot`, sketchSwitches: NO_TONE },
	{
		test: 'lights-hemisphere',
		twin: `${TWINS}/lights.html?scene=hemisphere`,
		sketchSwitches: NO_TONE,
	},
	// Rectangle lights against three.js's RectAreaLight, with the same fitted tables and formulas.
	{ test: 'lights-rect', twin: `${TWINS}/lights.html?scene=rect`, sketchSwitches: NO_TONE },
	{
		test: 'fog-linear',
		twin: `${TWINS}/fog.html?fog=linear`,
		limit: ROUGH_LIGHT_LIMITS['fog-linear'],
	},
	{ test: 'fog-exp2', twin: `${TWINS}/fog.html?fog=exp2` },
	...TONE_MAPPINGS.flatMap((tone) =>
		STOPS.map(
			(stops): FeatureScene => ({
				test: toneMappingTest(tone, stops),
				twin: `${TWINS}/tone-mapping.html?tone=${tone}&stops=${stops}&antialias=none`,
				switches: 'antialias=none',
				webglOnly: true,
			}),
		),
	),
	{
		test: 'ortho-camera',
		twin: `${TWINS}/ortho-camera.html`,
		limit: ROUGH_LIGHT_LIMITS['ortho-camera'],
	},
	...MODEL_NAMES.map(
		(model): FeatureScene => ({
			test: `gltf-${model}`,
			twin: `${TWINS}/gltf.html?model=${model}`,
			limit: MODEL_LIMITS[model],
			compatLimit: MODEL_COMPAT_LIMITS[model],
			...(NO_BOUNCE_MODELS.has(model) && { sketchSwitches: 'bounce=off' }),
			...(WEBGL_ONLY_MODELS.has(model) && { webglOnly: true }),
		}),
	),
	{
		test: 'shadows',
		twin: `${TWINS}/shadows.html`,
		sketchSwitches: NO_TONE,
		limit: SHADOW_MAX_DIFFERENT_PERCENT,
	},
	// A shadow-catcher plane against three.js's ShadowMaterial: both show the directional light's
	// shadow in the material's color and nothing where the light reaches the plane. The shadow edges
	// differ as the other shadow scenes' do, so core WebGPU and WebGL2 take that limit. Compatibility
	// mode has one of its own, because the surface shows nothing where the light reaches it: on the
	// 8-bit path, FXAA changed the material's alpha over the whole penumbra, where the `shadows` scene
	// changes only the brightness of an opaque surface. The limit's comment gives the figures.
	{
		test: 'shadow-catcher',
		twin: `${TWINS}/shadow-catcher.html`,
		sketchSwitches: NO_TONE,
		compatLimit: SHADOW_CATCHER_MAX_DIFFERENT_PERCENT,
	},
	// Skinning against three.js's SkinnedMesh.
	{
		test: 'skinning',
		twin: `${TWINS}/skinning.html`,
		sketchSwitches: NO_TONE,
	},
	// Morph targets against three.js's morphTargetInfluences. Compatibility mode's 8-bit path
	// averages the three spheres' edge samples after it encodes them, so 0.102% of the wide scene's
	// pixels differ there, all on outlines: 53 of the 234 on the red sphere, whose weights are all
	// 0. That scene takes a limit of its own. The close-up checks the deltas' half floats by three.js's
	// own rule on every tier.
	{
		test: 'morph',
		twin: `${TWINS}/morph.html`,
		sketchSwitches: NO_TONE,
		compatLimit: 0.2,
	},
	{
		test: 'morph-closeup',
		twin: `${TWINS}/morph.html?closeup`,
		sketchSwitches: NO_TONE,
	},
	// Bloom at two settings against three.js's UnrealBloomPass, which the porting skill's mapping
	// turns into null3D's settings. The composer's targets have no MSAA, so null3D's page draws
	// without anti-aliasing too.
	...(['soft', 'strong'] as const).map(
		(bloom): FeatureScene => ({
			test: `bloom-${bloom}`,
			twin: `${TWINS}/bloom.html?bloom=${bloom}`,
			switches: 'antialias=none',
			webglOnly: true,
			limit:
				bloom === 'strong' ? BLOOM_STRONG_MAX_DIFFERENT_PERCENT : BLOOM_SOFT_MAX_DIFFERENT_PERCENT,
		}),
	),
	// Ambient occlusion with GTAOPass's defaults and with a wider search, against three.js's
	// GTAOPass. The scene has ambient light alone, so darkening only the ambient light, as null3D
	// does, matches GTAOPass darkening the whole image. The composer's targets have no MSAA, so
	// null3D's page draws without anti-aliasing too.
	...(['default', 'wide'] as const).map(
		(ao): FeatureScene => ({
			test: `ao-${ao}`,
			twin: `${TWINS}/ao.html?ao=${ao}`,
			switches: 'antialias=none',
			webglOnly: true,
			limit: AO_MAX_DIFFERENT_PERCENT,
		}),
	),
	// A color grading table from a .cube file against three.js's LUTPass after its OutputPass, by
	// three.js's rule. With the vignette too, against VignetteShader, as a sanity comparison: the
	// vignette is a look of null3D's own. The .3dl test has no twin: three.js's LUT3dlLoader refuses
	// the sample file's grid, whose steps differ by one from rounding.
	{
		test: 'lut-cube',
		twin: `${TWINS}/grading.html`,
		switches: 'antialias=none',
		webglOnly: true,
	},
	{
		test: 'lut-vignette',
		twin: `${TWINS}/grading.html?mix`,
		switches: 'antialias=none',
		webglOnly: true,
		limit: VIGNETTE_MAX_DIFFERENT_PERCENT,
	},
	// Outlines with the engine's defaults and with a line around hidden parts, against the same line
	// drawn from the mask of three.js's OutlinePass. The composer's targets have no MSAA, so null3D's
	// page draws without anti-aliasing too. SwiftShader's WebGPU draws the ground's far edge and the
	// plain box's top edge a row apart from WebGL, so the scenes have a limit of their own.
	...(['plain', 'hidden'] as const).map(
		(outline): FeatureScene => ({
			test: `outline-${outline}`,
			twin: `${TWINS}/outline.html?outline=${outline}`,
			switches: 'antialias=none',
			webglOnly: true,
			limit: OUTLINE_MAX_DIFFERENT_PERCENT,
		}),
	),
];

/** The feature scene of an image test, or undefined when no twin draws that test's scene. */
export function featureScene(test: string): FeatureScene | undefined {
	return FEATURE_SCENES.find((scene) => scene.test === test);
}

/** The path of a feature scene's twin page that draws with one of three.js's renderers. */
export function twinPath({ twin, webglOnly }: FeatureScene, renderer: 'webgl' | 'webgpu'): string {
	return `${twin}${twin.includes('?') ? '&' : '?'}renderer=${webglOnly ? 'webgl' : renderer}`;
}

/** On a tier, the pages whose frames a feature scene compares. */
export function featurePair({ webglOnly, compatWebgl }: FeatureScene, tier: Tier): PagePair {
	const pair = TIER_PAIRS[tier];
	return webglOnly || (compatWebgl && tier === 'compat')
		? { ...pair, reference: 'threejs-webgl' }
		: pair;
}

/**
 * True when the difference between three.js's two renderers may excuse a feature scene's
 * difference on a tier: not in compatibility mode where that mode compares with WebGLRenderer
 * because WebGPURenderer draws the scene unlike every null3D path.
 */
export const featureBaseline = (scene: FeatureScene, tier: Tier): boolean =>
	!(scene.compatWebgl === true && tier === 'compat');

/** The tier that each null3D page kind of the tiers' comparisons draws a feature scene on. */
const FEATURE_TIERS: Partial<Record<PageKind, Tier>> = {
	'null3d-webgpu': 'webgpu',
	'null3d-compat': 'compat',
	'null3d-webgl2': 'webgl2',
};

/**
 * The path of the page of one kind that draws a feature scene: the twin for three.js's kinds, and
 * for a null3D kind, the image test on that kind's tier with the scene's sketch switches, from
 * `imagePath` (`featureImagePath` in tests/image/manifest.ts), and with the scene's
 * switches. The other null3D kinds, such as the low-latency ones, draw no feature scene, so they
 * get null.
 */
export function featurePagePath(
	scene: FeatureScene,
	kind: PageKind,
	imagePath: (tier: Tier) => string,
): string | null {
	if (kind === 'threejs-webgl') return twinPath(scene, 'webgl');
	if (kind === 'threejs-webgpu') return twinPath(scene, 'webgpu');
	const tier = FEATURE_TIERS[kind];
	if (tier === undefined) return null;
	return [imagePath(tier), scene.switches].filter(Boolean).join('&');
}

/**
 * Scenes that a benchmark run times against one three.js renderer, which the page tests, the image
 * tests, the parity checks, the device plans and CI's comparison of two builds leave out. Each
 * loads files that the run builds first, and draws on a desktop GPU's WebGPU only. The desert
 * compares null3D with three.js r187's meshlet renderer.
 */
export const MATCH_SCENES = ['desert'] as const;
export type MatchScene = (typeof MATCH_SCENES)[number];
/** Every scene that a benchmark run can time. */
export type RunScene = BenchScene | MatchScene;
export const RUN_SCENES: readonly RunScene[] = [...BENCH_SCENES, ...MATCH_SCENES];

/** True for a match scene. */
export function isMatchScene(scene: string): scene is MatchScene {
	return (MATCH_SCENES as readonly string[]).includes(scene);
}

/** The page kinds that each match scene has, in the order that a round of a run opens them. */
export const MATCH_PAGES: Readonly<Record<MatchScene, readonly PageKind[]>> = {
	desert: ['threejs-webgpu', 'null3d-webgpu'],
};

/** The dev-server path of one scene's page of one kind, with more switches after its own. */
export function pagePath(scene: RunScene, kind: BenchPageKind, switches = ''): string {
	const page = kind === SCENE_CODE ? { folder: SCENE_CODE, switches: '' } : PAGES[kind];
	return `/bench/pages/${page.folder}/${scene}.html?${[page.switches, switches].filter(Boolean).join('&')}`;
}

/**
 * The quality preset switch of every page whose frame a test compares with an image from elsewhere.
 * The references and three.js's frames come from desktops, where the engine chooses High within
 * each GPU path's ceiling. A phone or a tablet would choose a lighter preset, whose anti-aliasing
 * and anisotropy change the image, so each such page names High and every device draws the
 * desktop's settings. The switch also keeps the engine's crash marker from lowering the preset.
 */
export const REFERENCE_PRESET_SWITCH = 'preset=high';

/**
 * The anti-aliasing switch of every page whose frame is compared with an image from elsewhere, or
 * with another build's or engine's times. The stored references have multisampled edges, and
 * three.js draws four samples, while High draws FXAA (D-556). The image page
 * (tests/pages/image.ts) draws its sketches with the same mode unless its own switches ask for
 * another. The tests of the presets' own mode ask for `antialias=preset` there.
 */
export const REFERENCE_ANTIALIAS_SWITCH = 'aa=msaa';

/**
 * Whether page switches name an anti-aliasing mode, as the engine's `aa` or as the page's own
 * `antialias`, which `aa` would win over.
 */
export const namesAntialias = (switches: string): boolean => /(^|&)(aa|antialias)=/.test(switches);

/**
 * The switch that holds every animated character at every frame. S5 gives a far character a longer
 * update interval by default, which steps its pose and does less work than the three.js twin, which
 * poses every character in every frame. A hold frame that parity or the image tests compare, and a
 * comparison that measures equal work (D-52), both need every character posed in every frame.
 */
export const HOLD_EVERY_FRAME_SWITCH = 'anim=every';

/**
 * Switches that a scene's hold page always gets, whatever the command asks for.
 */
const SCENE_HOLD_SWITCHES: Partial<Record<BenchScene, string>> = { s5: HOLD_EVERY_FRAME_SWITCH };

/**
 * The dev-server path of the page that draws one scene's hold frame, at the references' preset and
 * anti-aliasing mode, with more switches. A three.js twin that copies the preset's settings reads
 * the same preset switch. A mode that `switches` names takes the place of the references' mode.
 */
export function holdPagePath(scene: BenchScene, kind: PageKind, switches = ''): string {
	// Only the null3D page takes the scene's own switches; the twin ignores them.
	const sceneSwitch = isNull3dPage(kind) ? SCENE_HOLD_SWITCHES[scene] : undefined;
	return pagePath(
		scene,
		kind,
		[
			sceneSwitch,
			'hold',
			REFERENCE_PRESET_SWITCH,
			namesAntialias(switches) ? '' : REFERENCE_ANTIALIAS_SWITCH,
			switches,
		]
			.filter(Boolean)
			.join('&'),
	);
}

/**
 * One page switch: a name of letters in words joined by hyphens, such as `display-check`, with a
 * value or none. A value holds letters, digits, `.`, `-`, `_` and `,`, such as `reversed-gl` or
 * `bc,etc2`.
 */
const PAGE_SWITCH = /^[a-z]+(-[a-z]+)*(=[\w.,-]+)?$/i;

/** The form of page switches, for error messages. */
const SWITCHES_FORM =
	'names of letters and hyphens, each with =value or none, joined by &, such as shadows=3 or display-check=off&hold';

/**
 * The page switches of a command's `option`, such as `--switches shadows=3`: names, each with a
 * value or none, joined by `&`. It throws unless the text has that form.
 */
export function readSwitches(text: string | undefined, option: string): string {
	if (!text) throw new Error(`${option}: give page switches: ${SWITCHES_FORM}`);
	if (text.startsWith('?'))
		throw new Error(`${option}: give page switches without the ?, such as shadows=3 or a=1&b`);
	const bad = text.split('&').find((entry) => !PAGE_SWITCH.test(entry));
	if (bad !== undefined)
		throw new Error(
			`${option}: ${bad ? `"${bad}" is not a page switch` : 'a switch is empty'}. Give ${SWITCHES_FORM}`,
		);
	return text;
}

/** The name that a comparison's image files start with. */
export function comparisonName(scene: string, { candidate, reference }: PagePair): string {
	return `${scene}-${candidate}-vs-${reference}`;
}

/** three.js's two renderers: how much their frames differ is the baseline for engine comparisons. */
export const BASELINE_PAIR: PagePair = { candidate: 'threejs-webgl', reference: 'threejs-webgpu' };

/** Where `bun run parity --save-baselines` keeps the stored baselines, from the repository root. */
export const STORED_BASELINES_FILE = 'bench/parity-baselines.json';

/**
 * How much three.js's two renderers differ on each scene's hold frame, as last measured on a device
 * that draws with both. A device that has only one of them, such as a phone without WebGPU, compares
 * with these instead.
 */
export type StoredBaselines = Partial<Record<BenchScene, number>>;

/** The stored baselines in a file's text; unknown scenes and values that are not a share drop out. */
export function parseStoredBaselines(text: string): StoredBaselines {
	const scenes = (JSON.parse(text) as { scenes?: Record<string, unknown> }).scenes ?? {};
	const baselines: StoredBaselines = {};
	for (const scene of BENCH_SCENES) {
		const share = scenes[scene];
		if (typeof share === 'number' && share >= 0 && share <= 1) baselines[scene] = share;
	}
	return baselines;
}

/** The file's text for stored baselines, in scene order. */
export function formatStoredBaselines(baselines: StoredBaselines): string {
	const scenes: StoredBaselines = {};
	for (const scene of BENCH_SCENES) {
		const share = baselines[scene];
		if (share !== undefined) scenes[scene] = share;
	}
	const note =
		"How much three.js's two renderers differ on each scene's hold frame, as a share of pixels. Written by `bun run parity --save-baselines`.";
	return `${JSON.stringify({ note, scenes }, null, '\t')}\n`;
}

/**
 * True when a comparison of two engines passes: under three.js's limit, or no worse than three.js's
 * own two renderers differ on the same frame. Rasterizers disagree on edges and on objects one or
 * two pixels wide, and three.js's rule counts every such pixel. An engine that matches three.js as
 * closely as three.js's renderers match each other draws the same scene.
 */
export function passesWithBaseline(
	share: number,
	baselineShare: number | null,
	limitPercent = MAX_DIFFERENT_PERCENT,
): boolean {
	return share * 100 < limitPercent || (baselineShare !== null && share <= baselineShare);
}

/**
 * How much two images differ, and what may differ, in words for a report. A `stored` baseline was
 * measured on another device, because this one cannot draw with both of three.js's renderers. A
 * scene with a limit of its own, such as a scene with shadows, names it as the scene's limit.
 */
export function differenceText(
	{ share }: Pick<ImageComparison, 'share'>,
	baselineShare: number | null = null,
	stored = false,
	limitPercent = MAX_DIFFERENT_PERCENT,
): string {
	const rule = limitPercent === MAX_DIFFERENT_PERCENT ? "three.js's rule" : "the scene's limit";
	const limit = `${percent(share)} of pixels differ; ${rule} allows under ${limitPercent}%`;
	if (baselineShare === null) return limit;
	const where = stored ? `, in ${STORED_BASELINES_FILE} from a device that draws with both` : '';
	return `${limit}, and three.js's two renderers differ by ${percent(baselineShare)}${where}`;
}

// The parity command's switches.

export interface Comparison extends PagePair {
	/** How the command's report names the comparison: a GPU tier, or the two page kinds. */
	label: string;
	/** The GPU tier that a comparison of the tiers is on, which picks each feature scene's pair. */
	tier?: Tier;
}

/** True for the name of a benchmark scene, whose hold frames the benchmark pages draw. */
export function isBenchScene(name: string): name is BenchScene {
	return (BENCH_SCENES as readonly string[]).includes(name);
}

/** Every scene that the parity command can compare: the benchmark scenes, then the feature scenes. */
export const PARITY_SCENE_NAMES: readonly string[] = [
	...BENCH_SCENES,
	...FEATURE_SCENES.map((scene) => scene.test),
];

/** The scenes that the parity command compares when no `--scene` names others. */
export const DEFAULT_PARITY_SCENES: readonly string[] = [
	...PARITY_SCENES,
	...FEATURE_SCENES.map((scene) => scene.test),
];

export interface ParityOptions {
	/** The scenes to compare: benchmark scenes, and the image tests of feature scenes. */
	scenes: string[];
	comparisons: Comparison[];
	/** Save how much three.js's two renderers differ on each scene, for devices that lack one. */
	saveBaselines: boolean;
	/**
	 * Page switches that every benchmark scene's hold page gets, such as `shadows=3`, or an empty
	 * string. The feature scenes' pages take none.
	 */
	switches: string;
}

export const PARITY_USAGE =
	'usage: bun run parity [-- [--scene <scenes>] [--tier <tiers>] [--pair <page kind>,<page kind>] [--switches <switches>] [--save-baselines]]';

function readList<T extends string>(
	value: string | undefined,
	choices: readonly T[],
	what: string,
): T[] {
	const items = (value ?? '').split(',').filter(Boolean);
	if (items.length === 0)
		throw new Error(`name at least one ${what}: ${choices.join(', ')}\n${PARITY_USAGE}`);
	return [
		...new Set(
			items.map((item) => {
				const choice = choices.find((c) => c === item);
				if (choice === undefined)
					throw new Error(`"${item}" is not a ${what}. Use one of: ${choices.join(', ')}.`);
				return choice;
			}),
		),
	];
}

/**
 * Reads the parity command's switches. With no switch, it compares every scene of the parity checks,
 * the benchmark scenes and the feature scenes, on every GPU tier. `--scene` can name any benchmark
 * scene, to see how far one still differs, and any feature scene by its image test. `--pair a,b`
 * compares page kind a with page kind b instead, where b is the reference.
 */
export function parseParityArgs(args: readonly string[]): ParityOptions {
	let scenes: string[] = [...DEFAULT_PARITY_SCENES];
	let tiers: Tier[] | undefined;
	let pair: PageKind[] | undefined;
	let saveBaselines = false;
	let switches = '';
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--') continue;
		if (arg === '--save-baselines') saveBaselines = true;
		else if (arg === '--switches') switches = readSwitches(args[++i], '--switches');
		else if (arg === '--scene') scenes = readList(args[++i], PARITY_SCENE_NAMES, 'scene');
		else if (arg === '--tier') tiers = readList(args[++i], TIERS, 'tier');
		else if (arg === '--pair') pair = readList(args[++i], PAGE_KINDS, 'page kind');
		else throw new Error(`unknown option ${arg}\n${PARITY_USAGE}`);
	}
	if (tiers && pair) throw new Error('use --tier or --pair, not both');
	if (saveBaselines && switches)
		throw new Error(
			'use --save-baselines without --switches: the baselines are of the plain scenes',
		);
	if (pair) {
		const [candidate, reference] = pair;
		if (pair.length !== 2 || !candidate || !reference)
			throw new Error(
				`--pair needs two different page kinds, such as threejs-webgl,threejs-webgpu`,
			);
		return {
			scenes,
			comparisons: [{ label: `${candidate} vs ${reference}`, candidate, reference }],
			saveBaselines,
			switches,
		};
	}
	return {
		scenes,
		comparisons: (tiers ?? [...TIERS]).map((tier) => ({ label: tier, tier, ...TIER_PAIRS[tier] })),
		saveBaselines,
		switches,
	};
}

// Frames and the rule.

const isPositiveInteger = (value: unknown): value is number =>
	Number.isSafeInteger(value) && (value as number) > 0;

function checkImage(image: RgbaImage, what: string): void {
	const { width, height, data } = image;
	if (!isPositiveInteger(width) || !isPositiveInteger(height))
		throw new RangeError(`${what} has no valid size: ${width} x ${height}`);
	if (data.length !== width * height * BYTES_PER_PIXEL)
		throw new RangeError(
			`${what} holds ${data.length} bytes, not the ${width * height * BYTES_PER_PIXEL} that ${width} x ${height} RGBA8 pixels need`,
		);
}

/**
 * Reads the frame from a hold page's published result, `{ ok, scene, n, width, height, pixels }`,
 * whose pixels are RGBA8 rows in base64, top row first. It throws the page's own error when the
 * page failed, and an error that names the fault when the result is not a whole frame.
 */
export function decodeHoldResult(result: unknown): HoldFrame {
	const fields = succeededResult(result);
	const { scene, n } = fields;
	if (typeof scene !== 'string') throw new Error('the result does not name its scene');
	if (!Number.isSafeInteger(n) || (n as number) < 0)
		throw new Error(`the result has no valid object count: ${n}`);
	return frameOf(scene, n as number, fields);
}

/**
 * Reads the frame of a feature scene `scene` from a page's published result,
 * `{ ok, width, height, pixels }`: an image test page's or a twin's. The frame counts no objects,
 * because the two pages draw one scene module. It throws as `decodeHoldResult` does.
 */
export function decodeFeatureResult(result: unknown, scene: string): HoldFrame {
	return frameOf(scene, 0, succeededResult(result));
}

/** A published result's fields. It throws unless the result is an object of a page that succeeded. */
function succeededResult(result: unknown): Record<string, unknown> {
	if (typeof result !== 'object' || result === null)
		throw new Error('the page published no result object');
	const fields = result as Record<string, unknown>;
	if (fields.ok !== true)
		throw new Error(
			typeof fields.error === 'string' ? fields.error : 'the page failed without a message',
		);
	return fields;
}

/** The frame in a result's `width`, `height` and `pixels`. It throws unless they make a whole frame. */
function frameOf(
	scene: string,
	n: number,
	{ width, height, pixels }: Record<string, unknown>,
): HoldFrame {
	if (typeof pixels !== 'string') throw new Error('the result has no pixels');
	const frame = {
		scene,
		n,
		width: width as number,
		height: height as number,
		data: Buffer.from(pixels, 'base64'),
	};
	checkImage(frame, 'the frame');
	return frame;
}

/**
 * Compares two images with three.js's rule. The diff image dims the reference image and marks each
 * differing pixel in red. Images of different sizes are refused.
 */
export function compareImages(reference: RgbaImage, candidate: RgbaImage): ImageComparison {
	checkImage(reference, 'the reference image');
	checkImage(candidate, 'the candidate image');
	const { width, height } = reference;
	if (candidate.width !== width || candidate.height !== height) {
		throw new RangeError(
			`the images differ in size: ${width} x ${height} and ${candidate.width} x ${candidate.height}`,
		);
	}
	const a = reference.data;
	const b = candidate.data;
	const diff = new Uint8Array(a.length);
	const thresholdSquared = PIXEL_THRESHOLD * PIXEL_THRESHOLD;
	let differentPixels = 0;
	for (let i = 0; i < a.length; i += BYTES_PER_PIXEL) {
		const red = a[i] ?? 0;
		const green = a[i + 1] ?? 0;
		const blue = a[i + 2] ?? 0;
		const dr = red - (b[i] ?? 0);
		const dg = green - (b[i + 1] ?? 0);
		const db = blue - (b[i + 2] ?? 0);
		if ((dr * dr + dg * dg + db * db) / MAX_SQUARED_DISTANCE > thresholdSquared) {
			differentPixels++;
			diff[i] = 255;
		} else {
			diff[i] = red * DIFF_DIM;
			diff[i + 1] = green * DIFF_DIM;
			diff[i + 2] = blue * DIFF_DIM;
		}
		diff[i + 3] = OPAQUE;
	}
	const share = differentPixels / (width * height);
	return {
		differentPixels,
		share,
		pass: share * 100 < MAX_DIFFERENT_PERCENT,
		diff: { width, height, data: diff },
	};
}

/**
 * Compares a candidate page's hold frame with a reference page's frame. Frames of different scenes
 * or object counts are refused, because their difference would say nothing about the engines.
 */
export function compareFrames(candidate: HoldFrame, reference: HoldFrame): ImageComparison {
	if (candidate.scene !== reference.scene)
		throw new Error(`the pages drew different scenes: ${candidate.scene} and ${reference.scene}`);
	if (candidate.n !== reference.n)
		throw new Error(`the pages drew different object counts: ${candidate.n} and ${reference.n}`);
	return compareImages(reference, candidate);
}

function sideBySide(left: RgbaImage, right: RgbaImage): RgbaImage {
	if (left.height !== right.height)
		throw new RangeError(`the images differ in height: ${left.height} and ${right.height}`);
	const { height } = left;
	const width = left.width + right.width;
	const leftRow = left.width * BYTES_PER_PIXEL;
	const rightRow = right.width * BYTES_PER_PIXEL;
	const data = new Uint8Array(width * height * BYTES_PER_PIXEL);
	for (let y = 0; y < height; y++) {
		const row = y * width * BYTES_PER_PIXEL;
		data.set(left.data.subarray(y * leftRow, (y + 1) * leftRow), row);
		data.set(right.data.subarray(y * rightRow, (y + 1) * rightRow), row + leftRow);
	}
	return { width, height, data };
}

/**
 * The PNG files that a comparison saves, each with its file name: the two frames side by side with
 * the candidate on the left, and the diff image.
 */
export function parityFiles(
	name: string,
	candidate: RgbaImage,
	reference: RgbaImage,
	diff: RgbaImage,
): { file: string; png: Uint8Array }[] {
	return [
		{ file: `${name}-inputs.png`, png: encodePng(sideBySide(candidate, reference)) },
		{ file: `${name}-diff.png`, png: encodePng(diff) },
	];
}
