// The docs side of the quality presets: the planned rows of the preset table, whose features are
// not built yet, each setting's name in the table and how the table prints its values, and the
// names of the device kinds and GPU paths in the tables of how the engine chooses a preset.
// tools/gen-docs.ts writes those tables on the quality presets page from this file and the
// engine's constants. Runtime code never imports this file, so the engine's files carry none of it.

import type { Tier } from '../shared/tier';
import { type DeviceKind, TABLET_MIN_EDGE } from './chooser';
import { MIB, QUALITY_SETTINGS, type Setting, type SettingChange } from './presets';

/**
 * The settings of features that are not built yet, with their planned value on each preset. A
 * feature moves its row into the engine's table (presets.ts) when it applies the setting.
 */
export const PLANNED_SETTINGS = {
	maxLights: {
		presets: [256, 256, 512, 1024],
		changes: 'start',
		values: { min: 1, max: 4096, whole: true },
	},
	maxLightsPerCluster: {
		presets: [32, 64, 64, 128],
		changes: 'start',
		values: { min: 1, max: 256, whole: true },
	},
} as const satisfies Record<string, Setting>;

/** Every row of the preset table: the settings that the engine applies, and the planned ones. */
const ALL_SETTINGS = { ...QUALITY_SETTINGS, ...PLANNED_SETTINGS };

/** The name of any setting in the preset table, applied or planned. */
export type AnySettingName = keyof typeof ALL_SETTINGS;

/** A setting's docs text. */
interface SettingDocs<T> {
	/** The setting's name in the preset table. */
	label: string;
	/**
	 * The docs page and heading that explain the setting, as a path from the docs folder with an
	 * anchor, such as `concepts/shadows.md#update-rates`. The table links the setting's name to it.
	 */
	page: string;
	/** A value as the table prints it. Without it, the table prints the value as it is. */
	print?: (value: T) => string;
}

const yesNo = (value: boolean) => (value ? 'yes' : 'no');
/** A limit in MiB as the table prints it. */
const limitMiB = (value: number) =>
	value === Number.POSITIVE_INFINITY ? 'none' : `${value.toLocaleString('en-US')} MiB`;
const ordinals: Record<number, string> = { 2: '2nd', 3: '3rd' };
/** An update interval in words: "every frame", "every 2nd frame". */
const everyNth = (frames: number) =>
	frames === 1 ? 'every frame' : `every ${ordinals[frames] ?? `${frames}th`} frame`;

/**
 * Each setting's name in the preset table, the page that explains it, and how the table prints its
 * values, in the order of the table's rows.
 */
export const SETTING_DOCS: {
	[K in AnySettingName]: SettingDocs<(typeof ALL_SETTINGS)[K]['presets'][number]>;
} = {
	maxPixelRatio: {
		label: 'Pixel ratio cap',
		page: 'concepts/quality-presets.md#pixel-ratio-cap',
		print: (value) => (value === Number.POSITIVE_INFINITY ? 'none' : String(value)),
	},
	minPixelRatio: {
		label: 'Lowest pixel ratio of the scene',
		page: 'concepts/quality-presets.md#a-floor-in-css-pixels',
		print: (value) => (value === 0 ? 'none' : String(value)),
	},
	minRenderScale: {
		label: 'Lowest render scale',
		page: 'concepts/quality-presets.md#dynamic-resolution',
	},
	maxRenderScale: {
		label: 'Highest render scale',
		page: 'concepts/quality-presets.md#dynamic-resolution',
	},
	antialias: {
		label: 'Anti-aliasing',
		page: 'concepts/quality-presets.md#anti-aliasing',
		print: (value) => ({ none: 'none', fxaa: 'FXAA', msaa: 'MSAA 4x' })[value],
	},
	momentTransparency: {
		label: 'Moment transparency',
		page: 'concepts/quality-presets.md#moment-transparency',
		print: yesNo,
	},
	shadowCascades: { label: 'Shadow cascades', page: 'concepts/shadows.md#settings' },
	shadowMapSize: { label: 'Shadow map size in texels', page: 'concepts/shadows.md#settings' },
	shadowFilter: {
		label: 'Shadow filter',
		page: 'concepts/shadows.md#filtering',
		print: (value) => `${value} x ${value} texels`,
	},
	softShadowSamples: {
		label: 'Soft shadow samples',
		page: 'concepts/shadows.md#soft-edges-that-follow-the-distance',
		print: (value) => (value === 0 ? 'off' : String(value)),
	},
	landShadowSteps: {
		label: 'Height-map shadow steps',
		page: 'concepts/shadows.md#shadows-from-a-height-map',
		print: (value) => (value === 0 ? 'off' : String(value)),
	},
	farCascadeInterval: {
		label: 'Far cascade updates',
		page: 'concepts/shadows.md#update-rates',
		print: everyNth,
	},
	followMovingCasters: {
		label: 'Far cascades follow moving casters',
		page: 'concepts/shadows.md#update-rates',
		print: yesNo,
	},
	keepStillShadows: {
		label: 'Kept maps of still casters',
		page: 'concepts/shadows.md#update-rates',
		print: yesNo,
	},
	farAnimationInterval: {
		label: 'Far-animation updates',
		page: 'api/animation.md#crowds',
		print: everyNth,
	},
	shadowCascadeBlend: {
		label: 'Blend between shadow cascades',
		page: 'concepts/shadows.md#blending-between-cascades',
		print: (value) => `${Math.round(Number(value) * 100)}% of each cascade`,
	},
	castShadows: {
		label: 'Sun cast shadows',
		page: 'concepts/quality-presets.md#the-lowest-quality-tier',
		print: yesNo,
	},
	shadowTiles: {
		label: 'Spot and point light shadow tiles',
		page: 'concepts/shadows.md#which-lights-get-tiles',
	},
	shadowTileSize: {
		label: 'Shadow tile size in texels',
		page: 'concepts/shadows.md#which-lights-get-tiles',
	},
	heroTileSize: {
		label: 'Hero shadow tile size in texels',
		page: 'concepts/shadows.md#a-hero-shadow',
	},
	pointLightShadows: {
		label: 'Point light shadows',
		page: 'concepts/shadows.md#spot-and-point-light-shadows',
		print: yesNo,
	},
	bloomSize: {
		label: "Bloom's largest level in texels on the short side",
		page: 'concepts/post-processing.md#the-size-of-the-base',
	},
	bloom: {
		label: 'Bloom',
		page: 'concepts/post-processing.md#bloom',
		print: yesNo,
	},
	aoScale: {
		label: 'Ambient occlusion',
		page: 'concepts/post-processing.md#where-ambient-occlusion-draws',
		print: (value) =>
			({ 0: 'off', 0.25: 'quarter resolution', 0.5: 'half resolution' })[Number(value)] ?? '',
	},
	contactShadowSteps: {
		label: 'Contact shadows',
		page: 'concepts/shadows.md#contact-shadows',
		print: (value) => (Number(value) > 0 ? `${value} steps at half resolution` : 'off'),
	},
	dofSamples: {
		label: 'Depth of field',
		page: 'concepts/post-processing.md#where-depth-of-field-draws',
		print: (value) => (Number(value) > 0 ? `${value} taps at half resolution` : 'off'),
	},
	motionBlurSamples: {
		label: 'Motion blur',
		page: 'concepts/post-processing.md#where-motion-blur-draws',
		print: (value) => (Number(value) > 0 ? `${value} taps` : 'off'),
	},
	subsurfaceSamples: {
		label: 'Subsurface light under the surface',
		page: 'api/material-layers.md#light-under-the-surface',
		print: (value) => (Number(value) > 0 ? `${value} taps each way` : 'lookup form'),
	},
	ssrScale: {
		label: 'Screen-space reflections',
		page: 'concepts/post-processing.md#where-screen-space-reflections-draw',
		print: (value) =>
			({ 0: 'off', 0.25: 'quarter resolution', 0.5: 'half resolution' })[Number(value)] ?? '',
	},
	ssrSteps: {
		label: 'Screen-space reflection steps per ray',
		page: 'concepts/post-processing.md#where-screen-space-reflections-draw',
	},
	bounceRays: {
		label: 'Screen-space bounce light',
		page: 'concepts/post-processing.md#screen-space-bounce-light',
		print: (value) => (Number(value) > 0 ? `${value} rays per texel` : 'off'),
	},
	exposureMeter: {
		label: "Automatic exposure's meter",
		page: 'concepts/post-processing.md#where-the-meter-runs',
		print: (value) =>
			value === 'histogram' ? 'histogram on WebGPU, else 16 x 16 cells' : '16 x 16 cells',
	},
	fogSlices: {
		label: 'Volumetric fog',
		page: 'concepts/environment.md#volumetric-fog',
		print: (value) => (Number(value) > 0 ? `${value} slices` : 'off, sun glow only'),
	},
	reflectionScale: {
		label: 'Reflection passes',
		page: 'api/render.md#reflection-passes',
		print: (value) =>
			({ 0.25: 'quarter resolution', 0.5: 'half resolution', 1: 'full resolution' })[
				Number(value)
			] ?? '',
	},
	probeSize: {
		label: 'Reflection probe maps',
		page: 'concepts/environment.md#cost-of-probes',
		print: (value) => `${value} x ${value}`,
	},
	areaLights: { label: 'Area lights per frame', page: 'api/lights.md#area-lights' },
	lightFit: {
		label: 'Depth-fitted light clusters (WebGPU)',
		page: 'concepts/lighting.md#clustered-forward-shading',
		print: yesNo,
	},
	lodThreshold: {
		label: 'Level of detail threshold',
		page: 'concepts/lod.md#how-the-engine-picks-a-level',
		print: (value) => (Number(value) > 0 ? `${value} px` : 'base levels only'),
	},
	lodShadowThreshold: {
		label: 'Level of detail threshold in shadows',
		page: 'concepts/lod.md#shadows',
		print: (value) =>
			Number(value) > 0 ? `${value} texel${Number(value) === 1 ? '' : 's'}` : 'base levels only',
	},
	cardThinning: {
		label: 'Leaf card thinning starts at',
		page: 'concepts/lod.md#leaf-cards',
		print: (value) => (Number(value) > 0 ? `${value} px` : 'every card draws'),
	},
	cardPixelRatio: {
		label: 'Pixel ratio that leaf card thinning counts up to',
		page: 'concepts/lod.md#leaf-cards',
		print: (value) => String(value),
	},
	lodFade: {
		label: 'Distance band fades',
		page: 'concepts/lod.md#fading-between-levels',
		print: yesNo,
	},
	physicalSky: {
		label: 'Physical sky',
		page: 'api/environment.md#the-physical-sky',
		print: (value) => (value ? 'from its tables' : 'the analytic sky stands in'),
	},
	cloudSteps: {
		label: 'Cloud march steps',
		page: 'api/environment.md#environments-cube-maps-and-the-sky',
		print: (value) => (Number(value) === 0 ? 'flat layer' : String(value)),
	},
	cloudResolution: {
		label: 'Cloud resolution',
		page: 'api/environment.md#environments-cube-maps-and-the-sky',
		print: (value) => `${Math.round(Number(value) * 100)}%`,
	},
	governor: {
		label: 'Frame-budget governor',
		page: 'concepts/quality-presets.md#the-frame-budget-governor',
		print: () => 'on phones and tablets',
	},
	governorLevels: {
		label: 'Governor raises the level threshold',
		page: 'concepts/quality-presets.md#the-frame-budget-governor',
		print: yesNo,
	},
	depthPrepass: {
		label: 'Depth prepass',
		page: 'concepts/quality-presets.md#the-depth-prepass',
		print: yesNo,
	},
	gpuOcclusion: {
		label: 'GPU occlusion culling (WebGPU)',
		page: 'concepts/culling.md#gpu-occlusion-culling-on-webgpu',
		print: yesNo,
	},
	morphTargets: {
		label: 'Morph targets per object on WebGL2',
		page: 'api/animation.md#morph-targets',
	},
	softwareOcclusion: {
		label: 'Software occlusion culling (WebGL2)',
		page: 'concepts/culling.md#software-occlusion-culling-on-webgl2',
		print: yesNo,
	},
	parallax: {
		label: 'Parallax occlusion mapping',
		page: 'api/materials.md#relief',
		print: yesNo,
	},
	softParticles: {
		label: 'Soft particles',
		page: 'api/particles.md#soft-particles',
		print: yesNo,
	},
	maxAnisotropy: {
		label: 'Anisotropic filtering cap',
		page: 'concepts/quality-presets.md#texture-filtering-and-uploads',
		print: (value) => `${value}x`,
	},
	uploadBytesPerFrame: {
		label: 'Texture uploads per frame',
		page: 'concepts/quality-presets.md#texture-filtering-and-uploads',
		print: (value) => `${value / MIB} MiB`,
	},
	maxLights: {
		label: 'Point and spot lights per frame',
		page: 'concepts/lighting.md#clustered-forward-shading',
	},
	maxLightsPerCluster: {
		label: 'Lights per cluster',
		page: 'concepts/lighting.md#clustered-forward-shading',
	},
	textureMemoryMiB: {
		label: 'Texture memory limit',
		page: 'concepts/quality-presets.md#texture-memory',
		print: limitMiB,
	},
	geometryMemoryMiB: {
		label: 'Geometry memory limit',
		page: 'concepts/quality-presets.md#fixed-limits',
		print: limitMiB,
	},
	shadowMemoryMiB: {
		label: 'Shadow map memory limit',
		page: 'concepts/quality-presets.md#fixed-limits',
		print: limitMiB,
	},
	maxPixels: {
		label: 'Canvas pixel limit',
		page: 'concepts/quality-presets.md#fixed-limits',
		print: (value) => (value === Number.POSITIVE_INFINITY ? 'none' : value.toLocaleString('en-US')),
	},
	memoryMaximumMiB: {
		label: 'Engine memory maximum',
		page: 'api/engine.md#memory',
		print: (value) => `${value} MiB`,
	},
};

/** A row of the preset table as the docs print it. */
export interface SettingRow {
	name: AnySettingName;
	label: string;
	/** The docs page and heading that explain the setting, from the docs folder. */
	page: string;
	/** Each preset's value in words, from Low to Ultra, with WebGL2's own where it differs. */
	values: string[];
	changes: SettingChange;
	/** True for a setting that the engine applies; false for a planned one. */
	built: boolean;
	setting: Setting;
}

/** Every row of the preset table, in the docs' order, with its values in words. */
export function settingRows(): SettingRow[] {
	return (Object.keys(SETTING_DOCS) as AnySettingName[]).map((name) => {
		const setting: Setting = ALL_SETTINGS[name];
		const docs = SETTING_DOCS[name] as SettingDocs<unknown>;
		const print = docs.print ?? String;
		return {
			name,
			label: docs.label,
			page: docs.page,
			values: setting.presets.map((value, preset) => {
				const webgl2 = setting.webgl2?.[preset] ?? value;
				return webgl2 === value
					? print(value)
					: `${print(value)} (${TIER_DOCS.webgl2}: ${print(webgl2)})`;
			}),
			changes: setting.changes,
			built: name in QUALITY_SETTINGS,
			setting,
		};
	});
}

/** When a setting can change, as the preset table says it. */
export const CHANGE_DOCS: Record<SettingChange, string> = {
	live: 'during play',
	preset: 'with the preset',
	start: 'at the start',
	load: 'before loading',
};

/** Each kind of device and its signals, as the table of starting presets gives them. */
export const DEVICE_DOCS: Record<DeviceKind, { name: string; pointer: string; screen: string }> = {
	phone: { name: 'Phone', pointer: 'coarse', screen: `under ${TABLET_MIN_EDGE} CSS pixels` },
	tablet: { name: 'Tablet', pointer: 'coarse', screen: `${TABLET_MIN_EDGE} CSS pixels or more` },
	desktop: { name: 'Desktop or laptop', pointer: 'fine', screen: 'any' },
};

/** Each GPU path's name, as the preset tables print it. */
export const TIER_DOCS: Record<Tier, string> = {
	webgpu: 'WebGPU',
	'webgpu-compat': "WebGPU's compatibility mode",
	webgl2: 'WebGL2',
};
