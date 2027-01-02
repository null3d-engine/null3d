import { describe, expect, it } from 'bun:test';
import * as C from '../generated/core';
import {
	FORMAT_CANVAS,
	FORMAT_RG11B10_UFLOAT,
	FORMAT_RGBA16_FLOAT,
	PERMUTATION_DRAW_INDEX,
	PERMUTATION_TONE_MAP,
} from '../generated/gpu';
import { presetSettings, QUALITY_PRESETS } from '../quality/presets';
import type { Tier } from '../render/renderer';
import {
	type AntialiasMode,
	type CoreDevice,
	coreDevice,
	DEPTH_WITHOUT_CLIP_CONTROL,
	type DeviceOptions,
	type DeviceReport,
	drawPath,
	effectsOutput,
	keepTextureCopiesOption,
	maxCanvasSize,
	maxInstances,
	portableMaxInstances,
	readsVertexTextures,
	rowLimitWarning,
	sceneColorFormat,
	sceneColorTruncates,
	storageBindingBytes,
	WEBGL2_SMALL_SCENE_COLOR,
	webgl2Depth,
} from './limits';

const MIB = 1024 * 1024;

/** A WebGPU device with this storage binding. */
const webgpu = (storageBindingBytes: number): Omit<CoreDevice, 'outputs'> => ({
	webgl2: false,
	softwareRenderer: false,
	storageBindingBytes,
	capabilities: 0,
	maxTextureSize: 0,
	sharedUploads: true,
	multiDraw: false,
	depth: 'reversed',
	parallelCompile: true,
	freshShaders: false,
	sceneColor: FORMAT_RGBA16_FLOAT,
	sceneColorTruncates: false,
	antialias: C.ANTIALIAS_MSAA,
	effectsSceneColor: FORMAT_RGBA16_FLOAT,
	effectsSceneColorTruncates: false,
	effectsAntialias: C.ANTIALIAS_MSAA,
	occlusionTargets: true,
	motionTargets: [true, true],
	transparent: false,
	brightest: 1,
	shaderBits: 0,
	cellCulling: true,
	leaveOutUnseen: true,
	joinEffects: true,
	depthPrepass: false,
	prepassColor: C.PREPASS_COLOR_LOAD,
	mirrorPrepass: false,
	skinning: C.SKINNING_VERTEX,
	indexInstances: false,
	directDraws: false,
	shadowDepthBits: 16,
	largeWorld: false,
	leaveOut: [],
	expectedObjects: 0,
	gpuOcclusion: false,
	derivedCache: true,
	occlusionBuffer: 0,
	occlusionCheck: true,
	recordsShaders: false,
});

/** What the WebGL2 probe finds of a format that the device does not draw into. */
const refusedTarget = { complete: false, readsBack: false, samples: 0 };

/** A WebGL2 device that draws RGBA16F targets with the engine's MSAA. */
const HDR_TARGETS = {
	rgba16f: { complete: true, readsBack: true, samples: C.LIMIT_MSAA_SAMPLES },
};

/** The flag of 16-bit float targets, which every WebGPU device and this file's WebGL2 report have. */
const F16 = C.CAPABILITY_FLOAT16_TARGETS;

/** A report whose WebGL2 part has these fields, and whose WebGPU adapter has these features. */
function report(webgl2: Partial<DeviceReport['webgl2']>, features: string[] = []): DeviceReport {
	return {
		webgpu: {
			limits: {},
			features,
			transientAttachments: false,
			directDraws: false,
			drawPath: 'not-apple-gpu-in-webkit',
			sceneColorRounding: null,
		},
		webgl2: {
			extensions: {},
			maxTextureSize: 4096,
			maxRenderbufferSize: 4096,
			maxViewportDims: [4096, 4096],
			sharedMemoryUploads: { bufferSubData: true, texSubImage2D: true },
			floatRenderTargets: HDR_TARGETS,
			...webgl2,
		},
	};
}

/** The options of a page that asks for nothing special. */
const PLAIN: DeviceOptions = {
	copyUploads: false,
	depth: undefined,
	parallelCompile: true,
	freshShaders: false,
	compression: undefined,
	cells: true,
	unseen: true,
	join: true,
	skinning: 'vertex',
	indexInstances: false,
	direct: 'auto',
	shadowDepthBits: 16,
	hdr: true,
	hdrDisplay: undefined,
	sceneFormat: undefined,
	antialias: 'msaa',
	transparent: false,
	depthPrepass: false,
	prepassColor: undefined,
	mirrorPrepass: false,
	largeWorld: false,
	expectedObjects: 0,
	gpuOcclusion: false,
	derivedCache: true,
	occlusionBuffer: undefined,
	occlusionCheck: true,
	permutations: undefined,
};

/** The scene color format on a tier for a page with the plain options and these changes. */
const formatOn = (tier: Tier, device: DeviceReport, options: Partial<DeviceOptions> = {}) =>
	sceneColorFormat(tier, device, { ...PLAIN, ...options });

describe('light brighter than white', () => {
	const shows = (tier: Tier, more: Partial<DeviceOptions>, extendedCanvas = true) => {
		const facts = report({});
		return coreDevice(
			tier,
			{ ...facts, webgpu: { ...facts.webgpu, extendedCanvas } },
			{ ...PLAIN, brightLight: true, hdrScreen: () => true, ...more },
		).brightest;
	};

	it('reaches a WebGPU canvas in HDR color, and no other', () => {
		expect(shows('webgpu', {})).toBe(4);
		expect(shows('webgpu', { brightLight: { brightest: 2 } })).toBe(2);
		expect(shows('webgpu', { brightLight: undefined })).toBe(1);
		expect(shows('webgpu', { hdrScreen: () => false })).toBe(1);
		expect(shows('webgpu', { hdrDisplay: false })).toBe(1);
		expect(shows('webgpu', { hdr: false })).toBe(1);
		expect(shows('webgpu', {}, false)).toBe(1);
		expect(shows('webgpu-compat', { antialias: 'fxaa' })).toBe(1);
		expect(shows('webgl2', {})).toBe(1);
	});
});

describe('sceneColorFormat', () => {
	const small = ['rg11b10ufloat-renderable'];

	it('draws HDR color on core WebGPU, in the small float format where the canvas needs no alpha', () => {
		expect(formatOn('webgpu', report({}))).toBe(FORMAT_RGBA16_FLOAT);
		expect(formatOn('webgpu', report({}, small))).toBe(FORMAT_RG11B10_UFLOAT);
		expect(formatOn('webgpu', report({}, small), { transparent: true })).toBe(FORMAT_RGBA16_FLOAT);
	});

	it('takes the 8-bit path in compatibility mode with MSAA, and where the page turns HDR off', () => {
		expect(formatOn('webgpu-compat', report({}, small))).toBe(FORMAT_CANVAS);
		expect(formatOn('webgpu', report({}, small), { hdr: false })).toBe(FORMAT_CANVAS);
		expect(formatOn('webgl2', report({}), { hdr: false })).toBe(FORMAT_CANVAS);
	});

	it('never asks compatibility mode for a multisampled float target: FXAA and none draw HDR color', () => {
		for (const antialias of ['fxaa', 'none'] as const) {
			expect(formatOn('webgpu-compat', report({}), { antialias })).toBe(FORMAT_RGBA16_FLOAT);
			expect(formatOn('webgpu-compat', report({}, small), { antialias })).toBe(
				FORMAT_RG11B10_UFLOAT,
			);
			expect(formatOn('webgpu-compat', report({}), { antialias, hdr: false })).toBe(FORMAT_CANVAS);
		}
		for (const tier of ['webgpu', 'webgpu-compat', 'webgl2'] as const) {
			const device = coreDevice(tier, report({}), PLAIN);
			const multisampledFloat =
				device.antialias === C.ANTIALIAS_MSAA && device.sceneColor !== FORMAT_CANVAS;
			expect(multisampledFloat).toBe(tier !== 'webgpu-compat');
		}
	});

	it('draws HDR color on WebGL2 only where RGBA16F targets work, with the samples of MSAA', () => {
		expect(formatOn('webgl2', report({}))).toBe(FORMAT_RGBA16_FLOAT);
		const fewSamples = { rgba16f: { ...HDR_TARGETS.rgba16f, samples: 2 } };
		const clipped = { rgba16f: { ...HDR_TARGETS.rgba16f, readsBack: false } };
		for (const floatRenderTargets of [null, fewSamples, clipped])
			expect(formatOn('webgl2', report({ floatRenderTargets }))).toBe(FORMAT_CANVAS);
		// FXAA and no anti-aliasing draw one sample, which every device that renders RGBA16F takes.
		for (const antialias of ['fxaa', 'none'] as const) {
			expect(formatOn('webgl2', report({ floatRenderTargets: fewSamples }), { antialias })).toBe(
				FORMAT_RGBA16_FLOAT,
			);
			expect(formatOn('webgl2', report({ floatRenderTargets: clipped }), { antialias })).toBe(
				FORMAT_CANVAS,
			);
		}
	});

	it('takes the small float format on WebGL2 where the probe passes, as its default or ?scene-format= says', () => {
		const packed = { complete: true, readsBack: true, samples: C.LIMIT_MSAA_SAMPLES };
		const both = report({ floatRenderTargets: { ...HDR_TARGETS, r11fG11fB10f: packed } });
		const own = WEBGL2_SMALL_SCENE_COLOR ? FORMAT_RG11B10_UFLOAT : FORMAT_RGBA16_FLOAT;
		expect(formatOn('webgl2', both)).toBe(own);
		expect(formatOn('webgl2', both, { sceneFormat: 'rg11b10' })).toBe(FORMAT_RG11B10_UFLOAT);
		expect(formatOn('webgl2', both, { sceneFormat: 'rgba16f' })).toBe(FORMAT_RGBA16_FLOAT);
		// A transparent canvas keeps its alpha, and a format that fails the probe is not taken.
		const wanted: Partial<DeviceOptions> = { sceneFormat: 'rg11b10' };
		expect(formatOn('webgl2', both, { ...wanted, transparent: true })).toBe(FORMAT_RGBA16_FLOAT);
		expect(formatOn('webgl2', report({}), wanted)).toBe(FORMAT_RGBA16_FLOAT);
		const fewSamples = { ...HDR_TARGETS, r11fG11fB10f: { ...packed, samples: 2 } };
		const few = report({ floatRenderTargets: fewSamples });
		expect(formatOn('webgl2', few, wanted)).toBe(FORMAT_RGBA16_FLOAT);
		expect(formatOn('webgl2', few, { ...wanted, antialias: 'fxaa' })).toBe(FORMAT_RG11B10_UFLOAT);
		// The small format needs RGBA16F too, which bloom's levels take.
		const onlyPacked = report({
			floatRenderTargets: { rgba16f: refusedTarget, r11fG11fB10f: packed },
		});
		expect(formatOn('webgl2', onlyPacked, wanted)).toBe(FORMAT_CANVAS);
		// WebGPU takes the small format by default, and ?scene-format=rgba16f turns it off there too.
		expect(formatOn('webgpu', report({}, small), { sceneFormat: 'rgba16f' })).toBe(
			FORMAT_RGBA16_FLOAT,
		);
	});

	it('reaches the core with the canvas transparency and the anti-aliasing mode', () => {
		const device = coreDevice('webgpu', report({}, small), { ...PLAIN, transparent: true });
		expect([device.sceneColor, device.transparent]).toEqual([FORMAT_RGBA16_FLOAT, true]);
		expect(coreDevice('webgl2', report({}), PLAIN).sceneColor).toBe(FORMAT_RGBA16_FLOAT);
		const codes = { none: C.ANTIALIAS_NONE, fxaa: C.ANTIALIAS_FXAA, msaa: C.ANTIALIAS_MSAA };
		for (const [antialias, code] of Object.entries(codes))
			expect(
				coreDevice('webgpu', report({}), { ...PLAIN, antialias: antialias as AntialiasMode })
					.antialias,
			).toBe(code);
	});

	it("gives each anti-aliasing mode the output of a start in that mode, for a preset's change", () => {
		const modes = ['none', 'fxaa', 'msaa'] as const;
		for (const tier of ['webgpu', 'webgpu-compat', 'webgl2'] as const)
			for (const given of [report({}), report({}, small)])
				for (const mobile of [false, true])
					for (const start of modes) {
						const { outputs } = coreDevice(tier, given, { ...PLAIN, mobile, antialias: start });
						for (const antialias of modes)
							expect(coreDevice(tier, given, { ...PLAIN, mobile, antialias })).toMatchObject(
								outputs[antialias],
							);
					}
	});

	it('tells the WebGPU core about transient attachments where the browser has them', () => {
		const withThem = report({});
		withThem.webgpu.transientAttachments = true;
		expect(coreDevice('webgpu', withThem, PLAIN).capabilities).toBe(
			C.CAPABILITY_TRANSIENT_ATTACHMENTS | F16,
		);
		expect(coreDevice('webgpu', report({}), PLAIN).capabilities).toBe(F16);
	});

	it('draws FXAA on every preset but Ultra on each kind of device and GPU path, unless the page asks (D-556)', () => {
		const withThem = report({});
		withThem.webgpu.transientAttachments = true;
		const codes = {
			none: C.ANTIALIAS_NONE,
			fxaa: C.ANTIALIAS_FXAA,
			msaa: C.ANTIALIAS_MSAA,
		} as const;
		for (const tier of ['webgpu', 'webgpu-compat', 'webgl2'] as const)
			for (const given of [report({}), withThem])
				for (const kind of ['phone', 'tablet', 'desktop'] as const) {
					const mobile = kind !== 'desktop';
					// A phone or tablet that would keep MSAA's samples in memory draws FXAA on WebGPU (D-450).
					const keepsSamples = mobile && tier !== 'webgl2' && !given.webgpu.transientAttachments;
					const ultra = keepsSamples ? codes.fxaa : codes.msaa;
					for (const page of [undefined, 'none', 'fxaa', 'msaa'] as const) {
						const drawn = QUALITY_PRESETS.map((preset) => {
							const { antialias } = presetSettings(preset, { antialias: page }, tier);
							return coreDevice(tier, given, { ...PLAIN, mobile, antialias }).antialias;
						});
						const asked = page === 'msaa' ? ultra : page && codes[page];
						expect([tier, kind, page, ...drawn]).toEqual([
							tier,
							kind,
							page,
							...(asked === undefined
								? [codes.fxaa, codes.fxaa, codes.fxaa, ultra]
								: [asked, asked, asked, asked]),
						]);
					}
				}
	});

	it('smooths with FXAA on a phone or tablet whose device keeps multisampled targets', () => {
		const withoutThem = report({});
		const withThem = report({});
		withThem.webgpu.transientAttachments = true;
		expect(coreDevice('webgpu', withoutThem, { ...PLAIN, mobile: true }).antialias).toBe(
			C.ANTIALIAS_FXAA,
		);
		expect(coreDevice('webgpu', withThem, { ...PLAIN, mobile: true }).antialias).toBe(
			C.ANTIALIAS_MSAA,
		);
		expect(coreDevice('webgpu', withoutThem, { ...PLAIN, mobile: false }).antialias).toBe(
			C.ANTIALIAS_MSAA,
		);
	});
});

describe('coreDevice on WebGPU', () => {
	it("flags each compressed texture family among the adapter's features", () => {
		const features = ['texture-compression-bc', 'timestamp-query', 'texture-compression-astc'];
		expect(coreDevice('webgpu', report({}, features), PLAIN).capabilities).toBe(
			C.CAPABILITY_TEXTURE_BC | C.CAPABILITY_TEXTURE_ASTC | F16,
		);
		expect(coreDevice('webgpu', report({}), PLAIN).capabilities).toBe(F16);
	});

	it('keeps only the families that ?compression= names', () => {
		const all = ['texture-compression-bc', 'texture-compression-etc2', 'texture-compression-astc'];
		const limited = (compression: ('astc' | 'bc' | 'etc2')[]) =>
			coreDevice('webgpu', report({}, all), { ...PLAIN, compression }).capabilities & ~F16;
		expect(limited(['bc'])).toBe(C.CAPABILITY_TEXTURE_BC);
		expect(limited(['etc2', 'astc'])).toBe(C.CAPABILITY_TEXTURE_ETC2 | C.CAPABILITY_TEXTURE_ASTC);
		expect(limited([])).toBe(0);
		const bcOnly = report({}, ['texture-compression-bc']);
		expect(coreDevice('webgpu', bcOnly, { ...PLAIN, compression: ['astc'] }).capabilities).toBe(
			F16,
		);
	});
});

describe('storageBindingBytes', () => {
	it('keeps WebGPU default where the adapter offers no more, or reports nothing', () => {
		const portable = C.LIMIT_PORTABLE_STORAGE_BINDING_BYTES;
		expect(storageBindingBytes({})).toBe(portable);
		expect(
			storageBindingBytes({ maxStorageBufferBindingSize: 128 * MIB, maxBufferSize: 256 * MIB }),
		).toBe(portable);
		expect(maxInstances(webgpu(portable))).toBe(C.LIMIT_PORTABLE_MAX_SOURCES);
	});

	it('takes what the adapter offers for both a binding and a buffer, on 256-byte steps', () => {
		expect(
			storageBindingBytes({ maxStorageBufferBindingSize: 1024 * MIB, maxBufferSize: 256 * MIB }),
		).toBe(256 * MIB);
		expect(
			storageBindingBytes({
				maxStorageBufferBindingSize: 256 * MIB + 100,
				maxBufferSize: 1024 * MIB,
			}),
		).toBe(256 * MIB);
		expect(maxInstances(webgpu(256 * MIB))).toBe(2 * C.LIMIT_PORTABLE_MAX_SOURCES);
	});

	it('stops at the most one culling dispatch can draw, however much the adapter offers', () => {
		const huge = { maxStorageBufferBindingSize: 4294967292, maxBufferSize: 4294967292 };
		expect(storageBindingBytes(huge)).toBe(C.LIMIT_MAX_USEFUL_BINDING_BYTES);
		expect(maxInstances(webgpu(storageBindingBytes(huge)))).toBe(65535 * 128);
	});
});

describe('maxCanvasSize', () => {
	it("keeps to each WebGPU feature level's default texture limit", () => {
		expect(maxCanvasSize('webgpu', report({}))).toBe(8192);
		expect(maxCanvasSize('webgpu-compat', report({}))).toBe(4096);
	});

	it("takes WebGL2's smallest texture, renderbuffer or viewport limit", () => {
		const large: Partial<DeviceReport['webgl2']> = {
			maxTextureSize: 16384,
			maxRenderbufferSize: 16384,
			maxViewportDims: [16384, 16384],
		};
		expect(maxCanvasSize('webgl2', report(large))).toBe(16384);
		expect(maxCanvasSize('webgl2', report({ ...large, maxTextureSize: 8192 }))).toBe(8192);
		expect(maxCanvasSize('webgl2', report({ ...large, maxRenderbufferSize: 8192 }))).toBe(8192);
		expect(maxCanvasSize('webgl2', report({ ...large, maxViewportDims: [16384, 4096] }))).toBe(
			4096,
		);
	});

	it('counts a missing WebGL2 limit as the least that WebGL2 allows', () => {
		const missing = report({
			maxTextureSize: null,
			maxRenderbufferSize: null,
			maxViewportDims: null,
		});
		expect(maxCanvasSize('webgl2', missing)).toBe(C.LIMIT_WEBGL2_MIN_TEXTURE_SIZE);
	});
});

describe('coreDevice on WebGL2', () => {
	const copied: DeviceOptions = { ...PLAIN, copyUploads: true };

	it('sizes the scene by the texture size, never below what every device allows', () => {
		const device = coreDevice('webgl2', report({ maxTextureSize: 8192 }), PLAIN);
		expect(maxInstances(device)).toBe(C.LIMIT_MATRICES_PER_TEXTURE_ROW * 8192);
		const small = coreDevice('webgl2', report({ maxTextureSize: 1024 }), PLAIN);
		expect(small.maxTextureSize).toBe(C.LIMIT_WEBGL2_MIN_TEXTURE_SIZE);
	});

	it('stops at the sources an index list entry can name, however large the textures', () => {
		const large = coreDevice('webgl2', report({ maxTextureSize: 32768 }), PLAIN);
		expect(maxInstances(large)).toBe(C.LIMIT_WEBGL2_MAX_SOURCES);
		expect(C.LIMIT_WEBGL2_MAX_SOURCES).toBe(C.LIMIT_MATRICES_PER_TEXTURE_ROW * 16384);
	});

	it('passes multi-draw to the core only where the extension exists', () => {
		const withIt = report({ extensions: { WEBGL_multi_draw: true } });
		expect(coreDevice('webgl2', withIt, PLAIN).capabilities).toBe(C.CAPABILITY_MULTI_DRAW | F16);
		expect(coreDevice('webgl2', report({}), PLAIN).capabilities).toBe(F16);
	});

	it('tells the core that flat values take the first vertex only where the extension exists', () => {
		// Split meshes draw their trees on WebGL2 only with it: under GLSL's last-vertex rule ANGLE
		// on Metal copies the whole bound index buffer before each draw.
		const withIt = report({ extensions: { WEBGL_provoking_vertex: true } });
		expect(coreDevice('webgl2', withIt, PLAIN).capabilities).toBe(
			C.CAPABILITY_FIRST_PROVOKING_VERTEX | F16,
		);
		expect(coreDevice('webgl2', report({}), PLAIN).capabilities).toBe(F16);
	});

	it('tells the core about 16-bit float targets only where RGBA16F passes the probe', () => {
		const none = report({ floatRenderTargets: null });
		expect(coreDevice('webgl2', none, PLAIN).capabilities).toBe(0);
		const refused = report({ floatRenderTargets: { rgba16f: refusedTarget } });
		expect(coreDevice('webgl2', refused, PLAIN).capabilities).toBe(0);
	});

	it('passes the way the prepass starts its stand-in color, and the default without a switch', () => {
		const code = (prepassColor: DeviceOptions['prepassColor']) =>
			coreDevice('webgl2', report({}), { ...PLAIN, prepassColor }).prepassColor;
		expect(code(undefined)).toBe(C.PREPASS_COLOR_NONE);
		expect(code('load')).toBe(C.PREPASS_COLOR_LOAD);
		expect(code('clear')).toBe(C.PREPASS_COLOR_CLEAR);
		expect(code('none')).toBe(C.PREPASS_COLOR_NONE);
	});

	it('flags each compressed texture family whose extension the context turned on', () => {
		const extensions = {
			WEBGL_compressed_texture_astc: true,
			WEBGL_compressed_texture_etc: true,
			EXT_texture_compression_bptc: false,
			WEBGL_compressed_texture_s3tc: true,
		};
		expect(coreDevice('webgl2', report({ extensions }), PLAIN).capabilities).toBe(
			C.CAPABILITY_TEXTURE_ASTC | C.CAPABILITY_TEXTURE_ETC2 | F16,
		);
	});

	it('asks for whole compressed layers only where the device refused a part of one', () => {
		const capabilities = (compressedParts: boolean | null) =>
			coreDevice('webgl2', report({ compressedParts }), PLAIN).capabilities;
		expect(capabilities(false)).toBe(C.CAPABILITY_WHOLE_COMPRESSED_LAYERS | F16);
		expect(capabilities(true)).toBe(F16);
		expect(capabilities(null)).toBe(F16);
	});

	it('reads shared memory only where WebGL accepts it for both kinds of upload', () => {
		expect(coreDevice('webgl2', report({}), PLAIN).sharedUploads).toBe(true);
		expect(coreDevice('webgl2', report({}), copied).sharedUploads).toBe(false);
		const noTextures = report({
			sharedMemoryUploads: { bufferSubData: true, texSubImage2D: false },
		});
		expect(coreDevice('webgl2', noTextures, PLAIN).sharedUploads).toBe(false);
		expect(coreDevice('webgl2', report({ sharedMemoryUploads: null }), PLAIN).sharedUploads).toBe(
			false,
		);
	});

	it('culls by grid cell on both paths unless ?cells=off asks it not to', () => {
		const off: DeviceOptions = { ...PLAIN, cells: false };
		for (const tier of ['webgl2', 'webgpu'] as const) {
			expect(coreDevice(tier, report({}), PLAIN).cellCulling).toBe(true);
			expect(coreDevice(tier, report({}), off).cellCulling).toBe(false);
		}
	});

	it('leaves out the buckets a view does not see unless ?unseen=off asks it not to', () => {
		const off: DeviceOptions = { ...PLAIN, unseen: false };
		for (const tier of ['webgl2', 'webgpu'] as const) {
			expect(coreDevice(tier, report({}), PLAIN).leaveOutUnseen).toBe(true);
			expect(coreDevice(tier, report({}), off).leaveOutUnseen).toBe(false);
		}
	});

	it('draws the depth prepass on WebGPU where the options ask for it', () => {
		const on: DeviceOptions = { ...PLAIN, depthPrepass: true };
		for (const tier of ['webgpu', 'webgpu-compat'] as const) {
			expect(coreDevice(tier, report({}), PLAIN).depthPrepass).toBe(false);
			expect(coreDevice(tier, report({}), on).depthPrepass).toBe(true);
		}
	});

	it('reads instances by index only on core WebGPU, where ?instances=index asks for it', () => {
		const on: DeviceOptions = { ...PLAIN, indexInstances: true };
		expect(coreDevice('webgpu', report({}), PLAIN).indexInstances).toBe(false);
		expect(coreDevice('webgpu', report({}), on).indexInstances).toBe(true);
		for (const tier of ['webgpu-compat', 'webgl2'] as const) {
			expect(coreDevice(tier, report({}), on).indexInstances).toBe(false);
		}
	});

	it('draws directly where the probe measured it faster, as ?direct= forces', () => {
		const probed = report({});
		probed.webgpu.directDraws = true;
		probed.webgpu.drawPath = 'probe-faster';
		expect(coreDevice('webgpu', probed, PLAIN).directDraws).toBe(true);
		expect(coreDevice('webgpu', report({}), PLAIN).directDraws).toBe(false);
		expect(coreDevice('webgpu', report({}), { ...PLAIN, direct: 'on' }).directDraws).toBe(true);
		expect(coreDevice('webgpu', probed, { ...PLAIN, direct: 'off' }).directDraws).toBe(false);
		expect(coreDevice('webgl2', probed, { ...PLAIN, direct: 'on' }).directDraws).toBe(false);
	});

	it("names why the engine takes its draw path, with the switch over the probe's answer", () => {
		const probed = report({});
		probed.webgpu.directDraws = true;
		probed.webgpu.drawPath = 'probe-faster';
		expect(drawPath('webgpu', probed, 'auto')).toEqual({
			directDraws: true,
			reason: 'probe-faster',
		});
		// A device that is not an Apple GPU in WebKit keeps the indirect path, unless forced.
		expect(drawPath('webgpu', report({}), 'auto')).toEqual({
			directDraws: false,
			reason: 'not-apple-gpu-in-webkit',
		});
		expect(drawPath('webgpu-compat', report({}), 'on')).toEqual({
			directDraws: true,
			reason: 'forced',
		});
		expect(drawPath('webgpu', probed, 'off')).toEqual({ directDraws: false, reason: 'forced' });
		expect(drawPath('webgl2', probed, 'on')).toEqual({ directDraws: false, reason: 'webgl2' });
	});

	it('refuses vertex texture reads only on Adreno WebGPU, where the driver loses the device', () => {
		const adreno = report({});
		adreno.webgpu.adapterInfo = {
			vendor: 'qualcomm',
			architecture: 'adreno-8xx',
			device: '',
			description: '',
		};
		expect(readsVertexTextures('webgpu', adreno)).toBe(false);
		expect(readsVertexTextures('webgpu-compat', adreno)).toBe(false);
		// WebGL2's vertex texture read translates to textureLod, which works on Adreno.
		expect(readsVertexTextures('webgl2', adreno)).toBe(true);
		const apple = report({});
		apple.webgpu.adapterInfo = {
			vendor: 'apple',
			architecture: 'common-3',
			device: '',
			description: '',
		};
		expect(readsVertexTextures('webgpu', apple)).toBe(true);
		// A browser that hides the adapter's names keeps the vertex texture reads.
		expect(readsVertexTextures('webgpu', report({}))).toBe(true);
	});

	it('marks the devices whose reported names say they draw on the CPU', () => {
		const software = report({ renderer: 'Google SwiftShader' });
		expect(coreDevice('webgl2', software, PLAIN).softwareRenderer).toBe(true);
		expect(
			coreDevice('webgl2', report({ renderer: 'ANGLE (Apple, M1)' }), PLAIN).softwareRenderer,
		).toBe(false);
		const adapter = report({});
		adapter.webgpu.adapterInfo = {
			vendor: 'google',
			architecture: 'swiftshader',
			device: '',
			description: '',
		};
		expect(coreDevice('webgpu', adapter, PLAIN).softwareRenderer).toBe(true);
		const real = report({});
		real.webgpu.adapterInfo = {
			vendor: 'apple',
			architecture: 'apple-m1',
			device: '',
			description: '',
		};
		expect(coreDevice('webgpu', real, PLAIN).softwareRenderer).toBe(false);
		// A device that reports no name is no software renderer, which rule 14 needs.
		expect(coreDevice('webgpu', report({}), PLAIN).softwareRenderer).toBe(false);
	});

	it('culls in two phases on WebGPU where the options ask for it', () => {
		const on: DeviceOptions = { ...PLAIN, gpuOcclusion: true };
		for (const tier of ['webgpu', 'webgpu-compat'] as const) {
			expect(coreDevice(tier, report({}), PLAIN).gpuOcclusion).toBe(false);
			expect(coreDevice(tier, report({}), on).gpuOcclusion).toBe(true);
		}
	});
});

describe('the warning past the rows that every device of a GPU path draws', () => {
	const smallWebGL2 = coreDevice('webgl2', report({ maxTextureSize: 2048 }), PLAIN);
	const largeWebGL2 = coreDevice('webgl2', report({ maxTextureSize: 16384 }), PLAIN);

	it('comes on WebGL2 past the limit of a device whose textures reach 2,048 pixels', () => {
		expect(maxInstances(smallWebGL2)).toBe(1_048_576);
		expect(portableMaxInstances(true)).toBe(maxInstances(smallWebGL2));
		expect(rowLimitWarning(1_048_576, true)).toBeUndefined();
		const warning = rowLimitWarning(1_048_577, true);
		expect(warning).toContain('1,048,577 objects and instance rows');
		expect(warning).toContain('textures reach only 2,048 pixels draw at most 1,048,576');
	});

	it('comes before a larger WebGL2 device reaches its own limit, where it can show', () => {
		const largeLimit = maxInstances(largeWebGL2);
		expect(largeLimit).toBe(C.LIMIT_WEBGL2_MAX_SOURCES);
		expect(rowLimitWarning(largeLimit, true)).toBeDefined();
		expect(rowLimitWarning(2_097_152, true)).toBeDefined();
	});

	it('comes on WebGPU past the limit of a device with the default storage binding', () => {
		const portable = webgpu(C.LIMIT_PORTABLE_STORAGE_BINDING_BYTES);
		expect(portableMaxInstances(false)).toBe(maxInstances(portable));
		expect(portableMaxInstances(false)).toBe(C.LIMIT_PORTABLE_MAX_SOURCES);
		expect(rowLimitWarning(C.LIMIT_PORTABLE_MAX_SOURCES, false)).toBeUndefined();
		expect(rowLimitWarning(C.LIMIT_PORTABLE_MAX_SOURCES + 1, false)).toContain(
			"devices with WebGPU's default limits draw at most 2,097,152",
		);
	});
});

describe('the depth mode', () => {
	const clipControl = report({ extensions: { EXT_clip_control: true } });

	it('is reversed on WebGPU, and on WebGL2 where the browser has EXT_clip_control', () => {
		expect(coreDevice('webgpu', report({}), PLAIN).depth).toBe('reversed');
		expect(coreDevice('webgl2', clipControl, PLAIN).depth).toBe('reversed');
		expect(coreDevice('webgl2', report({}), PLAIN).depth).toBe(DEPTH_WITHOUT_CLIP_CONTROL);
	});

	it('follows ?depth= on WebGL2, but never to reversed depth without EXT_clip_control', () => {
		for (const wanted of ['reversed', 'reversed-gl', 'standard'] as const)
			expect(coreDevice('webgl2', clipControl, { ...PLAIN, depth: wanted }).depth).toBe(wanted);
		expect(webgl2Depth(false, 'standard')).toBe('standard');
		expect(webgl2Depth(false, 'reversed-gl')).toBe('reversed-gl');
		expect(webgl2Depth(false, 'reversed')).toBe(DEPTH_WITHOUT_CLIP_CONTROL);
		expect(coreDevice('webgpu', report({}), { ...PLAIN, depth: 'standard' }).depth).toBe(
			'reversed',
		);
	});
});

describe('the permutation bits that a device fixes', () => {
	it('hold the draw index where WebGL2 has multi-draw, and nothing on WebGPU with HDR', () => {
		const multiDraw = report({ extensions: { WEBGL_multi_draw: true } });
		expect(coreDevice('webgl2', multiDraw, PLAIN).shaderBits).toBe(PERMUTATION_DRAW_INDEX);
		expect(coreDevice('webgl2', report({}), PLAIN).shaderBits).toBe(0);
		expect(coreDevice('webgpu', multiDraw, PLAIN).shaderBits).toBe(0);
	});

	it('tells the drawing thread whether the device draws many ranges in one call', () => {
		expect(
			coreDevice('webgl2', report({ extensions: { WEBGL_multi_draw: true } }), PLAIN).multiDraw,
		).toBe(true);
		expect(coreDevice('webgl2', report({}), PLAIN).multiDraw).toBe(false);
		expect(coreDevice('webgpu', report({}), PLAIN).multiDraw).toBe(false);
	});

	it('hold tone mapping in the shader on the 8-bit path', () => {
		const multiDraw = report({ extensions: { WEBGL_multi_draw: true }, floatRenderTargets: null });
		const both = PERMUTATION_DRAW_INDEX | PERMUTATION_TONE_MAP;
		expect(coreDevice('webgl2', multiDraw, PLAIN).shaderBits).toBe(both);
		expect(coreDevice('webgl2', report({}), { ...PLAIN, hdr: false }).shaderBits).toBe(
			PERMUTATION_TONE_MAP,
		);
		expect(coreDevice('webgpu-compat', report({}), PLAIN).shaderBits).toBe(PERMUTATION_TONE_MAP);
		// Compatibility mode draws HDR color with one sample per pixel.
		const fxaa: DeviceOptions = { ...PLAIN, antialias: 'fxaa' };
		expect(coreDevice('webgpu-compat', report({}), fxaa).shaderBits).toBe(0);
	});
});

describe('background compiles', () => {
	it('stay on unless ?compile=wait turns them off', () => {
		expect(coreDevice('webgl2', report({}), PLAIN).parallelCompile).toBe(true);
		const wait: DeviceOptions = { ...PLAIN, parallelCompile: false };
		expect(coreDevice('webgl2', report({}), wait).parallelCompile).toBe(false);
	});
});

describe('sceneColorTruncates', () => {
	it('reads the probe answer for the packed small float format alone', () => {
		const webgpu = (rounding: 'toward-zero' | 'nearest' | null) => {
			const device = report({});
			device.webgpu.sceneColorRounding = rounding;
			return device;
		};
		expect(sceneColorTruncates('webgpu', webgpu('toward-zero'), FORMAT_RG11B10_UFLOAT)).toBe(true);
		expect(sceneColorTruncates('webgpu', webgpu('nearest'), FORMAT_RG11B10_UFLOAT)).toBe(false);
		expect(sceneColorTruncates('webgpu', webgpu(null), FORMAT_RG11B10_UFLOAT)).toBe(false);
		// A device that writes 16-bit floats or the canvas takes no dither, whatever it measured.
		expect(sceneColorTruncates('webgpu', webgpu('toward-zero'), FORMAT_RGBA16_FLOAT)).toBe(false);
		expect(sceneColorTruncates('webgpu', webgpu('toward-zero'), FORMAT_CANVAS)).toBe(false);
		const packed = { complete: true, readsBack: true, samples: 0 };
		const webgl2 = (roundsTowardZero: boolean | null) =>
			report({
				floatRenderTargets: { ...HDR_TARGETS, r11fG11fB10f: { ...packed, roundsTowardZero } },
			});
		expect(sceneColorTruncates('webgl2', webgl2(true), FORMAT_RG11B10_UFLOAT)).toBe(true);
		expect(sceneColorTruncates('webgl2', webgl2(false), FORMAT_RG11B10_UFLOAT)).toBe(false);
		expect(sceneColorTruncates('webgl2', webgl2(null), FORMAT_RG11B10_UFLOAT)).toBe(false);
		expect(sceneColorTruncates('webgl2', webgl2(true), FORMAT_RGBA16_FLOAT)).toBe(false);
	});

	it('puts the answer on the device for the start and for the effects format', () => {
		const device = report({}, ['rg11b10ufloat-renderable']);
		device.webgpu.sceneColorRounding = 'toward-zero';
		const start = coreDevice('webgpu', device, PLAIN);
		expect([start.sceneColorTruncates, start.effectsSceneColorTruncates]).toEqual([true, true]);
		// Compatibility mode with MSAA starts on the 8-bit path, so only its effects format dithers.
		const compat = coreDevice(
			'webgpu-compat',
			{ ...device, webgpu: { ...device.webgpu, sceneColorRounding: 'nearest' } },
			PLAIN,
		);
		expect([compat.sceneColor, compat.sceneColorTruncates]).toEqual([FORMAT_CANVAS, false]);
		expect([compat.effectsSceneColor, compat.effectsSceneColorTruncates]).toEqual([
			FORMAT_RG11B10_UFLOAT,
			false,
		]);
	});
});

describe('effectsOutput', () => {
	const small = ['rg11b10ufloat-renderable'];
	const effects = (tier: Tier, device: DeviceReport, options: Partial<DeviceOptions> = {}) =>
		effectsOutput(tier, device, { ...PLAIN, ...options });

	it('keeps the start on the HDR path', () => {
		expect(effects('webgpu', report({}, small))).toEqual({
			sceneColor: FORMAT_RG11B10_UFLOAT,
			antialias: 'msaa',
		});
		expect(effects('webgl2', report({}))).toEqual({
			sceneColor: FORMAT_RGBA16_FLOAT,
			antialias: 'msaa',
		});
	});

	it('moves the 8-bit path of MSAA to HDR color with FXAA', () => {
		expect(effects('webgpu-compat', report({}, small))).toEqual({
			sceneColor: FORMAT_RG11B10_UFLOAT,
			antialias: 'fxaa',
		});
		expect(effects('webgpu-compat', report({}), { transparent: true })).toEqual({
			sceneColor: FORMAT_RGBA16_FLOAT,
			antialias: 'fxaa',
		});
		const fewSamples = { rgba16f: { ...HDR_TARGETS.rgba16f, samples: 2 } };
		expect(effects('webgl2', report({ floatRenderTargets: fewSamples }))).toEqual({
			sceneColor: FORMAT_RGBA16_FLOAT,
			antialias: 'fxaa',
		});
		const device = coreDevice('webgpu-compat', report({}), PLAIN);
		expect([device.sceneColor, device.effectsSceneColor]).toEqual([
			FORMAT_CANVAS,
			FORMAT_RGBA16_FLOAT,
		]);
		expect(device.effectsAntialias).toBe(C.ANTIALIAS_FXAA);
	});

	it('stays on the 8-bit path where the device has no HDR target, or the page turns HDR off', () => {
		const clipped = { rgba16f: { ...HDR_TARGETS.rgba16f, readsBack: false } };
		expect(effects('webgl2', report({ floatRenderTargets: clipped }))).toEqual({
			sceneColor: FORMAT_CANVAS,
			antialias: 'msaa',
		});
		expect(effects('webgpu-compat', report({}), { hdr: false })).toEqual({
			sceneColor: FORMAT_CANVAS,
			antialias: 'msaa',
		});
	});
});

describe('keepTextureCopiesOption', () => {
	it('keeps the copies of a phone and a tablet, and frees them on a desktop', () => {
		expect(keepTextureCopiesOption(undefined, true)).toBe(true);
		expect(keepTextureCopiesOption(undefined, false)).toBe(false);
	});

	it('lets the option name either value', () => {
		expect(keepTextureCopiesOption(true, false)).toBe(true);
		expect(keepTextureCopiesOption(false, true)).toBe(false);
	});

	it('turns a value that is not a boolean into the value the core uses, so the report is true', () => {
		// A page in plain JavaScript may pass a truthy value that is not `true`: the core keeps no
		// copies then, and `engine.mode.keepTextureCopies` says so.
		for (const value of [1, 'yes', {}, [], 0, '']) {
			expect(keepTextureCopiesOption(value, true)).toBe(false);
		}
	});

	it('takes a value that names none as none, so the device decides', () => {
		expect(keepTextureCopiesOption(null, true)).toBe(true);
		expect(keepTextureCopiesOption(null, false)).toBe(false);
	});
});
