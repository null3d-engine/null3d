// The types of the preset table's rows that the engine shares with the asset tool (settings.js),
// which is plain JavaScript, so that Node runs it as it stands in the asset tool.

/** A quality preset: `low`, `medium`, `high` or `ultra`, from the lightest to the heaviest. */
export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

/** The presets from the lightest to the heaviest. */
export type QualityPresets = readonly ['low', 'medium', 'high', 'ultra'];

/** A value on each preset, from Low to Ultra. */
export type OnPresets<V> = readonly [V, V, V, V];

/** A row whose values are a list of choices, from the lightest to the heaviest. */
export interface ListRow<C extends readonly number[]> {
	readonly presets: OnPresets<C[number]>;
	readonly webgl2?: OnPresets<C[number]>;
	readonly changes: 'live';
	readonly values: C;
}

/** The shared rows of the preset table. */
export interface SharedSettings {
	/** The size of ambient occlusion's targets, as a share of the render size; 0 draws none. */
	readonly aoScale: ListRow<readonly [0, 0.25, 0.5]>;
	/** The steps of each march of the sun's contact shadows; 0 draws none. */
	readonly contactShadowSteps: ListRow<readonly [0, 4, 8, 16]> & {
		readonly webgl2: OnPresets<0 | 4 | 8 | 16>;
	};
	/** The size of screen-space reflections' grid, as a share of the render size; 0 draws none. */
	readonly ssrScale: ListRow<readonly [0, 0.25, 0.5]>;
	/** The rays of each texel of screen-space bounce light; 0 draws none. */
	readonly bounceRays: ListRow<readonly [0, 4, 8, 16]> & {
		readonly webgl2: OnPresets<0 | 4 | 8 | 16>;
	};
	/** True where each view draws a depth prepass whatever else draws. */
	readonly depthPrepass: {
		readonly presets: OnPresets<boolean>;
		readonly webgl2: OnPresets<boolean>;
		readonly changes: 'live';
		readonly values: 'flag';
	};
	/**
	 * True where WebGPU runs occlusion culling on a desktop, which draws the occluders' depth with
	 * pipelines of its own. Phones and tablets keep it off.
	 */
	readonly gpuOcclusion: {
		readonly presets: OnPresets<boolean>;
		readonly changes: 'start';
		readonly values: 'flag';
	};
	/** The most memory in MiB that the engine's shared memory grows to. */
	readonly memoryMaximumMiB: {
		readonly presets: OnPresets<number>;
		readonly changes: 'load';
		readonly values: { readonly min: number; readonly max: number; readonly whole: true };
	};
}

/** The presets from the lightest to the heaviest. */
export declare const QUALITY_PRESETS: QualityPresets;

/**
 * The most GPU memory in MiB that textures take on phones and tablets, whatever preset runs.
 */
export declare const MOBILE_TEXTURE_MEMORY_MIB: 1008;

/** The shared rows of the preset table. */
export declare const SHARED_SETTINGS: SharedSettings;

/**
 * A row's value on a preset: its WebGL2 value on WebGL2 where the row gives one, or else its value
 * on every path.
 */
export declare function settingValue<V>(
	setting: { readonly presets: OnPresets<V>; readonly webgl2?: OnPresets<V> },
	preset: QualityPreset,
	webgl2: boolean,
): V;
