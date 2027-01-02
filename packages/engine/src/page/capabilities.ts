// The capability probe. It reads what the browser and device can do, by feature tests. A choice
// from browser or GPU names is made only where hard rule 14 allows it, for a measured cost that
// belongs to one browser on one kind of GPU. The report is plain JSON, so test runners can store
// it and compare it across devices.

import { EngineError, errorOfMessage } from '../errors/engine-error';
import { messageOf } from '../errors/message';
import type { DrawPathReason } from '../gpu/webgpu/draw-path-probe';
import type { DeviceHints } from '../quality/chooser';
import { readDeviceHints } from '../quality/device-hints';
import {
	lostToSlowLine,
	spawnWorker,
	watchSilence,
	watchWorkerError,
} from '../shared/worker-start';
import type { ProbeMessage, ProbeRequest, WorkerProbe } from '../workers/probe-worker';

/** Limits the engine reads, from its portable WebGPU budget. */
const WEBGPU_LIMITS = [
	'maxBindGroups',
	'maxBindGroupsPlusVertexBuffers',
	'maxBindingsPerBindGroup',
	'maxBufferSize',
	'maxColorAttachmentBytesPerSample',
	'maxColorAttachments',
	'maxComputeInvocationsPerWorkgroup',
	'maxComputeWorkgroupSizeX',
	'maxComputeWorkgroupSizeY',
	'maxComputeWorkgroupSizeZ',
	'maxComputeWorkgroupStorageSize',
	'maxComputeWorkgroupsPerDimension',
	'maxDynamicStorageBuffersPerPipelineLayout',
	'maxDynamicUniformBuffersPerPipelineLayout',
	'maxInterStageShaderVariables',
	'maxSampledTexturesPerShaderStage',
	'maxSamplersPerShaderStage',
	'maxStorageBufferBindingSize',
	'maxStorageBuffersPerShaderStage',
	'maxStorageBuffersInVertexStage',
	'maxStorageBuffersInFragmentStage',
	'maxStorageTexturesPerShaderStage',
	'maxStorageTexturesInVertexStage',
	'maxStorageTexturesInFragmentStage',
	'maxTextureArrayLayers',
	'maxTextureDimension1D',
	'maxTextureDimension2D',
	'maxTextureDimension3D',
	'maxUniformBufferBindingSize',
	'maxUniformBuffersPerShaderStage',
	'maxVertexAttributes',
	'maxVertexBufferArrayStride',
	'maxVertexBuffers',
	'minStorageBufferOffsetAlignment',
	'minUniformBufferOffsetAlignment',
	'maxImmediateSize',
] as const;

/** WebGL2 extensions the engine uses or tests for, each requested by name. */
const WEBGL2_EXTENSIONS = [
	'EXT_color_buffer_float',
	'EXT_color_buffer_half_float',
	'EXT_float_blend',
	'OES_texture_float_linear',
	'WEBGL_multi_draw',
	'WEBGL_provoking_vertex',
	'KHR_parallel_shader_compile',
	'EXT_disjoint_timer_query_webgl2',
	'EXT_clip_control',
	'EXT_texture_filter_anisotropic',
	'WEBGL_compressed_texture_astc',
	'WEBGL_compressed_texture_etc',
	'WEBGL_compressed_texture_s3tc',
	'WEBGL_compressed_texture_s3tc_srgb',
	'EXT_texture_compression_bptc',
	'EXT_texture_compression_rgtc',
	'WEBGL_draw_instanced_base_vertex_base_instance',
	'WEBGL_multi_draw_instanced_base_vertex_base_instance',
	'OVR_multiview2',
] as const;

/**
 * The color that the float render target test clears to. One channel is above 1, which high
 * dynamic range color needs, and every value is exact as a 16-bit float and in the packed format.
 * A format without alpha reads back an alpha of 1.
 */
const FLOAT_TARGET_COLOR = [2, 0.5, 0.25, 1] as const;

/**
 * What the browser's WebGPU offers, in `CapabilityReport.webgpu`.
 *
 * @category api/engine
 */
export interface WebGPUReport {
	/** True when the browser has WebGPU. */
	available: boolean;
	/** An adapter from a compatibility-mode request (the engine's normal request). */
	compatibilityAdapter: boolean;
	/** The adapter offers `core-features-and-limits`, so the device can run as core WebGPU. */
	coreFeaturesAndLimits: boolean;
	/** The adapter's optional features, sorted. */
	features: string[];
	/** Each limit, or null when the adapter does not report it (absent, never zero). */
	limits: Record<string, number | null>;
	/** The WGSL language features the browser supports, sorted. */
	wgslLanguageFeatures: string[];
	/** The canvas texture format the browser prefers, or null without WebGPU. */
	preferredCanvasFormat: string | null;
	/**
	 * True when the browser's WebGPU has the transient attachment texture usage (Chrome 146 and
	 * later). A render target with it can stay in a tile-based GPU's own memory. The engine gives
	 * it to the targets that live within one render pass, such as the multisampled color and depth.
	 */
	transientAttachments: boolean;
	/**
	 * True when the start-up probe measured the device drawing a bucket faster with direct draws
	 * than with the engine's indirect draws, so the engine draws directly. The probe runs on a
	 * worker's device, and only on an Apple GPU in WebKit, whose validation of each indirect draw
	 * the direct path removes. False on WebGL2.
	 */
	directDraws: boolean;
	/** Why the probe chose that draw path, or why it did not measure. */
	drawPath: DrawPathReason;
	/**
	 * How the device converts a shader's color into the packed small float scene color: `toward-zero`
	 * where it truncates, as the start-up probe measured, or `nearest`. Null where the format cannot
	 * be drawn into, or the probe could not tell.
	 */
	sceneColorRounding: 'toward-zero' | 'nearest' | null;
	/** True when the browser's WebGPU canvas shows light brighter than white, on an HDR screen. */
	extendedCanvas: boolean;
	/**
	 * Reported for the record. The engine reads no meaning from it, and only compares it with an
	 * earlier start's, to tell whether a stored calibration came from the same GPU.
	 */
	adapterInfo: { vendor: string; architecture: string; device: string; description: string } | null;
	/** Why the probe failed, when it did. */
	error?: string;
}

/**
 * What the browser's WebGL2 offers, in `CapabilityReport.webgl2`.
 *
 * @category api/engine
 */
export interface WebGL2Report {
	/** True when the browser can make a WebGL2 context. */
	available: boolean;
	/** Each extension the engine uses or tests for, and whether the browser has it. */
	extensions: Record<string, boolean>;
	/** The list as the browser reports it, in its order; some browsers shuffle it, so it is only recorded. */
	supportedExtensions: string[];
	/** The most samples per pixel for antialiasing, or null without WebGL2. */
	maxSamples: number | null;
	/** The largest texture width and height in pixels, or null without WebGL2. */
	maxTextureSize: number | null;
	/** The largest renderbuffer width and height in pixels, or null without WebGL2. */
	maxRenderbufferSize: number | null;
	/** The largest viewport width and height in pixels, or null without WebGL2. */
	maxViewportDims: [width: number, height: number] | null;
	/** The largest uniform block in bytes, or null without WebGL2. */
	maxUniformBlockSize: number | null;
	/** Whether WebGL accepts views on shared memory for buffer and texture uploads. Null without shared memory. */
	sharedMemoryUploads: {
		bufferSubData: boolean;
		texSubImage2D: boolean;
	} | null;
	/**
	 * Whether a texture array takes a part of a compressed layer that starts below the layer's top.
	 * Where it does not, the engine uploads whole layers. Null without a compressed format.
	 */
	compressedParts: boolean | null;
	/**
	 * Whether the device renders into float textures, which high dynamic range color needs. The
	 * engine tests a 16-bit and a 32-bit float RGBA texture, and the 32-bit packed format
	 * `R11F_G11F_B10F`, which holds three channels in half the bytes of the 16-bit one. `complete`
	 * says whether a framebuffer with the texture is complete. `readsBack` says whether a clear to a
	 * known color, with a value above 1, reads back as floats. `samples` is the most samples per
	 * pixel for antialiasing that the format takes, or 0 where the device does not render into it.
	 * WebGL2 renders into the three formats with `EXT_color_buffer_float`, and into the 16-bit one
	 * with `EXT_color_buffer_half_float`. The engine draws high dynamic range color where the 16-bit
	 * format passes both tests, and with MSAA takes 4 samples. It also tests the two-channel
	 * 16-bit format `RG16F`, the motion target's, for a complete framebuffer and its samples alone,
	 * as a readback waits for the GPU at every start. Null without WebGL2.
	 */
	floatRenderTargets: {
		rgba16f: { complete: boolean; readsBack: boolean; samples: number };
		rgba32f: { complete: boolean; readsBack: boolean; samples: number };
		/**
		 * The packed small float format, and whether the device writes it by rounding toward zero
		 * rather than to nearest, so that the scene shaders can dither its steps. Null where the
		 * test could not tell.
		 */
		r11fG11fB10f: {
			complete: boolean;
			readsBack: boolean;
			samples: number;
			roundsTowardZero: boolean | null;
		};
		rg16f?: { complete: boolean; readsBack: boolean; samples: number };
	} | null;
	/**
	 * Reported for the record. The engine reads no meaning from it, and only compares it with an
	 * earlier start's, to tell whether a stored calibration came from the same GPU.
	 */
	renderer: string | null;
	/** Why the probe failed, when it did. */
	error?: string;
}

/**
 * What the browser and device can do, as plain JSON. The engine picks its build and GPU path from
 * these feature tests, and its quality preset from the device hints. It never decides from browser
 * or GPU names.
 *
 * @category api/engine
 */
export interface CapabilityReport extends DeviceHints {
	/** True when the page is cross-origin isolated, which shared memory needs. */
	crossOriginIsolated: boolean;
	/** True when the page can make shared memory. */
	sharedArrayBuffer: boolean;
	/** True when the browser has `Atomics.waitAsync`. */
	atomicsWaitAsync: boolean;
	/** The logical cores that the browser reports. */
	hardwareConcurrency: number;
	/** Device pixels per CSS pixel when the probe ran. */
	devicePixelRatio: number;
	/** True when the browser has `OffscreenCanvas`. */
	offscreenCanvas: boolean;
	/** True when a page canvas can hand its drawing to a worker. */
	transferControlToOffscreen: boolean;
	/** What WebGPU offers. */
	webgpu: WebGPUReport;
	/** What WebGL2 offers. */
	webgl2: WebGL2Report;
	/** What a dedicated worker can do, or why the probe worker gave no answer. */
	worker: WorkerProbe | WorkerProbeFailure;
}

/**
 * Why the probe worker gave no answer, in `CapabilityReport.worker`. The engine then draws on the
 * page's thread, and `engine.mode.renderFallback` names the reason.
 *
 * @category api/engine
 */
export interface WorkerProbeFailure {
	/**
	 * `no-answer` when neither probe worker answered within its time limit, which a stalled GPU
	 * call or a very busy machine causes. `failed-to-start` when the worker's script failed to load
	 * or run.
	 */
	failure: 'no-answer' | 'failed-to-start';
	/** The failure in words. */
	error: string;
}

async function probeWebGPU(powerPreference?: PowerPreference): Promise<WebGPUReport> {
	const empty: WebGPUReport = {
		available: false,
		compatibilityAdapter: false,
		coreFeaturesAndLimits: false,
		features: [],
		limits: {},
		wgslLanguageFeatures: [],
		preferredCanvasFormat: null,
		transientAttachments: false,
		directDraws: false,
		drawPath: 'no-probe',
		sceneColorRounding: null,
		extendedCanvas: false,
		adapterInfo: null,
	};
	const gpu = globalThis.navigator?.gpu;
	if (!gpu) return empty;
	try {
		const adapter = await gpu.requestAdapter({ featureLevel: 'compatibility', powerPreference });
		const limits: Record<string, number | null> = {};
		for (const name of WEBGPU_LIMITS) {
			const value = adapter
				? (adapter.limits as unknown as Record<string, unknown>)[name]
				: undefined;
			limits[name] = typeof value === 'number' ? value : null;
		}
		const info = adapter?.info;
		return {
			available: true,
			compatibilityAdapter: adapter !== null,
			coreFeaturesAndLimits: adapter?.features.has('core-features-and-limits') ?? false,
			features: adapter ? [...adapter.features].sort() : [],
			limits,
			wgslLanguageFeatures: [...(gpu.wgslLanguageFeatures ?? [])].sort(),
			preferredCanvasFormat: gpu.getPreferredCanvasFormat(),
			// The worker's device answers this; a browser can expose the usage constant without
			// accepting the usage, so the constant alone proves nothing.
			transientAttachments: false,
			// The worker's probe measures this on the device that draws; until then the engine
			// keeps its current path.
			directDraws: false,
			drawPath: 'no-probe',
			sceneColorRounding: null,
			extendedCanvas: false,
			adapterInfo: info
				? {
						vendor: info.vendor,
						architecture: info.architecture,
						device: info.device,
						description: info.description,
					}
				: null,
		};
	} catch (e) {
		return { ...empty, available: true, error: messageOf(e) };
	}
}

function probeSharedUploads(gl: WebGL2RenderingContext): WebGL2Report['sharedMemoryUploads'] {
	if (typeof SharedArrayBuffer !== 'function') return null;
	const shared = new Uint8Array(new SharedArrayBuffer(64));
	let bufferSubData = false;
	let texSubImage2D = false;
	const buffer = gl.createBuffer();
	try {
		gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
		gl.bufferData(gl.ARRAY_BUFFER, 64, gl.DYNAMIC_DRAW);
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, shared);
		bufferSubData = gl.getError() === gl.NO_ERROR;
	} catch {
		bufferSubData = false;
	}
	gl.deleteBuffer(buffer);
	const texture = gl.createTexture();
	try {
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 4, 4);
		gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, 4, gl.RGBA, gl.UNSIGNED_BYTE, shared);
		texSubImage2D = gl.getError() === gl.NO_ERROR;
	} catch {
		texSubImage2D = false;
	}
	gl.deleteTexture(texture);
	return { bufferSubData, texSubImage2D };
}

/** A format of 16-byte blocks of 4 x 4 texels for each extension that brings one. */
const COMPRESSED_PROBE_FORMATS = [
	['WEBGL_compressed_texture_astc', 0x93b0],
	['EXT_texture_compression_bptc', 0x8e8c],
	['WEBGL_compressed_texture_etc', 0x9278],
] as const;

/**
 * Whether a texture array takes the lower half of a compressed layer, or null without a compressed
 * format. Some OpenGL ES drivers refuse every part that starts below the top.
 */
export function probeCompressedParts(
	gl: WebGL2RenderingContext,
	extensions: Readonly<Record<string, boolean>>,
): boolean | null {
	const format = COMPRESSED_PROBE_FORMATS.find(([extension]) => extensions[extension])?.[1];
	if (format === undefined) return null;
	clearErrors(gl);
	const array = gl.TEXTURE_2D_ARRAY;
	const texture = gl.createTexture();
	try {
		gl.bindTexture(array, texture);
		gl.texStorage3D(array, 1, format, 4, 8, 1);
		gl.compressedTexSubImage3D(array, 0, 0, 4, 0, 4, 4, 1, format, new Uint8Array(16));
		return gl.getError() === gl.NO_ERROR;
	} catch {
		return false;
	} finally {
		gl.deleteTexture(texture);
		clearErrors(gl);
	}
}

/** Reads the errors that earlier calls left, so they do not reach later checks. Each read clears one. */
function clearErrors(gl: WebGL2RenderingContext): void {
	for (let k = 0; k < 8 && gl.getError() !== gl.NO_ERROR; k++) {
		// Read until clear.
	}
}

type FloatTargetTest = NonNullable<WebGL2Report['floatRenderTargets']>['rgba16f'];

/**
 * The most samples per pixel that a renderbuffer of a color format takes, or 0 where the device
 * does not render into the format. The driver answers without waiting for the GPU.
 */
function formatSamples(gl: WebGL2RenderingContext, format: number): number {
	try {
		const counts = gl.getInternalformatParameter(gl.RENDERBUFFER, format, gl.SAMPLES) as
			| Int32Array
			| null
			| undefined;
		// The driver lists the counts from the most samples down.
		return counts?.[0] ?? 0;
	} catch {
		return 0;
	}
}

/**
 * Tests a 1 x 1 texture of a float format as a render target: whether the framebuffer is complete,
 * and whether a clear to a known color reads back as floats. It also asks how many samples a
 * multisampled renderbuffer of the format takes. The test runs at every engine start. Each
 * readback and each error check waits for the GPU, so it reads one pixel and checks for errors
 * only after a failure. Without `readBack`, a complete framebuffer counts as one that reads back,
 * and the test waits for no GPU work. WebGL turns on the float color-buffer extensions only when
 * they are asked for by name, so this runs after those requests.
 */
export function probeFloatTarget(
	gl: WebGL2RenderingContext,
	format: number,
	readBack = true,
): FloatTargetTest {
	const texture = gl.createTexture();
	const framebuffer = gl.createFramebuffer();
	let complete = false;
	let readsBack = false;
	let samples = 0;
	try {
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texStorage2D(gl.TEXTURE_2D, 1, format, 1, 1);
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
		if (complete && !readBack) {
			readsBack = true;
			samples = formatSamples(gl, format);
		} else if (complete) {
			gl.clearColor(...FLOAT_TARGET_COLOR);
			gl.clear(gl.COLOR_BUFFER_BIT);
			// A refused read leaves the pixel at zero, so the values alone show whether it worked.
			const pixel = new Float32Array(4);
			gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
			readsBack = FLOAT_TARGET_COLOR.every((value, channel) => pixel[channel] === value);
			samples = formatSamples(gl, format);
		}
	} catch {
		// A browser that throws here cannot render into the format.
	} finally {
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.deleteFramebuffer(framebuffer);
		gl.deleteTexture(texture);
		// Only a test that failed can leave errors.
		if (!readsBack) clearErrors(gl);
	}
	return { complete, readsBack, samples };
}

/**
 * The color that tells how the device converts into the packed small float format: a quarter of a
 * step above a representable value, with different mantissa widths in the channels.
 */
const ROUNDING_COLOR = [1.008, 1.008, 1.33, 1] as const;
/** What a write of `ROUNDING_COLOR` reads back as after truncation and after rounding to nearest. */
const TRUNCATED_COLOR = [1, 1, 1.3125] as const;
const ROUNDED_COLOR = [1.015625, 1.015625, 1.34375] as const;

/** A full-screen triangle, so one draw covers the 1 x 1 probe target. */
const PROBE_VERTEX_GLSL = `#version 300 es
void main() {
	const vec2 corners[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
	gl_Position = vec4(corners[gl_VertexID], 0.0, 1.0);
}
`;

/** The probe color through a fragment write, which is how the scene shaders write the format. */
const PROBE_FRAGMENT_GLSL = `#version 300 es
precision highp float;
out vec4 color;
void main() {
	color = vec4(${ROUNDING_COLOR.map((channel) => channel.toFixed(6)).join(', ')});
}
`;

/**
 * Whether a WebGL2 device writes the packed small float format by rounding toward zero, from a
 * fragment shader's write of a value between two of its steps and a readback. A clear converts by
 * another path than a write, so the probe draws, as the scene shaders draw. Null where the format
 * cannot be drawn into, or where the readback matches neither conversion.
 */
export function probePackedRounding(gl: WebGL2RenderingContext): boolean | null {
	const texture = gl.createTexture();
	const framebuffer = gl.createFramebuffer();
	let program: WebGLProgram | null = null;
	let vertex: WebGLShader | null = null;
	let fragment: WebGLShader | null = null;
	try {
		gl.bindTexture(gl.TEXTURE_2D, texture);
		gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R11F_G11F_B10F, 1, 1);
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
		if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return null;
		vertex = gl.createShader(gl.VERTEX_SHADER);
		fragment = gl.createShader(gl.FRAGMENT_SHADER);
		if (!vertex || !fragment) return null;
		gl.shaderSource(vertex, PROBE_VERTEX_GLSL);
		gl.shaderSource(fragment, PROBE_FRAGMENT_GLSL);
		gl.compileShader(vertex);
		gl.compileShader(fragment);
		if (
			!gl.getShaderParameter(vertex, gl.COMPILE_STATUS) ||
			!gl.getShaderParameter(fragment, gl.COMPILE_STATUS)
		)
			return null;
		program = gl.createProgram();
		if (!program) return null;
		gl.attachShader(program, vertex);
		gl.attachShader(program, fragment);
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
		gl.useProgram(program);
		gl.viewport(0, 0, 1, 1);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
		const pixel = new Float32Array(4);
		gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel);
		const matches = (want: readonly number[]) =>
			want.every((value, channel) => Math.abs((pixel[channel] as number) - value) <= 1e-4);
		if (matches(TRUNCATED_COLOR)) return true;
		if (matches(ROUNDED_COLOR)) return false;
		return null;
	} catch {
		return null;
	} finally {
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		if (program) gl.deleteProgram(program);
		if (vertex) gl.deleteShader(vertex);
		if (fragment) gl.deleteShader(fragment);
		gl.deleteFramebuffer(framebuffer);
		gl.deleteTexture(texture);
		clearErrors(gl);
	}
}

/**
 * How the start-up probe reports a device other than it is, for page switches that draw the paths
 * of devices that lack a part: `multiDraw` false reports a WebGL2 context without
 * `WEBGL_multi_draw`, and `floatReadback` false reports its float targets as complete targets that
 * read nothing back.
 */
export interface ProbeAs {
	multiDraw: boolean;
	floatReadback: boolean;
}

/** The probe of the device as it is. */
const AS_IT_IS: ProbeAs = { multiDraw: true, floatReadback: true };

/** What a WebGL2 context offers, reported as `as` says. */
function probeWebGL2(
	powerPreference?: PowerPreference,
	{ multiDraw, floatReadback }: ProbeAs = AS_IT_IS,
): WebGL2Report {
	const empty: WebGL2Report = {
		available: false,
		extensions: {},
		supportedExtensions: [],
		maxSamples: null,
		maxTextureSize: null,
		maxRenderbufferSize: null,
		maxViewportDims: null,
		maxUniformBlockSize: null,
		sharedMemoryUploads: null,
		compressedParts: null,
		floatRenderTargets: null,
		renderer: null,
	};
	try {
		const canvas =
			typeof OffscreenCanvas === 'function'
				? new OffscreenCanvas(1, 1)
				: document.createElement('canvas');
		const gl = canvas.getContext('webgl2', { powerPreference }) as WebGL2RenderingContext | null;
		if (!gl) return empty;
		const extensions: Record<string, boolean> = {};
		for (const name of WEBGL2_EXTENSIONS) extensions[name] = gl.getExtension(name) !== null;
		if (!multiDraw) extensions.WEBGL_multi_draw = false;
		const debug = gl.getExtension('WEBGL_debug_renderer_info');
		const report: WebGL2Report = {
			available: true,
			extensions,
			supportedExtensions: (gl.getSupportedExtensions() ?? []).filter(
				(name) => multiDraw || name !== 'WEBGL_multi_draw',
			),
			maxSamples: gl.getParameter(gl.MAX_SAMPLES) as number,
			maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number,
			maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number,
			maxViewportDims: [...(gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array)] as [
				number,
				number,
			],
			maxUniformBlockSize: gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE) as number,
			sharedMemoryUploads: probeSharedUploads(gl),
			compressedParts: probeCompressedParts(gl, extensions),
			floatRenderTargets: {
				rgba16f: readsAs(probeFloatTarget(gl, gl.RGBA16F), floatReadback),
				rgba32f: readsAs(probeFloatTarget(gl, gl.RGBA32F), floatReadback),
				r11fG11fB10f: {
					...readsAs(probeFloatTarget(gl, gl.R11F_G11F_B10F), floatReadback),
					roundsTowardZero: probePackedRounding(gl),
				},
				rg16f: readsAs(probeFloatTarget(gl, gl.RG16F, false), floatReadback),
			},
			renderer: debug ? String(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : null,
		};
		gl.getExtension('WEBGL_lose_context')?.loseContext();
		return report;
	} catch (e) {
		return { ...empty, error: messageOf(e) };
	}
}

/**
 * How long the probe worker's GPU checks may take once its script runs. A GPU call that never
 * returns ends the wait. The script's download does not count: the network or the server can delay
 * it for any time, and the browser reports a download that fails. The checks take milliseconds,
 * so a worker that has not answered by then is stalled. A second worker then gets a longer wait,
 * because a page that gives up draws on its own thread for the whole session.
 */
const WORKER_PROBE_TIMEOUTS_MS = [5000, 10_000] as const;

/** A float target's test, with its read-back as `readsBack` allows. */
function readsAs<T extends { readsBack: boolean }>(target: T, readsBack: boolean): T {
	return readsBack ? target : { ...target, readsBack: false };
}

/**
 * Runs the probe worker on the GPU that `powerPreference` picks, with each of `timeoutsMs` in turn
 * as its time limit while it gives no answer. A worker that fails to start is not tried again here:
 * `probeWorkerOnce` has already started a copy of one whose script did not load. An abort of `stop`
 * ends the worker that runs.
 */
export async function probeWorker(
	timeoutsMs: readonly number[] = WORKER_PROBE_TIMEOUTS_MS,
	powerPreference?: PowerPreference,
	stop?: AbortSignal,
): Promise<WorkerProbe | WorkerProbeFailure> {
	for (const timeoutMs of timeoutsMs) {
		const result = await probeWorkerOnce(timeoutMs, powerPreference, stop);
		if (!('failure' in result) || result.failure !== 'no-answer') return result;
	}
	const limits = timeoutsMs.map((ms) => `${ms / 1000} s`).join(', then ');
	return {
		failure: 'no-answer',
		error: `no probe worker answered within its time limit (${limits})`,
	};
}

/**
 * The probe worker's answers that the page's engine starts share, by the power preference that
 * picked the GPU they tested. Firefox makes a new WebGL2 context wait for the WebGL work that other
 * contexts have queued, such as a shader link. On a software renderer an engine's links take
 * seconds, so a start's probe can outlast its time limits while another engine on the page starts.
 * A worker's abilities hold for the page's life, so one full answer serves every later start on
 * the same GPU. A failure is not kept.
 */
const pageProbes = new Map<PowerPreference | undefined, PageProbe>();

/** A probe that the page's engine starts share. */
interface PageProbe {
	answer: Promise<WorkerProbe | WorkerProbeFailure>;
	/** Ends the probe's worker. */
	stop: AbortController;
	/** How many starts wait for the answer. */
	waiting: number;
}

/**
 * The probe worker's answer for the page on the GPU that `powerPreference` picks: the kept answer,
 * the answer of a probe that is running, or a new probe's, with `timeoutsMs` as its time limits. An
 * abort of `signal` ends the probe's worker, unless another start waits for the same answer.
 */
export function pageWorkerProbe(
	timeoutsMs: readonly number[] = WORKER_PROBE_TIMEOUTS_MS,
	powerPreference?: PowerPreference,
	signal?: AbortSignal,
): Promise<WorkerProbe | WorkerProbeFailure> {
	const probe = pageProbes.get(powerPreference) ?? startPageProbe(timeoutsMs, powerPreference);
	probe.waiting++;
	const leave = () => {
		if (--probe.waiting > 0) return;
		if (pageProbes.get(powerPreference) === probe) pageProbes.delete(powerPreference);
		probe.stop.abort();
	};
	if (signal?.aborted) leave();
	else signal?.addEventListener('abort', leave, { once: true });
	return probe.answer.finally(() => signal?.removeEventListener('abort', leave));
}

/** Starts a probe for `pageWorkerProbe`, which keeps its answer unless it fails. */
function startPageProbe(
	timeoutsMs: readonly number[],
	powerPreference: PowerPreference | undefined,
): PageProbe {
	const stop = new AbortController();
	const answer = probeWorker(timeoutsMs, powerPreference, stop.signal);
	const probe: PageProbe = { answer, stop, waiting: 0 };
	pageProbes.set(powerPreference, probe);
	void answer.then((result) => {
		if ('failure' in result && pageProbes.get(powerPreference) === probe)
			pageProbes.delete(powerPreference);
	});
	return probe;
}

/** Drops the kept answers, as after a lost GPU, so that the next start probes again. */
export function forgetWorkerProbe(): void {
	pageProbes.clear();
}

/**
 * Runs one probe worker on the GPU that `powerPreference` picks, which must answer within
 * `timeoutMs` of its script's start. A script that did not load gets one more copy, and further ones
 * while a slow line keeps them from loading: a page that gives up draws on its own thread for the
 * whole session. An abort of `stop` ends the worker, the first or a copy.
 */
function probeWorkerOnce(
	timeoutMs: number,
	powerPreference: PowerPreference | undefined,
	stop: AbortSignal | undefined,
): Promise<WorkerProbe | WorkerProbeFailure> {
	return new Promise((resolve) => {
		/** Ends the worker that runs now, because no start waits for its answer. */
		let end = () => {};
		const onStop = () => end();
		stop?.addEventListener('abort', onStop, { once: true });
		const start = (copy: boolean) => {
			const startedAt = performance.now();
			let worker: Worker;
			try {
				worker = spawnWorker(
					() =>
						new Worker(new URL('../workers/probe-worker.ts', import.meta.url), {
							type: 'module',
							name: 'null3d-probe',
						}),
					(code, message) => new EngineError(code, message),
				);
			} catch (e) {
				resolve({ failure: 'failed-to-start', error: messageOf(e) });
				return;
			}
			let loaded = false;
			let timer: ReturnType<typeof setTimeout> | undefined;
			const finish = (result: WorkerProbe | WorkerProbeFailure) => {
				endWait?.();
				clearTimeout(timer);
				stop?.removeEventListener('abort', onStop);
				worker.terminate();
				resolve(result);
			};
			end = () => finish({ failure: 'failed-to-start', error: 'the engine start was cancelled' });
			const silent = () =>
				finish({ failure: 'failed-to-start', error: 'the probe worker did not load' });
			const endWait = copy ? watchSilence(silent) : undefined;
			worker.onmessage = ({ data }: MessageEvent<ProbeMessage>) => {
				endWait?.();
				if (data !== 'loaded') return finish(data);
				loaded = true;
				timer = setTimeout(
					() => finish({ failure: 'no-answer', error: 'the probe worker did not answer' }),
					timeoutMs,
				);
			};
			watchWorkerError(worker, (message) => {
				// A script that did not load fails before its first message. The browser's own words do
				// not matter, but a failure that the engine already named, such as a policy that blocks
				// the script, would fail a copy too. The copy starts while the failed worker still runs,
				// as a browser can keep a stopped worker's failed load.
				if (!loaded && !errorOfMessage(message) && (!copy || lostToSlowLine(startedAt))) {
					endWait?.();
					start(true);
					worker.terminate();
					return;
				}
				finish({
					failure: 'failed-to-start',
					error: message || 'the probe worker failed to start',
				});
			});
			// The worker reads this once its script runs, and probes then.
			worker.postMessage({ powerPreference } satisfies ProbeRequest);
		};
		start(false);
	});
}

/**
 * Which GPU to use on a device with two: the faster one, or the one that saves battery. Without
 * it, the browser chooses.
 */
export type PowerPreference = 'high-performance' | 'low-power';

/**
 * Probes the browser and device, on the GPU that `powerPreference` picks. Runs on the page's main
 * thread. `hints` are the device hints when the page has read them already. `as` reports the
 * device without a part, as the ?multidraw=off and ?float-readback=off switches ask. An abort of
 * `signal` ends the probe worker, unless another start waits for it.
 */
export async function probeCapabilities(
	powerPreference?: PowerPreference,
	hints: DeviceHints = readDeviceHints(),
	as: ProbeAs = AS_IT_IS,
	signal?: AbortSignal,
): Promise<CapabilityReport> {
	const pending = Promise.all([
		probeWebGPU(powerPreference),
		pageWorkerProbe(WORKER_PROBE_TIMEOUTS_MS, powerPreference, signal),
	]);
	// The WebGL2 test blocks this thread, so it runs while the adapter request and the probe worker
	// are under way.
	const webgl2 = probeWebGL2(powerPreference, as);
	const [webgpu, worker] = await pending;
	// The probe worker measures the draw paths on a device of its own, which the render worker's
	// device answers the same way for the browser and the driver.
	const probed = 'directDraws' in worker && webgpu.available;
	const directDraws = probed && worker.directDraws;
	const drawPath: DrawPathReason = probed ? worker.drawPath : 'no-probe';
	return {
		crossOriginIsolated: globalThis.crossOriginIsolated === true,
		sharedArrayBuffer: typeof SharedArrayBuffer === 'function',
		atomicsWaitAsync: typeof Atomics.waitAsync === 'function',
		hardwareConcurrency: navigator.hardwareConcurrency ?? 1,
		devicePixelRatio: globalThis.devicePixelRatio ?? 1,
		...hints,
		offscreenCanvas: typeof OffscreenCanvas === 'function',
		transferControlToOffscreen:
			typeof HTMLCanvasElement === 'function' &&
			'transferControlToOffscreen' in HTMLCanvasElement.prototype,
		webgpu: {
			...webgpu,
			transientAttachments: probed && worker.transientAttachments,
			directDraws,
			drawPath,
			sceneColorRounding: 'sceneColorRounding' in worker ? worker.sceneColorRounding : null,
			extendedCanvas: 'extendedCanvas' in worker && worker.extendedCanvas,
		},
		webgl2,
		worker,
	};
}
