import { beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { type EngineError, setErrorFixes } from '../errors/engine-error';
import { ERROR_FIXES, type ErrorCode } from '../errors/fixes';
import {
	MAP_ROW_SLOT_COAT,
	MAP_ROW_SLOT_SHEEN_COLOR,
	MAP_ROW_SLOT_THICKNESS,
	MAP_ROW_SLOT_TRANSMISSION,
	MAP_SLOT_ANISOTROPY,
	MAP_SLOT_BASE_COLOR,
	MAP_SLOT_BUMP,
	MAP_SLOT_COAT,
	MAP_SLOT_COAT_NORMAL,
	MAP_SLOT_COAT_ROUGHNESS,
	MAP_SLOT_DIFFUSE_TRANSMISSION,
	MAP_SLOT_DIFFUSE_TRANSMISSION_COLOR,
	MAP_SLOT_DISPLACEMENT,
	MAP_SLOT_EMISSIVE,
	MAP_SLOT_IRIDESCENCE,
	MAP_SLOT_IRIDESCENCE_THICKNESS,
	MAP_SLOT_LIGHT,
	MAP_SLOT_LIGHT_MAP_DIRECTION,
	MAP_SLOT_NORMAL,
	MAP_SLOT_OCCLUSION,
	MAP_SLOT_SHEEN_COLOR,
	MAP_SLOT_SHEEN_ROUGHNESS,
	MAP_SLOT_SPECULAR_COLOR,
	MAP_SLOT_SPECULAR_INTENSITY,
	MAP_SLOT_THICKNESS,
	MAP_SLOT_TRANSMISSION,
	MATERIAL_FEATURE_ADDITIVE,
	MATERIAL_FEATURE_ALPHA_HASH,
	MATERIAL_FEATURE_ALPHA_MASK,
	MATERIAL_FEATURE_ALPHA_TO_COVERAGE,
	MATERIAL_FEATURE_ANISOTROPY,
	MATERIAL_FEATURE_BLEND,
	MATERIAL_FEATURE_CASTER_COVERAGE,
	MATERIAL_FEATURE_CASTS_BOTH_FACES,
	MATERIAL_FEATURE_COAT_SHEEN,
	MATERIAL_FEATURE_DECAL,
	MATERIAL_FEATURE_DOUBLE_SIDED,
	MATERIAL_FEATURE_FLAT_SHADING,
	MATERIAL_FEATURE_IRIDESCENCE,
	MATERIAL_FEATURE_MULTIPLY,
	MATERIAL_FEATURE_NO_COLOR_WRITE,
	MATERIAL_FEATURE_NO_CONTACT_SHADOWS,
	MATERIAL_FEATURE_NO_DEPTH_TEST,
	MATERIAL_FEATURE_NO_DEPTH_WRITE,
	MATERIAL_FEATURE_NO_FOG,
	MATERIAL_FEATURE_NO_TONE_MAP,
	MATERIAL_FEATURE_PARALLAX,
	MATERIAL_FEATURE_SCENE_DEPTH,
	MATERIAL_FEATURE_SHADOW_CATCHER,
	MATERIAL_FEATURE_SINGLE_PASS,
	MATERIAL_FEATURE_STILL_CASTER,
	MATERIAL_FEATURE_SUBSURFACE,
	MATERIAL_FEATURE_TRANSLUCENCY,
	MATERIAL_FEATURE_TRANSMISSION,
	MATERIAL_FEATURE_VERTEX_COLORS,
	MATERIAL_FEATURE_WEIGHTED,
	MATERIAL_FEATURE_WIREFRAME,
	MATERIAL_FLAG_LIGHT_MAP_RGBM,
	MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE,
	MATERIAL_FLAG_NO_PROBES,
	MATERIAL_PARAM_ALPHA_COVERAGE_SHIFT,
	MATERIAL_PARAM_ALPHA_CUTOFF,
	MATERIAL_PARAM_ANISOTROPY,
	MATERIAL_PARAM_ANISOTROPY_ROTATION,
	MATERIAL_PARAM_CLEARCOAT,
	MATERIAL_PARAM_CLEARCOAT_NORMAL_SCALE,
	MATERIAL_PARAM_CLEARCOAT_ROUGHNESS,
	MATERIAL_PARAM_COLOR,
	MATERIAL_PARAM_DECAL_EDGE_FADE,
	MATERIAL_PARAM_DECAL_FADE_END,
	MATERIAL_PARAM_DECAL_FADE_START,
	MATERIAL_PARAM_DECAL_MODE,
	MATERIAL_PARAM_DIFFUSE_TRANSMISSION,
	MATERIAL_PARAM_DIFFUSE_TRANSMISSION_COLOR,
	MATERIAL_PARAM_DISPERSION,
	MATERIAL_PARAM_EMISSIVE,
	MATERIAL_PARAM_EMISSIVE_INTENSITY,
	MATERIAL_PARAM_ENV_INTENSITY,
	MATERIAL_PARAM_HEX_TILING_SCALE,
	MATERIAL_PARAM_HEX_TILING_STRENGTH,
	MATERIAL_PARAM_IRIDESCENCE,
	MATERIAL_PARAM_IRIDESCENCE_IOR,
	MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MAX,
	MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MIN,
	MATERIAL_PARAM_LIGHT_MAP_BAKE_SCALE,
	MATERIAL_PARAM_LIGHT_MAP_INTENSITY,
	MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE,
	MATERIAL_PARAM_LIGHT_MAP_OFFSET,
	MATERIAL_PARAM_LIGHT_MAP_SCALE,
	MATERIAL_PARAM_MAP_UV,
	MATERIAL_PARAM_MAP_UV_STRIDE,
	MATERIAL_PARAM_METALNESS,
	MATERIAL_PARAM_NORMAL_SCALE,
	MATERIAL_PARAM_OCCLUSION_DIRECT,
	MATERIAL_PARAM_OCCLUSION_STRENGTH,
	MATERIAL_PARAM_OPACITY,
	MATERIAL_PARAM_REFLECTANCE,
	MATERIAL_PARAM_ROUGHNESS,
	MATERIAL_PARAM_SHADOW_TRANSMISSION,
	MATERIAL_PARAM_SHEEN_COLOR,
	MATERIAL_PARAM_SHEEN_ROUGHNESS,
	MATERIAL_PARAM_SPECULAR_COLOR,
	MATERIAL_PARAM_SPECULAR_INTENSITY,
	MATERIAL_PARAM_SUBSURFACE_COLOR,
	MATERIAL_PARAM_SUBSURFACE_RADIUS,
	MATERIAL_PARAM_SURFACE_MASKS,
	MATERIAL_PARAM_UV_U,
	MATERIAL_PARAM_UV_V,
	MATERIAL_PARAM_WETNESS,
	MATERIAL_PARAM_WETNESS_PACKED,
	SHADING_CUSTOM_ATTRIBUTE_SHIFT,
	SHADING_CUSTOM_BASE_COLOR,
	SHADING_CUSTOM_FIRST,
	SHADING_CUSTOM_OBJECT_IDS,
	SHADING_CUSTOM_SHAPES_DEPTH,
	SHADING_CUSTOM_TEXTURE_SHIFT,
	SHADING_LIT,
	SHADING_UNLIT,
	SHADING_UNLIT_MAP,
} from '../generated/core';
import {
	PERMUTATION_COAT_SHEEN,
	PERMUTATION_TRANSLUCENCY,
	SIZE_MAP_ROWS,
	SIZE_MATERIAL_BYTES,
	TEMPLATE_CUSTOM_FIRST,
	VERTEX_COLOR,
	VERTEX_UV0,
} from '../generated/gpu';
import { fromHex } from '../math/color';
import { F32_LIMIT, fitsF32 } from '../math/hex';
import type { CoreGlue } from '../shared/core';
import type { CustomShader } from '../shared/images';
import { BRIGHTEST, type ColorInput } from './color';
import { withCallValues } from './fake-call-values';
import { CoreMemory } from './memory';
import { checkListsRead } from './missing-lists';
import type { RenderPass } from './render';
import {
	type InternalShaderOptions,
	type MapChanges,
	type Material,
	Materials,
	type StandardValues,
	slotOwners,
} from './resources';
import { ShaderPreloads } from './shader-preloads';
import { ShaderTemplates } from './shader-templates';
import { Texture, type Textures } from './textures';

beforeEach(() => setErrorFixes(ERROR_FIXES));

/** The render error that the core reports for a material id it does not know. */
const UNKNOWN_MATERIAL = { code: 1501, details: [5, 0] };

/** Numbers of each value that `setMaterialValue` writes, by its code. */
const WIDTHS = new Map([
	[MATERIAL_PARAM_COLOR, 3],
	[MATERIAL_PARAM_EMISSIVE, 3],
	[MATERIAL_PARAM_OPACITY, 1],
	[MATERIAL_PARAM_ALPHA_CUTOFF, 1],
	[MATERIAL_PARAM_METALNESS, 1],
	[MATERIAL_PARAM_ROUGHNESS, 1],
	[MATERIAL_PARAM_EMISSIVE_INTENSITY, 1],
	[MATERIAL_PARAM_NORMAL_SCALE, 2],
	[MATERIAL_PARAM_OCCLUSION_STRENGTH, 1],
	[MATERIAL_PARAM_OCCLUSION_DIRECT, 1],
	[MATERIAL_PARAM_HEX_TILING_STRENGTH, 1],
	[MATERIAL_PARAM_HEX_TILING_SCALE, 1],
	[MATERIAL_PARAM_SURFACE_MASKS, 1],
	[MATERIAL_PARAM_LIGHT_MAP_INTENSITY, 1],
	[MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE, 1],
	[MATERIAL_PARAM_ALPHA_COVERAGE_SHIFT, 1],
	[MATERIAL_PARAM_LIGHT_MAP_BAKE_SCALE, 1],
	[MATERIAL_PARAM_LIGHT_MAP_SCALE, 2],
	[MATERIAL_PARAM_LIGHT_MAP_OFFSET, 2],
	[MATERIAL_PARAM_ENV_INTENSITY, 1],
	[MATERIAL_PARAM_UV_U, 3],
	[MATERIAL_PARAM_UV_V, 3],
	[MATERIAL_PARAM_REFLECTANCE, 1],
	[MATERIAL_PARAM_SPECULAR_COLOR, 3],
	[MATERIAL_PARAM_SPECULAR_INTENSITY, 1],
	[MATERIAL_PARAM_DIFFUSE_TRANSMISSION_COLOR, 3],
	[MATERIAL_PARAM_DIFFUSE_TRANSMISSION, 1],
	[MATERIAL_PARAM_SHADOW_TRANSMISSION, 3],
	[MATERIAL_PARAM_SUBSURFACE_COLOR, 3],
	[MATERIAL_PARAM_SUBSURFACE_RADIUS, 1],
	[MATERIAL_PARAM_CLEARCOAT, 1],
	[MATERIAL_PARAM_CLEARCOAT_ROUGHNESS, 1],
	[MATERIAL_PARAM_CLEARCOAT_NORMAL_SCALE, 2],
	[MATERIAL_PARAM_SHEEN_COLOR, 3],
	[MATERIAL_PARAM_SHEEN_ROUGHNESS, 1],
	[MATERIAL_PARAM_IRIDESCENCE, 1],
	[MATERIAL_PARAM_IRIDESCENCE_IOR, 1],
	[MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MIN, 1],
	[MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MAX, 1],
	[MATERIAL_PARAM_ANISOTROPY, 1],
	[MATERIAL_PARAM_ANISOTROPY_ROTATION, 1],
	[MATERIAL_PARAM_DISPERSION, 1],
	[MATERIAL_PARAM_DECAL_FADE_START, 1],
	[MATERIAL_PARAM_DECAL_FADE_END, 1],
	[MATERIAL_PARAM_DECAL_EDGE_FADE, 1],
	[MATERIAL_PARAM_DECAL_MODE, 1],
	[MATERIAL_PARAM_WETNESS, 3],
	[MATERIAL_PARAM_WETNESS_PACKED, 1],
]);

// Each map row slot from the second up keeps the two rows of its own transform.
for (let slot = 1; slot < SIZE_MAP_ROWS; slot++) {
	const at = MATERIAL_PARAM_MAP_UV + (slot - 1) * MATERIAL_PARAM_MAP_UV_STRIDE;
	WIDTHS.set(at, 3);
	WIDTHS.set(at + 4, 3);
}

/** A texture as materials see it: its handle, and the coordinates its maps read. */
const texture = (handle: number, uvSet: 0 | 1 = 0) => ({ handle, uvSet }) as unknown as Texture;

/**
 * A core that keeps each material's row of values, from the linear color and opacity on, as the
 * engine core's table does, and each material's features and depth bias.
 */
function fakeCore() {
	const table: number[][] = [];
	const features: number[] = [];
	const shadings: number[] = [];
	const sent: [number, CustomShader][] = [];
	/** Each material's row of custom values. */
	const custom: number[][] = [];
	/** Each map a material got: its material, slot, texture handle and coordinate set. */
	const maps: number[][] = [];
	const biases: [number, number][] = [];
	/** The distance from the camera out to which each material's vertex offset sways, in meters. */
	const sways: number[] = [];
	/** Each speed that a material gave its vertex offset: the material, then its two numbers. */
	const swaySpeeds: [number, number, number][] = [];
	/** 1 for each material whose blended surfaces draw in the camera's one-sample layer, else 0. */
	const singleLayers: number[] = [];
	/** The ids of the destroyed materials, in order. */
	const destroyed: number[] = [];
	/** Each displacement's material, scale and bias, as the core got them. */
	const displacements: number[][] = [];
	/** Each row flag a material got after its creation: its material, bit and 1 for on or 0. */
	const flags: number[][] = [];
	let failure = { code: 0, details: [0, 0] };
	/** Runs a change on a known material, or reports the core's error for an unknown one. */
	const change = (material: number, apply: (values: number[]) => void) => {
		const values = table[material - 1];
		if (!values) {
			failure = UNKNOWN_MATERIAL;
			return failure.code;
		}
		apply(values);
		return 0;
	};
	const glue = {
		createMaterial: (
			shading: number,
			bits: number,
			r: number,
			g: number,
			b: number,
			a: number,
			biasConstant: number,
			biasSlope: number,
			sway: number,
			singleLayer: number,
		) => {
			const row = new Array<number>(SIZE_MATERIAL_BYTES / 4).fill(0);
			row.splice(0, 4, r, g, b, a);
			row[MATERIAL_PARAM_ALPHA_CUTOFF] = 0.5;
			row[MATERIAL_PARAM_ROUGHNESS] = 1;
			row[MATERIAL_PARAM_EMISSIVE_INTENSITY] = 1;
			row[MATERIAL_PARAM_HEX_TILING_SCALE] = 1;
			// The identity transform of every map, as the core's row of defaults gives them.
			row[MATERIAL_PARAM_UV_U] = 1;
			row[MATERIAL_PARAM_UV_V + 1] = 1;
			for (let slot = 1; slot < SIZE_MAP_ROWS; slot++) {
				const at = MATERIAL_PARAM_MAP_UV + (slot - 1) * MATERIAL_PARAM_MAP_UV_STRIDE;
				row[at] = 1;
				row[at + 5] = 1;
			}
			features.push(bits);
			shadings.push(shading);
			custom.push(new Array<number>(32).fill(0));
			biases.push([biasConstant, biasSlope]);
			sways.push(sway);
			singleLayers.push(singleLayer);
			return table.push(row);
		},
		setMaterialValue: (material: number, param: number, x: number, y: number, z: number) =>
			change(material, (values) => {
				const width = WIDTHS.get(param) ?? 0;
				values.splice(param, width, ...[x, y, z].slice(0, width));
			}),
		setMaterialMap: (material: number, slot: number, handle: number, second: number) =>
			change(material, () => {
				maps.push([material, slot, handle, second]);
			}),
		setMaterialSwaySpeed: (material: number, flat: number, perScale: number) =>
			change(material, () => {
				swaySpeeds.push([material, flat, perScale]);
			}),
		setMaterialDisplacement: (material: number, scale: number, bias: number) =>
			change(material, () => {
				displacements.push([material, scale, bias]);
			}),
		setMaterialFlag: (material: number, bit: number, on: boolean) =>
			change(material, () => {
				flags.push([material, bit, on ? 1 : 0]);
			}),
		setMaterialValues: (material: number, at: number, count: number, ...xyzw: number[]) => {
			custom[material - 1]?.splice(at, count, ...xyzw.slice(0, count));
			return 0;
		},
		destroyMaterial: (material: number) =>
			change(material, () => {
				destroyed.push(material);
				table[material - 1] = undefined as unknown as number[];
			}),
		lastErrorCode: () => failure.code,
		lastErrorDetail: (index: number) => failure.details[index] ?? 0,
	};
	const memory = new WebAssembly.Memory({ initial: 1 });
	const core = new CoreMemory(withCallValues(glue, memory) as unknown as CoreGlue, memory);
	return {
		core,
		table,
		features,
		shadings,
		sent,
		custom,
		maps,
		destroyed,
		biases,
		sways,
		swaySpeeds,
		singleLayers,
		displacements,
		flags,
		materials: new Materials(
			core,
			new ShaderTemplates((template, shader) => sent.push([template, shader])),
		),
	};
}

/** A custom material's WGSL as the Vite plugin compiles it, with a stand-in for its variants. */
function compiledMaterial(
	uniforms: { name: string; type: string; offset: number }[] = [],
	textures: { name: string; offset: number; array?: boolean }[] = [],
) {
	return {
		kind: 'material',
		functions: ['surface'],
		variants: {},
		uniforms,
		textures,
		locations: [0, 1, 2],
		attributes: VERTEX_UV0,
		baseColor: true,
		sceneDepth: false,
	} as const;
}

/** The shading code of a custom material of the standard template, from its template. */
const standardCustom = (template: number) =>
	template | (VERTEX_UV0 << SHADING_CUSTOM_ATTRIBUTE_SHIFT) | SHADING_CUSTOM_BASE_COLOR;

/** The uniforms of a WGSL `struct Uniforms { speed: f32, tint: vec3f, scale: vec2f, count: u32 }`. */
const UNIFORMS = [
	{ name: 'speed', type: 'f32', offset: 0 },
	{ name: 'tint', type: 'vec3f', offset: 4 },
	{ name: 'scale', type: 'vec2f', offset: 8 },
	{ name: 'count', type: 'u32', offset: 10 },
];

/** The first four values of a material's row: its linear color and opacity. */
const colorOf = (row: number[] | undefined) => row?.slice(0, 4);

/** The linear values of an sRGB hex color, as the core stores them. */
const linear = (hex: number) => [...fromHex([0, 0, 0], hex)];

/** The error that `call` throws. */
function thrown(call: () => void): EngineError {
	try {
		call();
	} catch (error) {
		return error as EngineError;
	}
	throw new Error('the call did not throw');
}

describe('colors of light', () => {
	/** A color past 1 that a light, but no reflectance, may have. */
	const BRIGHT = [0.5, 1, 1.6] as const;
	/** Colors with a component outside the range of every color. */
	const OUTSIDE = [BRIGHTEST + 1, -0.1, Number.NaN].map((bad) => [0, bad, 0] as const);

	/** Three values of the row of the last material made, from place `at` on. */
	const last = (table: number[][], at: number) => table.at(-1)?.slice(at, at + 3);

	test('an emissive color and an unlit color run up to the largest half float, through every call', () => {
		const { table, materials } = fakeCore();
		const map = texture(3);
		const kinds = [
			[
				'emissive',
				MATERIAL_PARAM_EMISSIVE,
				(emissive?: ColorInput) => materials.standard({ emissive }),
			],
			[
				'emissive',
				MATERIAL_PARAM_EMISSIVE,
				(emissive?: ColorInput) => materials.decal({ emissive }),
			],
			[
				'emissive',
				MATERIAL_PARAM_EMISSIVE,
				(emissive?: ColorInput) => materials.shader({ wgsl: compiledMaterial(), emissive }),
			],
			['color', MATERIAL_PARAM_COLOR, (color?: ColorInput) => materials.unlit({ color })],
			['color', MATERIAL_PARAM_COLOR, (color?: ColorInput) => materials.unlit({ color, map })],
		] as const;
		for (const [name, at, make] of kinds) {
			for (const color of [BRIGHT, [0, 0, BRIGHTEST]] as const) {
				make(color);
				expect(last(table, at)).toEqual([...color]);
				const set = make() as Material<{ color?: ColorInput; emissive?: ColorInput }>;
				set.set({ [name]: color });
				expect(last(table, at)).toEqual([...color]);
				// The inspector's record of the values takes the color too, as its nearest hex.
				expect(set.values()[name]).toBe(color === BRIGHT ? '#bcffff' : '#0000ff');
				const one = make() as Material<{ color?: ColorInput; emissive?: ColorInput }>;
				one.setUniform(name, color);
				expect(last(table, at)).toEqual([...color]);
			}
			const kept = make(BRIGHT) as Material<{ color?: ColorInput; emissive?: ColorInput }>;
			for (const color of OUTSIDE)
				for (const call of [
					() => make(color),
					() => kept.set({ [name]: color }),
					() => kept.setUniform(name, color),
				]) {
					const error = thrown(call);
					expect(error.code).toBe('E1204');
					expect(error.message).toContain(`Its linear components run from 0 to ${BRIGHTEST}.`);
				}
			expect(last(table, at)).toEqual([...BRIGHT]);
		}
	});

	test('a shadow transmission color writes its linear color and defaults to black', () => {
		const { table, materials } = fakeCore();
		const at = MATERIAL_PARAM_SHADOW_TRANSMISSION;
		const color = [0.8, 0.15, 0.2] as const;
		materials.standard();
		expect(last(table, at)).toEqual([0, 0, 0]);
		materials.standard({ shadowTransmission: color });
		expect(last(table, at)).toEqual([...color]);
		const plain = materials.standard();
		plain.set({ shadowTransmission: '#ff0000' });
		expect(last(table, at)).toEqual([1, 0, 0]);
		plain.setUniform('shadowTransmission', color);
		expect(last(table, at)).toEqual([...color]);
	});

	test('a decal takes no shadow transmission color, since it casts no shadow', () => {
		const { table, materials } = fakeCore();
		const at = MATERIAL_PARAM_SHADOW_TRANSMISSION;
		const color = [0.8, 0.15, 0.2] as const;
		const decal = materials.decal();
		expect(last(table, at)).toEqual([0, 0, 0]);
		const created = thrown(() => materials.decal({ shadowTransmission: color } as never));
		expect(created.code).toBe('E1217');
		expect(created.message).toContain('a decal casts no shadow');
		const set = thrown(() => decal.set({ shadowTransmission: color } as never));
		expect(set.code).toBe('E1217');
		expect(set.message).toContain('a decal casts no shadow');
		for (const value of [color, '#ff0000'] as const) {
			const uniform = thrown(() => decal.setUniform('shadowTransmission' as never, value as never));
			expect(uniform.code).toBe('E1216');
			expect(uniform.message).toContain('a decal material');
		}
		expect(last(table, at)).toEqual([0, 0, 0]);
	});

	test('a color that reflects light still stops at 1, through every call', () => {
		const { materials } = fakeCore();
		const plain = materials.standard();
		const custom = materials.shader({ wgsl: compiledMaterial() });
		// The flag of object ids is the shading code's highest bit, which makes the code negative.
		const ids = { ...compiledMaterial(), objectIds: true };
		const withIds = materials.shader({ wgsl: ids });
		const calls = [
			() => materials.standard({ color: BRIGHT }),
			() => plain.set({ color: BRIGHT }),
			() => plain.setUniform('color', BRIGHT),
			() => materials.decal({ color: BRIGHT }),
			() => materials.shader({ wgsl: compiledMaterial(), color: BRIGHT }),
			() => custom.set({ color: BRIGHT }),
			() => custom.setUniform('color', BRIGHT),
			() => materials.shader({ wgsl: ids, color: BRIGHT }),
			() => withIds.set({ color: BRIGHT }),
			() => withIds.setUniform('color', BRIGHT),
			() => materials.standard({ sheenColor: BRIGHT }),
			() => materials.standard({ attenuationColor: BRIGHT }),
			() => materials.standard({ diffuseTransmissionColor: BRIGHT }),
			() => materials.standard({ shadowTransmission: BRIGHT }),
		];
		for (const call of calls) {
			const error = thrown(call);
			expect(error.code).toBe('E1204');
			expect(error.message).toContain('Its linear components run from 0 to 1.');
		}
	});

	test("a custom material's vec3f uniform takes any three finite numbers through every call", () => {
		const { custom, materials } = fakeCore();
		const wgsl = compiledMaterial(UNIFORMS);
		const tint = () => last(custom, 4);
		for (const color of [BRIGHT, [0, 0, BRIGHTEST], [70_000, -1, 0.5]] as const) {
			materials.shader({ wgsl, uniforms: { tint: color } });
			expect(tint()).toEqual([...color]);
			materials.shader({ wgsl }).set({ tint: color });
			expect(tint()).toEqual([...color]);
			materials.shader({ wgsl }).setUniform('tint', color);
			expect(tint()).toEqual([...color]);
		}
		// Three numbers take no range, so the error for a color that is no hex color names none.
		const kept = materials.shader({ wgsl });
		for (const call of [
			() => materials.shader({ wgsl, uniforms: { tint: 'glow' } }),
			() => kept.set({ tint: 'glow' }),
			() => kept.setUniform('tint', 'glow'),
		]) {
			const error = thrown(call);
			expect(error.code).toBe('E1204');
			expect(error.message).toContain('got the color "glow".');
			expect(error.message).not.toContain('Its linear components');
		}
	});

	test('a specular color takes any number from 0 to the largest 32-bit float, through every call', () => {
		const { table, materials } = fakeCore();
		const at = MATERIAL_PARAM_SPECULAR_COLOR;
		const strong = [0.5, 1, 30] as const;
		materials.standard({ specularColor: strong });
		expect(last(table, at)).toEqual([...strong]);
		const plain = materials.standard();
		plain.set({ specularColor: strong });
		expect(last(table, at)).toEqual([...strong]);
		const one = materials.standard();
		one.setUniform('specularColor', strong);
		expect(last(table, at)).toEqual([...strong]);
		for (const bad of [-0.1, Number.NaN, Number.POSITIVE_INFINITY, 1e39])
			for (const call of [
				() => materials.standard({ specularColor: [0, bad, 0] }),
				() => plain.set({ specularColor: [0, bad, 0] }),
				() => one.setUniform('specularColor', [0, bad, 0]),
			]) {
				const error = thrown(call);
				expect(error.code).toBe('E1204');
				expect(error.message).toContain(
					'Its linear components run from 0 to the largest 32-bit float.',
				);
			}
		expect(last(table, at)).toEqual([...strong]);
	});
});

describe('Material.set', () => {
	test('changes the opacity alone and keeps the color', () => {
		const { table, materials } = fakeCore();
		const paint = materials.standard({ color: 0xe8554e });
		paint.set({ opacity: 0.5 });
		expect(colorOf(table[0])).toEqual([...linear(0xe8554e), 0.5]);
	});

	test('changes the color alone and keeps the opacity', () => {
		const { table, materials } = fakeCore();
		const glass = materials.unlit({ color: 0xffffff, opacity: 0.25 });
		glass.set({ color: '#4a8cff' });
		expect(colorOf(table[0])).toEqual([...linear(0x4a8cff), 0.25]);
	});

	test('changes both values, or nothing without options', () => {
		const { table, materials } = fakeCore();
		const paint = materials.standard({ color: 0xe8554e });
		paint.set({ color: 0x4a8cff, opacity: 0.75 });
		expect(colorOf(table[0])).toEqual([...linear(0x4a8cff), 0.75]);
		paint.set({});
		expect(colorOf(table[0])).toEqual([...linear(0x4a8cff), 0.75]);
	});

	test('checks every value before it changes any', () => {
		const { table, materials } = fakeCore();
		const paint = materials.standard({ color: 0xe8554e, opacity: 0.5 });
		const before = [...(table[0] as number[])];
		const color = thrown(() => paint.set({ color: 'blue-ish', opacity: 1 }));
		expect(color.code).toBe('E1204');
		expect(color.message).toStartWith('E1204: materials.standard.set() got the color "blue-ish".');
		const opacity = thrown(() => paint.set({ color: 0x4a8cff, opacity: 2 }));
		expect(opacity.code).toBe('E1108');
		expect(opacity.message).toStartWith(
			'E1108: materials.standard.set() got the opacity 2, outside 0 to 1.',
		);
		expect(thrown(() => paint.set({ opacity: Number.NaN })).code).toBe('E1203');
		expect(table[0]).toEqual(before);
	});

	test('changes the standard values, and colors are linear', () => {
		const { table, materials } = fakeCore();
		const steel = materials.standard({ color: 0x888888, metalness: 1, roughness: 0.25 });
		const row = () => table[0] as number[];
		expect([row()[MATERIAL_PARAM_METALNESS], row()[MATERIAL_PARAM_ROUGHNESS]]).toEqual([1, 0.25]);
		steel.set({ emissive: 0xff8000, emissiveIntensity: 2.5 });
		expect(row().slice(MATERIAL_PARAM_EMISSIVE, MATERIAL_PARAM_EMISSIVE + 3)).toEqual(
			linear(0xff8000),
		);
		expect(row()[MATERIAL_PARAM_EMISSIVE_INTENSITY]).toBe(2.5);
		steel.set({ roughness: 0.75 });
		expect([row()[MATERIAL_PARAM_METALNESS], row()[MATERIAL_PARAM_ROUGHNESS]]).toEqual([1, 0.75]);
		expect(colorOf(row())).toEqual([...linear(0x888888), 1]);
	});

	test('checks the range of each number, when created and when set', () => {
		const { table, materials } = fakeCore();
		for (const [options, message] of [
			[{ metalness: 1.5 }, 'got the metalness 1.5, outside 0 to 1.'],
			[{ roughness: -0.1 }, 'got the roughness -0.1, outside 0 to 1.'],
			[
				{ emissiveIntensity: -1 },
				'got the emissive intensity -1, outside 0 to the largest 32-bit float, about 3.4e38.',
			],
		] as const) {
			const error = thrown(() => materials.standard(options));
			expect(error.code).toBe('E1108');
			expect(error.message).toStartWith(`E1108: materials.standard() ${message}`);
		}
		expect(table).toHaveLength(0);
		const paint = materials.standard({ emissiveIntensity: 1e6 });
		const before = [...(table[0] as number[])];
		expect(thrown(() => paint.set({ metalness: 0.5, roughness: 2 })).code).toBe('E1108');
		expect(thrown(() => paint.set({ color: 0x4a8cff, emissive: 'glow' })).code).toBe('E1204');
		expect(table[0]).toEqual(before);
	});

	test('refuses a number that is not finite with E1203, and a finite one outside its range with E1108, through every call', () => {
		// The material rows are 32-bit, so a number past the largest 32-bit float would reach the
		// GPU as infinity.
		expect(Math.fround(1e39)).toBe(Number.POSITIVE_INFINITY);
		const { table, materials } = fakeCore();
		const largest = Math.fround(3.4e38);
		const paint = materials.standard({
			emissiveIntensity: largest,
			ior: largest,
			iridescenceIor: largest,
		});
		expect(table[0]?.[MATERIAL_PARAM_EMISSIVE_INTENSITY]).toBe(largest);
		const before = [...(table[0] as number[])];
		for (const [bad, code] of [
			[Number.NaN, 'E1203'],
			[Number.POSITIVE_INFINITY, 'E1203'],
			[Number.NEGATIVE_INFINITY, 'E1203'],
			[1e39, 'E1108'],
		] as const)
			for (const name of [
				'emissiveIntensity',
				'envIntensity',
				'thickness',
				'metalness',
				'ior',
				'iridescenceIor',
				'anisotropyRotation',
			] as const) {
				expect(thrown(() => materials.standard({ [name]: bad })).code).toBe(code);
				expect(thrown(() => paint.set({ [name]: bad })).code).toBe(code);
				if (name !== 'ior') expect(thrown(() => paint.setUniform(name, bad)).code).toBe(code);
			}
		for (const [call, message] of [
			[
				() => materials.standard({ emissiveIntensity: Number.POSITIVE_INFINITY }),
				'E1203: materials.standard() got Infinity for the emissive intensity, which takes a finite number.',
			],
			[
				() => paint.setUniform('emissiveIntensity', 1e39),
				'E1108: materials.standard.setUniform() got the emissive intensity 1e+39, outside 0 to the largest 32-bit float, about 3.4e38.',
			],
			[
				() => paint.setUniform('iridescenceIor', 0.5),
				'E1108: materials.standard.setUniform() got the iridescenceIor 0.5, outside 1 to the largest 32-bit float, about 3.4e38.',
			],
			[
				() => paint.set({ ior: 0.5 }),
				'E1108: materials.standard.set() got the ior 0.5, outside 1 to the largest 32-bit float, about 3.4e38.',
			],
		] as const)
			expect(thrown(call).message).toStartWith(message);
		for (const values of [
			{ normalScale: [Number.NaN, 1] as const },
			{ lightMapRepeat: [1, Number.POSITIVE_INFINITY] as const },
			{ iridescenceThicknessRange: [100, Number.NaN] as const },
			{ attenuationDistance: Number.NaN },
		])
			expect(thrown(() => paint.set(values)).code).toBe('E1203');
		expect(thrown(() => paint.set({ attenuationDistance: -1 })).code).toBe('E1108');
		expect(table).toHaveLength(1);
		expect(table[0]).toEqual(before);
		// A track holds each number to the range that its value takes, since a cubic key can
		// overshoot.
		paint.writeUniform('iridescenceIor', 0.5);
		paint.writeUniform('anisotropyRotation', -0.5);
		paint.writeUniform('emissiveIntensity', 1e39);
		expect(table[0]?.[MATERIAL_PARAM_IRIDESCENCE_IOR]).toBe(1);
		expect(table[0]?.[MATERIAL_PARAM_ANISOTROPY_ROTATION]).toBe(-0.5);
		expect(table[0]?.[MATERIAL_PARAM_EMISSIVE_INTENSITY]).toBe(F32_LIMIT);
	});

	test('refuses each number of a pair, a transform, a scale or a depth bias past the largest 32-bit float with E1108, and one that is not finite with E1203', () => {
		const { table, materials } = fakeCore();
		const largest = Math.fround(3.4e38);
		const paint = materials.standard({
			normalScale: [largest, -largest],
			uvTransform: { offset: [-largest, largest], repeat: [largest, 1], rotation: -largest },
			bumpScale: -largest,
			lightMapRepeat: [largest, 1],
			iridescenceThicknessRange: [0, largest],
			attenuationDistance: largest,
			depthBias: { constant: -largest, slopeScale: largest },
		});
		const sticker = materials.decal();
		const before = table.map((row) => [...row]);
		for (const [bad, code] of [
			[Number.NaN, 'E1203'],
			[Number.NEGATIVE_INFINITY, 'E1203'],
			[1e39, 'E1108'],
			[-1e39, 'E1108'],
		] as const) {
			for (const values of [
				{ normalScale: [1, bad] },
				{ clearcoatNormalScale: [bad, 1] },
				{ uvTransform: { offset: [bad, 0] } },
				{ uvTransform: { repeat: [1, bad] } },
				{ uvTransform: { rotation: bad } },
				{ mapUvTransforms: { normalMap: { repeat: [bad, 1] } } },
				{ bumpScale: bad },
				{ displacementScale: bad },
				{ displacementBias: bad },
				{ lightMapOffset: [bad, 0] },
				{ lightMapRepeat: [1, bad] },
				{ iridescenceThicknessRange: [100, bad] },
				{ attenuationDistance: bad },
			] as StandardValues[]) {
				expect(thrown(() => materials.standard(values)).code).toBe(code);
				expect(thrown(() => paint.set(values)).code).toBe(code);
			}
			expect(thrown(() => sticker.set({ angleFade: [bad, 1] })).code).toBe(code);
			expect(thrown(() => materials.unlit({ depthBias: { constant: bad } })).code).toBe(code);
			expect(thrown(() => materials.standard({ depthBias: { slopeScale: bad } })).code).toBe(code);
		}
		expect(thrown(() => paint.set({ iridescenceThicknessRange: [0, 1e39] })).message).toStartWith(
			'E1108: materials.standard.set() got the iridescenceThicknessRange 1e+39, outside 0 to the largest 32-bit float, about 3.4e38.',
		);
		expect(thrown(() => paint.set({ uvTransform: { repeat: [1e39, 1] } })).message).toStartWith(
			'E1108: materials.standard.set() got the uvTransform repeat 1e+39, outside minus the largest 32-bit float to the largest 32-bit float, about 3.4e38.',
		);
		expect(table.map((row) => [...row])).toEqual(before);
	});

	test('takes a number that rounds to the largest 32-bit float, and refuses one that becomes infinity, through every call', () => {
		// Rust and numpy print the largest 32-bit float as the first, and C's FLT_MAX is the second.
		const printed = [3.4028235e38, 3.40282347e38];
		// The next number after the limit, the least one past it.
		const bits = new Float64Array([F32_LIMIT]);
		const words = new BigInt64Array(bits.buffer);
		words[0] = (words[0] as bigint) + 1n;
		const past = bits[0] as number;
		for (const value of [...printed, F32_LIMIT, past, 1e39, Number.NaN, Number.POSITIVE_INFINITY])
			for (const signed of [value, -value])
				expect(fitsF32(signed)).toBe(Number.isFinite(Math.fround(signed)));
		expect(Math.fround(F32_LIMIT)).toBe(Math.fround(printed[0] as number));
		const { table, materials } = fakeCore();
		for (const most of printed) {
			const paint = materials.standard({
				emissiveIntensity: most,
				anisotropyRotation: -most,
				iridescenceThicknessRange: [0, most],
				attenuationDistance: most,
				uvTransform: { repeat: [most, 1] },
				specularColor: [0, most, 0],
			});
			paint.set({ ior: most, specularColor: [most, 0, 0] });
			paint.setUniform('emissiveIntensity', most);
			paint.setUniform('specularColor', [0, 0, most]);
			const at = MATERIAL_PARAM_SPECULAR_COLOR;
			expect(table.at(-1)?.slice(at, at + 3)).toEqual([0, 0, most]);
		}
		const paint = materials.standard();
		for (const call of [
			() => materials.standard({ emissiveIntensity: past }),
			() => paint.set({ uvTransform: { repeat: [past, 1] } }),
			() => paint.set({ attenuationDistance: past }),
			() => paint.setUniform('anisotropyRotation', -past),
		])
			expect(thrown(call).code).toBe('E1108');
		expect(thrown(() => paint.set({ specularColor: [0, past, 0] })).code).toBe('E1204');
	});

	test("refuses a decal's angle outside 0 to π, and says so", () => {
		const { materials } = fakeCore();
		const sticker = materials.decal({ angleFade: [0, Math.PI] });
		sticker.set({ angleFade: [Math.PI, Math.PI] });
		for (const [fade, bad] of [
			[[0, 4], 4],
			[[-1, 1], -1],
			[[0, 1e39], 1e39],
		] as const)
			expect(thrown(() => sticker.set({ angleFade: fade })).message).toStartWith(
				`E1108: materials.decal.set() got the angleFade ${bad}, outside 0 to π.`,
			);
	});

	test('passes the features that the material fixes when it is created', () => {
		const { features, materials } = fakeCore();
		materials.standard({ doubleSided: true, flatShading: true });
		materials.unlit({ vertexColors: true, fog: false });
		materials.standard({ fog: true });
		materials.standard({ fog: false });
		materials.standard();
		materials.standard({ contactShadows: true });
		materials.standard({ contactShadows: false, doubleSided: true });
		materials.unlit({ toneMapped: false });
		materials.standard({ toneMapped: true, fog: false });
		materials.standard();
		expect(features).toEqual([
			MATERIAL_FEATURE_DOUBLE_SIDED | MATERIAL_FEATURE_FLAT_SHADING,
			MATERIAL_FEATURE_VERTEX_COLORS | MATERIAL_FEATURE_NO_FOG,
			0,
			MATERIAL_FEATURE_NO_FOG,
			0,
			0,
			MATERIAL_FEATURE_NO_CONTACT_SHADOWS | MATERIAL_FEATURE_DOUBLE_SIDED,
			MATERIAL_FEATURE_NO_TONE_MAP,
			MATERIAL_FEATURE_NO_FOG,
			0,
		]);
	});

	test("passes a card's still-caster claim to the core, and its withdrawal", () => {
		const { features, materials } = fakeCore();
		materials.shader({ wgsl: compiledMaterial(), castsStill: true });
		materials.shader({ wgsl: compiledMaterial(), castsStill: false });
		materials.shader({ wgsl: compiledMaterial() });
		expect(features).toEqual([MATERIAL_FEATURE_STILL_CASTER, 0, 0]);
	});

	test('passes the faces that cast shadows, and refuses a side it does not know', () => {
		const { features, materials } = fakeCore();
		materials.standard({ shadowSide: 'both' });
		materials.unlit({ shadowSide: 'both' });
		materials.standard({ shadowSide: 'auto' });
		expect(features).toEqual([
			MATERIAL_FEATURE_CASTS_BOTH_FACES,
			MATERIAL_FEATURE_CASTS_BOTH_FACES,
			0,
		]);
		expect(() => materials.standard({ shadowSide: 'back' as 'both' })).toThrow(
			"E1217: materials.standard() got the shadow side \"back\"; it takes 'auto' or 'both'.",
		);
	});

	test('passes the blend alpha mode with each blending', () => {
		const { features, materials } = fakeCore();
		materials.standard({ alphaMode: 'blend' });
		materials.unlit({ alphaMode: 'blend', blending: 'additive', depthWrite: false });
		materials.unlit({ alphaMode: 'blend', blending: 'multiply' });
		materials.unlit({ alphaMode: 'blend', blending: 'normal' });
		materials.standard({ alphaMode: 'blend', blending: 'weighted', doubleSided: true });
		expect(features).toEqual([
			MATERIAL_FEATURE_BLEND,
			MATERIAL_FEATURE_BLEND | MATERIAL_FEATURE_ADDITIVE | MATERIAL_FEATURE_NO_DEPTH_WRITE,
			MATERIAL_FEATURE_BLEND | MATERIAL_FEATURE_MULTIPLY,
			MATERIAL_FEATURE_BLEND,
			MATERIAL_FEATURE_BLEND | MATERIAL_FEATURE_WEIGHTED | MATERIAL_FEATURE_DOUBLE_SIDED,
		]);
	});

	test('transmission keeps a masked surface and refuses only the hash', () => {
		const { features, materials } = fakeCore();
		materials.standard({ alphaMode: 'mask', alphaCutoff: 0.4, transmission: 0.5 });
		expect(features).toEqual([
			MATERIAL_FEATURE_ALPHA_MASK |
				MATERIAL_FEATURE_ALPHA_TO_COVERAGE |
				MATERIAL_FEATURE_TRANSMISSION,
		]);
		const hashed = thrown(() => materials.standard({ alphaMode: 'hash', transmission: 0.5 }));
		expect(hashed.code).toBe('E1217');
		expect(hashed.message).toStartWith(
			"E1217: materials.standard() got transmission with the alpha mode 'hash'; a material that lets light through takes 'opaque', 'mask' or 'blend'.",
		);
		expect(features).toHaveLength(1);
	});

	test('passes a material that writes depth alone, which the opaque pass draws first', () => {
		const { features, materials } = fakeCore();
		materials.unlit({ colorWrite: false });
		materials.standard({ colorWrite: false, alphaMode: 'mask', alphaCutoff: 0.3 });
		materials.unlit({ colorWrite: true });
		expect(features).toEqual([
			MATERIAL_FEATURE_NO_COLOR_WRITE,
			MATERIAL_FEATURE_NO_COLOR_WRITE |
				MATERIAL_FEATURE_ALPHA_MASK |
				MATERIAL_FEATURE_ALPHA_TO_COVERAGE,
			0,
		]);
	});

	test('makes a shadow catcher a lit material that blends, with its own feature', () => {
		const { features, shadings, table, materials } = fakeCore();
		const catcher = materials.shadowCatcher({ color: '#ffffff', opacity: 0.5 });
		expect(shadings).toEqual([SHADING_LIT]);
		expect(features).toEqual([MATERIAL_FEATURE_BLEND | MATERIAL_FEATURE_SHADOW_CATCHER]);
		expect(table[0]?.slice(0, 4)).toEqual([1, 1, 1, 0.5]);
		catcher.set({ opacity: 0.25 });
		expect(table[0]?.[MATERIAL_PARAM_OPACITY]).toBe(0.25);
	});

	test("gives a shadow catcher without a color black shadows, as three.js's ShadowMaterial", () => {
		const { table, materials } = fakeCore();
		materials.shadowCatcher({ opacity: 0.6 });
		materials.shadowCatcher();
		expect(table[0]?.slice(0, 4)).toEqual([0, 0, 0, 0.6]);
		expect(table[1]?.slice(0, 4)).toEqual([0, 0, 0, 1]);
	});

	test('refuses the weighted blending beside transmission, and on custom materials', () => {
		const { features, materials } = fakeCore();
		const glass = thrown(() =>
			materials.standard({ alphaMode: 'blend', blending: 'weighted', transmission: 1 }),
		);
		expect(glass.code).toBe('E1217');
		expect(glass.message).toStartWith(
			"E1217: materials.standard() got transmission with the 'weighted' blending;",
		);
		const custom = thrown(() =>
			materials.shader({ wgsl: compiledMaterial(), alphaMode: 'blend', blending: 'weighted' }),
		);
		expect(custom.message).toStartWith(
			"E1217: materials.shader() got the 'weighted' blending, which custom materials do not take.",
		);
		expect(features).toEqual([]);
	});

	test('a custom material names the distance out to which its offset sways', () => {
		const { sways, materials } = fakeCore();
		materials.shader({ wgsl: compiledMaterial() });
		materials.shader({ wgsl: compiledMaterial(), swayDistance: 120 });
		expect(sways).toEqual([0, 120]);
		const bad = thrown(() => materials.shader({ wgsl: compiledMaterial(), swayDistance: -1 }));
		expect(bad.code).toBe('E1108');
		expect(bad.message).toStartWith(
			'E1108: materials.shader() got the swayDistance -1, outside 0 to the largest 32-bit float, about 3.4e38.',
		);
		// The sway distance follows the rule of every material number.
		for (const [distance, code] of [
			[Number.NaN, 'E1203'],
			[Number.POSITIVE_INFINITY, 'E1203'],
			[1e39, 'E1108'],
		] as const)
			expect(
				thrown(() => materials.shader({ wgsl: compiledMaterial(), swayDistance: distance })).code,
			).toBe(code);
		expect(sways).toEqual([0, 120]);
	});

	test('a material gives the most that its offset moves in a second, as often as it changes', () => {
		const { swaySpeeds, materials } = fakeCore();
		const plant = materials.shader({ wgsl: compiledMaterial() });
		plant.setSwaySpeed(0.2);
		plant.setSwaySpeed(0, 0.5);
		expect(swaySpeeds).toEqual([
			[1, 0.2, 0],
			[1, 0, 0.5],
		]);
		expect(thrown(() => plant.setSwaySpeed(-1)).message).toStartWith(
			'E1108: material.setSwaySpeed() got the flat -1,',
		);
		expect(thrown(() => plant.setSwaySpeed(0, Number.NaN)).code).toBe('E1203');
		plant.destroy();
		expect(thrown(() => plant.setSwaySpeed(1)).code).toBe('E1101');
		expect(swaySpeeds).toHaveLength(2);
	});

	test('only the internal option sends a custom material to the one-sample layer', () => {
		const { singleLayers, materials } = fakeCore();
		materials.standard({ alphaMode: 'blend' });
		materials.shader({ wgsl: compiledMaterial(), alphaMode: 'blend' });
		const internal: InternalShaderOptions = { singleLayer: true };
		materials.shader({ wgsl: compiledMaterial(), alphaMode: 'blend', ...internal });
		expect(singleLayers).toEqual([0, 0, 1]);
	});

	test('a light map direction takes its own map, and the map places the bake', () => {
		const { maps, features, table, materials } = fakeCore();
		materials.standard({
			lightMap: texture(5, 1),
			lightMapDirection: texture(6),
			lightMapOffset: [0.25, 0.5],
			lightMapRepeat: [0.5, 0.25],
		});
		expect(maps).toEqual([
			[1, MAP_SLOT_LIGHT, 5, 1],
			[1, MAP_SLOT_LIGHT_MAP_DIRECTION, 6, 0],
		]);
		expect(features).toEqual([0]);
		const row = table[0] as number[];
		expect(row[MATERIAL_PARAM_LIGHT_MAP_SCALE]).toBe(0.5);
		expect(row[MATERIAL_PARAM_LIGHT_MAP_SCALE + 1]).toBe(0.25);
		expect(row[MATERIAL_PARAM_LIGHT_MAP_OFFSET]).toBe(0.25);
		expect(row[MATERIAL_PARAM_LIGHT_MAP_OFFSET + 1]).toBe(0.5);
	});

	test('a light map that holds RGBM texels sets the decode flag, which set changes', () => {
		const { features, flags, materials } = fakeCore();
		const material = materials.standard({ lightMap: texture(5), lightMapDecode: 'rgbm' });
		expect(features).toEqual([0]);
		material.set({ lightMapDecode: 'srgb' });
		expect(flags).toEqual([
			[1, MATERIAL_FLAG_LIGHT_MAP_RGBM, 1],
			[1, MATERIAL_FLAG_LIGHT_MAP_RGBM, 0],
		]);
		const error = thrown(() =>
			material.set({ lightMapDecode: 'rgbe' } as unknown as { lightMapDecode: 'srgb' }),
		);
		expect(error.message).toStartWith('E1217: materials.standard.set() got the lightMapDecode');
		expect(flags).toHaveLength(2);
	});

	test("an 8-bit light map's scale multiplies the light map intensity in every write", () => {
		const { table, materials } = fakeCore();
		const scaled = { handle: 5, uvSet: 0, bakeScale: 0.25 } as unknown as Texture;
		const intensity = (id: number) => table[id - 1]?.[MATERIAL_PARAM_LIGHT_MAP_INTENSITY];
		// Created without an intensity, the row holds the default 1 times the scale.
		const plain = materials.standard({ lightMap: scaled });
		expect(intensity(1)).toBe(0.25);
		const material = materials.standard({ lightMap: scaled, lightMapIntensity: 2 });
		expect(intensity(2)).toBe(0.5);
		material.set({ lightMapIntensity: 3 });
		expect(intensity(2)).toBe(0.75);
		material.setUniform('lightMapIntensity', 4);
		expect(intensity(2)).toBe(1);
		// A property animation writes through the same scale.
		material.writeUniform('lightMapIntensity', 0.5);
		expect(intensity(2)).toBe(0.125);
		// Other values keep their own numbers.
		material.setUniform('envIntensity', 0.5);
		expect(table[1]?.[MATERIAL_PARAM_ENV_INTENSITY]).toBe(0.5);
		// A light map at scale 1 writes the intensity as it is given, and none by default.
		materials.standard({ lightMap: texture(6) });
		expect(intensity(3)).toBe(0);
		materials
			.standard({ lightMap: texture(6), lightMapIntensity: 2 })
			.set({ lightMapIntensity: 3 });
		expect(intensity(4)).toBe(3);
		plain.set({ lightMapIntensity: 0 });
		expect(intensity(1)).toBe(0);
	});

	test("an 8-bit light map's scale divides the light map's least radiance in every write", () => {
		const { table, materials } = fakeCore();
		const scaled = { handle: 5, uvSet: 0, bakeScale: 0.25 } as unknown as Texture;
		const least = (id: number) => table[id - 1]?.[MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE] as number;
		// The row holds the floor divided by the scale, since the shader multiplies the sample by
		// the scale; a material without one holds 0.
		materials.standard({ lightMap: scaled, lightMapMinRadiance: 1 });
		expect(least(1)).toBe(4);
		const material = materials.standard({ lightMap: scaled });
		expect(least(2)).toBe(0);
		material.set({ lightMapMinRadiance: 2 });
		expect(least(2)).toBe(8);
		material.setUniform('lightMapMinRadiance', 1);
		expect(least(2)).toBe(4);
		// A property animation writes through the same scale.
		material.writeUniform('lightMapMinRadiance', 0.5);
		expect(least(2)).toBe(2);
		// A map of another scale writes the floor again, in its own units.
		const other = { handle: 7, uvSet: 0, bakeScale: 4 } as unknown as Texture;
		material.setMaps({ lightMap: other });
		expect(least(2)).toBe(0.125);
		// A scale of 0 draws no light, so the row holds no floor rather than an infinity.
		const zero = { handle: 8, uvSet: 0, bakeScale: 0 } as unknown as Texture;
		material.setMaps({ lightMap: zero });
		expect(least(2)).toBe(0);
		// A negative floor is refused, as every other value that takes 0 or more is.
		expect(thrown(() => material.set({ lightMapMinRadiance: -1 })).message).toStartWith(
			'E1108: materials.standard.set() got the light map least radiance -1',
		);
	});

	test('a light map at file scale 1 sends its least radiance and intensity at creation', () => {
		const { table, materials } = fakeCore();
		const value = (id: number, param: number) => table[id - 1]?.[param] as number;
		// A map with no bake scale is a file at scale 1 and a material starts at that scale, so the
		// row takes the floor and the intensity as they are given.
		materials.standard({
			lightMap: texture(6),
			lightMapIntensity: 26.04,
			lightMapMinRadiance: 0.02,
		});
		expect(value(1, MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE)).toBe(0.02);
		expect(value(1, MATERIAL_PARAM_LIGHT_MAP_INTENSITY)).toBe(26.04);
		expect(value(1, MATERIAL_PARAM_LIGHT_MAP_BAKE_SCALE)).toBe(1);
		// A later value writes the floor again, in its own units.
		materials.standard({ lightMap: texture(6) }).set({ lightMapMinRadiance: 0.05 });
		expect(value(2, MATERIAL_PARAM_LIGHT_MAP_MIN_RADIANCE)).toBe(0.05);
	});

	test("a custom material takes its 8-bit light map's scale in every write", () => {
		const { table, materials } = fakeCore();
		const scaled = { handle: 5, uvSet: 0, bakeScale: 0.25 } as unknown as Texture;
		const intensity = () => table[0]?.[MATERIAL_PARAM_LIGHT_MAP_INTENSITY];
		// A sketch in plain JavaScript can give a custom material a light map.
		const options = { wgsl: compiledMaterial(), lightMap: scaled } as Parameters<
			typeof materials.shader
		>[0];
		const material = materials.shader(options);
		expect(intensity()).toBe(0.25);
		material.set({ lightMapIntensity: 2 });
		expect(intensity()).toBe(0.5);
		material.setUniform('lightMapIntensity', 4);
		expect(intensity()).toBe(1);
		material.writeUniform('lightMapIntensity', 0.5);
		expect(intensity()).toBe(0.125);
	});

	test('a light map direction needs the light map, and its placement and decode wait for one', () => {
		const { materials, maps, table, flags } = fakeCore();
		const error = thrown(() => materials.standard({ lightMapDirection: texture(5) }));
		expect(error.message).toStartWith('E1217: materials.standard() got lightMapDirection');
		expect(maps).toEqual([]);
		// The placement and the decode go into the row for a light map that setMaps gives later,
		// as set writes them.
		materials.standard({
			lightMapOffset: [0.5, 0],
			lightMapRepeat: [2, 2],
			lightMapDecode: 'rgbm',
		});
		const row = table[0] as number[];
		expect(row.slice(MATERIAL_PARAM_LIGHT_MAP_OFFSET, MATERIAL_PARAM_LIGHT_MAP_OFFSET + 2)).toEqual(
			[0.5, 0],
		);
		expect(row.slice(MATERIAL_PARAM_LIGHT_MAP_SCALE, MATERIAL_PARAM_LIGHT_MAP_SCALE + 2)).toEqual([
			2, 2,
		]);
		expect(flags).toEqual([[1, MATERIAL_FLAG_LIGHT_MAP_RGBM, 1]]);
	});
	test('maps go into their slots, on the coordinates of their texture', () => {
		const { maps, shadings, materials } = fakeCore();
		materials.standard({ map: texture(5), normalMap: texture(6), lightMap: texture(7, 1) });
		materials.unlit({ map: texture(8) });
		materials.unlit();
		expect(maps).toEqual([
			[1, MAP_SLOT_BASE_COLOR, 5, 0],
			[1, MAP_SLOT_NORMAL, 6, 0],
			[1, MAP_SLOT_LIGHT, 7, 1],
			[2, MAP_SLOT_BASE_COLOR, 8, 0],
		]);
		expect(shadings.slice(1)).toEqual([SHADING_UNLIT_MAP, SHADING_UNLIT]);
	});

	test('a bump map takes the normal slot unless a normal map or a wireframe does', () => {
		const { maps, table, materials } = fakeCore();
		const rock = materials.standard({ bumpMap: texture(5, 1), bumpScale: 3 });
		materials.standard({ bumpMap: texture(6), normalMap: texture(7) });
		materials.standard({ bumpMap: texture(8), wireframe: true });
		expect(maps).toEqual([
			[1, MAP_SLOT_BUMP, 5, 1],
			[2, MAP_SLOT_NORMAL, 7, 0],
		]);
		const scale = () =>
			(table[0] as number[]).slice(MATERIAL_PARAM_NORMAL_SCALE, MATERIAL_PARAM_NORMAL_SCALE + 2);
		expect(scale()).toEqual([3, 3]);
		// The bump scale takes the normal scale's place, which then has no effect.
		rock.set({ normalScale: [0.5, 0.5] });
		expect(scale()).toEqual([3, 3]);
		rock.set({ bumpScale: -1 });
		expect(scale()).toEqual([-1, -1]);
	});

	test('a displacement map sends its scale and bias, and grows the bounds by its farthest move', () => {
		const { maps, displacements, materials } = fakeCore();
		const plain = materials.standard({ displacementMap: texture(5) });
		const hills = materials.standard({
			displacementMap: texture(6, 1),
			displacementScale: 4,
			displacementBias: -3,
		});
		const flat = materials.standard({ displacementScale: 2 });
		expect(maps).toEqual([
			[1, MAP_SLOT_DISPLACEMENT, 5, 0],
			[2, MAP_SLOT_DISPLACEMENT, 6, 1],
		]);
		expect(displacements).toEqual([[2, 4, -3]]);
		expect([plain.boundsMargin, hills.boundsMargin, flat.boundsMargin]).toEqual([1, 3, 0]);
		// set keeps the value that it does not get, and the margin never shrinks.
		hills.set({ displacementBias: 0 });
		expect(displacements.at(-1)).toEqual([2, 4, 0]);
		expect(hills.boundsMargin).toBe(4);
		hills.set({ displacementScale: 1 });
		expect(displacements.at(-1)).toEqual([2, 1, 0]);
		expect(hills.boundsMargin).toBe(4);
		flat.set({ displacementScale: 5 });
		expect(displacements).toHaveLength(3);
	});

	test('wireframe and parallax are features', () => {
		const { features, materials } = fakeCore();
		materials.standard({ wireframe: true });
		materials.unlit({ wireframe: true });
		materials.standard({ displacementMap: texture(5), parallax: true });
		expect(features).toEqual([
			MATERIAL_FEATURE_WIREFRAME,
			MATERIAL_FEATURE_WIREFRAME,
			MATERIAL_FEATURE_PARALLAX,
		]);
	});

	test('parallax needs a displacement map and an opaque or masked surface', () => {
		const { table, materials } = fakeCore();
		const alone = thrown(() => materials.standard({ parallax: true }));
		expect(alone.code).toBe('E1217');
		expect(alone.message).toStartWith(
			"E1217: materials.standard() got parallax without a displacementMap; parallax reads the displacement map's heights.",
		);
		const blended = thrown(() =>
			materials.standard({ displacementMap: texture(5), parallax: true, alphaMode: 'blend' }),
		);
		expect(blended.code).toBe('E1217');
		expect(blended.message).toStartWith(
			"E1217: materials.standard() got parallax with the alpha mode 'blend'; parallax takes an opaque or masked surface.",
		);
		const glass = thrown(() =>
			materials.standard({ displacementMap: texture(5), parallax: true, transmission: 1 }),
		);
		expect(glass.message).toStartWith(
			'E1217: materials.standard() got parallax with transmission;',
		);
		// A surface that lets light through reads the view's copy, which would take a parallax
		// build's fragment stage one texture past the limit that WebGPU gives it.
		const thin = thrown(() =>
			materials.standard({
				displacementMap: texture(5),
				parallax: true,
				diffuseTransmission: 0,
			}),
		);
		expect(thin.code).toBe('E1217');
		expect(thin.message).toStartWith(
			'E1217: materials.standard() got parallax with diffuseTransmission;',
		);
		const bump = thrown(() => materials.standard({ bumpScale: Number.POSITIVE_INFINITY }));
		expect(bump.code).toBe('E1203');
		expect(table).toHaveLength(0);
	});

	test('takes how much the occlusion map shades direct light, from 0 to 1', () => {
		const { table, materials } = fakeCore();
		const stone = materials.standard({ aoMapDirectIntensity: 1 });
		const value = () => table[0]?.[MATERIAL_PARAM_OCCLUSION_DIRECT];
		expect(value()).toBe(1);
		stone.set({ aoMapDirectIntensity: 0.5 });
		expect(value()).toBe(0.5);
		stone.setUniform('aoMapDirectIntensity', 0.25);
		expect(value()).toBe(0.25);
		for (const [wrong, code] of [
			[-0.1, 'E1108'],
			[1.1, 'E1108'],
			[Number.NaN, 'E1203'],
		] as const) {
			expect(thrown(() => stone.set({ aoMapDirectIntensity: wrong })).code).toBe(code);
			expect(thrown(() => materials.standard({ aoMapDirectIntensity: wrong })).code).toBe(code);
		}
		expect(value()).toBe(0.25);
	});

	test('reads maps through hex tiling when hexTiling asks, and writes its settings', () => {
		const { table, materials } = fakeCore();
		const stone = materials.standard({ hexTiling: true });
		const strength = () => table[0]?.[MATERIAL_PARAM_HEX_TILING_STRENGTH];
		const scale = () => table[0]?.[MATERIAL_PARAM_HEX_TILING_SCALE];
		expect([strength(), scale()]).toEqual([1, 1]);
		stone.set({ hexTiling: { strength: 0.5, scale: 2 } });
		expect([strength(), scale()]).toEqual([0.5, 2]);
		stone.set({ hexTiling: { strength: 0.25 } });
		expect([strength(), scale()]).toEqual([0.25, 1]);
		stone.set({ hexTiling: false });
		expect([strength(), scale()]).toEqual([0, 1]);
		const off = materials.standard({ hexTiling: false });
		expect(table[1]?.[MATERIAL_PARAM_HEX_TILING_STRENGTH]).toBe(0);
		off.set({ hexTiling: true });
		expect([
			table[1]?.[MATERIAL_PARAM_HEX_TILING_STRENGTH],
			table[1]?.[MATERIAL_PARAM_HEX_TILING_SCALE],
		]).toEqual([1, 1]);
		for (const [wrong, code] of [
			[[1.1, 1], 'E1108'],
			[[-0.1, 1], 'E1108'],
			[[Number.NaN, 1], 'E1203'],
			[[1, 0], 'E1108'],
			[[1, -1], 'E1108'],
			[[1, Number.POSITIVE_INFINITY], 'E1203'],
		] as const) {
			const err = thrown(() =>
				materials.standard({ hexTiling: { strength: wrong[0], scale: wrong[1] } as never }),
			);
			expect(err.code).toBe(code);
		}
		expect(thrown(() => materials.standard({ hexTiling: 'yes' as never })).code).toBe('E1217');
		expect(thrown(() => materials.standard({ hexTiling: [] as never })).code).toBe('E1217');
		expect(thrown(() => materials.standard({ hexTiling: { strength: 'x' as never } })).code).toBe(
			'E1217',
		);
	});

	test('holds hex tiling and surface masks on one material without a change to either', () => {
		const { table, materials } = fakeCore();
		const values = () => [
			table[0]?.[MATERIAL_PARAM_HEX_TILING_STRENGTH],
			table[0]?.[MATERIAL_PARAM_HEX_TILING_SCALE],
			table[0]?.[MATERIAL_PARAM_SURFACE_MASKS],
		];
		const stone = materials.standard({
			hexTiling: { strength: 0.5, scale: 2 },
			surfaceMasks: { texture: texture(9), moss: 1, dirt: 0, rust: 0, wear: 0 },
		});
		expect(values()).toEqual([0.5, 2, 64]);
		stone.setSurfaceMasks(false);
		expect(values()).toEqual([0.5, 2, 1]);
		stone.set({ hexTiling: false });
		expect(values()).toEqual([0, 1, 1]);
	});

	test('takes hexTiling on standard materials alone and ignores it on decals', () => {
		const { table, materials } = fakeCore();
		const custom = thrown(() => materials.shader({ wgsl: compiledMaterial(), hexTiling: true }));
		expect(custom.code).toBe('E1217');
		expect(custom.message).toContain('hexTiling');
		const decal = materials.decal({ hexTiling: true } as never);
		expect([
			table[0]?.[MATERIAL_PARAM_HEX_TILING_STRENGTH],
			table[0]?.[MATERIAL_PARAM_HEX_TILING_SCALE],
		]).toEqual([0, 1]);
		decal.set({ color: '#808080' });
		expect(table[0]?.[MATERIAL_PARAM_HEX_TILING_STRENGTH]).toBe(0);
	});

	test('reads the shared surface masks from the occlusion map slot and packs their amounts', () => {
		const { table, maps, materials } = fakeCore();
		const mask = texture(9);
		const stone = materials.standard({ surfaceMasks: { texture: mask } });
		const row = () => table[0]![MATERIAL_PARAM_SURFACE_MASKS];
		const packed = (moss: number, dirt: number, rust: number, wear: number) =>
			1 + moss + 64 * (dirt + 64 * (rust + 64 * wear));
		expect(maps).toEqual([[1, MAP_SLOT_OCCLUSION, 9, 0]]);
		expect(row()).toBe(packed(38, 32, 25, 44));
		stone.setSurfaceMasks({ moss: 1 });
		expect(row()).toBe(packed(63, 32, 25, 44));
		stone.setSurfaceMasks({ dirt: 0.5, rust: 0.5, wear: 0.5 });
		expect(row()).toBe(packed(63, 32, 32, 32));
		// The rules are off, and the row still says that the occlusion map is a mask.
		stone.setSurfaceMasks(false);
		expect(row()).toBe(1);
		// The largest value is a whole number that the row's 32-bit float holds.
		stone.setSurfaceMasks({ moss: 1, dirt: 1, rust: 1, wear: 1 });
		expect(row()).toBe(2 ** 24);
		expect(Math.fround(2 ** 24 - 1)).toBe(2 ** 24 - 1);
		stone.setSurfaceMasks(false);
		expect(maps).toHaveLength(1);
		for (const wrong of [-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY]) {
			const made = thrown(() =>
				materials.standard({ surfaceMasks: { texture: mask, moss: wrong } }),
			);
			expect(made.code).toBe('E1108');
			const changed = thrown(() => stone.setSurfaceMasks({ moss: wrong }));
			expect(changed.code).toBe('E1108');
		}
		expect(row()).toBe(1);
		const both = thrown(() => materials.standard({ aoMap: mask, surfaceMasks: { texture: mask } }));
		expect(both.code).toBe('E1217');
		const none = materials.standard({
			...{ aoMap: null },
			surfaceMasks: { texture: mask },
		} as never);
		expect(none.id).toBeGreaterThan(0);
		const plain = materials.standard();
		expect(table[2]?.[MATERIAL_PARAM_SURFACE_MASKS] ?? 0).toBe(0);
		expect(thrown(() => plain.setSurfaceMasks({ moss: 0.5 })).code).toBe('E1217');
		expect(thrown(() => stone.setMaps({ aoMap: mask })).code).toBe('E1217');
		stone.setMaps({ map: mask });
		expect(maps.filter((entry) => entry[0] === 1).map((entry) => entry[1])).toEqual([
			MAP_SLOT_OCCLUSION,
			MAP_SLOT_BASE_COLOR,
		]);
		stone.destroy();
		expect(thrown(() => stone.setSurfaceMasks({ moss: 0.5 })).code).toBe('E1101');
	});

	test('writes map values, and the transform as three.js places a texture', () => {
		const { table, materials } = fakeCore();
		const stone = materials.standard({ normalScale: [0.5, -1], aoMapIntensity: 0.25 });
		const row = () => table[0] as number[];
		expect(row().slice(MATERIAL_PARAM_NORMAL_SCALE, MATERIAL_PARAM_NORMAL_SCALE + 2)).toEqual([
			0.5, -1,
		]);
		expect(row()[MATERIAL_PARAM_OCCLUSION_STRENGTH]).toBe(0.25);
		stone.set({ uvTransform: { offset: [0.5, 0.25], repeat: [2, 3], rotation: Math.PI / 2 } });
		const u = row().slice(MATERIAL_PARAM_UV_U, MATERIAL_PARAM_UV_U + 3);
		const v = row().slice(MATERIAL_PARAM_UV_V, MATERIAL_PARAM_UV_V + 3);
		const close = (values: number[], expected: number[]) => {
			for (const [k, value] of values.entries())
				expect(value).toBeCloseTo(expected[k] as number, 12);
		};
		close(u, [0, 2, 0.5]);
		close(v, [-3, 0, 0.25]);
		stone.set({ uvTransform: { repeat: [4, 4] } });
		close(row().slice(MATERIAL_PARAM_UV_U, MATERIAL_PARAM_UV_U + 3), [4, 0, 0]);
		close(row().slice(MATERIAL_PARAM_UV_V, MATERIAL_PARAM_UV_V + 3), [0, 4, 0]);
		// An animation changes one pair of the transform and keeps the rest, as a glTF pointer does.
		stone.writeUvPair('uvOffset', 0.25, -0.5);
		close(row().slice(MATERIAL_PARAM_UV_U, MATERIAL_PARAM_UV_U + 3), [4, 0, 0.25]);
		close(row().slice(MATERIAL_PARAM_UV_V, MATERIAL_PARAM_UV_V + 3), [0, 4, -0.5]);
		stone.writeUvPair('uvScale', 2, 2);
		close(row().slice(MATERIAL_PARAM_UV_U, MATERIAL_PARAM_UV_U + 3), [2, 0, 0.25]);
		close(row().slice(MATERIAL_PARAM_UV_V, MATERIAL_PARAM_UV_V + 3), [0, 2, -0.5]);
		// A material created with a transform keeps its turn and its other pair for a part write.
		const turned = materials.standard({
			uvTransform: { offset: [0.5, 0.25], repeat: [2, 3], rotation: Math.PI / 2 },
		});
		turned.writeUvPair('uvScale', 1, 1);
		const turnedU = table[1] as number[];
		expect(turnedU[MATERIAL_PARAM_UV_U]).toBeCloseTo(0, 12);
		expect(turnedU[MATERIAL_PARAM_UV_U + 1]).toBeCloseTo(1, 12);
		expect(turnedU[MATERIAL_PARAM_UV_U + 2]).toBeCloseTo(0.5, 12);
		expect(turnedU[MATERIAL_PARAM_UV_V]).toBeCloseTo(-1, 12);
		expect(turnedU[MATERIAL_PARAM_UV_V + 1]).toBeCloseTo(0, 12);
		expect(turnedU[MATERIAL_PARAM_UV_V + 2]).toBeCloseTo(0.25, 12);
		stone.set({ lightMapIntensity: 3 });
		expect(row()[MATERIAL_PARAM_LIGHT_MAP_INTENSITY]).toBe(3);
		stone.set({ envIntensity: 0.25 });
		expect(row()[MATERIAL_PARAM_ENV_INTENSITY]).toBe(0.25);
	});

	test('places each map of a material with its own transform', () => {
		const { table, materials } = fakeCore();
		const emissive = MATERIAL_PARAM_MAP_UV + (MAP_SLOT_EMISSIVE - 1) * MATERIAL_PARAM_MAP_UV_STRIDE;
		const occlusion =
			MATERIAL_PARAM_MAP_UV + (MAP_SLOT_OCCLUSION - 1) * MATERIAL_PARAM_MAP_UV_STRIDE;
		// A sheen map keeps its texture in the specular color map's slot, so its transform goes to
		// that slot's rows rather than after the last map of its own.
		const sheen =
			MATERIAL_PARAM_MAP_UV + (MAP_ROW_SLOT_SHEEN_COLOR - 1) * MATERIAL_PARAM_MAP_UV_STRIDE;
		const mapped = materials.standard({
			map: texture(1),
			emissiveMap: texture(2),
			aoMap: texture(3),
			sheenColorMap: texture(4),
			mapUvTransforms: {
				emissiveMap: { offset: [0.5, 0.25], repeat: [2, 3] },
				sheenColorMap: { repeat: [30, -30] },
			},
		});
		const row = () => table[0] as number[];
		const at = (param: number) =>
			row()
				.slice(param, param + 3)
				.map((value) => value + 0);
		// The emissive map takes its own transform, and every other map the identity.
		expect(at(emissive)).toEqual([2, 0, 0.5]);
		expect(at(emissive + 4)).toEqual([0, 3, 0.25]);
		expect(at(MATERIAL_PARAM_UV_U)).toEqual([1, 0, 0]);
		expect(at(MATERIAL_PARAM_UV_V)).toEqual([0, 1, 0]);
		expect(at(occlusion)).toEqual([1, 0, 0]);
		// The sheen map's transform reached the slot that holds its texture.
		expect(at(sheen)).toEqual([30, 0, 0]);
		expect(at(sheen + 4)).toEqual([0, -30, 0]);
		// A track that names one map moves that map alone, and keeps the rest of its transform.
		mapped.writeUvPair('uvOffset', 0.75, -0.25, MAP_SLOT_EMISSIVE);
		expect(at(emissive)).toEqual([2, 0, 0.75]);
		expect(at(emissive + 4)).toEqual([0, 3, -0.25]);
		expect(at(MATERIAL_PARAM_UV_U)).toEqual([1, 0, 0]);
		expect(at(occlusion)).toEqual([1, 0, 0]);
		// A transform that a later `set` gives is kept too, so the track changes only the offset.
		mapped.set({
			mapUvTransforms: { emissiveMap: { repeat: [4, 5] } },
		});
		expect(at(emissive)).toEqual([4, 0, 0]);
		mapped.writeUvPair('uvOffset', 0.75, -0.25, MAP_SLOT_EMISSIVE);
		expect(at(emissive)).toEqual([4, 0, 0.75]);
		expect(at(emissive + 4)).toEqual([0, 5, -0.25]);
		// A write with no slot moves every map.
		mapped.writeUvPair('uvScale', 2, 2);
		expect(at(emissive)).toEqual([2, 0, 0.75]);
		expect(at(MATERIAL_PARAM_UV_U)).toEqual([2, 0, 0]);
		expect(at(occlusion)).toEqual([2, 0, 0]);
		expect(at(sheen)).toEqual([2, 0, 0]);
	});

	test('places a slot with the map that fills it, and not one the material leaves out', () => {
		const { table, materials } = fakeCore();
		const normal = MATERIAL_PARAM_MAP_UV + (MAP_SLOT_NORMAL - 1) * MATERIAL_PARAM_MAP_UV_STRIDE;
		const at = (param: number, index = 0) =>
			(table[index] as number[]).slice(param, param + 3).map((value) => value + 0);
		// A normal map wins over a bump map, so the bump map's transform does not take the slot.
		materials.standard({
			normalMap: texture(1),
			bumpMap: texture(2),
			mapUvTransforms: { normalMap: { repeat: [2, 2] }, bumpMap: { repeat: [5, 5] } },
		});
		expect(at(normal)).toEqual([2, 0, 0]);
		expect(at(normal + 4)).toEqual([0, 2, 0]);
		// Without a normal map the bump map fills the slot, and a displacement map's transform
		// does not take it, since the displacement reads that slot.
		materials.standard({
			bumpMap: texture(3),
			displacementMap: texture(4),
			mapUvTransforms: { bumpMap: { repeat: [3, 3] }, displacementMap: { repeat: [7, 7] } },
		});
		expect(at(normal, 1)).toEqual([3, 0, 0]);
		// A displacement map fills the slot where neither other map does.
		materials.standard({
			displacementMap: texture(5),
			mapUvTransforms: { displacementMap: { repeat: [7, 7] } },
		});
		expect(at(normal, 2)).toEqual([7, 0, 0]);
		// A transform for a map the material does not have takes no slot at all.
		materials.standard({
			normalMap: texture(6),
			mapUvTransforms: { bumpMap: { repeat: [9, 9] } },
		});
		expect(at(normal, 3)).toEqual([1, 0, 0]);
	});

	test('set places a slot with the map that fills it, and not one the material lacks', () => {
		const { table, materials } = fakeCore();
		const normal = MATERIAL_PARAM_MAP_UV + (MAP_SLOT_NORMAL - 1) * MATERIAL_PARAM_MAP_UV_STRIDE;
		const at = (param: number) =>
			(table[0] as number[]).slice(param, param + 3).map((value) => value + 0);
		const mapped = materials.standard({
			normalMap: texture(1),
			mapUvTransforms: { normalMap: { repeat: [2, 2] } },
		});
		expect(at(normal)).toEqual([2, 0, 0]);
		// A transform for a map that the material does not have takes no slot from the normal map.
		mapped.set({ mapUvTransforms: { bumpMap: { repeat: [9, 9] } } });
		expect(at(normal)).toEqual([2, 0, 0]);
		expect(at(normal + 4)).toEqual([0, 2, 0]);
		// The recorded transform keeps the normal map's scale, which a later animation moves.
		mapped.writeUvPair('uvOffset', 0.5, 0.5, MAP_SLOT_NORMAL);
		expect(at(normal)).toEqual([2, 0, 0.5]);
		expect(at(normal + 4)).toEqual([0, 2, 0.5]);
		// A transform for the map that fills the slot still applies through set.
		mapped.set({ mapUvTransforms: { normalMap: { repeat: [4, 5] } } });
		expect(at(normal)).toEqual([4, 0, 0]);
		expect(at(normal + 4)).toEqual([0, 5, 0]);
	});

	test('the map that fills a shared slot owns it, as the production skip rules leave it', () => {
		const tex = texture(1);
		// A clear coat's roughness map leaves the slot to a different coat map.
		const coat = slotOwners({ clearcoatMap: tex, clearcoatRoughnessMap: texture(2) }, 0, true);
		expect(coat[MAP_ROW_SLOT_COAT]).toBe('clearcoatMap');
		// A transmission map keeps a row slot of its own, as a thickness map does, so the slot of a
		// specular map stays with it.
		const volume = slotOwners(
			{ transmission: 1, transmissionMap: tex, specularIntensityMap: texture(2) },
			0,
			false,
		);
		expect(volume[MAP_ROW_SLOT_TRANSMISSION]).toBe('transmissionMap');
		expect(volume[MAP_SLOT_SPECULAR_INTENSITY]).toBe('specularIntensityMap');
		const thickness = slotOwners(
			{ transmission: 1, thicknessMap: tex, specularIntensityMap: texture(2) },
			0,
			false,
		);
		expect(thickness[MAP_ROW_SLOT_THICKNESS]).toBe('thicknessMap');
		// A translucent material keeps the diffuse transmission map and leaves out the specular one.
		const thin = slotOwners(
			{ diffuseTransmissionMap: tex, specularIntensityMap: texture(2) },
			MATERIAL_FEATURE_TRANSLUCENCY,
			false,
		);
		expect(thin[MAP_SLOT_DIFFUSE_TRANSMISSION]).toBe('diffuseTransmissionMap');
		// A layered material leaves the light map out, and its transform with it.
		const layered = slotOwners({ lightMap: tex, sheenColorMap: texture(2) }, 0, true);
		expect(layered[MAP_SLOT_LIGHT]).toBeUndefined();
	});

	test('writes the specular values, with the reflectance that the index of refraction gives', () => {
		const { table, maps, materials } = fakeCore();
		const glass = materials.standard({
			ior: 2,
			specularIntensity: 0.5,
			specularColor: [2, 0.5, 0],
			specularIntensityMap: texture(5),
			specularColorMap: texture(6, 1),
		});
		const row = () => table[0] as number[];
		expect(row()[MATERIAL_PARAM_REFLECTANCE]).toBeCloseTo(1 / 9, 12);
		expect(row()[MATERIAL_PARAM_SPECULAR_INTENSITY]).toBe(0.5);
		// Linear components above 1 stay, as glTF's specular color factor allows.
		expect(row().slice(MATERIAL_PARAM_SPECULAR_COLOR, MATERIAL_PARAM_SPECULAR_COLOR + 3)).toEqual([
			2, 0.5, 0,
		]);
		expect(maps).toEqual([
			[1, MAP_SLOT_SPECULAR_INTENSITY, 5, 0],
			[1, MAP_SLOT_SPECULAR_COLOR, 6, 1],
		]);
		glass.set({ ior: 1.5, specularColor: '#ffffff' });
		expect(row()[MATERIAL_PARAM_REFLECTANCE]).toBeCloseTo(0.04, 15);
		expect(row().slice(MATERIAL_PARAM_SPECULAR_COLOR, MATERIAL_PARAM_SPECULAR_COLOR + 3)).toEqual([
			1, 1, 1,
		]);
	});

	test('lets light through to the other side when created with diffuseTransmission', () => {
		const { table, features, maps, materials } = fakeCore();
		const leaf = materials.standard({
			diffuseTransmission: 0.5,
			diffuseTransmissionColor: [0.25, 0.5, 0],
			diffuseTransmissionMap: texture(5),
			diffuseTransmissionColorMap: texture(6, 1),
		});
		materials.standard({ diffuseTransmission: 0 });
		materials.standard();
		const row = () => table[0] as number[];
		expect(row()[MATERIAL_PARAM_DIFFUSE_TRANSMISSION]).toBe(0.5);
		expect(
			row().slice(
				MATERIAL_PARAM_DIFFUSE_TRANSMISSION_COLOR,
				MATERIAL_PARAM_DIFFUSE_TRANSMISSION_COLOR + 3,
			),
		).toEqual([0.25, 0.5, 0]);
		// Given at all, even as 0, it fixes the feature, so set changes it later.
		expect(features.map((bits) => bits & MATERIAL_FEATURE_TRANSLUCENCY)).toEqual([
			MATERIAL_FEATURE_TRANSLUCENCY,
			MATERIAL_FEATURE_TRANSLUCENCY,
			0,
		]);
		// Its maps take the specular maps' slots, which read the same channels.
		expect(maps).toEqual([
			[1, MAP_SLOT_DIFFUSE_TRANSMISSION, 5, 0],
			[1, MAP_SLOT_DIFFUSE_TRANSMISSION_COLOR, 6, 1],
		]);
		expect([MAP_SLOT_DIFFUSE_TRANSMISSION, MAP_SLOT_DIFFUSE_TRANSMISSION_COLOR]).toEqual([
			MAP_SLOT_SPECULAR_INTENSITY,
			MAP_SLOT_SPECULAR_COLOR,
		]);
		leaf.set({ diffuseTransmission: 1, diffuseTransmissionColor: '#ffffff' });
		expect(row()[MATERIAL_PARAM_DIFFUSE_TRANSMISSION]).toBe(1);
		expect(
			row().slice(
				MATERIAL_PARAM_DIFFUSE_TRANSMISSION_COLOR,
				MATERIAL_PARAM_DIFFUSE_TRANSMISSION_COLOR + 3,
			),
		).toEqual([1, 1, 1]);
		expect(thrown(() => leaf.set({ diffuseTransmission: 1.5 })).code).toBe('E1108');
	});

	test('spreads light under the surface when created with subsurfaceRadius', () => {
		const { table, features, materials } = fakeCore();
		const skin = materials.standard({ subsurfaceRadius: 0.012, subsurfaceColor: [1, 0.4, 0.25] });
		materials.standard({ subsurfaceRadius: 0 });
		materials.standard();
		const row = () => table[0] as number[];
		expect(row()[MATERIAL_PARAM_SUBSURFACE_RADIUS]).toBe(0.012);
		const color = () =>
			row().slice(MATERIAL_PARAM_SUBSURFACE_COLOR, MATERIAL_PARAM_SUBSURFACE_COLOR + 3);
		expect(color()).toEqual([1, 0.4, 0.25]);
		// Given at all, even as 0, it fixes the feature, so set changes it later.
		expect(features.map((bits) => bits & MATERIAL_FEATURE_SUBSURFACE)).toEqual([
			MATERIAL_FEATURE_SUBSURFACE,
			MATERIAL_FEATURE_SUBSURFACE,
			0,
		]);
		skin.set({ subsurfaceRadius: 0.03, subsurfaceColor: '#ffffff' });
		expect(row()[MATERIAL_PARAM_SUBSURFACE_RADIUS]).toBe(0.03);
		expect(color()).toEqual([1, 1, 1]);
		expect(thrown(() => skin.set({ subsurfaceRadius: -1 })).code).toBe('E1108');
	});

	test('refuses maps that would share a slot with the diffuse transmission maps', () => {
		const { table, materials } = fakeCore();
		const shiny = thrown(() =>
			materials.standard({ diffuseTransmission: 1, specularColorMap: texture(5) }),
		);
		expect(shiny.message).toStartWith(
			'E1217: materials.standard() got specularColorMap with diffuseTransmission;',
		);
		const opaque = thrown(() => materials.standard({ diffuseTransmissionMap: texture(5) }));
		expect(opaque.message).toStartWith(
			'E1217: materials.standard() got diffuseTransmissionMap without diffuseTransmission;',
		);
		expect(table).toEqual([]);
	});

	test('keeps the transmission and thickness maps in row slots of their own', () => {
		const { table, maps, features, materials } = fakeCore();
		materials.standard({
			transmission: 0.8,
			thickness: 0.5,
			transmissionMap: texture(5),
			thicknessMap: texture(6, 1),
		});
		expect((features[0] ?? 0) & MATERIAL_FEATURE_TRANSMISSION).toBe(MATERIAL_FEATURE_TRANSMISSION);
		// They keep row slots of their own, each sampling the specular slot's texture array.
		expect(maps).toEqual([
			[1, MAP_SLOT_TRANSMISSION, 5, 0],
			[1, MAP_SLOT_THICKNESS, 6, 1],
		]);
		// A specular map keeps its own slot beside the transmission map, and draws with it.
		materials.standard({
			transmission: 0.8,
			transmissionMap: texture(8),
			specularIntensityMap: texture(9),
		});
		expect(maps.slice(-2)).toEqual([
			[2, MAP_SLOT_SPECULAR_INTENSITY, 9, 0],
			[2, MAP_SLOT_TRANSMISSION, 8, 0],
		]);
		// A specular color texture is sRGB, so it never shares a texture array with a linear
		// thickness texture: the pair is refused rather than drawn without one.
		const colorThickness = thrown(() =>
			materials.standard({
				transmission: 0.8,
				thicknessMap: texture(6),
				specularColorMap: texture(7),
			}),
		);
		expect(colorThickness.message).toStartWith(
			'E1217: materials.standard() got thicknessMap with specularColorMap;',
		);
		const opaque = thrown(() => materials.standard({ thicknessMap: texture(5) }));
		expect(opaque.message).toStartWith(
			'E1217: materials.standard() got thicknessMap without transmission;',
		);
		const leaf = thrown(() =>
			materials.standard({ transmission: 0.8, diffuseTransmission: 0, thicknessMap: texture(5) }),
		);
		expect(leaf.message).toStartWith(
			'E1217: materials.standard() got thicknessMap with diffuseTransmission;',
		);
		// A layer's values leave the specular slots free, so the maps fit beside a clear coat and a
		// sheen. They stay out only where a layer map fills the slot that one of them takes.
		materials.standard({
			transmission: 0.8,
			clearcoat: 1,
			sheenColor: '#ffffff',
			transmissionMap: texture(5),
			thicknessMap: texture(6, 1),
		});
		expect(maps.at(-2)).toEqual([3, MAP_SLOT_TRANSMISSION, 5, 0]);
		expect(maps.at(-1)).toEqual([3, MAP_SLOT_THICKNESS, 6, 1]);
		const coatNormal = thrown(() =>
			materials.standard({
				transmission: 0.8,
				clearcoat: 1,
				clearcoatNormalMap: texture(7),
				transmissionMap: texture(5),
			}),
		);
		expect(coatNormal.message).toStartWith(
			'E1217: materials.standard() got transmissionMap with clearcoatNormalMap,',
		);
		const sheen = thrown(() =>
			materials.standard({
				transmission: 0.8,
				sheenColor: '#ffffff',
				sheenColorMap: texture(7),
				thicknessMap: texture(5),
			}),
		);
		expect(sheen.message).toStartWith(
			'E1217: materials.standard() got thicknessMap with sheenColorMap,',
		);
		// The coat map of the light map's slot keeps its place beside the two.
		materials.standard({
			transmission: 0.8,
			clearcoat: 1,
			clearcoatMap: texture(7),
			transmissionMap: texture(5),
			thicknessMap: texture(6, 1),
		});
		expect(maps.slice(-3)).toEqual([
			[4, MAP_SLOT_TRANSMISSION, 5, 0],
			[4, MAP_SLOT_THICKNESS, 6, 1],
			[4, MAP_SLOT_COAT, 7, 0],
		]);
		// One specular slot may hold a layer map while the other holds a volume map: a coat normal
		// map fills the specular intensity slot, so only the thickness map fits beside it.
		materials.standard({
			transmission: 0.8,
			clearcoat: 1,
			clearcoatNormalMap: texture(7),
			thicknessMap: texture(6),
		});
		expect(maps.slice(-2)).toEqual([
			[5, MAP_SLOT_THICKNESS, 6, 0],
			[5, MAP_SLOT_COAT_NORMAL, 7, 0],
		]);
		expect(table).toHaveLength(5);
	});

	test('gives a transmission material its dispersion, which set changes at any time', () => {
		const { table, materials } = fakeCore();
		const glass = materials.standard({ transmission: 1, dispersion: 0.36 });
		expect((table[0] as number[])[MATERIAL_PARAM_DISPERSION]).toBe(0.36);
		glass.set({ dispersion: 2.04 });
		expect((table[0] as number[])[MATERIAL_PARAM_DISPERSION]).toBe(2.04);
		expect(thrown(() => glass.set({ dispersion: -1 })).code).toBe('E1108');
	});

	test('refuses diffuse transmission beside layers and the weighted blending', () => {
		const { table, materials } = fakeCore();
		const velvet = thrown(() =>
			materials.standard({ diffuseTransmission: 0.5, sheenColor: '#ff7a8f' }),
		);
		expect(velvet.message).toStartWith(
			'E1217: materials.standard() got diffuseTransmission with a clear coat or a sheen;',
		);
		const smoke = thrown(() =>
			materials.standard({ diffuseTransmission: 0.5, alphaMode: 'blend', blending: 'weighted' }),
		);
		expect(smoke.message).toStartWith(
			"E1217: materials.standard() got diffuseTransmission with the 'weighted' blending;",
		);
		expect(table).toEqual([]);
	});

	test('refuses an index of refraction below 1 and a specular intensity above 1', () => {
		const { table, materials } = fakeCore();
		const glass = materials.standard();
		const before = [...(table[0] as number[])];
		for (const values of [{ ior: 0.5 }, { specularIntensity: 2 }])
			expect(thrown(() => glass.set(values)).code).toBe('E1108');
		expect(thrown(() => glass.set({ ior: Number.POSITIVE_INFINITY })).code).toBe('E1203');
		expect(thrown(() => glass.set({ specularColor: [-1, 0, 0] })).code).toBe('E1204');
		expect(table[0]).toEqual(before);
	});

	test('gives a material with any layer option its layers, and writes their values', () => {
		const { table, features, materials } = fakeCore();
		const paint = materials.standard({
			clearcoat: 1,
			clearcoatRoughness: 0.1,
			clearcoatNormalScale: [0.5, -0.5],
		});
		const velvet = materials.standard({ sheenColor: [0.5, 0.25, 1], sheenRoughness: 0.4 });
		materials.standard({ clearcoat: 0 });
		materials.standard({ roughness: 0.5 });
		expect(features.map((bits) => bits & MATERIAL_FEATURE_COAT_SHEEN)).toEqual([
			MATERIAL_FEATURE_COAT_SHEEN,
			MATERIAL_FEATURE_COAT_SHEEN,
			MATERIAL_FEATURE_COAT_SHEEN,
			0,
		]);
		const row = (k: number) => table[k] as number[];
		expect(row(0)[MATERIAL_PARAM_CLEARCOAT]).toBe(1);
		expect(row(0)[MATERIAL_PARAM_CLEARCOAT_ROUGHNESS]).toBe(0.1);
		const scale = MATERIAL_PARAM_CLEARCOAT_NORMAL_SCALE;
		expect(row(0).slice(scale, scale + 2)).toEqual([0.5, -0.5]);
		const sheen = MATERIAL_PARAM_SHEEN_COLOR;
		expect(row(1).slice(sheen, sheen + 3)).toEqual([0.5, 0.25, 1]);
		expect(row(1)[MATERIAL_PARAM_SHEEN_ROUGHNESS]).toBe(0.4);
		paint.set({ clearcoat: 0.25 });
		velvet.set({ sheenColor: '#ffffff' });
		expect(row(0)[MATERIAL_PARAM_CLEARCOAT]).toBe(0.25);
		expect(row(1).slice(sheen, sheen + 3)).toEqual([1, 1, 1]);
		for (const values of [{ clearcoat: 1.5 }, { clearcoatRoughness: -1 }, { sheenRoughness: 2 }])
			expect(thrown(() => paint.set(values)).code).toBe('E1108');
		expect(thrown(() => paint.set({ clearcoatNormalScale: [Number.NaN, 1] })).code).toBe('E1203');
	});

	test('puts the layer maps in their places, and refuses the maps whose slots they take', () => {
		const { maps, features, materials } = fakeCore();
		const coat = texture(5);
		const sheen = texture(7, 1);
		materials.standard({
			clearcoatMap: coat,
			clearcoatRoughnessMap: coat,
			clearcoatNormalMap: texture(6),
			sheenColorMap: sheen,
			sheenRoughnessMap: sheen,
		});
		expect((features[0] ?? 0) & MATERIAL_FEATURE_COAT_SHEEN).toBe(MATERIAL_FEATURE_COAT_SHEEN);
		expect(maps).toEqual([
			[1, MAP_SLOT_COAT, 5, 0],
			[1, MAP_SLOT_COAT_ROUGHNESS, 5, 0],
			[1, MAP_SLOT_COAT_NORMAL, 6, 0],
			[1, MAP_SLOT_SHEEN_COLOR, 7, 1],
			[1, MAP_SLOT_SHEEN_ROUGHNESS, 7, 1],
		]);
		const light = thrown(() => materials.standard({ clearcoat: 1, lightMap: texture(8) }));
		expect(light.code).toBe('E1217');
		expect(light.message).toStartWith(
			'E1217: materials.standard() got lightMap with a clear coat, a sheen, iridescence or anisotropy,',
		);
		const specular = thrown(() =>
			materials.standard({ sheenColor: '#ffffff', specularColorMap: texture(8) }),
		);
		expect(specular.code).toBe('E1217');
		const pair = thrown(() =>
			materials.standard({ clearcoatMap: texture(8), clearcoatRoughnessMap: texture(9) }),
		);
		expect(pair.message).toStartWith(
			'E1217: materials.standard() got a clearcoatMap and a clearcoatRoughnessMap that are two textures.',
		);
		const sheens = thrown(() =>
			materials.standard({ sheenColorMap: texture(8), sheenRoughnessMap: texture(9) }),
		);
		expect(sheens.code).toBe('E1217');
		expect(features).toHaveLength(1);
	});

	test('gives iridescence and anisotropy their layers, their values and their maps', () => {
		const { table, maps, features, materials } = fakeCore();
		const film = materials.standard({
			iridescence: 1,
			iridescenceIor: 1.8,
			iridescenceThicknessRange: [300, 500],
		});
		const brushed = materials.standard({
			anisotropy: 0.8,
			anisotropyRotation: 0.5,
			map: texture(1),
			anisotropyMap: texture(9),
		});
		materials.standard({ roughness: 0.5 });
		// A thin film or a stretched lobe takes the shader builds of the layers above the base.
		for (const bits of features.slice(0, 2))
			expect((bits ?? 0) & MATERIAL_FEATURE_COAT_SHEEN).toBe(MATERIAL_FEATURE_COAT_SHEEN);
		expect((features[0] ?? 0) & MATERIAL_FEATURE_IRIDESCENCE).toBe(MATERIAL_FEATURE_IRIDESCENCE);
		expect((features[0] ?? 0) & MATERIAL_FEATURE_ANISOTROPY).toBe(0);
		expect((features[1] ?? 0) & MATERIAL_FEATURE_ANISOTROPY).toBe(MATERIAL_FEATURE_ANISOTROPY);
		expect((features[2] ?? 0) & (MATERIAL_FEATURE_IRIDESCENCE | MATERIAL_FEATURE_ANISOTROPY)).toBe(
			0,
		);
		const row = (k: number) => table[k] as number[];
		expect(row(0)[MATERIAL_PARAM_IRIDESCENCE]).toBe(1);
		expect(row(0)[MATERIAL_PARAM_IRIDESCENCE_IOR]).toBe(1.8);
		expect(row(0)[MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MIN]).toBe(300);
		expect(row(0)[MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MAX]).toBe(500);
		expect(row(1)[MATERIAL_PARAM_ANISOTROPY]).toBe(0.8);
		expect(row(1)[MATERIAL_PARAM_ANISOTROPY_ROTATION]).toBe(0.5);
		expect(maps).toEqual([
			[2, MAP_SLOT_BASE_COLOR, 1, 0],
			[2, MAP_SLOT_ANISOTROPY, 9, 0],
		]);
		film.set({ iridescenceThicknessRange: [100, 200] });
		brushed.set({ anisotropy: 0.25 });
		expect(row(0)[MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MIN]).toBe(100);
		expect(row(0)[MATERIAL_PARAM_IRIDESCENCE_THICKNESS_MAX]).toBe(200);
		expect(row(1)[MATERIAL_PARAM_ANISOTROPY]).toBe(0.25);
		for (const values of [
			{ iridescence: 1.5 },
			{ iridescenceIor: 0.5 },
			{ anisotropy: -1 },
			{ iridescenceThicknessRange: [500, 300] as const },
		])
			expect(thrown(() => film.set(values)).code).toBe('E1108');
		expect(thrown(() => film.set({ anisotropyRotation: Number.NaN })).code).toBe('E1203');
		// The stretch needs no map: a material without one takes a frame square to the surface.
		materials.standard({ anisotropy: 0.5 });
		expect((features[3] ?? 0) & MATERIAL_FEATURE_ANISOTROPY).toBe(MATERIAL_FEATURE_ANISOTROPY);
		expect(row(3)[MATERIAL_PARAM_ANISOTROPY]).toBe(0.5);
		const clash = thrown(() =>
			materials.standard({ clearcoatMap: texture(5), iridescenceMap: texture(9) }),
		);
		expect(clash.code).toBe('E1217');
		expect(clash.message).toContain('iridescenceMap with the maps of a clear coat or a sheen');
	});

	test('puts the iridescence maps in the light and specular intensity map slots', () => {
		const { maps, materials } = fakeCore();
		materials.standard({
			iridescence: 1,
			iridescenceMap: texture(5),
			iridescenceThicknessMap: texture(6),
		});
		expect(maps).toEqual([
			[1, MAP_SLOT_IRIDESCENCE, 5, 0],
			[1, MAP_SLOT_IRIDESCENCE_THICKNESS, 6, 0],
		]);
	});

	test('takes an occlusion strength above 1, as files in the wild use', () => {
		const { table, materials } = fakeCore();
		const stone = materials.standard();
		expect(() => stone.set({ aoMapIntensity: 1.5 })).not.toThrow();
		expect(table[0]?.[MATERIAL_PARAM_OCCLUSION_STRENGTH]).toBe(1.5);
	});

	test('checks the map values before it changes any', () => {
		const { table, materials } = fakeCore();
		const stone = materials.standard();
		const before = [...(table[0] as number[])];
		expect(thrown(() => stone.set({ aoMapIntensity: -1 })).code).toBe('E1108');
		expect(thrown(() => stone.set({ lightMapIntensity: -1 })).code).toBe('E1108');
		expect(thrown(() => stone.set({ envIntensity: -0.5 })).code).toBe('E1108');
		expect(thrown(() => stone.set({ normalScale: [Number.NaN, 1] })).code).toBe('E1203');
		const turned = thrown(() => stone.set({ roughness: 0.5, uvTransform: { rotation: Infinity } }));
		expect(turned.code).toBe('E1203');
		expect(table[0]).toEqual(before);
	});

	test('passes the alpha mode and the depth options, and none by default', () => {
		const { features, biases, materials } = fakeCore();
		materials.standard({ alphaMode: 'mask', depthWrite: false });
		materials.unlit({ alphaMode: 'opaque', depthTest: false, depthBias: { constant: -4 } });
		materials.unlit({ depthBias: { slopeScale: -1.5 }, depthWrite: true, depthTest: true });
		expect(features).toEqual([
			MATERIAL_FEATURE_ALPHA_MASK |
				MATERIAL_FEATURE_ALPHA_TO_COVERAGE |
				MATERIAL_FEATURE_NO_DEPTH_WRITE,
			MATERIAL_FEATURE_NO_DEPTH_TEST,
			0,
		]);
		expect(biases).toEqual([
			[0, 0],
			[-4, 0],
			[0, -1.5],
		]);
	});

	test('passes the alpha hash, alpha to coverage on masks by default, and one pass for both faces', () => {
		const { features, materials } = fakeCore();
		materials.standard({ alphaMode: 'hash' });
		materials.unlit({ alphaMode: 'mask', alphaToCoverage: true });
		materials.unlit({ alphaMode: 'mask', alphaToCoverage: false });
		materials.standard({ alphaMode: 'blend', doubleSided: true, forceSinglePass: true });
		materials.unlit({ alphaToCoverage: true, forceSinglePass: false });
		expect(features).toEqual([
			MATERIAL_FEATURE_ALPHA_MASK | MATERIAL_FEATURE_ALPHA_HASH,
			MATERIAL_FEATURE_ALPHA_MASK | MATERIAL_FEATURE_ALPHA_TO_COVERAGE,
			MATERIAL_FEATURE_ALPHA_MASK,
			MATERIAL_FEATURE_BLEND | MATERIAL_FEATURE_DOUBLE_SIDED | MATERIAL_FEATURE_SINGLE_PASS,
			0,
		]);
	});

	test("centers the alpha-to-coverage fade by default, and 'three' starts it at the cutoff", () => {
		const { features, table, materials } = fakeCore();
		const shift = (id: number) => table[id - 1]?.[MATERIAL_PARAM_ALPHA_COVERAGE_SHIFT];
		materials.standard({ alphaMode: 'mask', alphaToCoverage: 'centered' });
		materials.unlit({ alphaMode: 'mask', alphaToCoverage: 'centered' });
		materials.standard({ alphaMode: 'mask' });
		materials.standard({ alphaMode: 'mask', alphaToCoverage: true });
		// A surface that does not mask fades nothing, so the setting writes no shift there.
		materials.standard({ alphaMode: 'blend', alphaToCoverage: 'centered' });
		materials.standard({ alphaMode: 'mask', alphaToCoverage: 'three' });
		expect(features.slice(0, 2)).toEqual([
			MATERIAL_FEATURE_ALPHA_MASK | MATERIAL_FEATURE_ALPHA_TO_COVERAGE,
			MATERIAL_FEATURE_ALPHA_MASK | MATERIAL_FEATURE_ALPHA_TO_COVERAGE,
		]);
		expect([1, 2, 3, 4, 5, 6].map(shift)).toEqual([0.5, 0.5, 0.5, 0.5, 0, 0]);
		expect(
			thrown(() =>
				materials.standard({
					alphaMode: 'mask',
					alphaToCoverage: 'center' as unknown as 'centered',
				}),
			).message,
		).toStartWith(
			`E1217: materials.standard() got the alphaToCoverage "center"; it takes true, false, 'centered' or 'three'.`,
		);
	});

	test('writes the alpha cutoff when created and when set, within 0 to 1', () => {
		const { table, materials } = fakeCore();
		const leaves = materials.unlit({ alphaMode: 'mask', alphaCutoff: 0.3 });
		const cutoff = () => (table[0] as number[])[MATERIAL_PARAM_ALPHA_CUTOFF];
		expect(cutoff()).toBe(0.3);
		leaves.set({ alphaCutoff: 0.75 });
		expect(cutoff()).toBe(0.75);
		const error = thrown(() => leaves.set({ alphaCutoff: 1.5 }));
		expect(error.code).toBe('E1108');
		expect(error.message).toStartWith(
			'E1108: materials.unlit.set() got the alpha cutoff 1.5, outside 0 to 1.',
		);
		materials.standard({ alphaMode: 'mask' });
		expect((table[1] as number[])[MATERIAL_PARAM_ALPHA_CUTOFF]).toBe(0.5);
	});

	test('rejects an alpha mode it does not know and a depth bias that is not finite', () => {
		const { table, materials } = fakeCore();
		const mode = thrown(() =>
			materials.standard({ alphaMode: 'cutout' as unknown as 'mask', color: 0xff0000 }),
		);
		expect(mode.code).toBe('E1217');
		expect(mode.message).toStartWith(
			`E1217: materials.standard() got the alpha mode "cutout"; it takes 'opaque', 'mask', 'hash' or 'blend'.`,
		);
		const blending = thrown(() =>
			materials.unlit({ alphaMode: 'blend', blending: 'screen' as unknown as 'normal' }),
		);
		expect(blending.code).toBe('E1217');
		expect(blending.message).toStartWith(
			`E1217: materials.unlit() got the blending "screen"; it takes 'normal', 'additive', 'multiply' or 'weighted'.`,
		);
		const bias = thrown(() => materials.unlit({ depthBias: { slopeScale: Number.NaN } }));
		expect(bias.code).toBe('E1203');
		expect(bias.message).toStartWith(
			'E1203: materials.unlit() got NaN for the depthBias.slopeScale, which takes a finite number.',
		);
		expect(table).toHaveLength(0);
	});

	test('setUniform changes one number or one color', () => {
		const { table, materials } = fakeCore();
		const paint = materials.standard();
		const row = () => table[0] as number[];
		paint.setUniform('roughness', 0.375);
		expect(row()[MATERIAL_PARAM_ROUGHNESS]).toBe(0.375);
		paint.setUniform('color', 0x336699);
		expect(row().slice(MATERIAL_PARAM_COLOR, MATERIAL_PARAM_COLOR + 3)).toEqual(linear(0x336699));
		paint.setUniform('color', [0.1, 0.2, 0.3]);
		expect(row().slice(MATERIAL_PARAM_COLOR, MATERIAL_PARAM_COLOR + 3)).toEqual([0.1, 0.2, 0.3]);
		for (const [name, value, code] of [
			['ior', 1.5, 'E1216'],
			['roughness', Number.NaN, 'E1203'],
			['roughness', 'rough', 'E1203'],
		] as const)
			expect(thrown(() => paint.setUniform(name as never, value as never)).code).toBe(code);
		expect(row()[MATERIAL_PARAM_ROUGHNESS]).toBe(0.375);
	});

	test('throws the error that the engine core reports', () => {
		const { table, materials } = fakeCore();
		const paint = materials.unlit({ color: 0xe8554e });
		table.length = 0;
		const error = thrown(() => paint.set({ opacity: 0.5 }));
		expect(error.code).toBe('E1103');
		expect(error.message).toStartWith(
			'E1103: materials.unlit.set() got a material that is not from this engine.',
		);
	});
});

describe('Material.setMaps', () => {
	/** A light map texture as `assets.loadLightMap` gives one: the second coordinates and a scale. */
	const lightMap = (handle: number, bakeScale = 1) =>
		({ handle, uvSet: 1, bakeScale }) as unknown as Texture;

	test('puts a light map and its direction in place, with no new material', () => {
		const { maps, table, materials } = fakeCore();
		const wall = materials.standard({ map: texture(3), normalMap: texture(4) });
		maps.length = 0;
		const light = lightMap(7);
		wall.setMaps({ lightMap: light, lightMapDirection: light });
		expect(table).toHaveLength(1);
		expect(maps).toEqual([
			[1, MAP_SLOT_LIGHT, 7, 1],
			[1, MAP_SLOT_LIGHT_MAP_DIRECTION, 7, 1],
		]);
		// The same maps change nothing, and a map left out stays.
		maps.length = 0;
		wall.setMaps({ lightMap: light });
		wall.setMaps({});
		expect(maps).toEqual([]);
	});

	test('leaves the row as a new material with the same maps would', () => {
		const made = fakeCore();
		const swapped = fakeCore();
		const base = texture(3);
		const light = lightMap(7, 0.25);
		const options = {
			map: base,
			roughness: 0.6,
			lightMapIntensity: 2,
			uvTransform: { repeat: [2, 2] as const },
		};
		made.materials.standard({ ...options, lightMap: light, lightMapDirection: light });
		const material = swapped.materials.standard(options);
		material.setMaps({ lightMap: light, lightMapDirection: light });
		expect(swapped.table).toEqual(made.table);
		expect(new Set(swapped.maps.map((map) => map.join()))).toEqual(
			new Set(made.maps.map((map) => map.join())),
		);
	});

	test('swaps a light map for one of the other coding, with its decode', () => {
		const made = fakeCore();
		const swapped = fakeCore();
		const needle = texture(7, 1);
		made.materials.standard({ map: texture(3), lightMap: needle, lightMapDecode: 'rgbm' });
		const material = swapped.materials.standard({ map: texture(3), lightMap: lightMap(6) });
		material.setMaps({ lightMap: needle });
		material.set({ lightMapDecode: 'rgbm' });
		expect(swapped.table).toEqual(made.table);
		expect(swapped.flags).toEqual(made.flags);
		expect(swapped.maps.at(-1)).toEqual(made.maps.at(-1));
	});

	test('takes the direction away with its light map, unless the call gives one', () => {
		const { maps, materials } = fakeCore();
		const light = lightMap(7);
		const wall = materials.standard({ map: texture(3), lightMap: light, lightMapDirection: light });
		maps.length = 0;
		wall.setMaps({ lightMap: null });
		// The maps that stay go in again after a removal, since some maps share a slot's texture.
		expect(maps).toEqual([
			[1, MAP_SLOT_LIGHT, 0, 0],
			[1, MAP_SLOT_BASE_COLOR, 3, 0],
			[1, MAP_SLOT_LIGHT_MAP_DIRECTION, 0, 0],
		]);
		// A light map that comes back draws without a direction until a call gives one.
		maps.length = 0;
		wall.setMaps({ lightMap: light });
		expect(maps).toEqual([[1, MAP_SLOT_LIGHT, 7, 1]]);
		// A direction given beside the removal is the caller's mistake, as at creation.
		const error = thrown(() => wall.setMaps({ lightMap: null, lightMapDirection: light }));
		expect(error.message).toContain('got lightMapDirection without lightMap');
	});

	test("writes the light map strength again with a new map's bake scale", () => {
		const { table, materials } = fakeCore();
		const strength = () => table[0]?.[MATERIAL_PARAM_LIGHT_MAP_INTENSITY];
		const material = materials.standard({ lightMapIntensity: 2 });
		expect(strength()).toBe(2);
		material.setMaps({ lightMap: lightMap(7, 0.25) });
		expect(strength()).toBe(0.5);
		// The intensity that set and setUniform give keeps the new scale.
		material.set({ lightMapIntensity: 4 });
		expect(strength()).toBe(1);
		material.setUniform('lightMapIntensity', 8);
		expect(strength()).toBe(2);
		material.setMaps({ lightMap: lightMap(8, 0.5) });
		expect(strength()).toBe(4);
		// Without a light map, the scale is 1 again.
		material.setMaps({ lightMap: null });
		expect(strength()).toBe(8);
	});

	test('takes a map away with null, and puts the maps that share its slot back', () => {
		const { maps, materials } = fakeCore();
		const coat = texture(5);
		const paint = materials.standard({
			clearcoat: 1,
			clearcoatMap: coat,
			clearcoatRoughnessMap: coat,
			emissiveMap: texture(6),
		});
		maps.length = 0;
		paint.setMaps({ clearcoatRoughnessMap: null });
		// The roughness map goes, and the coat map that shares its slot goes back in.
		expect(maps).toEqual([
			[1, MAP_SLOT_COAT_ROUGHNESS, 0, 0],
			[1, MAP_SLOT_EMISSIVE, 6, 0],
			[1, MAP_SLOT_COAT, 5, 0],
		]);
		maps.length = 0;
		paint.setMaps({ emissiveMap: texture(9) });
		expect(maps).toEqual([[1, MAP_SLOT_EMISSIVE, 9, 0]]);
	});

	test("places a map that comes to fill a slot with its own transform, or the material's", () => {
		const { table, materials } = fakeCore();
		const emissiveRow =
			MATERIAL_PARAM_MAP_UV + (MAP_SLOT_EMISSIVE - 1) * MATERIAL_PARAM_MAP_UV_STRIDE;
		const material = materials.standard({
			map: texture(3),
			uvTransform: { repeat: [2, 2] },
			mapUvTransforms: { emissiveMap: { offset: [0.5, 0] } },
		});
		const row = () => table[0] as number[];
		// The emissive slot holds the material's transform while no emissive map fills it.
		expect(row()[emissiveRow]).toBe(2);
		material.setMaps({ emissiveMap: texture(4) });
		expect(row().slice(emissiveRow, emissiveRow + 3)).toEqual([1, 0, 0.5]);
		material.setMaps({ emissiveMap: null });
		expect(row().slice(emissiveRow, emissiveRow + 3)).toEqual([2, 0, 0]);
	});

	test('follows the rules of a new material, and changes nothing when one fails', () => {
		const { maps, materials } = fakeCore();
		const plain = materials.standard({ map: texture(3) });
		const layered = materials.standard({ clearcoat: 1 });
		const bumpy = materials.standard({ bumpMap: texture(4) });
		maps.length = 0;
		const refusals: [() => void, string][] = [
			[
				() => plain.setMaps({ transmissionMap: texture(5) }),
				'got transmissionMap without transmission',
			],
			[
				() => plain.setMaps({ lightMapDirection: texture(5) }),
				'got lightMapDirection without lightMap',
			],
			[() => plain.setMaps({ clearcoatMap: texture(5) }), 'such as clearcoat: 0'],
			[() => plain.setMaps({ sheenColorMap: texture(5) }), "such as sheenColor: '#000000'"],
			[() => layered.setMaps({ iridescenceMap: texture(5) }), 'such as iridescence: 0'],
			[() => layered.setMaps({ lightMap: texture(5) }), 'got lightMap with a clear coat'],
			[() => bumpy.setMaps({ normalMap: texture(5) }), 'created with a bumpMap'],
			[
				() => plain.setMaps({ bumpMap: texture(5) } as unknown as MapChanges),
				'got bumpMap, which stays as the material was created',
			],
			[
				() => plain.setMaps({ glossMap: texture(5) } as unknown as MapChanges),
				'got glossMap, which is no map that it changes',
			],
			[() => plain.setMaps({ map: texture(6), clearcoatMap: texture(5) }), 'such as clearcoat: 0'],
		];
		for (const [call, part] of refusals) {
			const error = thrown(call);
			expect(error.code).toBe('E1217');
			expect(error.message).toContain(part);
		}
		expect(maps).toEqual([]);
		// A layered material changes the maps of its own layers.
		layered.setMaps({ clearcoatMap: texture(7) });
		expect(maps).toEqual([[2, MAP_SLOT_COAT, 7, 0]]);
	});

	test('takes standard materials and decals, and refuses the other kinds', () => {
		const { materials, maps } = fakeCore();
		materials.decal({ map: texture(3) }).setMaps({ map: texture(4) });
		expect(maps.at(-1)).toEqual([1, MAP_SLOT_BASE_COLOR, 4, 0]);
		const others = [materials.unlit({ map: texture(3) }), materials.shadowCatcher()];
		for (const material of others) {
			const error = thrown(() => material.setMaps({ map: texture(4) }));
			expect(error.code).toBe('E1217');
			expect(error.message).toContain('changes the maps of a standard material or a decal');
		}
		const gone = materials.standard();
		gone.destroy();
		expect(thrown(() => gone.setMaps({ map: texture(4) })).code).toBe('E1101');
	});
});

describe('values that set takes after creation', () => {
	test("turns the reflection probes off and on, and sets the environment's light", () => {
		const { flags, table, materials } = fakeCore();
		const panel = materials.standard({ probeReflections: false });
		expect(flags).toEqual([[1, MATERIAL_FLAG_NO_PROBES, 1]]);
		panel.set({ probeReflections: true, envIntensity: 0.25 });
		expect(table[0]?.[MATERIAL_PARAM_ENV_INTENSITY]).toBe(0.25);
		panel.set({ probeReflections: false, envIntensity: 0 });
		expect(table[0]?.[MATERIAL_PARAM_ENV_INTENSITY]).toBe(0);
		expect(flags).toEqual([
			[1, MATERIAL_FLAG_NO_PROBES, 1],
			[1, MATERIAL_FLAG_NO_PROBES, 0],
			[1, MATERIAL_FLAG_NO_PROBES, 1],
		]);
	});

	test('drops the diffuse light around the surface, and takes it again', () => {
		const { flags, materials } = fakeCore();
		materials.standard();
		expect(flags).toEqual([]);
		const wall = materials.standard({ environmentDiffuse: false });
		expect(flags).toEqual([[2, MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE, 1]]);
		wall.set({ environmentDiffuse: true });
		wall.set({ roughness: 0.5 });
		wall.set({ environmentDiffuse: false, probeReflections: true });
		expect(flags).toEqual([
			[2, MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE, 1],
			[2, MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE, 0],
			[2, MATERIAL_FLAG_NO_PROBES, 0],
			[2, MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE, 1],
		]);
	});

	test("places the light map's coordinates, and checks them", () => {
		const { table, materials } = fakeCore();
		const material = materials.standard({ lightMap: texture(5, 1), lightMapRepeat: [0.5, 0.5] });
		const row = () => table[0] as number[];
		const pair = (at: number) => row().slice(at, at + 2);
		material.set({ lightMapOffset: [0.25, 0.75] });
		expect(pair(MATERIAL_PARAM_LIGHT_MAP_SCALE)).toEqual([0.5, 0.5]);
		expect(pair(MATERIAL_PARAM_LIGHT_MAP_OFFSET)).toEqual([0.25, 0.75]);
		expect(thrown(() => material.set({ lightMapRepeat: [1, Number.NaN] })).code).toBe('E1203');
	});
});

describe('wetness on standard materials', () => {
	test('writes the wet amount, water level, band and packed porosity and roughness', () => {
		const { table, materials } = fakeCore();
		const stone = materials.standard({ roughness: 0.8, wetness: { amount: 0.75 } });
		const row = () => table[0] as number[];
		expect(row().slice(MATERIAL_PARAM_WETNESS, MATERIAL_PARAM_WETNESS + 3)).toEqual([0.75, 0, 0]);
		// No porosity was given, so the surface's own roughness and metalness drive it: the
		// default soaked roughness is 0.16 (41/255), and the auto flag is set.
		expect(row()[MATERIAL_PARAM_WETNESS_PACKED]).toBe(65536 + 41 * 256);
		stone.set({
			wetness: { waterLevel: -2, band: 2, porosity: 0.4, roughness: 0.25 },
		});
		expect(row().slice(MATERIAL_PARAM_WETNESS, MATERIAL_PARAM_WETNESS + 3)).toEqual([0, -2, 0.5]);
		// Porosity 0.4 is 102/255, roughness 0.25 is 64/255, and the auto flag stays clear.
		expect(row()[MATERIAL_PARAM_WETNESS_PACKED]).toBe(102 + 64 * 256);
		// A later wetness replaces the whole object: the waterline is gone and the amount returns.
		stone.set({ wetness: { amount: 1 } });
		expect(row().slice(MATERIAL_PARAM_WETNESS, MATERIAL_PARAM_WETNESS + 3)).toEqual([1, 0, 0]);
	});

	test('takes wetness on a custom shader material, as the weather add-on drives it', () => {
		const asked: string[] = [];
		const preloads = new ShaderPreloads((features) => asked.push(...features));
		const { core, table } = fakeCore();
		const materials = new Materials(core, new ShaderTemplates(), preloads);
		const panel = materials.shader({ wgsl: compiledMaterial() });
		panel.set({ wetness: { amount: 0.85, porosity: 0.35, roughness: 0.2 } });
		const row = table[0] as number[];
		expect(row.slice(MATERIAL_PARAM_WETNESS, MATERIAL_PARAM_WETNESS + 3)).toEqual([0.85, 0, 0]);
		expect(row[MATERIAL_PARAM_WETNESS_PACKED]).toBe(
			Math.round(0.35 * 255) + Math.round(0.2 * 255) * 256,
		);
		materials.shader({ wgsl: compiledMaterial(), wetness: { amount: 0.4 } });
		expect(
			(table[1] as number[]).slice(MATERIAL_PARAM_WETNESS, MATERIAL_PARAM_WETNESS + 3),
		).toEqual([0.4, 0, 0]);
		expect(asked).toEqual(['wetness']);
	});

	test('refuses values outside the wetness ranges, and a wetness that is not an object', () => {
		const { table, materials } = fakeCore();
		const panel = materials.standard({ wetness: { amount: 0.5 } });
		const before = [...(table[0] as number[])];
		for (const [wetness, code] of [
			[{ amount: 1.5 }, 'E1108'],
			[{ amount: Number.NaN }, 'E1203'],
			[{ waterLevel: Number.POSITIVE_INFINITY }, 'E1203'],
			[{ band: 0 }, 'E1108'],
			[{ band: -1 }, 'E1108'],
			[{ porosity: 2 }, 'E1108'],
			[{ roughness: -0.1 }, 'E1108'],
		] as const) {
			expect(thrown(() => panel.set({ wetness })).code).toBe(code);
			expect(table[0]).toEqual(before);
		}
		expect(thrown(() => panel.set({ wetness: 1 as never })).code).toBe('E1217');
	});
});

describe('materials.decal', () => {
	test('makes a standard material with the decal feature, its maps and its fades', () => {
		const { table, features, shadings, maps, materials } = fakeCore();
		const scorch = materials.decal({
			map: texture(3),
			normalMap: texture(4),
			roughness: 0.9,
			angleFade: [0, Math.PI / 2],
			edgeFade: 0.5,
		});
		expect(shadings).toEqual([SHADING_LIT]);
		expect(features).toEqual([MATERIAL_FEATURE_DECAL]);
		const row = () => table[0] as number[];
		expect(row()[MATERIAL_PARAM_ROUGHNESS]).toBe(0.9);
		// The fades go in as the cosines of their angles.
		expect(row()[MATERIAL_PARAM_DECAL_FADE_START]).toBe(1);
		expect(row()[MATERIAL_PARAM_DECAL_FADE_END]).toBeCloseTo(0, 12);
		expect(row()[MATERIAL_PARAM_DECAL_EDGE_FADE]).toBe(0.5);
		expect(maps).toEqual([
			[1, MAP_SLOT_BASE_COLOR, 3, 0],
			[1, MAP_SLOT_NORMAL, 4, 0],
		]);
		scorch.set({ angleFade: [Math.PI / 3, Math.PI / 3], edgeFade: 0 });
		expect(row()[MATERIAL_PARAM_DECAL_FADE_START]).toBeCloseTo(0.5, 12);
		expect(row()[MATERIAL_PARAM_DECAL_FADE_END]).toBeCloseTo(0.5, 12);
		expect(row()[MATERIAL_PARAM_DECAL_EDGE_FADE]).toBe(0);
	});

	test('leaves the fades to the engine core when they are not given', () => {
		const { table, materials } = fakeCore();
		materials.decal();
		expect(table[0]?.[MATERIAL_PARAM_DECAL_FADE_START]).toBe(0);
		expect(table[0]?.[MATERIAL_PARAM_DECAL_EDGE_FADE]).toBe(0);
	});

	test('writes the mode once at creation, and keeps replace when it is not given', () => {
		const { table, materials } = fakeCore();
		materials.decal();
		expect(table[0]?.[MATERIAL_PARAM_DECAL_MODE]).toBe(0);
		for (const [mode, value] of [
			['multiply', 1],
			['gloss', 2],
			['stain', 3],
		] as const) {
			materials.decal({ mode });
			expect(table.at(-1)?.[MATERIAL_PARAM_DECAL_MODE]).toBe(value);
		}
		expect(thrown(() => materials.decal({ mode: 'smear' as never })).code).toBe('E1217');
		// The mode fixes the pipelines, so `set` takes no mode and the row keeps it.
		const stain = materials.decal({ mode: 'stain' });
		const row = table.at(-1) as number[];
		stain.set({ color: '#403020' });
		expect(row[MATERIAL_PARAM_DECAL_MODE]).toBe(3);
		expect(row[MATERIAL_PARAM_COLOR]).toBeLessThan(0.2);
	});

	test('refuses fades out of range, and changes nothing', () => {
		const { table, materials } = fakeCore();
		const mud = materials.decal();
		const before = [...(table[0] as number[])];
		for (const values of [
			{ angleFade: [-0.1, 1] as const },
			{ angleFade: [1, 0.5] as const },
			{ angleFade: [0, 4] as const },
			{ edgeFade: 1.5 },
			{ edgeFade: -1 },
		])
			expect(thrown(() => mud.set(values)).code).toBe('E1108');
		expect(table[0]).toEqual(before);
		expect(thrown(() => materials.decal({ angleFade: [2, 1] })).code).toBe('E1108');
	});

	test("asks for the decals' shader file with the first decal material, once", () => {
		const asked: string[][] = [];
		const preloads = new ShaderPreloads((features) => asked.push([...features]));
		const { core } = fakeCore();
		const materials = new Materials(core, new ShaderTemplates(), preloads);
		materials.standard();
		expect(asked).toEqual([]);
		materials.decal();
		materials.decal();
		expect(asked).toEqual([['decals']]);
	});

	test('asks for each part of the shaders with the first material that draws it', () => {
		const asked: string[] = [];
		const preloads = new ShaderPreloads((features) => asked.push(...features));
		const { core } = fakeCore();
		const materials = new Materials(core, new ShaderTemplates(), preloads);
		const stone = materials.standard({ hexTiling: false, wetness: { amount: 0, porosity: 1 } });
		stone.set({ hexTiling: { strength: 0 }, roughness: 0.5 });
		expect(asked).toEqual([]);
		stone.set({ wetness: { amount: 0, waterLevel: 0 } });
		expect(asked).toEqual(['wetness']);
		stone.set({ hexTiling: true, wetness: { amount: 1 } });
		expect(asked).toEqual(['wetness', 'hex_tiling']);
		materials.standard({ hexTiling: { strength: 0.5 }, wetness: { amount: 0.5 } });
		materials.standard({ surfaceMasks: { texture: texture(9) } });
		expect(asked).toEqual(['wetness', 'hex_tiling', 'surface_masks']);
	});

	test('asks for the surface mask rules only when an amount is nonzero', () => {
		const asked: string[] = [];
		const preloads = new ShaderPreloads((features) => asked.push(...features));
		const materials = new Materials(fakeCore().core, new ShaderTemplates(), preloads);
		const steel = materials.standard({
			surfaceMasks: { texture: texture(9), moss: 0, dirt: 0, rust: 0, wear: 0 },
		});
		steel.setSurfaceMasks({ moss: 0, dirt: 0, rust: 0, wear: 0 });
		steel.setSurfaceMasks(false);
		expect(asked).toEqual([]);
		steel.setSurfaceMasks({ moss: 0.5 });
		expect(asked).toEqual(['surface_masks']);
		steel.setSurfaceMasks(false);
		steel.setSurfaceMasks({ rust: 1 });
		expect(asked).toEqual(['surface_masks']);
	});

	test('asks for the colored shadows with the first tint, whichever call gives it', () => {
		type Tinted = ReturnType<Materials['standard']>;
		const calls: Readonly<Record<string, (glass: Tinted) => void>> = {
			set: (glass) => glass.set({ shadowTransmission: 0xff0000 }),
			'setUniform with a number': (glass) => glass.setUniform('shadowTransmission', 0xff0000),
			'setUniform with a color': (glass) => glass.setUniform('shadowTransmission', [1, 0, 0]),
			'a property animation': (glass) => glass.writeUniform('shadowTransmission', [1, 0, 0]),
		};
		for (const [name, tint] of Object.entries(calls)) {
			const asked: string[] = [];
			const preloads = new ShaderPreloads((features) => asked.push(...features));
			const materials = new Materials(fakeCore().core, new ShaderTemplates(), preloads);
			const glass = materials.standard({ roughness: 0.5, shadowTransmission: '#000000' });
			// Black casts the ordinary shadow, which needs no code.
			glass.set({ shadowTransmission: [0, 0, 0] });
			glass.setUniform('shadowTransmission', 0);
			glass.setUniform('shadowTransmission', '#000000');
			glass.writeUniform('shadowTransmission', [0, 0, 0]);
			expect(asked, name).toEqual([]);
			tint(glass);
			expect(asked, name).toEqual(['shadow_tint']);
		}
	});
});

describe('hot updates of a custom material', () => {
	/** WGSL of a custom material under a hot update key, with its own stand-in variants. */
	const hotMaterial = (key: string, build: string) => ({
		...compiledMaterial(),
		variants: { [build]: { permutation: 0, wgsl: null, glsl: null } },
		hot: key,
	});

	test('send the new shader of every material under the key to the thread that draws', () => {
		const { sent, materials } = fakeCore();
		const first = hotMaterial('src/glow.wgsl', 'first');
		materials.shader({ wgsl: first });
		materials.shader({ wgsl: compiledMaterial() });
		const newer = hotMaterial('src/glow.wgsl', 'newer');
		materials.updateShaders([
			{ key: 'src/glow.wgsl', shader: newer },
			{ key: 'src/other.wgsl', shader: hotMaterial('src/other.wgsl', 'other') },
		]);
		expect(sent.map(([template, shader]) => [template, Object.keys(shader.variants)])).toEqual([
			[SHADING_CUSTOM_FIRST, ['first']],
			[SHADING_CUSTOM_FIRST + 1, []],
			[SHADING_CUSTOM_FIRST, ['newer']],
		]);
	});

	test('give later materials the newest shader under their key, in the same template', () => {
		const { shadings, sent, materials } = fakeCore();
		const first = hotMaterial('src/sketch.ts#0', 'first');
		materials.updateShaders([
			{ key: 'src/sketch.ts#0', shader: hotMaterial('src/sketch.ts#0', 'newer') },
		]);
		materials.shader({ wgsl: first });
		// The module ran again, as after a reload of the sketch alone, with the same key.
		materials.shader({ wgsl: hotMaterial('src/sketch.ts#0', 'again') });
		expect(shadings).toEqual([
			standardCustom(SHADING_CUSTOM_FIRST),
			standardCustom(SHADING_CUSTOM_FIRST),
		]);
		expect(sent.map(([template, shader]) => [template, Object.keys(shader.variants)])).toEqual([
			[SHADING_CUSTOM_FIRST, ['newer']],
		]);
	});
});

describe('materials.shader', () => {
	test('gives each compiled WGSL its own template, sent to the thread that draws once', () => {
		const { shadings, sent, materials } = fakeCore();
		const stripes = compiledMaterial();
		const rings = compiledMaterial();
		materials.standard();
		materials.shader({ wgsl: stripes, color: '#ff0000' });
		materials.shader({ wgsl: rings });
		materials.shader({ wgsl: stripes, color: '#0000ff' });
		expect(shadings).toEqual([
			SHADING_LIT,
			standardCustom(SHADING_CUSTOM_FIRST),
			standardCustom(SHADING_CUSTOM_FIRST + 1),
			standardCustom(SHADING_CUSTOM_FIRST),
		]);
		expect(sent).toEqual([
			[SHADING_CUSTOM_FIRST, { variants: stripes.variants, locations: [0, 1, 2], textures: 0 }],
			[SHADING_CUSTOM_FIRST + 1, { variants: rings.variants, locations: [0, 1, 2], textures: 0 }],
		]);
	});

	test('starts at template 147, above every template id that the engine keeps for itself', () => {
		const { sent, materials } = fakeCore();
		materials.shader({ wgsl: compiledMaterial() });
		expect(sent.map(([template]) => template)).toEqual([147]);
		expect(TEMPLATE_CUSTOM_FIRST).toBe(147);
	});

	test('marks the shading of WGSL that reads an instance index or an object id', () => {
		const { shadings, materials } = fakeCore();
		materials.shader({ wgsl: { ...compiledMaterial(), objectIds: true } });
		materials.shader({ wgsl: compiledMaterial() });
		expect(shadings.map((shading) => shading >>> 0)).toEqual([
			(standardCustom(SHADING_CUSTOM_FIRST) | SHADING_CUSTOM_OBJECT_IDS) >>> 0,
			standardCustom(SHADING_CUSTOM_FIRST + 1),
		]);
	});

	test('marks the shading of WGSL that shapes its depth, unless the material reaches no discard', () => {
		const { shadings, materials } = fakeCore();
		const wgsl = { ...compiledMaterial(), shapesDepth: true, key: 'holes' };
		materials.shader({ wgsl });
		materials.shader({ wgsl, discards: true });
		materials.shader({ wgsl, discards: false });
		materials.shader({ wgsl: compiledMaterial(), discards: true });
		const plain = standardCustom(SHADING_CUSTOM_FIRST);
		expect(shadings).toEqual([
			plain | SHADING_CUSTOM_SHAPES_DEPTH,
			plain | SHADING_CUSTOM_SHAPES_DEPTH,
			plain,
			standardCustom(SHADING_CUSTOM_FIRST + 1),
		]);
	});

	test('marks WGSL that reads the scene depth, and checks its declaration', () => {
		const { features, materials } = fakeCore();
		const depth = { ...compiledMaterial(), sceneDepth: true };
		materials.shader({ wgsl: depth, sceneInputs: ['sceneDepth'] });
		expect(features).toEqual([MATERIAL_FEATURE_SCENE_DEPTH]);
		const undeclared = thrown(() => materials.shader({ wgsl: depth, sceneInputs: [] }));
		expect(undeclared.code).toBe('E1217');
		expect(undeclared.message).toStartWith(
			"E1217: materials.shader() got WGSL that reads the scene's depth, but sceneInputs does not declare it.",
		);
		const unused = thrown(() =>
			materials.shader({ wgsl: compiledMaterial(), sceneInputs: ['sceneDepth'] }),
		);
		expect(unused.message).toStartWith(
			"E1217: materials.shader() got the scene input 'sceneDepth', but its WGSL never calls sceneDepth or sceneDistance.",
		);
		// A material that reads the depth takes at most the 6 textures that the shader compiler gives
		// every custom material.
		const two = [
			{ name: 'foam', offset: 0 },
			{ name: 'mirror', offset: 1 },
		];
		materials.shader({
			wgsl: { ...compiledMaterial([], two), sceneDepth: true },
			sceneInputs: ['sceneDepth'],
			textures: { foam: layered(1), mirror: layered(2) },
		});
		const seven = Array.from({ length: 7 }, (_, slot) => ({ name: `map${slot}`, offset: slot }));
		const textured = thrown(() =>
			materials.shader({
				wgsl: { ...compiledMaterial([], seven), sceneDepth: true },
				sceneInputs: ['sceneDepth'],
				textures: Object.fromEntries(seven.map(({ name }) => [name, layered(1)])),
			}),
		);
		expect(textured.message).toStartWith(
			"E1217: materials.shader() got WGSL that reads the scene's depth and declares 7 textures.",
		);
		expect(textured.message).toContain('Drop 1 of the textures');
	});

	test('refuses the scene inputs that a custom material does not read', () => {
		const { materials } = fakeCore();
		for (const input of ['sceneColor', 'normals', 'motionVectors'] as const) {
			const error = thrown(() =>
				materials.shader({ wgsl: compiledMaterial(), sceneInputs: [input] }),
			);
			expect(error.code).toBe('E1217');
			expect(error.message).toStartWith(
				`E1217: materials.shader() got the scene input '${input}', which custom materials do not read. Read the scene's depth with 'sceneDepth'.`,
			);
			// Every adapter but the full-screen effect refuses a feature's reads, so the hint names
			// no feature read for an input that nothing binds.
			expect(error.message).not.toContain("feature's reads");
		}
		const twice = thrown(() =>
			materials.shader({
				wgsl: { ...compiledMaterial(), sceneDepth: true },
				sceneInputs: ['sceneDepth', 'sceneDepth'],
			}),
		);
		expect(twice.message).toStartWith(
			"E1217: materials.shader() got the scene input 'sceneDepth' twice in sceneInputs;",
		);
	});

	test('cuts its shape only where the WGSL sets or reads the surface alpha', () => {
		const { features, shadings, table, materials } = fakeCore();
		const wgsl = compiledMaterial();
		const hashed = thrown(() => materials.shader({ wgsl, alphaMode: 'hash' }));
		expect(hashed.code).toBe('E1217');
		expect(hashed.message).toStartWith(
			"E1217: materials.shader() got the alpha mode 'hash', but its WGSL never sets or reads the surface's alpha",
		);
		const covered = thrown(() =>
			materials.shader({ wgsl, alphaMode: 'mask', alphaToCoverage: true }),
		);
		expect(covered.message).toStartWith(
			"E1217: materials.shader() got alphaToCoverage, but its WGSL never sets or reads the surface's alpha",
		);
		const centered = thrown(() =>
			materials.shader({ wgsl, alphaMode: 'mask', alphaToCoverage: 'centered' }),
		);
		expect(centered.message).toStartWith(
			"E1217: materials.shader() got alphaToCoverage, but its WGSL never sets or reads the surface's alpha",
		);
		expect(shadings).toEqual([]);
		// WGSL that names the alpha has the builds, which its caster and its motion cut by too.
		const naming = { ...compiledMaterial(), alpha: true };
		materials.shader({ wgsl: naming, alphaMode: 'hash' });
		materials.shader({ wgsl: naming, alphaMode: 'mask', alphaToCoverage: true });
		materials.shader({ wgsl: naming, alphaMode: 'mask', alphaToCoverage: 'centered' });
		materials.shader({ wgsl: naming, alphaMode: 'mask', alphaToCoverage: 'three' });
		const covers =
			MATERIAL_FEATURE_ALPHA_MASK |
			MATERIAL_FEATURE_ALPHA_TO_COVERAGE |
			MATERIAL_FEATURE_CASTER_COVERAGE;
		expect(features).toEqual([
			MATERIAL_FEATURE_ALPHA_MASK | MATERIAL_FEATURE_ALPHA_HASH | MATERIAL_FEATURE_CASTER_COVERAGE,
			covers,
			covers,
			covers,
		]);
		// The fade's start is a value of the row alone, so it takes no build of its own; the default
		// and the centered setting center it, and three.js's ramp starts at the cutoff.
		expect(table.map((row) => row[MATERIAL_PARAM_ALPHA_COVERAGE_SHIFT])).toEqual([0, 0.5, 0.5, 0]);
	});

	test('refuses a coverage function without the cutoff its caster tests', () => {
		const { shadings, materials } = fakeCore();
		const covered = { ...compiledMaterial(), functions: ['surface', 'coverage'] as string[] };
		const unmasked = thrown(() => materials.shader({ wgsl: covered }));
		expect(unmasked.code).toBe('E1217');
		expect(unmasked.message).toStartWith(
			'E1217: materials.shader() declared fn coverage but got no alpha mode;',
		);
		const blended = thrown(() => materials.shader({ wgsl: covered, alphaMode: 'blend' }));
		expect(blended.message).toStartWith(
			"E1217: materials.shader() declared fn coverage but got the alpha mode 'blend';",
		);
		expect(shadings).toEqual([]);
		materials.shader({ wgsl: covered, alphaMode: 'mask' });
		// A blended surface keeps the cutoff for its caster, so it is allowed.
		materials.shader({ wgsl: covered, alphaMode: 'blend', alphaCutoff: 0.5 });
	});

	test('lets light through to the other side only where its WGSL names the diffuse transmission', () => {
		const { features, materials } = fakeCore();
		const plain = thrown(() =>
			materials.shader({ wgsl: compiledMaterial(), diffuseTransmission: 0.5 }),
		);
		expect(plain.message).toStartWith(
			"E1217: materials.shader() got diffuseTransmission, but its WGSL never names the surface's diffuseTransmission",
		);
		const leaf = {
			...compiledMaterial(),
			variants: { translucent: { permutation: PERMUTATION_TRANSLUCENCY, wgsl: null, glsl: null } },
		};
		materials.shader({ wgsl: leaf, diffuseTransmission: 0.5 });
		expect(features).toEqual([MATERIAL_FEATURE_TRANSLUCENCY]);
	});

	test('refuses a scatter radius, which custom materials do not blur', () => {
		const { features, materials } = fakeCore();
		const skin = thrown(() =>
			materials.shader({ wgsl: compiledMaterial(), subsurfaceRadius: 0.01 }),
		);
		expect(skin.message).toStartWith(
			'E1217: materials.shader() got subsurfaceRadius; custom materials draw no subsurface light.',
		);
		expect(features).toEqual([]);
	});

	test('passes a full shader the vertex attributes it reads, without vertex colors', () => {
		const { shadings, sent, materials } = fakeCore();
		const full = {
			...compiledMaterial(),
			functions: [],
			locations: [0, 1, 5],
			attributes: VERTEX_COLOR,
			baseColor: false,
		};
		materials.shader({ wgsl: full, vertexColors: true });
		expect(shadings).toEqual([
			SHADING_CUSTOM_FIRST | (VERTEX_COLOR << SHADING_CUSTOM_ATTRIBUTE_SHIFT),
		]);
		expect(sent).toEqual([
			[SHADING_CUSTOM_FIRST, { variants: {}, locations: [0, 1, 5], textures: 0 }],
		]);
	});

	test('names itself where a mesh lacks a list that its shader reads', () => {
		const said = spyOn(console, 'error').mockImplementation(() => {});
		const { materials } = fakeCore();
		const wgsl = { ...compiledMaterial(), attributes: VERTEX_COLOR };
		const custom = materials.shader({ wgsl, name: 'cloth' });
		checkListsRead({}, () => ({ count: 4, format: 0 }), custom, 'createMesh');
		expect(String(said.mock.calls[0]?.[0])).toStartWith(
			'E1206: createMesh() got a mesh of 4 vertices that is valid but lacks the vertex list colors, which the shader of cloth reads',
		);
		said.mockRestore();
	});

	test('takes every standard option, and set changes the standard values', () => {
		const { table, features, materials } = fakeCore();
		const custom = materials.shader({
			wgsl: compiledMaterial(),
			color: 0x888888,
			metalness: 1,
			roughness: 0.25,
			doubleSided: true,
			flatShading: true,
		});
		const row = () => table[0] as number[];
		expect(colorOf(row())).toEqual([...linear(0x888888), 1]);
		expect([row()[MATERIAL_PARAM_METALNESS], row()[MATERIAL_PARAM_ROUGHNESS]]).toEqual([1, 0.25]);
		expect(features).toEqual([MATERIAL_FEATURE_DOUBLE_SIDED | MATERIAL_FEATURE_FLAT_SHADING]);
		custom.set({ roughness: 0.75 });
		expect(row()[MATERIAL_PARAM_ROUGHNESS]).toBe(0.75);
		const error = thrown(() => custom.set({ roughness: 2 }));
		expect(error.message).toStartWith('E1108: materials.shader.set() got the roughness 2');
	});

	test('gives custom materials their layers only where the WGSL names them', () => {
		const { features, materials } = fakeCore();
		const plain = compiledMaterial();
		const wet = {
			...compiledMaterial(),
			variants: { webgpu_layers: { permutation: PERMUTATION_COAT_SHEEN } },
		};
		materials.shader({ wgsl: wet });
		materials.shader({ wgsl: wet, clearcoat: 0.5 });
		materials.shader({ wgsl: plain });
		expect(features.map((bits) => bits & MATERIAL_FEATURE_COAT_SHEEN)).toEqual([
			MATERIAL_FEATURE_COAT_SHEEN,
			MATERIAL_FEATURE_COAT_SHEEN,
			0,
		]);
		const refused = thrown(() => materials.shader({ wgsl: plain, sheenColor: '#ffffff' }));
		expect(refused.code).toBe('E1217');
		expect(refused.message).toStartWith(
			"E1217: materials.shader() got a clear coat, a sheen or iridescence, but its WGSL never names the surface's layers,",
		);
	});

	test('refuses WGSL that the Vite plugin did not compile, and whole shaders', () => {
		const { table, sent, materials } = fakeCore();
		const text = thrown(() => materials.shader({ wgsl: 'fn surface() {}' }));
		expect(text.code).toBe('E1215');
		expect(text.message).toStartWith(
			'E1215: materials.shader() got WGSL as text, which the null3D Vite plugin did not compile.',
		);
		const whole = thrown(() => materials.shader({ wgsl: { kind: 'shader' } }));
		expect(whole.message).toStartWith(
			'E1215: materials.shader() got a whole shader whose @vertex entry point takes no InstanceIn.',
		);
		const missing = thrown(() =>
			materials.shader({} as unknown as Parameters<typeof materials.shader>[0]),
		);
		expect(missing.message).toStartWith('E1215: materials.shader() got WGSL as undefined');
		expect(table).toHaveLength(0);
		expect(sent).toHaveLength(0);
	});
});

describe('uniforms of materials.shader', () => {
	test('start at their first values or 0, and set changes them with the standard values', () => {
		const { table, custom, materials } = fakeCore();
		const water = materials.shader({
			wgsl: compiledMaterial(UNIFORMS),
			roughness: 0.5,
			uniforms: { speed: 1.5, tint: '#ff8000', scale: [2, 3] },
		});
		const row = () => custom[0] as number[];
		expect(row().slice(0, 12)).toEqual([1.5, 0, 0, 0, ...linear(0xff8000), 0, 2, 3, 0, 0]);
		water.set({ speed: 2, tint: [0.1, 0.2, 0.3], count: 8, roughness: 0.25 });
		expect(row().slice(0, 12)).toEqual([2, 0, 0, 0, 0.1, 0.2, 0.3, 0, 2, 3, 8, 0]);
		expect((table[0] as number[])[MATERIAL_PARAM_ROUGHNESS]).toBe(0.25);
	});

	test('set takes a hex number for a vec3f uniform as a color', () => {
		const { custom, materials } = fakeCore();
		const water = materials.shader({ wgsl: compiledMaterial(UNIFORMS) });
		water.set({ tint: 0x336699 });
		expect((custom[0] as number[]).slice(4, 7)).toEqual(linear(0x336699));
	});

	test('setUniform changes one uniform, or one standard value', () => {
		const { table, custom, materials } = fakeCore();
		const water = materials.shader({ wgsl: compiledMaterial(UNIFORMS) });
		water.setUniform('speed', 2.5);
		water.setUniform('tint', 0xff8000);
		water.setUniform('scale', [4, 5]);
		water.setUniform('count', 3);
		water.setUniform('roughness', 0.25);
		const row = () => custom[0] as number[];
		expect(row().slice(0, 12)).toEqual([2.5, 0, 0, 0, ...linear(0xff8000), 0, 4, 5, 3, 0]);
		expect((table[0] as number[])[MATERIAL_PARAM_ROUGHNESS]).toBe(0.25);
		water.setUniform('tint', '#336699');
		expect(row().slice(4, 7)).toEqual(linear(0x336699));
		water.setUniform('tint', [0.1, 0.2, 0.3]);
		expect(row().slice(4, 7)).toEqual([0.1, 0.2, 0.3]);
	});

	test('setUniform refuses a value of another kind than the uniform takes', () => {
		const { custom, materials } = fakeCore();
		const water = materials.shader({ wgsl: compiledMaterial(UNIFORMS), uniforms: { speed: 1 } });
		const before = [...(custom[0] as number[])];
		for (const [name, value, message] of [
			['count', 2.5, 'got 2.5 for the u32 uniform count; it takes a whole number.'],
			[
				'speed',
				Number.NaN,
				'got null for the f32 uniform speed; it takes a number that stays finite as a 32-bit float, from about -3.4e38 to 3.4e38.',
			],
			[
				'scale',
				1,
				'got 1 for the vec2f uniform scale; it takes an array of 2 numbers that stay finite as 32-bit floats, from about -3.4e38 to 3.4e38.',
			],
			[
				'scale',
				[1, 2, 3],
				'got [1,2,3] for the vec2f uniform scale; it takes an array of 2 numbers that stay finite as 32-bit floats, from about -3.4e38 to 3.4e38.',
			],
			[
				'scale',
				[1, Number.NaN],
				'got [1,null] for the vec2f uniform scale; it takes an array of 2 numbers that stay finite as 32-bit floats, from about -3.4e38 to 3.4e38.',
			],
			[
				'scale',
				['0.5', 1],
				'got ["0.5",1] for the vec2f uniform scale; it takes an array of 2 numbers that stay finite as 32-bit floats, from about -3.4e38 to 3.4e38.',
			],
			[
				'scale',
				[null, 1],
				'got [null,1] for the vec2f uniform scale; it takes an array of 2 numbers that stay finite as 32-bit floats, from about -3.4e38 to 3.4e38.',
			],
			['speeed', 2, 'got speeed, which it does not take'],
			[
				'speed',
				1e39,
				'got 1e+39 for the f32 uniform speed; it takes a number that stays finite as a 32-bit float, from about -3.4e38 to 3.4e38.',
			],
			[
				'scale',
				[1, -1e39],
				'got [1,-1e+39] for the vec2f uniform scale; it takes an array of 2 numbers that stay finite as 32-bit floats, from about -3.4e38 to 3.4e38.',
			],
		] as const) {
			const error = thrown(() => water.setUniform(name as never, value as never));
			expect(error.code).toBe('E1216');
			expect(error.message).toStartWith(`E1216: materials.shader.setUniform() ${message}`);
		}
		expect(custom[0]).toEqual(before);
		// A number that rounds to the largest 32-bit float stays finite on the GPU.
		water.setUniform('speed', -3.4028235e38);
		water.setUniform('scale', [3.4028235e38, 1]);
	});

	test('checks every value before it changes any', () => {
		const { table, custom, materials } = fakeCore();
		const water = materials.shader({ wgsl: compiledMaterial(UNIFORMS), uniforms: { speed: 1 } });
		const before = [[...(table[0] as number[])], [...(custom[0] as number[])]];
		for (const [values, message] of [
			[
				{ speeed: 2 },
				"got speeed, which is not a uniform of the material's WGSL. Its uniforms: speed, tint, scale, count.",
			],
			[
				{ speed: 'fast' },
				'got "fast" for the f32 uniform speed; it takes a number that stays finite as a 32-bit float, from about -3.4e38 to 3.4e38.',
			],
			[{ count: 2.5 }, 'got 2.5 for the u32 uniform count; it takes a whole number.'],
			[
				{ speed: -1e39 },
				'got -1e+39 for the f32 uniform speed; it takes a number that stays finite as a 32-bit float, from about -3.4e38 to 3.4e38.',
			],
			[
				{ scale: [1, 2, 3] },
				'got [1,2,3] for the vec2f uniform scale; it takes an array of 2 numbers that stay finite as 32-bit floats, from about -3.4e38 to 3.4e38.',
			],
			[
				{ roughness: 0.5, tint: [1, 2] },
				'got [1,2] for the vec3f uniform tint; it takes a color, or an array of 3 numbers that stay finite as 32-bit floats, from about -3.4e38 to 3.4e38.',
			],
		] as const) {
			const error = thrown(() => water.set(values));
			expect(error.code).toBe('E1216');
			expect(error.message).toStartWith(`E1216: materials.shader.set() ${message}`);
		}
		expect([table[0], custom[0]]).toEqual(before);
	});

	test('set takes the standard values that a custom material reads', () => {
		const { table, flags, materials } = fakeCore();
		const film = materials.shader({ wgsl: compiledMaterial(UNIFORMS) });
		film.set({ probeReflections: false, environmentDiffuse: false });
		expect(flags).toEqual([
			[1, MATERIAL_FLAG_NO_PROBES, 1],
			[1, MATERIAL_FLAG_NO_ENVIRONMENT_DIFFUSE, 1],
		]);
		const before = JSON.stringify(table[0]);
		film.set({ iridescenceIor: 1.6, iridescenceThicknessRange: [150, 350] });
		expect(JSON.stringify(table[0])).not.toBe(before);
	});

	test('set refuses the standard values that no custom material reads', () => {
		const { materials } = fakeCore();
		const film = materials.shader({ wgsl: compiledMaterial(UNIFORMS) });
		for (const values of [
			{ normalScale: [1, 1] },
			{ anisotropy: 0.5 },
			{ anisotropyRotation: 1 },
			{ bumpScale: 1 },
			{ displacementScale: 1 },
			{ mapUvTransforms: {} },
		])
			expect(thrown(() => film.set(values as never)).code).toBe('E1216');
	});

	test('refuses unknown first values and uniforms named as standard values', () => {
		const { table, sent, materials } = fakeCore();
		const unknown = thrown(() =>
			materials.shader({ wgsl: compiledMaterial(UNIFORMS), uniforms: { speeed: 1 } }),
		);
		expect(unknown.message).toStartWith('E1216: materials.shader() got speeed, which is not');
		const named = thrown(() =>
			materials.shader({ wgsl: compiledMaterial([{ name: 'roughness', type: 'f32', offset: 0 }]) }),
		);
		expect(named.message).toStartWith(
			'E1216: materials.shader() got WGSL whose uniform roughness has the name of a standard value.',
		);
		expect(table).toHaveLength(0);
		expect(sent).toHaveLength(0);
	});
});

/**
 * A texture of the engine core's handle `handle`, with `depth` layers. `arrays` gets the handle of
 * each texture that a material reads as an array, and `made` says whether this engine made it.
 */
const layered = (handle: number, depth = 1, arrays: number[] = [], made = true) =>
	new Texture(handle, 4, 4, depth, 'rgba8unorm', 'srgb', 0, {
		isOf: () => made,
		readsAsArray: (texture: Texture) => arrays.push(texture.handle),
		destroy() {},
	} as unknown as Textures);

describe('custom material textures', () => {
	const TEXTURES = [
		{ name: 'detail', offset: 31 },
		{ name: 'noise', offset: 30 },
	];

	test('take the map slots in the order the WGSL declares them', () => {
		const { shadings, sent, maps, materials } = fakeCore();
		const wgsl = compiledMaterial([], TEXTURES);
		materials.shader({ wgsl, textures: { noise: layered(7) } });
		materials.shader({ wgsl, textures: { detail: layered(5), noise: layered(6) } });
		expect(shadings).toEqual([
			standardCustom(SHADING_CUSTOM_FIRST) | (2 << SHADING_CUSTOM_TEXTURE_SHIFT),
			standardCustom(SHADING_CUSTOM_FIRST) | (2 << SHADING_CUSTOM_TEXTURE_SHIFT),
		]);
		expect(sent).toEqual([
			[SHADING_CUSTOM_FIRST, { variants: {}, locations: [0, 1, 2], textures: 2 }],
		]);
		expect(maps).toEqual([
			[1, 1, 7, 0],
			[2, 0, 5, 0],
			[2, 1, 6, 0],
		]);
	});

	test('take a texture of several layers for a declaration of a texture array', () => {
		const { shadings, maps, materials } = fakeCore();
		const wgsl = compiledMaterial(
			[],
			[
				{ name: 'facades', offset: 31, array: true },
				{ name: 'detail', offset: 30 },
			],
		);
		materials.shader({ wgsl, textures: { facades: layered(4, 6), detail: layered(5) } });
		expect(shadings).toEqual([
			standardCustom(SHADING_CUSTOM_FIRST) | (2 << SHADING_CUSTOM_TEXTURE_SHIFT),
		]);
		expect(maps).toEqual([
			[1, 0, 4, 0],
			[1, 1, 5, 0],
		]);
		const single = thrown(() => materials.shader({ wgsl, textures: { detail: layered(6, 3) } }));
		expect(single.code).toBe('E1216');
		expect(single.message).toStartWith(
			'E1216: materials.shader() got a texture of 3 layers for the texture detail; a texture declared `var detail: texture_2d<f32>;` takes one layer. Declare `var detail: texture_2d_array<f32>;`',
		);
	});

	test('take the newest state of a pass that keeps history for one texture or an array', () => {
		const { maps, materials } = fakeCore();
		/** The texture of a pass that keeps two states of `arrayLayers` layers each. */
		const kept = (handle: number, arrayLayers: number) => {
			const pass = { history: true, arrayLayers } as RenderPass;
			const [size, all] = [4, arrayLayers * 2];
			const owner = { isOf: () => true, readsAsArray() {}, destroy() {} } as unknown as Textures;
			return new Texture(handle, size, size, all, 'rgba8unorm', 'linear', 0, owner, false, pass);
		};
		const one = compiledMaterial([], [{ name: 'field', offset: 31 }]);
		materials.shader({ wgsl: one, textures: { field: kept(4, 1) } });
		const many = compiledMaterial([], [{ name: 'field', offset: 31, array: true }]);
		materials.shader({ wgsl: many, textures: { field: kept(5, 1) } });
		expect(maps).toEqual([
			[1, 0, 4, 0],
			[2, 0, 5, 0],
		]);
		const { code, message } = thrown(() =>
			materials.shader({ wgsl: one, textures: { field: kept(6, 3) } }),
		);
		expect(code).toBe('E1216');
		expect(message).toContain('got a texture of 3 layers for the texture field');
	});

	test('refuse names that the WGSL does not declare, and values that are not one texture', () => {
		const { table, materials } = fakeCore();
		const wgsl = compiledMaterial([], TEXTURES);
		for (const [textures, message] of [
			[
				{ detial: layered(5) },
				'got the texture detial, which the WGSL does not declare. Its textures: detail, noise.',
			],
			[
				{ detail: 5 as unknown as Texture },
				'got 5 for the texture detail; it takes a texture of one layer',
			],
			[{ noise: layered(5, 4) }, 'got a texture of 4 layers for the texture noise'],
		] as const) {
			const error = thrown(() => materials.shader({ wgsl, textures }));
			expect(error.code).toBe('E1216');
			expect(error.message).toStartWith(`E1216: materials.shader() ${message}`);
		}
		const none = thrown(() =>
			materials.shader({ wgsl: compiledMaterial(), textures: { detail: layered(5) } }),
		);
		expect(none.message).toContain('Its textures: none.');
		expect(table).toHaveLength(0);
	});

	test('refuse a cube, a volume, a destroyed texture and a texture of another engine', () => {
		const { table, materials } = fakeCore();
		const wgsl = compiledMaterial([], [{ name: 'facades', offset: 31, array: true }]);
		for (const [facades, code, message] of refusals()) {
			const error = thrown(() => materials.shader({ wgsl, textures: { facades } }));
			expect(error.code).toBe(code);
			expect(error.message).toStartWith(`${code}: materials.shader() ${message}`);
		}
		expect(table).toHaveLength(0);
	});
});

/** The textures that a texture array takes of no engine, each with its error. */
function refusals(): [Texture, ErrorCode, string][] {
	const cube = layered(4, 6);
	cube.layout = 'cube';
	const volume = layered(5, 8);
	volume.layout = 'volume';
	const gone = layered(6, 2);
	gone.destroy();
	return [
		[cube, 'E1216', 'got a cube texture for the texture facades'],
		[volume, 'E1216', 'got a volume texture for the texture facades'],
		[gone, 'E1101', 'got a texture for facades that was destroyed'],
		[layered(7, 2, [], false), 'E1103', 'got a texture for facades that is not from this engine'],
	];
}

describe('setMaps of a custom material', () => {
	const TEXTURES = [
		{ name: 'detail', offset: 31 },
		{ name: 'wind', offset: 30, array: true },
	];

	/** A custom material with both textures, on a core that starts its list of maps again. */
	function custom(arrays: number[] = []) {
		const core = fakeCore();
		const material = core.materials.shader({
			wgsl: compiledMaterial(UNIFORMS, TEXTURES),
			textures: { detail: layered(5), wind: layered(6, 2) },
		});
		core.maps.length = 0;
		arrays.length = 0;
		return { ...core, material };
	}

	test('changes the textures it gets by name, and keeps the others', () => {
		const { material, maps, table } = custom();
		material.setMaps({ wind: layered(8, 2) });
		expect(maps).toEqual([[1, 1, 8, 0]]);
		material.setMaps({ wind: undefined, detail: layered(9) });
		expect(maps.slice(1)).toEqual([[1, 0, 9, 0]]);
		// The material keeps its place and its pipelines.
		expect(table).toHaveLength(1);
	});

	test('takes a texture away with null', () => {
		const { material, maps } = custom();
		material.setMaps({ detail: null });
		expect(maps).toEqual([[1, 0, 0, 0]]);
		material.setMaps({ detail: null });
		expect(maps).toHaveLength(1);
	});

	test('sends nothing for the textures that the material has', () => {
		const arrays: number[] = [];
		const { material, maps } = custom(arrays);
		const next = layered(8, 1, arrays);
		material.setMaps({ detail: layered(5), wind: next });
		// A texture of one layer takes an array of its own, once.
		expect(maps).toEqual([[1, 1, 8, 0]]);
		expect(arrays).toEqual([8]);
		for (let k = 0; k < 3; k++) material.setMaps({ wind: next });
		material.setMaps({});
		expect(maps).toHaveLength(1);
		expect(arrays).toEqual([8]);
	});

	test('checks every texture before it changes any', () => {
		const arrays: number[] = [];
		const { material, maps } = custom(arrays);
		const wind = layered(8, 1, arrays);
		const gone = layered(9);
		gone.destroy();
		for (const [wrong, code, message] of [
			[{ wnid: wind }, 'E1216', 'got the texture wnid, which the WGSL does not declare'],
			[{ map: wind }, 'E1216', 'got the texture map, which the WGSL does not declare'],
			[{ detail: 5 }, 'E1216', 'got 5 for the texture detail; it takes a texture of one layer'],
			[{ detail: layered(5, 4) }, 'E1216', 'got a texture of 4 layers for the texture detail'],
			[{ detail: gone }, 'E1101', 'got a texture for detail that was destroyed'],
		] as const) {
			const error = thrown(() => material.setMaps({ wind, ...wrong } as never));
			expect(error.code).toBe(code);
			expect(error.message).toStartWith(`${code}: materials.shader.setMaps() ${message}`);
		}
		expect(maps).toEqual([]);
		expect(arrays).toEqual([]);
	});

	test('refuses a cube, a volume, a destroyed texture and a texture of another engine', () => {
		const { materials, maps } = fakeCore();
		const wgsl = compiledMaterial([], [{ name: 'facades', offset: 31, array: true }]);
		const material = materials.shader({ wgsl });
		for (const [facades, code, message] of refusals()) {
			const error = thrown(() => material.setMaps({ facades }));
			expect(error.code).toBe(code);
			expect(error.message).toStartWith(`${code}: materials.shader.setMaps() ${message}`);
		}
		expect(maps).toEqual([]);
	});

	test('throws E1101 once the material is destroyed', () => {
		const { material, maps } = custom();
		material.destroy();
		expect(thrown(() => material.setMaps({ detail: layered(8) })).code).toBe('E1101');
		expect(thrown(() => material.setMaps({})).code).toBe('E1101');
		expect(maps).toEqual([]);
	});
});

describe('material.destroy', () => {
	test('destroys the material in the engine core once, and later calls throw E1101', () => {
		const { destroyed, materials } = fakeCore();
		const paint = materials.standard();
		const custom = materials.shader({ wgsl: compiledMaterial(UNIFORMS) });
		paint.destroy();
		custom.destroy();
		expect(destroyed).toEqual([1, 2]);
		for (const [call, name] of [
			[() => paint.set({ roughness: 0.5 }), 'materials.standard'],
			[() => paint.destroy(), 'materials.standard'],
			[() => custom.set({ speed: 1 }), 'materials.shader'],
			[() => paint.id, 'materials.standard'],
		] as const) {
			const error = thrown(call);
			expect(error.code).toBe('E1101');
			expect(error.message).toStartWith(
				`E1101: a call used a material of ${name}() after its destroy().`,
			);
		}
		expect(destroyed).toEqual([1, 2]);
	});
});

describe('materials.destroyAllForSwap', () => {
	test('frees each material once, and its E1101 names the swap', () => {
		const { destroyed, materials } = fakeCore();
		const paint = materials.standard();
		const glass = materials.unlit();
		materials.destroyAllForSwap();
		// A second teardown frees nothing again.
		materials.destroyAllForSwap();
		expect(destroyed).toEqual([1, 2]);
		// A material that the swap freed says so, so a setup learns to make its own.
		for (const [call, name] of [
			[() => paint.id, 'materials.standard'],
			[() => glass.id, 'materials.unlit'],
		] as const) {
			const error = thrown(call);
			expect(error.code).toBe('E1101');
			expect(error.message).toContain(
				`a call used a material of ${name}() after engine.swapScene() freed it.`,
			);
			expect(error.message).toContain('make the material again in each setup.');
		}
		// A material that a sketch itself destroyed keeps the message of destroy(), and a swap sweep
		// after it neither marks the material nor frees it again.
		const own = materials.standard();
		own.destroy();
		materials.destroyAllForSwap();
		expect(thrown(() => own.id).message).toStartWith(
			'E1101: a call used a material of materials.standard() after its destroy().',
		);
		expect(destroyed).toEqual([1, 2, 3]);
	});
});

describe('material values in every frame', () => {
	test('reads each number of set by its own name, inside a test that the object holds it', async () => {
		// A read by a key from a list boxes each fraction, and so does a plain read by name where
		// some of the objects that reach the call lack the name: `bench:allocation --setters` calls
		// set in every frame.
		const source = await Bun.file(new URL('./resources.ts', import.meta.url)).text();
		const body = source.slice(
			source.indexOf('function writeValues('),
			source.indexOf('function sendValue('),
		);
		expect(body).not.toMatch(/values\[/);
		expect(body).not.toMatch(/\bof RANGED\b/);
		for (const name of [
			'opacity',
			'alphaCutoff',
			'metalness',
			'roughness',
			'emissiveIntensity',
			'aoMapIntensity',
			'lightMapIntensity',
			'specularIntensity',
			'envIntensity',
			'transmission',
			'thickness',
			'clearcoat',
			'clearcoatRoughness',
			'sheenRoughness',
			'edgeFade',
			'ior',
			'attenuationDistance',
		])
			expect(body).toContain(`if ('${name}' in values) {\n\t\tconst `);
	});
});
