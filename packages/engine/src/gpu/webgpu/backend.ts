// The WebGPU backend: owns every GPU object in tables indexed by the core's resource ids, and
// replays binary draw lists into WebGPU calls. The replay loop reads 32-bit words from a view on
// engine memory and allocates nothing per command, except when a command creates a GPU object.

import { messageOf } from '../../errors/message';
import { SHADING_CUSTOM_FIRST } from '../../generated/core';
import * as G from '../../generated/gpu';
import type {
	DeviceShaders,
	FirstUseShaders,
	ShaderVariants,
	WgslShader,
} from '../../generated/shaders';
import { DeviceLossState, deviceLossText, GpuLostError, refusalText } from '../../render/loss';
import { Slot } from '../../shared/control';
import { DEV } from '../../shared/dev';
import { ImageTable } from '../../shared/images';
import type { LeftOutPart } from '../../shared/left-out';
import type { MemoryViews } from '../../shared/memory-views';
import { DROP_COUNTED_LABEL } from '../../shared/metrics';
import { AheadCreations, AheadWaits } from '../ahead-waits';
import { BuildQueue, buildsAtOnce, type Turn } from '../build-queue';
import { newBuildTimes, newBuildVersions } from '../build-times';
import { type DeviceShaderSet, NEW_WGSL_REFUSED } from '../device-shaders';
import {
	type EarlyBuild,
	EarlyBuilds,
	earlyBuild,
	keyOf,
	type ListedPipelines,
	type ListedTemplate,
	lateCodeOf,
	operandsAfterId,
	type PipelineList,
	PipelineListing,
} from '../early-builds';
import { JOINED_SHADER, JoinedBuilds } from '../effect-join';
import {
	CLOUD_FIELD_WORD,
	CLOUD_STEPS_WORD,
	LAYER_WORD,
	LIGHT_BUFFER_WORD,
} from '../environment-words';
import { floatOfBits } from '../float-bits';
import { cloudsOnly, drawsColor, LATE_REFUSED, LateCode } from '../late-code';
import { GpuMemory, textureBytes } from '../memory';
import type { ReadSink } from '../readback';
import { ShaderLoadError } from '../shader-load-error';
import {
	MissingShaderError,
	MissingVariantError,
	reportMissingVariant,
	reportUnavailableShader,
	variantFor,
} from '../variants';
import { BufferReads } from './buffer-reads';
import type { CulledCounts } from './culled-counts';
import type { CubeGenerator } from './environment';
import type { GpuTimer } from './gpu-timer';
import { IndirectArguments } from './indirect-arguments';
import { JOINED_WRITE_BYTES, JoinedWrites } from './joined-writes';
import { Pipelines, type RenderTemplate, SKIN_BUILDS } from './pipelines';
import type { Generators } from './probes';
import { RenderPassSetup, submitOne, TexelCopySetup } from './reusable';
import { StagingRing } from './staging';
import { UploadRoutes } from './upload-routes';

/**
 * The operands of a `CreateRenderPipeline` command: its id, template, permutation, color and depth
 * formats, sample count, state flags, vertex format, and depth bias and slope.
 */
const RENDER_PIPELINE_OPERANDS = 10;

const TEXTURE_FORMATS: (GPUTextureFormat | undefined)[] = [];
TEXTURE_FORMATS[G.FORMAT_RGBA8_UNORM] = 'rgba8unorm';
TEXTURE_FORMATS[G.FORMAT_RGBA8_UNORM_SRGB] = 'rgba8unorm-srgb';
TEXTURE_FORMATS[G.FORMAT_BGRA8_UNORM] = 'bgra8unorm';
TEXTURE_FORMATS[G.FORMAT_RGBA16_FLOAT] = 'rgba16float';
TEXTURE_FORMATS[G.FORMAT_RG11B10_UFLOAT] = 'rg11b10ufloat';
TEXTURE_FORMATS[G.FORMAT_DEPTH24_PLUS] = 'depth24plus';
TEXTURE_FORMATS[G.FORMAT_DEPTH32_FLOAT] = 'depth32float';
TEXTURE_FORMATS[G.FORMAT_DEPTH16_UNORM] = 'depth16unorm';
TEXTURE_FORMATS[G.FORMAT_RGBA32_FLOAT] = 'rgba32float';
TEXTURE_FORMATS[G.FORMAT_R32_UINT] = 'r32uint';
TEXTURE_FORMATS[G.FORMAT_ASTC_4X4_UNORM] = 'astc-4x4-unorm';
TEXTURE_FORMATS[G.FORMAT_ASTC_4X4_UNORM_SRGB] = 'astc-4x4-unorm-srgb';
TEXTURE_FORMATS[G.FORMAT_BC7_RGBA_UNORM] = 'bc7-rgba-unorm';
TEXTURE_FORMATS[G.FORMAT_BC7_RGBA_UNORM_SRGB] = 'bc7-rgba-unorm-srgb';
TEXTURE_FORMATS[G.FORMAT_BC6H_RGB_UFLOAT] = 'bc6h-rgb-ufloat';
TEXTURE_FORMATS[G.FORMAT_ETC2_RGB8_UNORM] = 'etc2-rgb8unorm';
TEXTURE_FORMATS[G.FORMAT_ETC2_RGB8_UNORM_SRGB] = 'etc2-rgb8unorm-srgb';
TEXTURE_FORMATS[G.FORMAT_ETC2_RGBA8_UNORM] = 'etc2-rgba8unorm';
TEXTURE_FORMATS[G.FORMAT_ETC2_RGBA8_UNORM_SRGB] = 'etc2-rgba8unorm-srgb';
TEXTURE_FORMATS[G.FORMAT_RGB9E5_UFLOAT] = 'rgb9e5ufloat';
TEXTURE_FORMATS[G.FORMAT_R32_FLOAT] = 'r32float';
TEXTURE_FORMATS[G.FORMAT_RGBA32_UINT] = 'rgba32uint';
TEXTURE_FORMATS[G.FORMAT_RG16_FLOAT] = 'rg16float';
TEXTURE_FORMATS[G.FORMAT_R16_FLOAT] = 'r16float';
TEXTURE_FORMATS[G.FORMAT_R8_UNORM] = 'r8unorm';

/** The bytes that each row of texels in a buffer copy must be a multiple of. */
const ROW_ALIGNMENT = 256;

/**
 * Bits of the scale draw's instance that hold the texels across the destination: a light's image
 * takes at most 512, so they fit in ten. The source's layer sits above them. The mipmap shader's
 * scale pipeline reads both.
 */
const SCALE_SIZE_BITS = 10;

const VIEW_DIMENSIONS: (GPUTextureViewDimension | undefined)[] = [];
VIEW_DIMENSIONS[G.VIEW_2D] = '2d';
VIEW_DIMENSIONS[G.VIEW_2D_ARRAY] = '2d-array';
VIEW_DIMENSIONS[G.VIEW_CUBE] = 'cube';
VIEW_DIMENSIONS[G.VIEW_3D] = '3d';

const ADDRESS_MODES: (GPUAddressMode | undefined)[] = [];
ADDRESS_MODES[G.ADDRESS_CLAMP_TO_EDGE] = 'clamp-to-edge';
ADDRESS_MODES[G.ADDRESS_REPEAT] = 'repeat';
ADDRESS_MODES[G.ADDRESS_MIRROR_REPEAT] = 'mirror-repeat';

const FILTERS: (GPUFilterMode | undefined)[] = [];
FILTERS[G.FILTER_NEAREST] = 'nearest';
FILTERS[G.FILTER_LINEAR] = 'linear';

/** Compare functions by code; `COMPARE_NONE` has none, which makes a sampler that reads texels. */
const COMPARE_FUNCTIONS: (GPUCompareFunction | undefined)[] = [];
COMPARE_FUNCTIONS[G.COMPARE_NEVER] = 'never';
COMPARE_FUNCTIONS[G.COMPARE_LESS] = 'less';
COMPARE_FUNCTIONS[G.COMPARE_EQUAL] = 'equal';
COMPARE_FUNCTIONS[G.COMPARE_LESS_EQUAL] = 'less-equal';
COMPARE_FUNCTIONS[G.COMPARE_GREATER] = 'greater';
COMPARE_FUNCTIONS[G.COMPARE_NOT_EQUAL] = 'not-equal';
COMPARE_FUNCTIONS[G.COMPARE_GREATER_EQUAL] = 'greater-equal';
COMPARE_FUNCTIONS[G.COMPARE_ALWAYS] = 'always';

/**
 * The compute pipelines that a preloaded feature's file builds at once, each a template and its
 * permutation bits: their layouts are fixed, so the scene need not draw first.
 */
const PRECOMPILED: Readonly<Record<string, readonly (readonly [number, number])[]>> = {
	skinning: SKIN_BUILDS.map((bits) => [G.TEMPLATE_SKIN, bits] as const),
	occlusion: [
		[G.TEMPLATE_OCCLUSION_EARLY, 0],
		[G.TEMPLATE_OCCLUSION_LATE, 0],
		[G.TEMPLATE_DEPTH_PYRAMID, 0],
	],
};

/** Reads a code from a table, and fails with its kind when the table has no entry for it. */
function lookUp<T>(table: (T | undefined)[], code: number, what: string): T {
	const value = table[code];
	if (value === undefined) throw new Error(`unknown ${what} ${code}`);
	return value;
}

/**
 * A pass command's label. The label follows the second color target, and takes its place in a list
 * that names no second target. A list that names no label, as a hand-made one may, gives 0.
 */
function passLabel(a: number, length: number, words: Uint32Array): number {
	if (length > 12) return words[a + 10] as number;
	if (length > 10) return words[a + 9] as number;
	return 0;
}

/** A pass command's scope, which follows the label, or 0 for a list that names none. */
function passScope(a: number, length: number, words: Uint32Array): number {
	if (length > 12) return words[a + 11] as number;
	if (length > 11) return words[a + 10] as number;
	return 0;
}

/** The views, bind groups and pass descriptors that make the mip levels of one layer of a texture. */
interface MipChain {
	readonly layer: number;
	readonly pipeline: GPURenderPipeline;
	/** Each level's group, which reads the level before it, from level 1. */
	readonly groups: GPUBindGroup[];
	/** Each level's render pass, which draws into it, from level 1. */
	readonly passes: GPURenderPassDescriptor[];
}

/** A render pipeline whose build the GPU's driver refused once, with what builds it again. */
interface RefusedBuild {
	readonly id: number;
	readonly template: number;
	readonly permutation: number;
	readonly descriptor: GPURenderPipelineDescriptor;
}

/**
 * True for a pipeline build that the GPU's driver refused, as a `GPUPipelineError` whose reason is
 * `internal`: it ran out of memory, or its compiler refused the shader. The browser's validation
 * of the engine's descriptor gives the reason `validation`.
 */
export function refusedByDriver(error: unknown): boolean {
	return (error as { reason?: unknown } | null)?.reason === 'internal';
}

/** The most characters of a browser's text about a failed pipeline that the engine's error quotes. */
const QUOTED_LENGTH = 300;

/**
 * The words with which Chrome's OpenGL path introduces the compiler's or the linker's own text, with
 * some text after them. Where that text is empty, Chrome's own lines follow, which say what it was
 * doing and where. Chrome gives this refusal the reason `internal`, as it does a full memory, and
 * older versions give it `validation`.
 */
const COMPILER_REFUSAL = /Program (?:compilation|link) failed:\s*(?!- While|at \S+ \()\S/;

/** The words of a compiler or a driver that ran out of memory, rather than of the GPU's registers. */
const MEMORY_TEXT =
	/out[ _]?of[ _]?(?:\w+[ _])?memory|(?:not enough|insufficient) memory|memory (?:is )?exhausted|memory alloc\w* fail|fail\w* to alloc\w* (?:\w+ )?memory/i;

/** Why a pipeline did not build. */
export interface PipelineFailure {
	/** The browser's reason in one short line. */
	readonly reason: string;
	/**
	 * True when the GPU, or the browser for it, refused a shader of the engine. A full memory, a lost
	 * GPU and a shader of the sketch are none.
	 */
	readonly refused: boolean;
}

/**
 * Reads why a pipeline of `template` did not build, for the engine's error. A browser may put the
 * whole translated shader before the compiler's text, so the reason starts at that text.
 */
export function pipelineFailure(error: unknown, template: number): PipelineFailure {
	const text = messageOf(error).trim();
	const compiler = COMPILER_REFUSAL.exec(text);
	const said = compiler ? text.slice(compiler.index).replace(/\s+/g, ' ') : text;
	return {
		reason: said.slice(0, QUOTED_LENGTH),
		refused:
			typeof (error as { reason?: unknown } | null)?.reason === 'string' &&
			template < SHADING_CUSTOM_FIRST &&
			!MEMORY_TEXT.test(text) &&
			!deviceLossText(error),
	};
}

/** A pipeline that a new one replaces, and what the console says when the new one fails to build. */
interface PipelineSwap {
	/** The count of rebuilds when it was asked for. */
	readonly swap: number;
	/** The operands of the pipeline's create command. */
	readonly operands: Uint32Array;
	readonly refusal: string;
	/** The template to build from, or undefined for the one that the pipelines have when it builds. */
	readonly defined: RenderTemplate | undefined;
}

/** A render pipeline that draws colors, whose shader may take code on first use. */
interface ColorPipeline {
	/** The operands of the pipeline's create command. */
	readonly operands: Uint32Array;
	/** The shader that the pipeline was built with last. */
	shader: WgslShader | undefined;
}

/** The message of a refused shader of the engine, with the code that the page reads from it. */
const refusedText = (name: string, reason: string) =>
	`E1309: the GPU refused a shader of the engine, ${name}: ${reason}`;

export class WebGPUBackend {
	private readonly buffers: (GPUBuffer | undefined)[] = [];
	private readonly textures: (GPUTexture | undefined)[] = [];
	/** Each texture's format code, for the blocks of texels of its writes. */
	private readonly formats: number[] = [];
	/** Each texture's bytes on the GPU, which its release takes off the memory total. */
	private readonly textureSizes: number[] = [];
	/** The GPU memory of every texture and buffer that the backend and its helpers hold. */
	readonly gpuMemory = new GpuMemory();
	/** Each texture's view for bind groups: the whole texture, in the dimension it was made with. */
	private readonly bindingViews: (GPUTextureView | undefined)[] = [];
	/** The view dimension that each texture's bind groups see, which its bind views share. */
	private readonly viewDimensions: (GPUTextureViewDimension | undefined)[] = [];
	/** Each render target's view: a texture of one layer and one mip level, or a view of one. */
	private readonly targetViews: (GPUTextureView | undefined)[] = [];
	private readonly samplers: (GPUSampler | undefined)[] = [];
	/** Images for uploads, by id, which outlive the backend when the drawing thread owns them. */
	private readonly images: ImageTable;
	/** The builds of joined effects' shaders, which never stop the engine when they fail. */
	readonly joins: JoinedBuilds;
	/** The render pipelines that can never be built, by id, until the frame replay reports them. */
	readonly lostBuilds: number[] = [];
	private readonly ownsImages: boolean;
	/** The sampler that mip levels read the level before them with. */
	private mipSampler: GPUSampler | undefined;
	/** True once the loaded set showed that it lacks the shader that makes mip levels. */
	private mipMissing = false;
	/** True once the loaded set showed that it lacks the shader that scales a texture into another. */
	private scaleMissing = false;
	/** What making each texture's mip levels draws with, by texture id, once it made them. */
	private readonly mipChains: (MipChain | undefined)[] = [];
	/**
	 * Pipelines by id: null while one builds or after the GPU's driver refused it, and undefined for
	 * an id that names none. A null pipeline's draws draw nothing.
	 */
	private readonly renderPipelines: (GPURenderPipeline | null | undefined)[] = [];
	/** True for each render pipeline, by id, that draws lines rather than triangles. */
	private readonly lineLists: boolean[] = [];
	/** True while the render pass's pipeline draws lines. */
	private lines = false;
	private readonly computePipelines: (GPUComputePipeline | null | undefined)[] = [];
	/** Pipelines that are building, or that wait for their custom material's shader or a retry. */
	private builds = 0;
	/**
	 * The render pipelines that build or wait for their shader or a retry, by id, each with true
	 * where a list that builds another preset ahead created it. A pipeline that failed is settled
	 * and leaves the map, as do joined shaders' pipelines, which no frame waits for.
	 */
	private readonly pendingRender = new Map<number, boolean>();
	/** The compute pipelines that build or wait for their shader file, as `pendingRender`. */
	private readonly pendingCompute = new Map<number, boolean>();
	/** True while `prepare` takes the creates of a list that builds another preset ahead. */
	private creatingAhead = false;
	/**
	 * The render pipelines of the scene's objects whose build the GPU's driver refused once. Each
	 * builds once more, alone, once no other build runs: a driver can run short of memory while it
	 * compiles many shaders at once.
	 */
	private readonly retries: RefusedBuild[] = [];
	/**
	 * Hears each pipeline that the frames go on without, with a message that names it and the driver's
	 * reason: one of the scene's objects that the driver refused twice, whose draws draw nothing from
	 * then on, or one that no draw list names. `shader` says that the GPU refused a shader of the
	 * engine.
	 */
	refused: ((message: string, shader: boolean) => void) | undefined;
	/**
	 * The operands of each `CreateRenderPipeline` whose custom material's shader has not reached
	 * this thread yet. Each builds once its shader arrives.
	 */
	private readonly parked: Uint32Array[] = [];
	/** The builds of preloaded features that no command has taken, by `keyOf` of their commands. */
	private readonly preloaded = new Map<string, EarlyBuild<GPUComputePipeline>>();
	/** The builds under way or queued of the render pipelines built ahead. */
	private readonly aheadRenders = new Map<number, Promise<unknown>>();
	/** The same for the compute pipelines. */
	private readonly aheadComputes = new Map<number, Promise<unknown>>();
	/** The turns of the builds in the background. */
	private readonly queue = new BuildQueue(buildsAtOnce(navigator.hardwareConcurrency));
	/** The code that the shaders of the scene's objects take on first use, as when a light asks. */
	private readonly late: LateCode;
	/**
	 * Each render pipeline that draws colors, by id: the operands of its create command and the
	 * shader that it was built with. When code arrives that changes the shader, it builds again.
	 */
	private readonly colored = new Map<number, ColorPipeline>();
	/** The pipelines whose new version has taken over from the old one. */
	replaced = 0;
	/**
	 * True while the frames wait for builds, as from the start or in a hold, so that no frame skips
	 * a draw: a prepared list's later pipelines then start to build before it draws, and the frame
	 * waits for the shaders that they still need.
	 */
	waitForPrograms = true;
	/**
	 * The shaders, by the create command's op, template, permutation and state flags, that pipelines which a
	 * prepared list creates after other commands wait for while the frames wait for builds.
	 */
	private readonly awaited = new Map<string, readonly [number, number, number, number]>();
	/**
	 * In development builds, the operands of each render pipeline of a custom material, by
	 * pipeline id, which a hot update of the material's shader builds again.
	 */
	private readonly customOperands = new Map<number, Uint32Array>();
	/** In development builds, the template that each of those pipelines was built from. */
	private readonly drawnFrom = new Map<number, RenderTemplate | undefined>();
	/** In development builds, those that a pipeline with an edited shader is about to replace. */
	private readonly edited = new Set<number>();
	/** The newest rebuild behind each pipeline, by pipeline id, and the count of rebuilds so far. */
	private readonly swaps = new Map<number, number>();
	private swapCount = 0;
	/** The pipelines that a new one replaces whose build has not started. */
	private readonly swapsToBuild: PipelineSwap[] = [];
	/**
	 * The operands of each `CreateComputePipeline` whose shader file has not arrived yet: the
	 * skinning pass's, which loads with the first skinned mesh. Each builds once its file arrives.
	 */
	private readonly parkedCompute: Uint32Array[] = [];
	/**
	 * While true, a pipeline that a list asks for in the background waits instead of starting to
	 * build. The renderer sets it from the first drawn frame until the GPU has finished that frame.
	 * A browser that builds pipelines one after another on its GPU thread, as Safari does, would
	 * otherwise build a later frame's before it shows the first one.
	 */
	holdBuilds = false;
	/**
	 * While true, once a build ahead stalled a frame, a pipeline that a list building ahead asks
	 * for waits instead of starting to build, and so does one that such a list asked for before.
	 * It builds once a list that does not build ahead draws or dispatches with it, as at a switch
	 * to its preset. A browser that holds the frames while it builds, as Safari can, would
	 * otherwise stall a frame for each pipeline that the builds ahead handed it already.
	 */
	holdAhead = false;
	/** The control block's slots, where an earlier start's note says builds ahead stalled the page. */
	private stallSlots: Int32Array | undefined;
	/**
	 * The pipelines that the last list building ahead under `holdAhead` creates or draws or
	 * dispatches with, its bundles' included, that are not built: what the switch to its preset
	 * builds, whichever list first asked for each.
	 */
	aheadUnbuilt = 0;
	/** The render and compute pipelines that lists building ahead asked for, which still build. */
	private readonly aheadRender = new AheadWaits((id) => this.pendingRender.has(id));
	private readonly aheadCompute = new AheadWaits((id) => this.pendingCompute.has(id));
	/** The pipelines that lists building ahead created, render and compute ones apart. */
	private readonly createdRender = new AheadCreations();
	private readonly createdCompute = new AheadCreations();
	/** The render and compute pipelines that `countUnbuilt` found, reused between lists. */
	private readonly unbuiltRender = new Set<number>();
	private readonly unbuiltCompute = new Set<number>();
	/** True while the list that the last `prepare` found builds another preset ahead. */
	private listAhead = false;
	/** In development builds, how long each shader's render pipelines took to build. */
	private readonly buildTimes = newBuildTimes();
	private readonly buildVersions = newBuildVersions();
	/** The create commands of the pipelines that the lists before the first frame create. */
	private readonly listing = new PipelineListing();
	/** The builds of the pipelines that the last start's first frame built, until this first frame. */
	private early: EarlyBuilds<GPURenderPipeline | GPUComputePipeline> | undefined;
	/**
	 * The builds of the pipelines that a list before the first frame creates after other commands,
	 * by the id that the command creates, with the command's key. They start when the list is
	 * prepared, and the frame waits for them.
	 */
	private readonly ahead = new Map<
		number,
		{ key: string; build: EarlyBuild<GPURenderPipeline | GPUComputePipeline> }
	>();
	/**
	 * The builds of `ahead` by the command's key: commands of equal operands under other ids, such
	 * as an add-on's compute passes of one shader, share one build. Built one after another, the
	 * browser's cache of equal pipelines answers each after the first; started at once, each would
	 * compile the shader again.
	 */
	private readonly aheadByKey = new Map<
		string,
		EarlyBuild<GPURenderPipeline | GPUComputePipeline>
	>();
	/**
	 * The shader of each build of `early` and `ahead` that draws colors. When code on first use
	 * changes the shader meanwhile, the command that comes for the build builds its pipeline anew.
	 */
	private readonly builtFrom = new WeakMap<Promise<unknown>, WgslShader>();
	/** True once a frame has drawn, which lets go of the shader modules that no pipeline took. */
	private firstDrawn = false;
	/** Why a pipeline failed to build, which the next replay reports. */
	private buildFailure: PipelineFailure | undefined;
	/** The opcode and word of the command that the replay is carrying out. */
	private replayOp = -1;
	private replayWord = -1;
	/**
	 * True while the render pass's pipeline is building, or the second one that its command names:
	 * its draws draw nothing until a pipeline is set again.
	 */
	private skipDraws = false;
	/** True while the compute pass's pipeline is building: its dispatches do nothing. */
	private skipDispatches = false;
	private readonly bindGroups: (GPUBindGroup | undefined)[] = [];
	/** The words of each bind group, so one is made again when a texture it names is made again. */
	private readonly bindGroupWords: (Uint32Array | undefined)[] = [];
	/**
	 * A group that names the old view reads the new texture from its next set on. The set compares
	 * the group's epoch with the texture's, so a frame that makes no group again pays one compare.
	 */
	private textureEpoch = 0;
	/** The texture epoch at which each bind group was made. */
	private readonly bindGroupEpoch: number[] = [];
	/**
	 * True for each id whose view for bind groups went while a group may still name it. A texture
	 * or a view made on such an id later, in the same list or a later one, moves the epoch, so the
	 * group never reads the view of a texture that the device has destroyed.
	 */
	private readonly droppedBindings: boolean[] = [];
	/**
	 * Each bundle's commands as the draw list recorded them, which `ExecuteBundles` replays into the
	 * render pass. The backend makes no native render bundles: Safari 26 encodes a bundle that holds
	 * an indirect draw again at every execution, which costs its GPU process milliseconds per frame.
	 * An array can be longer than its commands: a 0 then ends them (`keepBundle`).
	 */
	private readonly bundles: (Uint32Array | undefined)[] = [];
	/** Each indirect draw's own copy of its arguments, for the render passes that hold several. */
	private readonly indirect: IndirectArguments;
	/** `commandEncoder` as a function made once, for helpers that record commands outside a pass. */
	private readonly openEncoder = () => this.commandEncoder();
	private readonly pipelines: Pipelines;
	/** Staging buffers for the uploads that writeBuffer copies slowly. */
	private readonly staging: StagingRing;
	/** The pieces of long buffer writes, joined into writes that the browser takes quickly. */
	private readonly joined = new JoinedWrites();
	private readonly canvasFormat: GPUTextureFormat;
	/** Times the passes of each frame, while the page measures. */
	timer: GpuTimer | undefined;
	/** Reads back what the draws culled on the GPU drew, while the page samples. */
	culled: CulledCounts | undefined;
	/**
	 * True once a replay met an indirect draw, which is a draw that the GPU's culling wrote the
	 * count of. A page whose frames draw none has no count to read back, so it makes no counts
	 * module and fetches no part of the engine for one.
	 */
	culledDrawn = false;
	/**
	 * The device shaders that load another module when a pipeline needs builds with other fixed
	 * bits. Without it, every pipeline's build must be in the shaders that the backend got.
	 */
	moreShaders: DeviceShaderSet | undefined;
	/**
	 * What the replays since the last reset uploaded, the part that went through staging, drew and
	 * built, the other GPU objects they made, and the draw commands they skipped because their
	 * pipeline was still building. The triangles and instances are those of the draws that the CPU
	 * issued, without the indirect draws, whose counts the GPU writes.
	 */
	readonly counts = {
		uploadBytes: 0,
		stagedBytes: 0,
		drawCalls: 0,
		dispatches: 0,
		pipelines: 0,
		objects: 0,
		skippedDraws: 0,
		triangles: 0,
		instances: 0,
	};
	// Descriptors that every frame fills again, so replay allocates none of its own.
	private readonly renderPass = new RenderPassSetup();
	private readonly computePass: GPUComputePassDescriptor = {};
	private readonly copy = new TexelCopySetup();
	private readonly samplerSetup: GPUSamplerDescriptor = {};
	/** The buffer that copies from 2D textures into 3D textures pass through, made on first use. */
	private copyBuffer: GPUBuffer | undefined;
	/** Copy buffers that a larger one replaced, which commands not yet submitted may still read. */
	private readonly retiredCopyBuffers: GPUBuffer[] = [];
	/**
	 * Textures that a later creation replaced, with their bytes, which commands not yet submitted
	 * may still read. WebGPU forbids a submit that names a destroyed texture, and a frame recreates
	 * a data texture on the same id when the scene grows, so the old one goes only after this
	 * frame's submit. Its bytes stay in the total until the device frees it.
	 */
	private readonly retiredTextures: { texture: GPUTexture; bytes: number }[] = [];
	/** Replaced textures whose work the GPU may still run, which a backend that stops frees. */
	private readonly retiringTextures: { texture: GPUTexture; bytes: number }[] = [];
	/** Where the bytes of `ReadBuffer` commands land, which the frame replay sets. */
	readSink: ReadSink | undefined;
	private readonly reads = new BufferReads();

	/**
	 * `shaders` are the WGSL builds that the device loaded (`loadWgslShaders`). `routes` chooses
	 * between writeBuffer and the staging ring for mid-size uploads; by default it times both routes
	 * and takes the faster one. `images` holds the images that uploads read, which the thread that
	 * draws keeps across GPU devices; by default the backend has its own.
	 */
	/** What the device's loss promise says, read when a GPU call fails. */
	private readonly lossState: DeviceLossState;
	/** True once a failed command's values were logged, so one report suffices. */
	private failedCommandLogged = false;

	/** Measures from the builds' ends how many may run at once, with the answer in the `slots`. */
	watchBuildOrder(slots: Int32Array): void {
		this.queue.watchOrder(slots);
	}

	/** Makes the scene's shaders measure by pixels `share` as wide as the drawn ones (`atFullSize`). */
	measureByPixels(share: number): void {
		this.pipelines.pixelShare = share;
	}

	constructor(
		readonly device: GPUDevice,
		private readonly context: GPUCanvasContext | undefined,
		canvasFormat: GPUTextureFormat,
		shaders: DeviceShaders,
		private readonly routes = new UploadRoutes(),
		images?: ImageTable,
		leaveOut?: readonly LeftOutPart[],
	) {
		this.lossState = new DeviceLossState(device);
		this.canvasFormat = canvasFormat;
		this.images = images ?? new ImageTable();
		this.late = new LateCode('wgsl', this.images.preloads, {
			soft: () =>
				Promise.all([import('../sun-joiner'), import('../../generated/shaders-sun-join-wgsl')]),
			parts: () =>
				Promise.all([
					import('../part-joiner'),
					import('../../generated/shaders-object-parts-wgsl'),
				]),
		});
		this.pipelines = new Pipelines(device, shaders, this.late, leaveOut);
		this.pipelines.prebuildMipmaps(this.queue, (error) =>
			this.failedAhead("the textures' smaller copies", error),
		);
		this.staging = new StagingRing(device, this.gpuMemory, () => this.browserBuilds);
		this.indirect = new IndirectArguments(device, this.gpuMemory);
		this.ownsImages = !images;
		this.joins = new JoinedBuilds(this.images.shaders);
		this.images.warmGeneratorsWith((code) => {
			const { environment, probes } = code as Generators;
			return Promise.all([
				environment.prepare(device, this.queue),
				probes.prepare(device, this.queue),
			]).catch((error) => this.failedAhead("the sky's light", error));
		});
	}

	private format(code: number): GPUTextureFormat | undefined {
		if (code === G.FORMAT_NONE) return undefined;
		if (code === G.FORMAT_CANVAS) return this.canvasFormat;
		const format = TEXTURE_FORMATS[code];
		if (!format) throw new Error(`unknown texture format code ${code}`);
		return format;
	}

	private need<T>(table: (T | undefined)[], id: number, what: string): T {
		const value = table[id];
		if (value === undefined)
			throw new Error(
				`draw list names ${what} ${id}, which does not exist${this.replayWord < 0 ? '' : `, in command ${this.replayOp} at word ${this.replayWord}`}`,
			);
		return value;
	}

	/**
	 * Adds a bind group layout, which `CreateBindGroup` and templates then name by `id`. The id
	 * must be one that no engine layout has.
	 */
	defineLayout(id: number, label: string, entries: GPUBindGroupLayoutEntry[]): void {
		this.pipelines.defineLayout(id, label, entries);
	}

	/**
	 * Adds a render pipeline template, which `CreateRenderPipeline` then builds pipelines from. The
	 * id must be one that no engine template has.
	 */
	defineTemplate(id: number, template: RenderTemplate): void {
		this.pipelines.defineTemplate(id, template);
	}

	/** Hands the backend an image for `UploadImage` commands to copy from, under the draw list's id. */
	setImage(id: number, image: ImageBitmap): void {
		this.images.set(id, image);
	}

	/** The texture the canvas shows this frame, or an offscreen target standing in for it. */
	canvasTarget: GPUTexture | undefined;

	/**
	 * The color targets that resolved into the canvas, by id, and while a capture draws into a
	 * stand-in for the canvas, a texture of the same kind for each of them, which every pass of the
	 * capture draws into in its place. On the Galaxy S25 (Adreno 830), a multisampled color texture
	 * whose first resolve went into the canvas resolves nothing into any other texture, so the
	 * stand-in for the canvas stayed empty.
	 */
	private readonly canvasResolved = new Set<number>();
	private readonly resolveStandIns = new Map<number, GPUTexture>();

	/** Ends a capture: the frames draw into the canvas again, and the capture's own targets go. */
	endCapture(): void {
		this.canvasTarget = undefined;
		for (const [id, texture] of this.resolveStandIns) {
			texture.destroy();
			this.gpuMemory.addTextures(-(this.textureSizes[id] as number));
		}
		this.resolveStandIns.clear();
	}

	/** The view that a render pass draws its color into, before it resolves into `resolveId`. */
	private colorView(id: number, resolveId: number): GPUTextureView | undefined {
		if (!this.canvasTarget) {
			if (resolveId === 0) this.canvasResolved.add(id);
			return this.targetView(id);
		}
		if (!this.canvasResolved.has(id)) return this.targetView(id);
		let standIn = this.resolveStandIns.get(id);
		if (!standIn) {
			const texture = this.need(this.textures, id, 'render target');
			standIn = this.device.createTexture({
				size: [texture.width, texture.height],
				format: texture.format,
				sampleCount: texture.sampleCount,
				usage: texture.usage,
			});
			this.gpuMemory.addTextures(this.textureSizes[id] as number);
			this.resolveStandIns.set(id, standIn);
		}
		return standIn.createView();
	}

	private targetView(id: number): GPUTextureView | undefined {
		if (id === G.NO_TARGET) return undefined;
		if (id === 0) {
			const texture = this.canvasTarget ?? this.context?.getCurrentTexture();
			if (!texture) throw new Error('no canvas target to draw into');
			return texture.createView();
		}
		return this.need(this.targetViews, id, 'render target');
	}

	/**
	 * Creates a texture with a view for bind groups, in the view dimension that compatibility mode
	 * fixes at creation, and a view to draw into when it has one layer and one mip level. A 3D
	 * texture's layers are its depth; every other kind is 2D, a cube's faces among its layers.
	 */
	private createTexture(words: Uint32Array, a: number): void {
		const id = words[a] as number;
		this.releaseTexture(id);
		const width = words[a + 1] as number;
		const height = words[a + 2] as number;
		const layers = words[a + 3] as number;
		const format = words[a + 4] as number;
		const usage = words[a + 5] as number;
		const samples = words[a + 6] as number;
		const mips = words[a + 7] as number;
		const dimension = lookUp(VIEW_DIMENSIONS, words[a + 8] as number, 'view dimension');
		const bound = (usage & G.TEXTURE_USAGE_TEXTURE_BINDING) !== 0;
		const texture = this.device.createTexture({
			dimension: dimension === '3d' ? '3d' : '2d',
			size: [width, height, layers],
			format: this.format(format) as GPUTextureFormat,
			usage,
			sampleCount: samples,
			mipLevelCount: mips,
			textureBindingViewDimension: bound ? dimension : undefined,
		});
		this.textures[id] = texture;
		this.formats[id] = format;
		const bytes = textureBytes(format, width, height, layers, mips, samples, dimension === '3d');
		this.textureSizes[id] = bytes;
		this.gpuMemory.addTextures(bytes);
		this.viewDimensions[id] = dimension;
		if (bound)
			this.bindingViews[id] = texture.createView({
				dimension,
				// A texture that a compute step writes keeps STORAGE_BINDING too, so a bind group can
				// bind it as a storage texture: the exposure's texel is one such.
				usage: G.TEXTURE_USAGE_TEXTURE_BINDING | (usage & G.TEXTURE_USAGE_STORAGE_BINDING),
			});
		this.renewBindings(id);
		// A view of a transient texture must keep all of the texture's usage.
		if (usage & G.TEXTURE_USAGE_RENDER_ATTACHMENT && layers === 1 && mips === 1)
			this.targetViews[id] = texture.createView({
				dimension: '2d',
				usage: usage & (G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TRANSIENT_ATTACHMENT),
			});
	}

	/** A view of one mip level and one layer of a texture, to draw into. */
	private createView(words: Uint32Array, a: number): void {
		const id = words[a] as number;
		this.releaseTexture(id);
		this.targetViews[id] = this.need(this.textures, words[a + 1] as number, 'texture').createView({
			dimension: '2d',
			usage: G.TEXTURE_USAGE_RENDER_ATTACHMENT,
			baseMipLevel: words[a + 2] as number,
			mipLevelCount: 1,
			baseArrayLayer: words[a + 3] as number,
			arrayLayerCount: 1,
		});
	}

	/**
	 * A view of a range of one texture's array layers, for bind groups to name. The range keeps a
	 * compute pass's storage writes and its reads of the state before on separate subresources.
	 */
	private createBindView(words: Uint32Array, a: number): void {
		const id = words[a] as number;
		this.releaseTexture(id);
		const base = words[a + 1] as number;
		const texture = this.need(this.textures, base, 'texture');
		const dimension = this.viewDimensions[base];
		if (!dimension || !this.bindingViews[base])
			throw new Error(`texture ${base} has no view for bind groups`);
		this.viewDimensions[id] = dimension;
		this.bindingViews[id] = texture.createView({
			dimension,
			baseArrayLayer: words[a + 2] as number,
			arrayLayerCount: words[a + 3] as number,
		});
		this.renewBindings(id);
	}

	/**
	 * Moves the texture epoch when `id` held a view for bind groups before, whether a texture made
	 * again on it replaced that view or a destroy released it in an earlier list: every group that
	 * names the id then takes the new view at its next set.
	 */
	private renewBindings(id: number): void {
		if (!this.droppedBindings[id]) return;
		this.droppedBindings[id] = false;
		this.textureEpoch++;
	}

	/** Clears a range of a texture's layers to zero, one layer at a time, outside the passes. */
	private clearTexture(words: Uint32Array, a: number): void {
		const texture = this.need(this.textures, words[a] as number, 'texture');
		const base = words[a + 1] as number;
		const count = words[a + 2] as number;
		const encoder = this.commandEncoder();
		for (let layer = 0; layer < count; layer++) {
			const view = texture.createView({
				dimension: '2d',
				usage: G.TEXTURE_USAGE_RENDER_ATTACHMENT,
				baseArrayLayer: base + layer,
				arrayLayerCount: 1,
			});
			encoder
				.beginRenderPass({
					colorAttachments: [
						{
							view,
							clearValue: { r: 0, g: 0, b: 0, a: 0 },
							loadOp: 'clear',
							storeOp: 'store',
						},
					],
				})
				.end();
		}
	}

	/** Destroys a texture, or releases a view. */
	private releaseTexture(id: number): void {
		this.canvasResolved.delete(id);
		if (this.bindingViews[id]) this.droppedBindings[id] = true;
		const texture = this.textures[id];
		if (texture) {
			this.generators?.release(texture, this.gpuMemory);
			// A command of the frame being recorded may still read it, so it goes after the submit.
			// Its bytes leave the total when the device frees it.
			this.retiredTextures.push({ texture, bytes: this.textureSizes[id] as number });
		}
		this.textures[id] = undefined;
		this.bindingViews[id] = undefined;
		this.viewDimensions[id] = undefined;
		this.targetViews[id] = undefined;
		this.mipChains[id] = undefined;
	}

	/**
	 * Records a copy between textures. Safari 26 drops a copy from a 2D texture into any slice of a
	 * 3D texture but the first, with no error, while copies through a buffer land. The backend
	 * cannot tell browsers apart, so every such copy goes through a buffer that the backend keeps.
	 */
	private copyTexture(words: Uint32Array, a: number): void {
		const copy = this.copy;
		const source = this.need(this.textures, words[a] as number, 'texture');
		const id = words[a + 5] as number;
		const destination = this.need(this.textures, id, 'texture');
		const width = words[a + 10] as number;
		const height = words[a + 11] as number;
		const layers = words[a + 12] as number;
		copy.setSource(source, words, a);
		copy.setDestination(destination, words, a + 5);
		copy.setSize(width, height, layers);
		const encoder = this.commandEncoder();
		if (destination.dimension !== '3d' || source.dimension === '3d') {
			encoder.copyTextureToTexture(copy.source, copy.destination, copy.size);
			return;
		}
		const block = G.FORMAT_BLOCK_SIZE[this.formats[id] as number] ?? 1;
		const rows = Math.ceil(height / block);
		const rowBytes = Math.ceil(width / block) * this.blockBytes(id);
		const bytesPerRow = Math.ceil(rowBytes / ROW_ALIGNMENT) * ROW_ALIGNMENT;
		const bytes = bytesPerRow * rows * layers;
		if (!this.copyBuffer || this.copyBuffer.size < bytes) {
			// A recorded copy may still read the smaller buffer, so it is destroyed only after the
			// next submit, which WebGPU allows. Safari frees a buffer's memory only when destroyed.
			if (this.copyBuffer) this.retiredCopyBuffers.push(this.copyBuffer);
			this.copyBuffer = this.device.createBuffer({
				size: bytes,
				usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
			});
			this.gpuMemory.addBuffers(bytes);
		}
		copy.setVia(this.copyBuffer, bytesPerRow, rows);
		encoder.copyTextureToBuffer(copy.source, copy.via, copy.size);
		encoder.copyBufferToTexture(copy.via, copy.destination, copy.size);
	}

	/** Bytes of one block of texels of a texture: one texel unless its format is compressed. */
	private blockBytes(id: number): number {
		return G.FORMAT_BLOCK_BYTES[this.formats[id] as number] ?? 0;
	}

	/**
	 * The pipeline that makes mip levels of textures of `format`, or undefined when its shader is
	 * absent, which leaves the levels as they are. The engine reports the cause once.
	 */
	private mipPipeline(format: GPUTextureFormat): GPURenderPipeline | undefined {
		if (this.mipMissing) return undefined;
		try {
			return this.pipelines.mipmaps(format);
		} catch (error) {
			if (!this.reportUnavailable(error, 'the mip level shader')) throw error;
			this.mipMissing = true;
			return undefined;
		}
	}

	/**
	 * The pipeline that draws a texture into the corner of another, or undefined when its shader is
	 * absent, which leaves the image as it is. The engine reports the cause once.
	 */
	private scalePipeline(format: GPUTextureFormat): GPURenderPipeline | undefined {
		if (this.scaleMissing) return undefined;
		try {
			return this.pipelines.mipScale(format);
		} catch (error) {
			if (!this.reportUnavailable(error, 'the mip scale shader')) throw error;
			this.scaleMissing = true;
			return undefined;
		}
	}

	/**
	 * Makes mip levels 1 and up of one layer of a texture array, a render pass per level. Each pass
	 * draws into its level of the layer, and reads the level before it through a view of every
	 * layer, as compatibility mode binds whole arrays only. The views, bind groups and pass
	 * descriptors stay with the texture, so a render target whose levels a frame makes in every
	 * frame makes none of them again. `levels` holds how many levels the image needs, or 0 for the
	 * texture's own count.
	 */
	private generateMipmaps(id: number, layer: number, levels = 0): void {
		const texture = this.need(this.textures, id, 'texture');
		const pipeline = this.mipPipeline(texture.format);
		if (!pipeline) return;
		let chain = this.mipChains[id];
		if (!chain || chain.layer !== layer || chain.pipeline !== pipeline)
			chain = this.mipChains[id] = this.mipChain(texture, pipeline, layer);
		const encoder = this.commandEncoder();
		const count = levels === 0 ? texture.mipLevelCount : Math.min(levels, texture.mipLevelCount);
		for (let level = 1; level < count; level++) {
			const pass = encoder.beginRenderPass(chain.passes[level - 1] as GPURenderPassDescriptor);
			pass.setPipeline(pipeline);
			pass.setBindGroup(0, chain.groups[level - 1] as GPUBindGroup);
			pass.draw(3, 1, 0, layer);
			pass.end();
		}
	}

	/**
	 * Draws one layer of a source texture into the first texels of one layer of a light's image,
	 * at a size of its own, then makes that layer's mip levels: a spot light's picture that a
	 * sketch set as a texture. The image's corner is the smallest `size` by `size` texels of the
	 * layer, which the light tables' shaders read, so a source larger than the corner is reduced.
	 * The scale pipeline takes the image's size and the source's layer in its first instance.
	 */
	private copyIntoImage(words: Uint32Array, a: number): void {
		const sourceId = words[a] as number;
		const sourceLayer = words[a + 1] as number;
		const destId = words[a + 2] as number;
		const destLayer = words[a + 3] as number;
		const size = words[a + 4] as number;
		const levels = words[a + 5] as number;
		const source = this.need(this.textures, sourceId, 'texture');
		const dest = this.need(this.textures, destId, 'texture');
		const pipeline = this.scalePipeline(dest.format);
		if (!pipeline) return;
		this.mipSampler ??= this.device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
		const sourceView = source.createView({
			dimension: '2d-array',
			baseMipLevel: 0,
			mipLevelCount: 1,
			usage: G.TEXTURE_USAGE_TEXTURE_BINDING,
		});
		const group = this.device.createBindGroup({
			layout: pipeline.getBindGroupLayout(0),
			entries: [
				{ binding: 0, resource: sourceView },
				{ binding: 1, resource: this.mipSampler },
			],
		});
		const target = dest.createView({
			dimension: '2d',
			baseMipLevel: 0,
			mipLevelCount: 1,
			baseArrayLayer: destLayer,
			arrayLayerCount: 1,
			usage: G.TEXTURE_USAGE_RENDER_ATTACHMENT,
		});
		const pass = this.commandEncoder().beginRenderPass({
			colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store' }],
		});
		pass.setPipeline(pipeline);
		pass.setBindGroup(0, group);
		pass.setScissorRect(0, 0, size, size);
		pass.draw(3, 1, 0, size | (sourceLayer << SCALE_SIZE_BITS));
		pass.end();
		this.generateMipmaps(destId, destLayer, levels);
	}

	/** What making the levels of one layer of a texture with `pipeline` draws with, level by level. */
	private mipChain(texture: GPUTexture, pipeline: GPURenderPipeline, layer: number): MipChain {
		this.mipSampler ??= this.device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
		const chain: MipChain = { layer, pipeline, groups: [], passes: [] };
		for (let level = 1; level < texture.mipLevelCount; level++) {
			const source = texture.createView({
				dimension: '2d-array',
				baseMipLevel: level - 1,
				mipLevelCount: 1,
				usage: G.TEXTURE_USAGE_TEXTURE_BINDING,
			});
			chain.groups.push(
				this.device.createBindGroup({
					layout: pipeline.getBindGroupLayout(0),
					entries: [
						{ binding: 0, resource: source },
						{ binding: 1, resource: this.mipSampler },
					],
				}),
			);
			const target = texture.createView({
				dimension: '2d',
				baseMipLevel: level,
				mipLevelCount: 1,
				baseArrayLayer: layer,
				arrayLayerCount: 1,
				usage: G.TEXTURE_USAGE_RENDER_ATTACHMENT,
			});
			chain.passes.push({
				colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store' }],
			});
		}
		return chain;
	}

	/** The generators' code once a generator ran, which frees a sky map with its texture. */
	private generators: CubeGenerator | undefined;

	/**
	 * Runs a generator that the table holds on a cube texture: the whole map in one submit, ahead
	 * of the frame's commands, which never write the texture, or one stage of a sky map in the
	 * frame's commands, ahead of its passes. A sky map's stages before the last write only what the
	 * generator keeps, so frames draw with the map as it was until the last copies the new levels in.
	 */
	private generateTexture(op: number, words: Uint32Array, floats: Float32Array, a: number): void {
		const texture = this.need(this.textures, words[a] as number, 'texture');
		const id = words[a + 1] as number;
		const code = this.images.generatorCodeFor<Generators>(id).environment;
		this.generators = code;
		if (op === G.OP_SKY_MAP_STEP) {
			const panorama = words[a + 3] as number;
			const source = panorama === 0 ? undefined : this.need(this.textures, panorama, 'texture');
			// The cloud tier's noise field exists once the tier's first frame made it, and the
			// generator reads it only while the tier draws.
			const cloudSteps = words[a + CLOUD_STEPS_WORD] as number;
			const field = words[a + CLOUD_FIELD_WORD] as number;
			const noise =
				cloudSteps > 0 && field !== 0 ? this.need(this.textures, field, 'texture') : undefined;
			// The page's sky layer, once its shader is here: the map's texels then hold the layer
			// that the background shows, and so do the reflections and the light taken from them.
			const template = words[a + LAYER_WORD] as number;
			const layer =
				template === 0
					? undefined
					: variantFor(this.images.shaders.get(template)?.variants ?? {}, 0, 'wgsl');
			const capture = words[a + LIGHT_BUFFER_WORD] as number;
			// A capture draws the frame again to read it back, and the light capture already ran in
			// the frame that it draws again: a second draw would write a buffer whose read is still
			// mapping it, which the device refuses.
			const readback =
				capture === 0 || this.canvasTarget ? undefined : this.need(this.buffers, capture, 'buffer');
			const encoder = this.commandEncoder();
			code.skyStage(
				this.device,
				encoder,
				texture,
				words,
				floats,
				a,
				this.gpuMemory,
				source,
				layer,
				readback,
				noise,
				this.canvasTarget !== undefined,
			);
		} else code.run(this.device, texture, this.images.generator(id)[0]);
	}

	/** The six capture views' images of the probe that a filter makes, kept so it allocates none. */
	private readonly probeFaces: GPUTexture[] = [];

	/**
	 * Makes a reflection probe's map from its six capture views' images, in the frame's commands,
	 * ahead of its passes, with the filter of the generators' code under the command's image id.
	 */
	private filterProbe(words: Uint32Array, a: number): void {
		const probes = this.need(this.textures, words[a] as number, 'texture');
		const chain = this.need(this.textures, words[a + 1] as number, 'texture');
		const code = this.images.generatorCodeFor<Generators>(words[a + 3] as number).probes;
		for (let face = 0; face < 6; face++)
			this.probeFaces[face] = this.need(this.textures, words[a + 4 + face] as number, 'texture');
		const layer = words[a + 2] as number;
		code.run(
			this.device,
			this.commandEncoder(),
			probes,
			chain,
			layer,
			this.probeFaces,
			words[a + 10] as number,
			this.gpuMemory,
		);
	}

	private createSampler(words: Uint32Array, floats: Float32Array, a: number): void {
		const setup = this.samplerSetup;
		setup.addressModeU = lookUp(ADDRESS_MODES, words[a + 1] as number, 'address mode');
		setup.addressModeV = lookUp(ADDRESS_MODES, words[a + 2] as number, 'address mode');
		setup.addressModeW = lookUp(ADDRESS_MODES, words[a + 3] as number, 'address mode');
		setup.magFilter = lookUp(FILTERS, words[a + 4] as number, 'filter');
		setup.minFilter = lookUp(FILTERS, words[a + 5] as number, 'filter');
		setup.mipmapFilter = lookUp(FILTERS, words[a + 6] as number, 'filter');
		setup.lodMinClamp = floats[a + 7] as number;
		setup.lodMaxClamp = floats[a + 8] as number;
		const compare = words[a + 9] as number;
		setup.compare =
			compare === G.COMPARE_NONE
				? undefined
				: lookUp(COMPARE_FUNCTIONS, compare, 'compare function');
		setup.maxAnisotropy = words[a + 10] as number;
		this.samplers[words[a] as number] = this.device.createSampler(setup);
	}

	private encoder: GPUCommandEncoder | undefined;

	/**
	 * The frame's encoder, with the staged uploads recorded ahead of the command about to go in. A
	 * new encoder opens with the GPU timer's start mark when the timer times the frame.
	 */
	private commandEncoder(): GPUCommandEncoder {
		if (!this.encoder) {
			this.encoder = this.device.createCommandEncoder();
			this.timer?.markStart(this.encoder);
		}
		if (this.staging.pending) {
			const start = this.routes.timing ? performance.now() : 0;
			this.staging.flush(this.encoder);
			if (this.routes.timing) this.routes.ringWork(performance.now() - start);
		}
		return this.encoder;
	}

	private submit(): void {
		if (!this.encoder && !this.staging.pending) return;
		const encoder = this.commandEncoder();
		this.timer?.endFrame();
		this.culled?.copy(encoder);
		submitOne(this.device.queue, encoder.finish());
		if (this.retiredCopyBuffers.length > 0) this.destroyRetired();
		if (this.retiredTextures.length > 0) this.destroyRetiredTextures();
		const start = this.routes.timing ? performance.now() : 0;
		this.staging.afterSubmit();
		if (this.routes.timing) this.routes.ringWork(performance.now() - start);
		this.routes.submitted(this.staging.takeMadeBuffer());
		this.encoder = undefined;
		this.timer?.afterSubmit();
		this.culled?.afterSubmit();
	}

	/** Destroys the copy buffers that a larger one replaced, once their commands are submitted. */
	private destroyRetired(): void {
		for (const buffer of this.retiredCopyBuffers) this.destroyBuffer(buffer);
		this.retiredCopyBuffers.length = 0;
	}

	/**
	 * Destroys the textures that a later creation replaced, once the GPU has finished the work that
	 * named them. A command buffer already handed to the queue keeps the texture it names, so the
	 * device frees it only after that work completes.
	 */
	private destroyRetiredTextures(): void {
		if (this.retiredTextures.length === 0) return;
		const retiring = this.retiredTextures.splice(0);
		this.retiringTextures.push(...retiring);
		void this.device.queue.onSubmittedWorkDone().then(() => {
			for (const entry of retiring) {
				// A backend that stopped has already freed these, and counts their bytes once.
				const at = this.retiringTextures.indexOf(entry);
				if (at < 0) continue;
				this.retiringTextures.splice(at, 1);
				entry.texture.destroy();
				this.gpuMemory.addTextures(-entry.bytes);
			}
		});
	}

	resetCounts(): void {
		this.counts.uploadBytes = 0;
		this.counts.stagedBytes = 0;
		this.counts.drawCalls = 0;
		this.counts.dispatches = 0;
		this.counts.pipelines = 0;
		this.counts.objects = 0;
		this.counts.skippedDraws = 0;
		this.counts.triangles = 0;
		this.counts.instances = 0;
	}

	/** Counts a draw of `count` vertices or indices, `instances` times, with the current pipeline. */
	private countDraw(count: number, instances: number): void {
		this.counts.drawCalls++;
		this.counts.instances += instances;
		if (!this.lines) this.counts.triangles += Math.floor(count / 3) * instances;
	}

	/**
	 * Starts to build each pipeline that the list in `words[start, end)` creates before its first
	 * other command, and returns where the rest of the list starts. The builds run without
	 * blocking. Until a pipeline is built, `building` is true and the draws that use it draw
	 * nothing. `ahead` marks a list that builds another preset's pipelines ahead, whose builds keep
	 * no held frame waiting unless it draws with them (`waitsFor`).
	 */
	prepare(words: Uint32Array, start: number, end: number, ahead = false, preset = -1): number {
		this.replayWord = -1;
		this.creatingAhead = ahead;
		this.listAhead = ahead;
		let i = start;
		try {
			while (i < end) {
				const header = words[i] as number;
				const op = header & 0xff;
				if (op !== G.OP_CREATE_RENDER_PIPELINE && op !== G.OP_CREATE_COMPUTE_PIPELINE) break;
				this.listing.add(op, words, i + 1);
				if (!this.createdAhead(op, words, i + 1)) this.createPipeline(op, words, i + 1, true);
				i += header >>> 8;
			}
		} finally {
			this.creatingAhead = false;
		}
		const parked = this.parked.length > 0 || this.parkedCompute.length > 0;
		if (!ahead && ((this.holdAhead && parked) || this.queue.full)) this.releaseAhead(words, i, end);
		if (ahead) {
			this.unbuiltRender.clear();
			this.unbuiltCompute.clear();
			this.countUnbuilt(words, start, end);
			if (this.holdAhead) this.aheadUnbuilt = this.unbuiltRender.size + this.unbuiltCompute.size;
			else if (preset >= 0) {
				this.aheadRender.note(this.unbuiltRender, preset);
				this.aheadCompute.note(this.unbuiltCompute, preset);
			}
		}
		// A list building ahead draws nothing, and no frame of the scene waits for what it builds, so
		// the pipelines that it creates among its draws build at their commands.
		if (ahead) return i;
		if (this.waitForPrograms) this.buildAhead(words, i, end);
		else {
			if (this.ahead.size > 0 || this.aheadByKey.size > 0) {
				// The frames no longer wait, and the frame that did has taken its builds: those that
				// no command took go, so a later hold builds from the shaders that it finds then.
				this.ahead.clear();
				this.aheadByKey.clear();
			}
			this.awaitAmong(words, i, end);
		}
		return i;
	}

	aheadWaiting(): number {
		return this.aheadRender.waiting() | this.aheadCompute.waiting();
	}

	/**
	 * Adds to `unbuiltRender` and `unbuiltCompute` each pipeline that the list in `words[start, end)`
	 * creates or sets, its bundles' included, that is not built.
	 */
	private countUnbuilt(words: Uint32Array, start: number, end: number): void {
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const length = header >>> 8;
			if (length === 0) return;
			const op = header & 0xff;
			const id = words[i + 1] as number;
			if (op === G.OP_CREATE_RENDER_PIPELINE || op === G.OP_SET_PIPELINE) {
				if (!this.renderPipelines[id]) this.unbuiltRender.add(id);
			} else if (op === G.OP_CREATE_COMPUTE_PIPELINE || op === G.OP_SET_COMPUTE_PIPELINE) {
				if (!this.computePipelines[id]) this.unbuiltCompute.add(id);
			} else if (op === G.OP_EXECUTE_BUNDLES) {
				for (let k = 0; k < id; k++) {
					const bundle = this.bundles[words[i + 2 + k] as number];
					if (bundle) this.countUnbuilt(bundle, 0, bundle.length);
				}
			}
			i += length;
		}
	}

	/**
	 * Lets each pipeline held or queued as built ahead that the list in `words[start, end)` sets, its
	 * bundles' included, build as the scene's own: the list draws or dispatches with it.
	 */
	private releaseAhead(words: Uint32Array, start: number, end: number): void {
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const length = header >>> 8;
			if (length === 0) return;
			const op = header & 0xff;
			const id = words[i + 1] as number;
			if (op === G.OP_SET_PIPELINE) {
				this.release(this.pendingRender, id);
			} else if (op === G.OP_SET_COMPUTE_PIPELINE) {
				this.release(this.pendingCompute, id);
			} else if (op === G.OP_EXECUTE_BUNDLES) {
				for (let k = 0; k < id; k++) {
					const bundle = this.bundles[words[i + 2 + k] as number];
					if (bundle) this.releaseAhead(bundle, 0, bundle.length);
				}
			}
			i += length;
		}
	}

	/**
	 * True when the create command `op` with its operands at `a` creates, for the scene, a pipeline
	 * that a list building ahead created before: its build then starts, if it waits, and the pipeline
	 * stays. A list that builds ahead notes its command.
	 */
	private createdAhead(op: number, words: Uint32Array, a: number): boolean {
		const created = op === G.OP_CREATE_COMPUTE_PIPELINE ? this.createdCompute : this.createdRender;
		if (this.listAhead) created.note(words, a);
		else if (created.takes(words, a)) {
			this.release(this.pendingOf(op), words[a] as number);
			return true;
		}
		return false;
	}

	/**
	 * Lets the pipeline `id` of `pending` build as the scene's own, if it waits or builds. One that
	 * waits in the queue goes among the first.
	 */
	private release(pending: Map<number, boolean>, id: number): void {
		if (pending.get(id) !== true) return;
		pending.set(id, false);
		const done = this.aheadOf(pending).get(id);
		if (done) this.queue.want(done);
	}

	/** The builds of `pending` that count as built ahead. */
	private aheadOf(pending: Map<number, boolean>): Map<number, Promise<unknown>> {
		return pending === this.pendingRender ? this.aheadRenders : this.aheadComputes;
	}

	/**
	 * Notes the missing shaders of the pipelines that the list in `words[start, end)` creates after
	 * other commands, in play, where the frame draws on and those pipelines build at their commands.
	 * The frame loop names a frame as drawn with every pipeline built before the frame's replay
	 * reaches them, so `building` must count them by then: a pipeline whose shader is missing draws
	 * nothing, and a frame that a still view counts or a cache keeps would lose its draws.
	 */
	private awaitAmong(words: Uint32Array, start: number, end: number): void {
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const length = header >>> 8;
			if (length === 0) return;
			const op = header & 0xff;
			if (op === G.OP_CREATE_RENDER_PIPELINE || op === G.OP_CREATE_COMPUTE_PIPELINE) {
				try {
					this.awaitShader(op, words, i + 1);
				} catch {
					// The pipeline's own command meets the error.
				}
			}
			i += length;
		}
	}

	/**
	 * Starts to build, in the background, each pipeline that the list in `words[start, end)` creates
	 * after other commands, such as an add-on's compute pass. The frame then waits for them, as for
	 * the pipelines at the list's front, and its replay takes them. Without this, its replay would
	 * build each at once, and the GPU would compile them one after another inside the frame. A
	 * pipeline whose shader has not arrived would draw nothing, so the frame waits for the shader.
	 */
	private buildAhead(words: Uint32Array, start: number, end: number): void {
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const length = header >>> 8;
			if (length === 0) return;
			const op = header & 0xff;
			const id = words[i + 1] as number;
			if (
				(op === G.OP_CREATE_RENDER_PIPELINE || op === G.OP_CREATE_COMPUTE_PIPELINE) &&
				!this.ahead.has(id)
			) {
				const key = keyOf(op, words, i + 1);
				let build = this.current(this.aheadByKey.get(key), words, i + 1);
				if (!build) {
					this.awaitShader(op, words, i + 1);
					build = this.takeEarly(op, words, i + 1) ?? this.startAhead(op, words, i + 1);
					if (build) {
						this.aheadByKey.set(key, build);
						this.builds++;
						build.done
							.then(
								() => undefined,
								() => undefined,
							)
							.finally(() => {
								this.builds--;
							});
					}
				}
				if (build) this.ahead.set(id, { key, build });
			}
			i += length;
		}
	}

	/**
	 * Notes the shader of the create command `op` whose operands start at `a` while it has not
	 * arrived, so the frames wait for it. A joined shader's pipeline builds when its command comes.
	 */
	private awaitShader(op: number, words: Uint32Array, a: number): void {
		const template = words[a + 1] as number;
		const permutation = words[a + 2] as number;
		const draws = op === G.OP_CREATE_RENDER_PIPELINE;
		if (draws && this.joins.joined(template)) return;
		const flags = draws ? (words[a + 6] as number) : 0;
		if (!this.shaderReady(op, template, permutation, flags))
			this.awaited.set(`${op} ${template} ${permutation} ${flags}`, [
				op,
				template,
				permutation,
				flags,
			]);
	}

	/**
	 * True once the shader of a create command `op` of `template`, `permutation` and the state `flags`
	 * has arrived, or failed to: the pipeline's own command meets that error.
	 */
	private shaderReady(op: number, template: number, permutation: number, flags: number): boolean {
		try {
			return op === G.OP_CREATE_COMPUTE_PIPELINE
				? this.computeReady(template, permutation)
				: this.templateReady(template, permutation, flags);
		} catch (error) {
			if (error instanceof ShaderLoadError) return true;
			throw error;
		}
	}

	/** Forgets each awaited shader that has arrived. */
	private checkAwaited(): void {
		for (const [key, [op, template, permutation, flags]] of this.awaited)
			if (this.shaderReady(op, template, permutation, flags)) this.awaited.delete(key);
	}

	/**
	 * The background build of the create command `op` whose operands start at `a`, or undefined
	 * while its shader has not arrived or when it builds when its command comes.
	 */
	private startAhead(
		op: number,
		words: Uint32Array,
		a: number,
	): EarlyBuild<GPURenderPipeline | GPUComputePipeline> | undefined {
		const template = words[a + 1] as number;
		const permutation = words[a + 2] as number;
		let done: Promise<GPURenderPipeline | GPUComputePipeline>;
		try {
			if (op === G.OP_CREATE_COMPUTE_PIPELINE) {
				if (!this.computeReady(template, permutation)) return undefined;
				const descriptor = this.pipelines.compute(template, permutation);
				done = this.buildCompute(descriptor);
			} else {
				const flags = words[a + 6] as number;
				if (this.joins.joined(template) || !this.templateReady(template, permutation, flags))
					return undefined;
				done = this.buildRender(words, a);
			}
		} catch {
			return undefined;
		}
		return earlyBuild(done);
	}

	/**
	 * Starts the background build of the render pipeline whose create command's operands start at
	 * `a`, and notes the shader of one that draws colors.
	 */
	private buildRender(words: Uint32Array, a: number, turn?: Turn): Promise<GPURenderPipeline> {
		const descriptor = this.renderDescriptor(words, a);
		const done = this.queue.run(() => this.device.createRenderPipelineAsync(descriptor), turn);
		this.releaseAfter(done, descriptor);
		const shader = this.colorShader(words, a);
		if (shader) this.builtFrom.set(done, shader);
		return done;
	}

	/** Queues the background build of a compute pipeline, to start at its `turn`. */
	private buildCompute(
		descriptor: GPUComputePipelineDescriptor,
		turn?: Turn,
	): Promise<GPUComputePipeline> {
		const done = this.queue.run(() => this.device.createComputePipelineAsync(descriptor), turn);
		this.releaseAfter(done, descriptor);
		return done;
	}

	/** Lets the shader modules of `descriptor` go once its build has ended, however it ended. */
	private releaseAfter(
		done: Promise<unknown>,
		descriptor: GPURenderPipelineDescriptor | GPUComputePipelineDescriptor,
	): void {
		const release = () => this.pipelines.release(descriptor);
		done.then(release, release);
	}

	/**
	 * The shader that a pipeline of the create command at `a` takes now, or undefined for one that
	 * draws no colors, and for one whose build of its shader has not loaded.
	 */
	private colorShader(words: Uint32Array, a: number): WgslShader | undefined {
		const [template, permutation, flags] = [words[a + 1], words[a + 2], words[a + 6]] as [
			number,
			number,
			number,
		];
		if (!drawsColor(permutation)) return undefined;
		try {
			return this.pipelines.shaderOf(template, permutation, flags);
		} catch (error) {
			if (error instanceof MissingVariantError) return undefined;
			throw error;
		}
	}

	/** `build`, or undefined when the shader of the command at `a` has taken code since it started. */
	private current<P>(
		build: EarlyBuild<P> | undefined,
		words: Uint32Array,
		a: number,
	): EarlyBuild<P> | undefined {
		const from = build && this.builtFrom.get(build.done);
		return from && from !== this.colorShader(words, a) ? undefined : build;
	}

	/** The build of the last start's list or of a preloaded feature that the command at `a` takes. */
	private takeEarly(
		op: number,
		words: Uint32Array,
		a: number,
	): EarlyBuild<GPURenderPipeline | GPUComputePipeline> | undefined {
		const early =
			this.current(this.early?.take(op, words, a), words, a) ?? this.takePreloaded(op, words, a);
		if (early) this.queue.want(early.done);
		return early;
	}

	/** The build of a preloaded feature that the command at `a` takes, if one fits and did not fail. */
	private takePreloaded(
		op: number,
		words: Uint32Array,
		a: number,
	): EarlyBuild<GPUComputePipeline> | undefined {
		if (this.preloaded.size === 0) return undefined;
		const key = keyOf(op, words, a);
		const build = this.preloaded.get(key);
		this.preloaded.delete(key);
		return build?.failed ? undefined : build;
	}

	/**
	 * The built pipeline of a create command that the list creates after other commands, whose build
	 * started when the list was prepared, or undefined when there is none, as after the first frame.
	 */
	private takeAhead(
		op: number,
		words: Uint32Array,
		a: number,
	): GPURenderPipeline | GPUComputePipeline | undefined {
		if (this.ahead.size === 0) return undefined;
		const id = words[a] as number;
		const ahead = this.ahead.get(id);
		if (!ahead) return undefined;
		this.ahead.delete(id);
		return ahead.key === keyOf(op, words, a)
			? this.current(ahead.build, words, a)?.pipeline
			: undefined;
	}

	/**
	 * Where the draw section of the list in `words[start, end)` begins, after the pipelines it
	 * creates. It walks the same ops as `prepare` and starts no build.
	 */
	restStart(words: Uint32Array, start: number, end: number): number {
		let i = start;
		while (i < end) {
			const header = words[i] as number;
			const op = header & 0xff;
			if (op !== G.OP_CREATE_RENDER_PIPELINE && op !== G.OP_CREATE_COMPUTE_PIPELINE) break;
			i += header >>> 8;
		}
		return i;
	}

	/** True while the browser runs pipeline builds that may still end. */
	get browserBuilds(): boolean {
		return this.queue.runs.mayEnd();
	}

	/**
	 * True while a pipeline is building. Pipelines whose shaders arrived start to build first, and
	 * so do those of custom materials whose shader a hot update replaced, and those whose shaders take
	 * code that has arrived since.
	 */
	get building(): boolean {
		if (DEV && this.images.replaced.length > 0) this.swapReplaced();
		if (!this.holdBuilds && this.late.arrived()) this.renewPipelines();
		if (this.swapsToBuild.length > 0)
			for (const waiting of this.swapsToBuild.splice(0))
				if (!this.buildSwap(waiting)) this.swapsToBuild.push(waiting);
		if ((this.parked.length > 0 || this.parkedCompute.length > 0) && !this.holdBuilds)
			this.unpark();
		if (this.retries.length > 0 && this.queue.idle) this.retryRefused();
		if (this.awaited.size > 0) this.checkAwaited();
		return this.holding;
	}

	/** The pipelines held as built ahead after a stall, which build only once a list sets them. */
	private heldAhead(): number {
		if (!this.holdAhead) return 0;
		let held = 0;
		for (const operands of this.parked)
			if (this.pendingRender.get(operands[0] as number) === true) held++;
		for (const operands of this.parkedCompute)
			if (this.pendingCompute.get(operands[0] as number) === true) held++;
		return held;
	}

	/**
	 * True while a build that the scene of the list in `words[start, end)` needs runs: any build that
	 * `building` counts, apart from those of the pipelines that a list created to build a preset
	 * ahead, unless the list draws or dispatches with one, its bundles' included. A pipeline that
	 * failed keeps no frame waiting: it draws nothing from then on, and the replay reports it. Read it
	 * after `building`.
	 */
	waitsFor(words: Uint32Array, start: number, end: number): boolean {
		// A shader that a pipeline created later in a list waits for keeps the frame from skipping
		// its draws.
		if (this.awaited.size > 0) return true;
		if (this.builds === 0) return false;
		let ahead = 0;
		for (const isAhead of this.pendingRender.values()) {
			if (!isAhead) return true;
			ahead++;
		}
		for (const isAhead of this.pendingCompute.values()) {
			if (!isAhead) return true;
			ahead++;
		}
		// Each pipeline built ahead holds one build, parked or running. Any other build is the
		// scene's: one that starts before its pipeline's command, or a replaced shader's.
		if (this.builds > ahead) return true;
		return this.setsPending(words, start, end);
	}

	/** True when the list in `words[start, end)` sets a pipeline that still builds. */
	private setsPending(words: Uint32Array, start: number, end: number): boolean {
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const length = header >>> 8;
			if (length === 0) return false;
			const op = header & 0xff;
			if (op === G.OP_SET_PIPELINE) {
				if (this.pendingRender.has(words[i + 1] as number)) return true;
			} else if (op === G.OP_SET_COMPUTE_PIPELINE) {
				if (this.pendingCompute.has(words[i + 1] as number)) return true;
			} else if (op === G.OP_EXECUTE_BUNDLES) {
				for (let k = 0; k < (words[i + 1] as number); k++) {
					const bundle = this.bundles[words[i + 2 + k] as number];
					if (bundle && this.setsPending(bundle, 0, bundle.length)) return true;
				}
			}
			i += length;
		}
		return false;
	}

	/** In development builds, the shaders whose pipelines took longest, with their times. */
	slowestBuilds(): string[] | undefined {
		return this.buildTimes?.slowest(
			(template) =>
				this.images.shaders.get(template)?.label ?? this.pipelines.describe(template, 0),
		);
	}

	/** In development builds, a warning for each of the sketch's shaders that is built many times. */
	versionWarnings(): string[] | undefined {
		return this.buildVersions?.warnings((template) => this.pipelines.describe(template, 0));
	}

	/**
	 * The builds that the browser runs now, from the start of each to its end or failure: none that
	 * waits for its shader file, a hold or its retry. None once none has ended for a stuck build's
	 * time (`STUCK_BUILD_MS`). Read it after `building`.
	 */
	get buildsCompiling(): number {
		return this.queue.runs.compiling();
	}

	/** The pipelines that build now, parked ones included, as `building` last found them. */
	get pendingBuilds(): number {
		return this.builds - this.heldAhead() + this.awaited.size;
	}

	/**
	 * True while a pipeline builds, as `building` last found it: the frames wait for every one, apart
	 * from those held as built ahead after a stall.
	 */
	get holding(): boolean {
		return this.builds > this.heldAhead() || this.awaited.size > 0;
	}

	/**
	 * Builds each pipeline of a custom material whose shader a hot update replaced again, in the
	 * background, each once its build of the new shader has loaded. The old pipeline draws until the
	 * new one is built, so no frame loses the material's objects. A pipeline that fails to build
	 * keeps the old one and logs why.
	 */
	private swapReplaced(): void {
		if (!DEV) return;
		for (const template of this.images.replaced.splice(0)) {
			const shader = this.images.shaders.get(template);
			// A template that no pipeline has used takes the new shader at its first use.
			if (!shader || !this.pipelines.has(template)) continue;
			this.pipelines.replaceCustom(template, shader);
			for (const [id, operands] of this.customOperands) {
				if (operands[1] !== template) continue;
				this.edited.add(id);
				this.swap(id, operands, NEW_WGSL_REFUSED);
			}
		}
	}

	/**
	 * Builds each pipeline again whose shader the code that has arrived changes. The old pipelines
	 * draw until then, so the picture changes with no frame lost.
	 */
	private renewPipelines(): void {
		for (const [id, colored] of this.colored) this.renew(id, colored);
	}

	/**
	 * Builds the pipeline `id` again if its shader takes more code now, from the shader that it draws
	 * with. When an edited shader's pipeline is there to take over from it, that one is built again.
	 */
	private renew(id: number, { operands, shader }: ColorPipeline): void {
		if (DEV && this.edited.has(id)) {
			this.swap(id, operands, NEW_WGSL_REFUSED);
			return;
		}
		const template = operands[1] as number;
		const from = this.drawnFrom.get(id);
		const now = this.pipelines.from(template, from ?? this.pipelines.template(template), () =>
			this.colorShader(operands, 0),
		);
		if (now !== shader) this.swap(id, operands, LATE_REFUSED, from);
	}

	/**
	 * Asks for the render pipeline `id` to be built again, from its create command's operands. The
	 * old pipeline draws until the new one is built. When that fails, the old one stays and the
	 * console says `refusal` and why.
	 */
	private swap(id: number, operands: Uint32Array, refusal: string, defined?: RenderTemplate): void {
		const swap = ++this.swapCount;
		this.swaps.set(id, swap);
		this.swapsToBuild.push({ swap, operands, refusal, defined });
		this.builds++;
		this.counts.pipelines++;
	}

	/**
	 * Starts to build a pipeline that `swap` asked for, and returns false while its build of the
	 * shader loads. A pipeline destroyed meanwhile stays gone, and a later swap wins.
	 */
	private buildSwap({ swap, operands, refusal, defined }: PipelineSwap): boolean {
		const [id, template, permutation] = operands as unknown as [number, number, number];
		const wanted = () => this.swaps.get(id) === swap;
		const newest = this.pipelines.template(template);
		const from = defined ?? newest;
		let shader: WgslShader | undefined;
		const keep = (error: unknown) => {
			if (refusal === LATE_REFUSED && error instanceof MissingVariantError)
				reportMissingVariant(this.pipelines.describe(template, permutation), error.word);
			else console.error(`${refusal}: ${messageOf(error)}`);
			if (!DEV || refusal !== NEW_WGSL_REFUSED || !wanted()) return;
			this.edited.delete(id);
			// The edit took the place of the code that arrived meanwhile.
			const colored = this.colored.get(id);
			if (colored) this.renew(id, colored);
		};
		try {
			// The builds of a shader that an edit has replaced load no more.
			if (
				wanted() &&
				from === newest &&
				!this.buildsReady(template, permutation, operands[6] as number)
			)
				return false;
		} catch (error) {
			keep(error);
			this.builds--;
			return true;
		}
		if (!wanted()) {
			this.builds--;
			return true;
		}
		Promise.resolve()
			.then(() =>
				this.pipelines.from(template, from, () => {
					shader = this.colorShader(operands, 0);
					return this.buildRender(operands, 0);
				}),
			)
			.then((pipeline) => {
				if (!wanted()) return;
				this.renderPipelines[id] = pipeline;
				this.replaced++;
				const colored = this.colored.get(id);
				if (colored) colored.shader = shader;
				if (!DEV) return;
				this.edited.delete(id);
				if (this.customOperands.has(id)) this.drawnFrom.set(id, from);
			}, keep)
			.finally(() => {
				this.builds--;
			});
		return true;
	}

	/**
	 * True when a render pipeline template can build a pipeline of `permutation` now: an engine
	 * template whose build for it is loaded, or a custom material's whose shader arrived, which it
	 * defines at its first use, once the set of its builds that holds the build has arrived too. A
	 * group's or a fold's shader is joined then too, once its host's file has arrived. Before the
	 * first frame, a pipeline waits for the code that its shader takes on first use.
	 */
	private templateReady(template: number, permutation: number, stateFlags: number): boolean {
		if (!this.firstDrawn && this.late.waits(permutation)) return false;
		if (!this.pipelines.has(template)) {
			const shader = this.images.shaders.get(template);
			if (!shader || !this.joins.ready(shader, this.moreShaders, 'wgsl')) return false;
			this.pipelines.defineCustom(template, shader);
		}
		if (this.pipelines.template(template)?.scatters && !this.late.partsReady()) return false;
		if (!this.buildsReady(template, permutation, stateFlags)) return false;
		const build = this.pipelines.buildWord(template, permutation);
		return this.moreShaders?.ready(this.pipelines.variants(template), build, 'wgsl') ?? true;
	}

	/**
	 * True when the builds that a pipeline takes from a custom material's shader have loaded: its own,
	 * and the one that it draws with until the code of the clouds' shadows arrives.
	 */
	private buildsReady(template: number, permutation: number, stateFlags: number): boolean {
		const first = this.late.buildOf(permutation, cloudsOnly(permutation, stateFlags));
		const ready = (word: number) =>
			this.images.buildsReady(template, this.pipelines.buildWord(template, word), 'wgsl');
		const own = ready(permutation);
		return (first === permutation || ready(first)) && own;
	}

	/**
	 * Prepares the shaders of `module`, a module that the page or the sketch preloaded, whose builds
	 * need `features`. It builds the compute pipelines of skinning and occlusion culling, whose
	 * layouts are fixed, from the module of that one feature. For any other feature's passes it
	 * creates the shader modules, which the passes' pipelines then share.
	 *
	 * The shaders of the scene's objects stay unprepared: they have a build for each mix of a
	 * material's features, tens in one module, and a scene draws with a few of them. A shader module
	 * costs the time to parse it and megabytes while it lives, so `scene.warmUp()` builds the ones
	 * that the scene needs. A shader module is prepared only until the first frame has drawn, because
	 * that frame is what lets go of those that no pipeline took (`takeListing`).
	 */
	precompile(features: readonly string[], module: FirstUseShaders): void {
		const [feature, ...others] = features;
		const compute = feature !== undefined && others.length === 0 ? PRECOMPILED[feature] : undefined;
		if (!compute && !this.firstDrawn) {
			const held = this.moreShaders?.shaders as
				| Readonly<Record<string, ShaderVariants>>
				| undefined;
			for (const [name, builds] of Object.entries(module)) {
				const variants = held?.[name];
				if (variants && this.pipelines.shadesObjects(variants)) continue;
				for (const build of Object.values(builds))
					if (build.wgsl) this.pipelines.prepareModule(name, build.wgsl);
			}
		}
		for (const [template, bits] of compute ?? []) {
			const op = G.OP_CREATE_COMPUTE_PIPELINE;
			const operands = Uint32Array.of(0, template, bits);
			const key = keyOf(op, operands, 0);
			if (this.preloaded.has(key)) continue;
			try {
				const build =
					(this.early?.take(op, operands, 0) as EarlyBuild<GPUComputePipeline> | undefined) ??
					earlyBuild(this.buildCompute(this.pipelines.compute(template, bits), 'ahead'));
				this.preloaded.set(key, build);
			} catch (error) {
				if (!this.reportUnavailable(error, `compute pass ${template}`)) throw error;
			}
		}
	}

	/** Keeps the control block's slots, so this backend builds nothing ahead where builds ahead stalled the page. */
	watchStall(slots: Int32Array): void {
		this.stallSlots = slots;
	}

	/** True where an earlier start's note or a stall of this start says to build nothing ahead. */
	private stalled(): boolean {
		return (
			this.holdAhead ||
			(this.stallSlots !== undefined && Atomics.load(this.stallSlots, Slot.BuildsAheadStall) !== 0)
		);
	}

	/**
	 * Names `template` in a pipeline list: an engine template keeps its number, and a custom
	 * template takes its compiled shader's content key and place.
	 */
	private listedTemplateOf(template: number): ListedTemplate | undefined {
		if (template < SHADING_CUSTOM_FIRST) return template;
		const shader = this.images.shaders.get(template);
		if (!shader || shader.key === undefined) return template;
		return { key: shader.key, place: shader.place ?? 0 };
	}

	/**
	 * Starts to build the pipelines of `list`, a pipeline list of the pipelines that the first frame
	 * of the sketch's last start built (`gpu/early-builds.ts`). Each build starts once its shader is
	 * there, and a create command of the same pipeline takes it. A pipeline that a preloaded feature
	 * builds already is not built again, but moves ahead in the queue. A joined shader's pipelines
	 * build when their command comes, as their failure sends the effects back to a pass each. Where
	 * builds ahead stall the page, nothing starts ahead.
	 */
	buildEarly(list: PipelineList): void {
		this.early?.stop();
		this.late.want(lateCodeOf(list));
		this.early = undefined;
		if (this.stalled()) return;
		this.early = new EarlyBuilds<GPURenderPipeline | GPUComputePipeline>(
			list,
			(op, operands) => {
				if (this.stalled()) return null;
				const template = operands[1] as number;
				const permutation = operands[2] as number;
				if (op === G.OP_CREATE_COMPUTE_PIPELINE) {
					const preloaded = this.preloaded.get(keyOf(op, operands, 0));
					if (preloaded) {
						this.queue.want(preloaded.done);
						return null;
					}
					if (!this.computeReady(template, permutation)) return undefined;
					const descriptor = this.pipelines.compute(template, permutation);
					return this.buildCompute(descriptor, 'early');
				}
				if (this.joins.joined(template)) return null;
				if (!this.templateReady(template, permutation, operands[6] as number)) return undefined;
				return this.buildRender(operands, 0, 'early');
			},
			(name) => this.images.templateOfKey(name.key, name.place),
		);
	}

	/**
	 * Ends the list of the pipelines that the frames up to the first drawn one created, and returns
	 * it, once: that frame has drawn. The builds of the last start's list that no command took
	 * stop.
	 */
	takeListing(): ListedPipelines | undefined {
		this.early?.stop();
		this.early = undefined;
		this.queue.dropEarly();
		this.ahead.clear();
		this.aheadByKey.clear();
		this.firstDrawn = true;
		// Modules prepared for pipelines that did not come are not kept once the first frame has
		// drawn: each live module costs Safari's GPU process memory.
		this.pipelines.releasePrepared();
		return this.listing.take(this.late.asked, (template) => this.listedTemplateOf(template));
	}

	/** The shader modules that the pipelines being built still hold, for tests. */
	get liveModules(): number {
		return this.pipelines.liveModules;
	}

	/**
	 * Gives the pipeline `id` of `table` the build that started for it ahead of its command: at once
	 * when it is built, else when it is. Where that build fails, the command at `a` of `words` builds
	 * the pipeline itself, and meets the error.
	 */
	private adopt<T>(
		table: (T | null | undefined)[],
		id: number,
		early: EarlyBuild<unknown>,
		op: number,
		words: Uint32Array,
		a: number,
	): void {
		const pipeline = early.pipeline as T | undefined;
		if (pipeline) {
			table[id] = pipeline;
			return;
		}
		table[id] = null;
		this.builds++;
		const pending = this.pendingOf(op);
		this.pend(pending, id);
		const operands = words.slice(a, a + 1 + operandsAfterId(op));
		(early.done as Promise<T>).then(
			(built) => {
				this.built(table, pending, id, built);
			},
			() => {
				// A pipeline destroyed while it built needs no second build.
				if (table[id] !== null) {
					this.builds--;
					return;
				}
				this.counts.pipelines--;
				try {
					this.createPipeline(op, operands, 0, true);
					this.builds--;
				} catch (error) {
					pending.delete(id);
					this.failed(error, operands[1] as number, operands[2] as number);
				}
			},
		);
	}

	/**
	 * Makes the skinning pass write normals and tangents as 32-bit floats, as the core's skinned
	 * vertices hold them in the skinning modes that measure 8-bit ones against floats.
	 */
	skinWithFloatDirections(): void {
		this.pipelines.floatSkinnedDirections = true;
	}

	/** True when a compute template's shader is loaded: one that loads on first use, once its file arrives. */
	private computeReady(template: number, permutation: number): boolean {
		// An add-on's compute pass brings its own whole shader, which the sketch sent before the
		// frame that first creates its pipeline. The template is defined once that shader arrives,
		// and until then its pipeline waits.
		const custom = this.images.shaders.get(template);
		if (custom?.kind === 'compute') {
			if (!this.pipelines.has(template)) this.pipelines.defineCustom(template, custom);
			return true;
		}
		if (template >= SHADING_CUSTOM_FIRST) return false;
		const variants = this.pipelines.computeVariants(template, permutation);
		return (
			variants === undefined || (this.moreShaders?.ready(variants, permutation, 'wgsl') ?? true)
		);
	}

	/** Starts to build each parked pipeline whose shader has arrived. */
	private unpark(): void {
		this.unparkEach(this.parked, G.OP_CREATE_RENDER_PIPELINE, (operands) =>
			this.templateReady(operands[1] as number, operands[2] as number, operands[6] as number),
		);
		this.unparkEach(this.parkedCompute, G.OP_CREATE_COMPUTE_PIPELINE, (operands) =>
			this.computeReady(operands[1] as number, operands[2] as number),
		);
	}

	/** Starts to build each pipeline of `parked` that is `ready`, with the command `op`. */
	private unparkEach(
		parked: Uint32Array[],
		op: number,
		ready: (operands: Uint32Array) => boolean,
	): void {
		for (let k = parked.length - 1; k >= 0; k--) {
			const operands = parked[k] as Uint32Array;
			let isReady: boolean;
			try {
				isReady = ready(operands);
			} catch (error) {
				if (!this.unavailable(error, op, operands)) throw error;
				parked.splice(k, 1);
				this.pendingOf(op).delete(operands[0] as number);
				this.builds--;
				continue;
			}
			if (!isReady || (this.holdAhead && this.pendingOf(op).get(operands[0] as number) === true))
				continue;
			parked.splice(k, 1);
			this.builds--;
			this.counts.pipelines--;
			this.createPipeline(op, operands, 0, true);
		}
	}

	/**
	 * Creates the pipeline of a `CreateRenderPipeline` or `CreateComputePipeline` command with its
	 * operands at `a`: in the background when `background` is set, else at once.
	 */
	private createPipeline(op: number, words: Uint32Array, a: number, background: boolean): void {
		this.counts.pipelines++;
		const id = words[a] as number;
		const device = this.device;
		const template = words[a + 1] as number;
		const permutation = words[a + 2] as number;
		const held = (background && this.holdBuilds) || (this.creatingAhead && this.holdAhead);
		if (op === G.OP_CREATE_COMPUTE_PIPELINE) {
			let descriptor: GPUComputePipelineDescriptor;
			try {
				if (held || !this.computeReady(template, permutation)) {
					// Its dispatches do nothing until its shader file arrives and the pipeline builds.
					this.computePipelines[id] = null;
					this.builds++;
					this.pend(this.pendingCompute, id);
					this.parkedCompute.push(words.slice(a, a - 1 + ((words[a - 1] as number) >>> 8)));
					return;
				}
				// A build that started before the command needs no shader module of its own.
				const early = background ? this.takeEarly(op, words, a) : undefined;
				if (early) {
					this.adopt(this.computePipelines, id, early, op, words, a);
					return;
				}
				const ahead = background
					? undefined
					: (this.takeAhead(op, words, a) ?? this.takePreloaded(op, words, a)?.pipeline);
				if (ahead) {
					this.computePipelines[id] = ahead as GPUComputePipeline;
					return;
				}
				descriptor = this.pipelines.compute(template, permutation);
			} catch (error) {
				if (!this.unavailable(error, op, words.subarray(a))) throw error;
				return;
			}
			if (!background) {
				try {
					this.computePipelines[id] = device.createComputePipeline(descriptor);
				} finally {
					this.pipelines.release(descriptor);
				}
				return;
			}
			this.computePipelines[id] = null;
			this.builds++;
			this.pend(this.pendingCompute, id);
			const done = this.buildCompute(descriptor, this.turnOf(this.pendingCompute, id));
			this.noteAhead(this.pendingCompute, id, done);
			done.then(
				(pipeline) => {
					this.built(this.computePipelines, this.pendingCompute, id, pipeline);
				},
				(error: unknown) => {
					this.pendingCompute.delete(id);
					this.failed(error, template, permutation);
				},
			);
			return;
		}
		if (DEV) this.buildVersions?.note(words, a);
		this.lineLists[id] = ((words[a + 6] as number) & G.STATE_LINE_LIST) !== 0;
		try {
			if (held || !this.templateReady(template, permutation, words[a + 6] as number)) {
				// Its draws draw nothing until the shader arrives and the pipeline builds.
				this.renderPipelines[id] = null;
				this.builds++;
				this.pend(this.pendingRender, id);
				// The command's header, before its operands, gives its length in words.
				this.parked.push(words.slice(a, a - 1 + ((words[a - 1] as number) >>> 8)));
				return;
			}
		} catch (error) {
			if (!this.unavailable(error, op, words.subarray(a))) throw error;
			return;
		}
		if (drawsColor(permutation))
			this.colored.set(id, {
				operands: words.slice(a, a + RENDER_PIPELINE_OPERANDS),
				shader: this.colorShader(words, a),
			});
		// A joined shader always builds in the background, so a frame never waits for it and its
		// failure only sends its effects back to a pass each.
		const joined = this.joins.joined(template);
		if (DEV && !joined && this.images.shaders.has(template)) {
			this.customOperands.set(id, words.slice(a, a + RENDER_PIPELINE_OPERANDS));
			this.drawnFrom.set(id, this.pipelines.template(template));
		}
		const early = background && !joined ? this.takeEarly(op, words, a) : undefined;
		if (early) {
			this.adopt(this.renderPipelines, id, early, op, words, a);
			return;
		}
		if (!background && !joined) {
			const ahead = this.takeAhead(op, words, a) as GPURenderPipeline | undefined;
			if (ahead) {
				this.renderPipelines[id] = ahead;
				return;
			}
			const descriptor = this.describedRender(words, a);
			if (descriptor === null) return;
			try {
				this.renderPipelines[id] = device.createRenderPipeline(descriptor);
			} finally {
				this.pipelines.release(descriptor);
			}
			return;
		}
		const descriptor = this.describedRender(words, a);
		if (descriptor === null) return;
		this.renderPipelines[id] = null;
		this.builds++;
		if (!joined) this.pend(this.pendingRender, id);
		let start = 0;
		const done = this.queue.run(
			() => {
				start = performance.now();
				return device.createRenderPipelineAsync(descriptor);
			},
			this.turnOf(this.pendingRender, id),
		);
		this.noteAhead(this.pendingRender, id, done);
		done.then(
			(pipeline) => {
				this.pipelines.release(descriptor);
				if (joined) this.joins.built(template, performance.now() - start);
				if (DEV) this.buildTimes?.note(template, performance.now() - start);
				this.built(this.renderPipelines, this.pendingRender, id, pipeline);
			},
			(error: unknown) => {
				this.pipelines.release(descriptor);
				if (!joined) return this.refusedOnce({ id, template, permutation, descriptor }, error);
				this.builds--;
				if (!this.queue.stopped) this.joins.failed(template, error);
			},
		);
	}

	/**
	 * The render pipeline's descriptor, or null when the loaded shader set lacks its variant, for a
	 * template that draws the scene's meshes or a full-screen pass. Its draws then draw nothing, as
	 * a pipeline that the driver refused twice does. A joined shader's effects fall back to a pass
	 * each.
	 */
	private describedRender(words: Uint32Array, a: number): GPURenderPipelineDescriptor | null {
		const template = words[a + 1] as number;
		try {
			return this.renderDescriptor(words, a);
		} catch (error) {
			if (!(error instanceof MissingVariantError)) throw error;
			this.renderPipelines[words[a] as number] = null;
			const joined = this.joins.joined(template);
			const name = joined
				? JOINED_SHADER
				: this.pipelines.describe(template, words[a + 2] as number);
			reportMissingVariant(name, error.word);
			if (joined) this.joins.failed(template, error);
			else this.lostBuilds.push(words[a] as number);
			return null;
		}
	}

	/**
	 * Reports a shader that is absent or that failed to load, and returns true for either. A word
	 * that the loaded set lacks goes to the page's report, and a file that did not load goes to its
	 * warning. Any other error returns false, and the caller rethrows it as the engine fault it is.
	 */
	private reportUnavailable(error: unknown, name: string): boolean {
		if (error instanceof MissingShaderError) {
			reportMissingVariant(`the ${error.shader} shader`, error.word);
			return true;
		}
		if (error instanceof ShaderLoadError) {
			reportUnavailableShader(name, error.message);
			return true;
		}
		return false;
	}

	/**
	 * Marks the pipeline of a create command as unavailable when its shader is absent or did not
	 * load: its draws or dispatches do nothing, and the engine reports the cause once. A joined
	 * shader's effects fall back to a pass each, and its own warning says so when its file did not
	 * load. Returns false for any other error.
	 */
	private unavailable(error: unknown, op: number, operands: Uint32Array): boolean {
		const compute = op === G.OP_CREATE_COMPUTE_PIPELINE;
		const id = operands[0] as number;
		const template = operands[1] as number;
		const permutation = operands[2] as number;
		const name = compute
			? `compute pass ${template}`
			: this.pipelines.describe(template, permutation);
		const joined = !compute && this.joins.joined(template);
		if (!(joined && error instanceof ShaderLoadError) && !this.reportUnavailable(error, name))
			return false;
		if (compute) this.computePipelines[id] = null;
		else this.renderPipelines[id] = null;
		if (joined) this.joins.failed(template, error);
		else if (!compute) this.lostBuilds.push(id);
		return true;
	}

	/**
	 * Hears that a render pipeline did not build. A pipeline of the scene's objects or of
	 * particles that the GPU's driver refused waits for its retry, and still counts as building. Any other failure, such as
	 * a descriptor that the browser's validation refused, is an engine fault, which the next replay
	 * reports.
	 */
	private refusedOnce(build: RefusedBuild, error: unknown): void {
		// A pipeline destroyed while it built is no loss.
		if (this.renderPipelines[build.id] !== null) this.builds--;
		else if (refusedByDriver(error) && this.pipelines.skipsRefused(build.template))
			this.retries.push(build);
		else {
			this.pendingRender.delete(build.id);
			this.failed(error, build.template, build.permutation);
		}
	}

	/**
	 * Builds the first pipeline that waits for its retry. A second refusal leaves its draws drawing
	 * nothing, so the frames go on without those objects, and the backend reports it.
	 */
	private retryRefused(): void {
		const build = this.retries.shift() as RefusedBuild;
		this.queue
			.run(() => this.device.createRenderPipelineAsync(build.descriptor))
			.then(
				(pipeline) => {
					this.pipelines.release(build.descriptor);
					this.built(this.renderPipelines, this.pendingRender, build.id, pipeline);
				},
				(error: unknown) => {
					this.pipelines.release(build.descriptor);
					this.builds--;
					this.pendingRender.delete(build.id);
					// A pipeline destroyed meanwhile is no loss.
					if (this.renderPipelines[build.id] !== null) return;
					this.lostBuilds.push(build.id);
					const { name, reason, refused } = this.explain(error, build.template, build.permutation);
					this.reportRefused(refusalText(name, reason), refused);
				},
			);
	}

	/** How to build the render pipeline of a `CreateRenderPipeline` command with its operands at `a`. */
	private renderDescriptor(words: Uint32Array, a: number): GPURenderPipelineDescriptor {
		return this.pipelines.render(
			words[a + 1] as number,
			words[a + 2] as number,
			this.format(words[a + 3] as number),
			this.format(words[a + 4] as number),
			words[a + 5] as number,
			words[a + 6] as number,
			words[a + 7] as number,
			(words[a + 8] as number) | 0,
			floatOfBits(words[a + 9] as number),
		);
	}

	private built<T>(
		table: (T | null | undefined)[],
		pending: Map<number, boolean>,
		id: number,
		pipeline: T,
	): void {
		// A pipeline destroyed while it built stays gone.
		if (table[id] === null) table[id] = pipeline;
		pending.delete(id);
		this.builds--;
	}

	/** The map of the pipelines that build for the create command `op`. */
	private pendingOf(op: number): Map<number, boolean> {
		return op === G.OP_CREATE_COMPUTE_PIPELINE ? this.pendingCompute : this.pendingRender;
	}

	/**
	 * Notes that the pipeline `id` of `pending` builds or waits, as built ahead where the list that
	 * creates it builds ahead, or where it was before: a parked or retried pipeline keeps its mark.
	 */
	private pend(pending: Map<number, boolean>, id: number): void {
		pending.set(id, this.creatingAhead || pending.get(id) === true);
	}

	/** The turn of the build of the pipeline `id` of `pending`: a built-ahead one goes last. */
	private turnOf(pending: Map<number, boolean>, id: number): Turn {
		return pending.get(id) === true ? 'ahead' : 'frame';
	}

	/** Keeps the build `done` of the pipeline `id` of `pending` while it counts as built ahead. */
	private noteAhead(pending: Map<number, boolean>, id: number, done: Promise<unknown>): void {
		if (pending.get(id) !== true) return;
		const builds = this.aheadOf(pending);
		builds.set(id, done);
		const forget = () => {
			if (builds.get(id) === done) builds.delete(id);
		};
		done.then(forget, forget);
	}

	/**
	 * Forgets a render pipeline, which the browser frees once nothing holds it. One that waits for
	 * its custom material's shader stops waiting. A pipeline that is gone already, as when a
	 * capture replays a list again, changes nothing.
	 */
	private destroyPipeline(id: number): void {
		const parked = this.parked.findIndex((operands) => operands[0] === id);
		if (parked >= 0) {
			this.parked.splice(parked, 1);
			this.builds--;
		}
		const retry = this.retries.findIndex((build) => build.id === id);
		if (retry >= 0) {
			this.retries.splice(retry, 1);
			this.builds--;
		}
		this.renderPipelines[id] = undefined;
		this.colored.delete(id);
		this.swaps.delete(id);
		this.pendingRender.delete(id);
		this.createdRender.forget(id);
		if (DEV) {
			this.customOperands.delete(id);
			this.drawnFrom.delete(id);
			this.edited.delete(id);
		}
	}

	/**
	 * The name of a pipeline that did not build, and why, for the engine's error. The console gets the
	 * browser's whole text, which the error shortens, but nothing about the builds that end because
	 * the backend stops.
	 */
	private explain(
		error: unknown,
		template: number,
		permutation: number,
	): PipelineFailure & { name: string } {
		const name = this.pipelines.describe(template, permutation);
		if (!this.queue.stopped)
			console.warn(`null3D: the pipeline of ${name} did not build: ${messageOf(error)}`);
		return { name, ...pipelineFailure(error, template) };
	}

	/**
	 * Says that the frames go on without a pipeline. Where the GPU refused a shader of the engine, it
	 * first makes sure that no lost GPU explains it: the recovery then builds the pipeline again.
	 */
	private reportRefused(message: string, shader: boolean): void {
		if (!shader) {
			this.refused?.(message, false);
			return;
		}
		void this.lossState.confirm(new Error(refusedText('', message))).then((lost) => {
			if (lost === undefined) this.refused?.(message, true);
		});
	}

	/**
	 * Hears that a build in the background failed for a shader that no draw list names, such as the
	 * sky's light or the smaller copies of a texture. The first use builds it again, and the browser
	 * then reports a rejected command without the reason.
	 */
	private failedAhead(name: string, error: unknown): void {
		const { reason, refused } = pipelineFailure(error, 0);
		if (refused) this.reportRefused(`${name}: ${reason}`, true);
	}

	/**
	 * Keeps why a pipeline that the frames need did not build, for the next replay: the first failure,
	 * or the first refused shader of the engine, for which the page changes its GPU path.
	 */
	private failed(error: unknown, template: number, permutation: number): void {
		this.builds--;
		const first = this.buildFailure;
		if (first && (first.refused || !pipelineFailure(error, template).refused)) return;
		const { name, reason, refused } = this.explain(error, template, permutation);
		this.buildFailure = {
			refused,
			reason: refused
				? refusedText(name, reason)
				: `a pipeline failed to build, ${name}: ${reason}`,
		};
	}

	/** Has `views` tell the joined writes when the memory grows, as they keep views of it. */
	watchMemory(views: MemoryViews): void {
		this.joined.watchMemory(views);
	}

	/**
	 * Replays the draw list in `words[start, end)`. `floats` views the same memory as `words`, for
	 * float operands; the caller keeps both views and rebuilds them only when engine memory grows.
	 * `memory` is the engine memory that WriteBuffer commands read from. A lost device turns the
	 * call's own validation error into the loss, so the page hears E1302 rather than a raw failure
	 * from whichever command came first.
	 */
	replay(
		words: Uint32Array,
		floats: Float32Array,
		start: number,
		end: number,
		memory: ArrayBufferLike,
		draws = true,
	): void {
		try {
			this.replayCommands(words, floats, start, end, memory, draws);
		} catch (error) {
			const lost = this.lossState.lost;
			if (lost !== undefined) {
				this.logFailedCommand(error, words);
				throw new GpuLostError(lost);
			}
			throw error;
		}
	}

	/**
	 * The reason the device was lost, when a failed command's own error does not prove it by
	 * itself. An error that no loss explains is not a loss, and reaches the caller unchanged.
	 */
	confirmLoss(error: unknown): Promise<string | undefined> {
		return this.lossState.confirm(error);
	}

	/**
	 * Says once which command failed and the values that it was given, with the device's limits, so
	 * a report from a device names what the browser rejected. The replay stops at this command.
	 */
	private logFailedCommand(error: unknown, words: Uint32Array): void {
		if (this.failedCommandLogged) return;
		this.failedCommandLogged = true;
		const word = this.replayWord;
		const a = word + 1;
		const op = this.replayOp;
		const value = (at: number) => words[at] as number;
		let detail: string;
		switch (op) {
			case G.OP_CREATE_TEXTURE:
				detail = `createTexture size ${value(a + 1)}x${value(a + 2)}x${value(a + 3)}, format ${this.format(value(a + 4))}, usage ${value(a + 5)}, samples ${value(a + 6)}, mips ${value(a + 7)}, view dimension ${value(a + 8)}`;
				break;
			case G.OP_CREATE_TEXTURE_VIEW:
			case G.OP_CREATE_BIND_VIEW:
				detail = `createView of texture ${value(a + 1)}, base mip ${value(a + 2)}, base layer ${value(a + 3)}`;
				break;
			case G.OP_CREATE_BUFFER:
				detail = `createBuffer size ${value(a + 1)}, usage ${value(a + 2)}`;
				break;
			case G.OP_WRITE_BUFFER:
				detail = `writeBuffer to buffer ${value(a)}, offset ${value(a + 1)}, source ${value(a + 2)}, size ${value(a + 3)}`;
				break;
			case G.OP_COPY_BUFFER_TO_BUFFER:
				detail = `copyBufferToBuffer from ${value(a)} at ${value(a + 1)} to ${value(a + 2)} at ${value(a + 3)}, size ${value(a + 4)}`;
				break;
			default:
				detail = `command ${op} at word ${word}`;
		}
		const limits = this.device.limits;
		console.error(
			`null3D: the GPU rejected ${detail}. The device reports maxBufferSize ${limits.maxBufferSize}, maxStorageBufferBindingSize ${limits.maxStorageBufferBindingSize}, maxTextureDimension2D ${limits.maxTextureDimension2D}, maxTextureArrayLayers ${limits.maxTextureArrayLayers}: ${messageOf(error)}`,
		);
	}

	private replayCommands(
		words: Uint32Array,
		floats: Float32Array,
		start: number,
		end: number,
		memory: ArrayBufferLike,
		draws = true,
	): void {
		const device = this.device;
		let pass: GPURenderPassEncoder | undefined;
		let computePass: GPUComputePassEncoder | undefined;
		if (this.buildFailure) throw new Error(this.buildFailure.reason);
		// The word after the run of buffer writes that the current write belongs to, its bytes, and
		// whether its pieces go up joined.
		let runEnd = start;
		let runBytes = 0;
		let joining = false;

		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const op = header & 0xff;
			let length = header >>> 8;
			if (length === 0 || i + length > end) throw new Error(`draw list is truncated at word ${i}`);
			const a = i + 1;
			this.replayOp = op;
			this.replayWord = i;
			switch (op) {
				case G.OP_CREATE_BUFFER: {
					// A capture mostly draws a frame again whose buffers exist already: making one
					// again would destroy the buffer that a read is still mapping it from, and the read
					// would fail with the buffer gone. It can also draw a frame that the loop has not
					// drawn yet, whose writes need the longer buffer that the frame makes.
					const held = this.buffers[words[a] as number];
					if (this.canvasTarget && held && held.size >= (words[a + 1] as number)) break;
					this.counts.objects++;
					this.releaseBuffer(words[a] as number);
					// A buffer of indirect draws is also a source of copies: of each draw's arguments
					// where a render pass with several of its draws copies them out
					// (./indirect-arguments.ts), and of the counts that the culling shaders wrote
					// while the page samples (./culled-counts.ts).
					const usage = words[a + 2] as number;
					const gpuUsage = usage & ~G.BUFFER_USAGE_DROP_COUNTED;
					this.buffers[words[a] as number] = device.createBuffer({
						// The browser names the buffer by its label in an error, so the label holds its id.
						label: usage & G.BUFFER_USAGE_DROP_COUNTED ? DROP_COUNTED_LABEL : `buffer ${words[a]}`,
						size: words[a + 1] as number,
						usage:
							gpuUsage & G.BUFFER_USAGE_INDIRECT ? gpuUsage | G.BUFFER_USAGE_COPY_SRC : gpuUsage,
					});
					this.gpuMemory.addBuffers(words[a + 1] as number);
					break;
				}
				case G.OP_WRITE_BUFFER: {
					const target = this.need(this.buffers, words[a] as number, 'buffer');
					const offset = words[a + 1] as number;
					const source = words[a + 2] as number;
					const size = words[a + 3] as number;
					// A staged upload is a copy in the frame's commands, recorded before the next
					// command, while writeBuffer lands before them all. A frame's writes never overlap
					// and come before its passes, so either route leaves the same data. Mid-size
					// uploads take the route that the timings of this device favor.
					// The core splits a long write into pieces of at most one upload block each: a run
					// of writes that follow one another to one buffer, each from the byte where the one
					// before it ended. A run of 4 MiB or more of shorter pieces goes up joined, in
					// writes of at least 4 MiB, which the browser takes quickly (./joined-writes.ts).
					if (i >= runEnd) {
						runBytes = size;
						let longest = size;
						for (
							runEnd = i + length;
							runEnd + length <= end &&
							words[runEnd] === header &&
							words[runEnd + 1] === words[a] &&
							words[runEnd + 2] === offset + runBytes;
							runEnd += length
						) {
							const piece = words[runEnd + 4] as number;
							runBytes += piece;
							longest = Math.max(longest, piece);
						}
						joining =
							runEnd > i + length && runBytes >= JOINED_WRITE_BYTES && longest < JOINED_WRITE_BYTES;
						if (joining) this.joined.begin(target, offset, runBytes);
					}
					if (joining) {
						this.joined.add(device.queue, memory, source, size);
						this.counts.uploadBytes += size;
						break;
					}
					const covered = UploadRoutes.covers(size);
					const timed = covered && this.routes.timing;
					let staged = false;
					let start = timed ? performance.now() : 0;
					if (covered && !pass && !computePass && this.routes.takesRing(size)) {
						staged = this.staging.write(target, offset, memory, source, size);
						if (staged && timed) this.routes.wroteToRing(size, performance.now() - start);
						else if (timed) start = performance.now();
					}
					if (staged) this.counts.stagedBytes += size;
					else {
						device.queue.writeBuffer(target, offset, memory, source, size);
						if (timed) this.routes.wroteDirect(size, performance.now() - start);
					}
					this.counts.uploadBytes += size;
					break;
				}
				case G.OP_DESTROY_BUFFER:
					this.releaseBuffer(words[a] as number);
					break;
				case G.OP_CREATE_TEXTURE:
					this.counts.objects++;
					this.createTexture(words, a);
					break;
				case G.OP_CREATE_TEXTURE_VIEW:
					this.counts.objects++;
					this.createView(words, a);
					break;
				case G.OP_CREATE_BIND_VIEW:
					this.counts.objects++;
					this.createBindView(words, a);
					break;
				case G.OP_CLEAR_TEXTURE:
					this.clearTexture(words, a);
					break;
				case G.OP_WRITE_TEXTURE: {
					// A texel write lands when the queue receives it, as writeBuffer does, before the
					// commands recorded since the last submit. WebGPU counts a compressed write in
					// whole blocks, which may reach past a small mip level's edge.
					const copy = this.copy;
					const id = words[a] as number;
					const block = G.FORMAT_BLOCK_SIZE[this.formats[id] as number] ?? 1;
					const blocksWide = Math.ceil((words[a + 5] as number) / block);
					const blocksHigh = Math.ceil((words[a + 6] as number) / block);
					copy.setDestination(this.need(this.textures, id, 'texture'), words, a);
					copy.setSize(blocksWide * block, blocksHigh * block, words[a + 7] as number);
					copy.setLayout(words[a + 8] as number, blocksWide * this.blockBytes(id), blocksHigh);
					device.queue.writeTexture(copy.destination, memory, copy.layout, copy.size);
					this.counts.uploadBytes += words[a + 9] as number;
					break;
				}
				case G.OP_UPLOAD_IMAGE: {
					const copy = this.copy;
					const id = words[a] as number;
					const imageId = words[a + 7] as number;
					const flags = words[a + 8] as number;
					const image = this.images.need(imageId);
					const width = words[a + 5] as number;
					const height = words[a + 6] as number;
					copy.setDestination(this.need(this.textures, id, 'texture'), words, a);
					copy.destination.premultipliedAlpha = (flags & G.UPLOAD_PREMULTIPLIED_ALPHA) !== 0;
					copy.setImage(image, words[a + 9] as number, words[a + 10] as number);
					copy.setSize(width, height, 1);
					device.queue.copyExternalImageToTexture(copy.image, copy.destination, copy.size);
					this.counts.uploadBytes += width * height * this.blockBytes(id);
					if (flags & G.UPLOAD_RELEASE) this.images.release(imageId);
					break;
				}
				case G.OP_RELEASE_IMAGE:
					this.images.release(words[a] as number);
					break;
				case G.OP_DESTROY_PIPELINE:
					this.destroyPipeline(words[a] as number);
					break;
				case G.OP_GENERATE_TEXTURE:
				case G.OP_SKY_MAP_STEP:
					this.generateTexture(op, words, floats, a);
					break;
				case G.OP_PROBE_FILTER:
					// A load-only frame skips the capture's draws, so the faces hold the clear color. Filtering
					// them would replace the probe's map with the background, so the map keeps its last capture.
					if (draws) this.filterProbe(words, a);
					break;
				case G.OP_GENERATE_MIPMAPS:
					this.generateMipmaps(words[a] as number, words[a + 1] as number);
					break;
				case G.OP_COPY_INTO_IMAGE:
					this.copyIntoImage(words, a);
					break;
				case G.OP_COPY_TEXTURE_TO_TEXTURE:
					this.copyTexture(words, a);
					break;
				// A capture replays a frame that the loop replayed already, whose reads would land twice.
				case G.OP_COPY_TEXTURE_TO_BUFFER: {
					if (this.canvasTarget) break;
					const copy = this.copy;
					const source = this.need(this.textures, words[a] as number, 'texture');
					const buffer = this.need(this.buffers, words[a + 5] as number, 'buffer');
					copy.setSource(source, words, a);
					this.commandEncoder().copyTextureToBuffer(
						copy.source,
						{
							buffer,
							offset: words[a + 6] as number,
							bytesPerRow: words[a + 7] as number,
							rowsPerImage: words[a + 8] as number,
						},
						{
							width: words[a + 9] as number,
							height: words[a + 10] as number,
							depthOrArrayLayers: 1,
						},
					);
					break;
				}
				case G.OP_CREATE_SAMPLER:
					this.counts.objects++;
					this.createSampler(words, floats, a);
					break;
				case G.OP_RESIZE_CANVAS: {
					const canvas = this.context?.canvas;
					const width = words[a] as number;
					const height = words[a + 1] as number;
					if (canvas && (canvas.width !== width || canvas.height !== height)) {
						canvas.width = width;
						canvas.height = height;
					}
					break;
				}
				case G.OP_DESTROY_TEXTURE:
					this.releaseTexture(words[a] as number);
					break;
				case G.OP_CREATE_RENDER_PIPELINE:
				case G.OP_CREATE_COMPUTE_PIPELINE:
					// A list that creates a pipeline after other commands builds it at once.
					this.listing.add(op, words, a);
					if (this.createdAhead(op, words, a)) break;
					this.creatingAhead = this.listAhead;
					try {
						this.createPipeline(op, words, a, false);
					} finally {
						this.creatingAhead = false;
					}
					break;
				case G.OP_CREATE_BIND_GROUP:
					this.counts.objects++;
					this.createBindGroup(words, a);
					break;
				case G.OP_CLEAR_BUFFER:
					this.commandEncoder().clearBuffer(
						this.need(this.buffers, words[a] as number, 'buffer'),
						words[a + 1] as number,
						words[a + 2] as number,
					);
					break;
				case G.OP_BEGIN_RENDER_PASS: {
					const flags = words[a + 8] as number;
					const setup = this.renderPass;
					setup.setColor(
						this.colorView(words[a] as number, words[a + 1] as number),
						this.targetView(words[a + 1] as number),
						(flags & G.PASS_CLEAR_COLOR) !== 0,
						(flags & G.PASS_STORE_COLOR) !== 0,
						floats,
						a + 3,
					);
					// The weighted layer's pass names a second color target after the flags, then
					// its label and its scope. A pass without a second target leaves its word out,
					// so the command is shorter.
					const second = length > 12 ? (words[a + 9] as number) : G.NO_TARGET;
					setup.setSecondColor(second === G.NO_TARGET ? undefined : this.targetView(second));
					setup.setDepth(
						this.targetView(words[a + 2] as number),
						(flags & G.PASS_CLEAR_DEPTH) !== 0,
						(flags & G.PASS_STORE_DEPTH) !== 0,
						floats,
						a + 7,
					);
					setup.setTimestampWrites(
						this.timer?.passWrites(true, passLabel(a, length, words), passScope(a, length, words)),
					);
					this.indirect.begin(words, i + length, end, this.bundles, this.buffers, this.openEncoder);
					pass = this.commandEncoder().beginRenderPass(setup.descriptor);
					this.skipDraws = false;
					break;
				}
				case G.OP_SET_VIEWPORT:
					pass?.setViewport(
						words[a] as number,
						words[a + 1] as number,
						words[a + 2] as number,
						words[a + 3] as number,
						floats[a + 4] as number,
						floats[a + 5] as number,
					);
					break;
				case G.OP_SET_SCISSOR:
					pass?.setScissorRect(
						words[a] as number,
						words[a + 1] as number,
						words[a + 2] as number,
						words[a + 3] as number,
					);
					break;
				case G.OP_SET_BIND_GROUP:
					if (computePass) this.setBindGroup(computePass, words, a);
					else if (pass) this.setBindGroup(pass, words, a);
					break;
				case G.OP_SET_PIPELINE:
				case G.OP_SET_VERTEX_BUFFER:
				case G.OP_SET_INDEX_BUFFER:
				case G.OP_DRAW:
				case G.OP_DRAW_INDEXED:
				case G.OP_DRAW_INDEXED_INDIRECT:
					if (pass) this.passCommand(op, words, a, pass, draws);
					break;
				case G.OP_EXECUTE_BUNDLES:
					for (let k = 0; draws && pass && k < (words[a] as number); k++)
						this.replayBundle(
							this.need(this.bundles, words[a + 1 + k] as number, 'bundle'),
							pass,
							draws,
						);
					break;
				case G.OP_END_RENDER_PASS:
					pass?.end();
					pass = undefined;
					break;
				case G.OP_BEGIN_BUNDLE: {
					// The commands up to the bundle's end are kept to replay, and not carried out now.
					const first = i + length;
					let last = first;
					while (last < end && ((words[last] as number) & 0xff) !== G.OP_END_BUNDLE) {
						const size = (words[last] as number) >>> 8;
						if (size === 0) break;
						last += size;
					}
					if (last >= end) throw new Error(`the bundle at word ${i} has no end`);
					this.keepBundle(words[a] as number, words, first, last);
					length = last - i + ((words[last] as number) >>> 8);
					break;
				}
				case G.OP_BEGIN_COMPUTE_PASS:
					// The pass names its label, then its scope.
					this.computePass.timestampWrites = this.timer?.passWrites(
						false,
						length > 0 ? (words[a] as number) : 0,
						length > 1 ? (words[a + 1] as number) : 0,
					);
					computePass = this.commandEncoder().beginComputePass(this.computePass);
					this.skipDispatches = false;
					break;
				case G.OP_SET_COMPUTE_PIPELINE: {
					const pipeline = this.need(this.computePipelines, words[a] as number, 'compute pipeline');
					this.skipDispatches = pipeline === null;
					if (pipeline) computePass?.setPipeline(pipeline);
					break;
				}
				case G.OP_DISPATCH:
					if (!draws || this.skipDispatches) break;
					this.counts.dispatches++;
					computePass?.dispatchWorkgroups(
						words[a] as number,
						words[a + 1] as number,
						words[a + 2] as number,
					);
					break;
				case G.OP_END_COMPUTE_PASS:
					computePass?.end();
					computePass = undefined;
					break;
				case G.OP_COPY_BUFFER_TO_BUFFER: {
					const target = this.need(this.buffers, words[a + 2] as number, 'buffer');
					// A capture replays a frame that the loop replayed already, and skips its reads. A
					// copy into a buffer that a read maps would reach it while the first replay's map
					// may still be under way, which the device refuses.
					if (this.canvasTarget && (target.usage & GPUBufferUsage.MAP_READ) !== 0) break;
					this.commandEncoder().copyBufferToBuffer(
						this.need(this.buffers, words[a] as number, 'buffer'),
						words[a + 1] as number,
						target,
						words[a + 3] as number,
						words[a + 4] as number,
					);
					break;
				}
				case G.OP_READ_BUFFER:
					if (this.canvasTarget) break;
					this.reads.add(
						this.need(this.buffers, words[a] as number, 'buffer'),
						words[a + 1] as number,
						words[a + 2] as number,
						words[a + 3] as number,
						words[a + 4] as number,
					);
					break;
				case G.OP_SUBMIT:
					this.submit();
					break;
				default:
					throw new Error(`unknown draw list command ${op} at word ${i}`);
			}
			i += length;
		}
		this.submit();
		// A list that destroyed a texture and recorded no command still lets the device free it.
		if (this.retiredTextures.length > 0) this.destroyRetiredTextures();
		this.reads.start(this.readSink);
		this.staging.endFrame();
	}

	/**
	 * Makes a bind group and keeps what it names. A data texture is made again on the same id when
	 * the scene grows, so a group that names it is made again, from these words, before its next
	 * set. The words are copied, because the draw list's memory is used again, into a buffer that
	 * the group keeps, so a group that a frame makes again allocates nothing.
	 */
	private createBindGroup(words: Uint32Array, a: number): void {
		const id = words[a] as number;
		const length = 3 + 5 * (words[a + 2] as number);
		let kept = this.bindGroupWords[id];
		if (kept === undefined || kept.length !== length) {
			kept = new Uint32Array(length);
			this.bindGroupWords[id] = kept;
		}
		// A loop, not subarray: a view of the draw list would be one allocation for every group that
		// a frame makes again.
		for (let k = 0; k < length; k++) kept[k] = words[a + k] as number;
		this.bindGroups[id] = this.makeBindGroup(kept, 0);
		this.bindGroupEpoch[id] = this.textureEpoch;
	}

	/** Makes a bind group's native object from the words that name its resources, at `a`. */
	private makeBindGroup(words: Uint32Array, a: number): GPUBindGroup {
		const layout = this.pipelines.layout(words[a + 1] as number);
		const entries: GPUBindGroupEntry[] = [];
		for (let e = 0, at = a + 3; e < (words[a + 2] as number); e++, at += 5) {
			const kind = words[at + 1] as number;
			const id = words[at + 2] as number;
			const size = words[at + 4] as number;
			let resource: GPUBindingResource;
			if (kind === G.RESOURCE_BUFFER)
				resource = {
					buffer: this.need(this.buffers, id, 'buffer'),
					offset: words[at + 3] as number,
					size: size === 0 ? undefined : size,
				};
			else if (kind === G.RESOURCE_TEXTURE)
				resource = this.need(this.bindingViews, id, 'bound texture');
			else if (kind === G.RESOURCE_SAMPLER) resource = this.need(this.samplers, id, 'sampler');
			else throw new Error(`unknown bind group resource kind ${kind}`);
			entries.push({ binding: words[at] as number, resource });
		}
		return this.device.createBindGroup({ layout, entries });
	}

	/** Sets a bind group on a pass. The dynamic offsets are read straight from the draw list. */
	private setBindGroup(pass: GPUBindingCommandsMixin, words: Uint32Array, a: number): void {
		const id = words[a + 1] as number;
		// A texture that a group names was made again on its id, so the group takes its new view.
		if (this.bindGroupEpoch[id] !== this.textureEpoch) {
			const kept = this.bindGroupWords[id];
			if (kept !== undefined) {
				this.bindGroups[id] = this.makeBindGroup(kept, 0);
				this.bindGroupEpoch[id] = this.textureEpoch;
			}
		}
		pass.setBindGroup(
			words[a] as number,
			this.need(this.bindGroups, id, 'bind group'),
			words,
			a + 3,
			words[a + 2] as number,
		);
	}

	/**
	 * Carries out a command that sets render pass state or draws, with its operands at `a`, and
	 * returns false for any other command. Draw lists and recorded bundles share it.
	 */
	private passCommand(
		op: number,
		words: Uint32Array,
		a: number,
		pass: GPURenderPassEncoder,
		draws = true,
	): boolean {
		switch (op) {
			case G.OP_SET_PIPELINE: {
				const id = words[a] as number;
				const pipeline = this.need(this.renderPipelines, id, 'render pipeline');
				// A depth draw names the pipeline that shades its surface, and waits for it too: depth
				// with no color would hide what lies behind the object and leave a hole.
				const waits = (words[a - 1] as number) >>> 8 > 2 ? (words[a + 1] as number) : id;
				this.skipDraws = !pipeline || !this.renderPipelines[waits];
				this.lines = this.lineLists[id] === true;
				if (pipeline) pass.setPipeline(pipeline);
				return true;
			}
			case G.OP_SET_BIND_GROUP:
				this.setBindGroup(pass, words, a);
				return true;
			// A size of 0 binds the rest of the buffer. The browser compiles each call for the kinds of
			// argument it has seen, and throws the compiled code away when a number turns undefined,
			// so the size goes to a call of its own.
			case G.OP_SET_VERTEX_BUFFER: {
				const slot = words[a] as number;
				const buffer = this.need(this.buffers, words[a + 1] as number, 'buffer');
				const offset = words[a + 2] as number;
				const size = words[a + 3] as number;
				if (size === 0) pass.setVertexBuffer(slot, buffer, offset);
				else pass.setVertexBuffer(slot, buffer, offset, size);
				return true;
			}
			case G.OP_SET_INDEX_BUFFER: {
				const buffer = this.need(this.buffers, words[a] as number, 'buffer');
				const format = words[a + 1] === G.INDEX_FORMAT_UINT32 ? 'uint32' : 'uint16';
				const offset = words[a + 2] as number;
				const size = words[a + 3] as number;
				if (size === 0) pass.setIndexBuffer(buffer, format, offset);
				else pass.setIndexBuffer(buffer, format, offset, size);
				return true;
			}
			case G.OP_DRAW:
				if (!draws) return true;
				if (this.skipDraws) return this.skipDraw();
				this.countDraw(words[a] as number, words[a + 1] as number);
				pass.draw(
					words[a] as number,
					words[a + 1] as number,
					words[a + 2] as number,
					words[a + 3] as number,
				);
				return true;
			case G.OP_DRAW_INDEXED:
				if (!draws) return true;
				if (this.skipDraws) return this.skipDraw();
				this.countDraw(words[a] as number, words[a + 1] as number);
				pass.drawIndexed(
					words[a] as number,
					words[a + 1] as number,
					words[a + 2] as number,
					(words[a + 3] as number) | 0,
					words[a + 4] as number,
				);
				return true;
			case G.OP_DRAW_INDEXED_INDIRECT: {
				const id = words[a] as number;
				const offset = words[a + 1] as number;
				// Every indirect draw of the pass takes its copy, in order, also one that does not draw.
				const copy = this.indirect.take(id, offset);
				if (!draws) return true;
				if (this.skipDraws) return this.skipDraw();
				this.counts.drawCalls++;
				const buffer = this.need(this.buffers, id, 'buffer');
				if (this.culled) this.culled.note(buffer, offset, this.lines);
				else this.culledDrawn = true;
				if (copy) pass.drawIndexedIndirect(copy, 0);
				else pass.drawIndexedIndirect(buffer, offset);
				return true;
			}
			default:
				return false;
		}
	}

	/** Counts a draw that its pipeline's build keeps from drawing, and reports the command as handled. */
	private skipDraw(): true {
		this.counts.skippedDraws++;
		return true;
	}

	/**
	 * Keeps the commands in `words[first, last)` as the bundle of an id. A bundle recorded again
	 * reuses its array, so a turning camera, which records bundles in most frames, makes no garbage.
	 */
	private keepBundle(id: number, words: Uint32Array, first: number, last: number): void {
		const length = last - first;
		let kept = this.bundles[id];
		if (!kept || kept.length < length) {
			// A bundle that grew leaves room, so one that grows a little each time stays in its array.
			kept = new Uint32Array(kept ? length + (length >>> 1) : length);
			this.bundles[id] = kept;
		}
		for (let i = 0; i < length; i++) kept[i] = words[first + i] as number;
		if (length < kept.length) kept[length] = 0;
	}

	/** Replays a recorded bundle's commands into the render pass, as `passCommand` describes. */
	private replayBundle(commands: Uint32Array, pass: GPURenderPassEncoder, draws = true): void {
		for (let i = 0; i < commands.length; ) {
			const header = commands[i] as number;
			if (header >>> 8 === 0) break;
			if (!this.passCommand(header & 0xff, commands, i + 1, pass, draws))
				throw new Error(`a bundle holds command ${header & 0xff}, which only a pass can run`);
			i += header >>> 8;
		}
	}

	/** A buffer by id, for readback in tests. */
	buffer(id: number): GPUBuffer | undefined {
		return this.buffers[id];
	}

	/** Destroys a buffer that the backend made, and takes its bytes off the memory total. */
	private destroyBuffer(buffer: GPUBuffer): void {
		// WebKit gives a destroyed buffer no size, so its bytes come off first.
		this.gpuMemory.addBuffers(-buffer.size);
		buffer.destroy();
	}

	/** Destroys the draw list's buffer of an id, where there is one. */
	private releaseBuffer(id: number): void {
		const buffer = this.buffers[id];
		if (!buffer) return;
		this.reads.drop(buffer);
		this.destroyBuffer(buffer);
		this.buffers[id] = undefined;
	}

	destroy(): void {
		this.early?.stop();
		this.early = undefined;
		this.queue.stop();
		for (let id = 0; id < this.buffers.length; id++) this.releaseBuffer(id);
		for (let id = 0; id < this.textures.length; id++) this.releaseTexture(id);
		this.bindGroupWords.length = 0;
		this.bindGroupEpoch.length = 0;
		this.droppedBindings.length = 0;
		this.textureEpoch = 0;
		this.endCapture();
		if (this.ownsImages) this.images.clear();
		this.staging.destroy();
		this.joined.destroy();
		this.indirect.destroy();
		if (this.copyBuffer) this.destroyBuffer(this.copyBuffer);
		this.copyBuffer = undefined;
		this.destroyRetired();
		// The device goes with the backend, so its queue reports nothing more to wait for.
		for (const entry of this.retiredTextures) {
			entry.texture.destroy();
			this.gpuMemory.addTextures(-entry.bytes);
		}
		for (const entry of this.retiringTextures) {
			entry.texture.destroy();
			this.gpuMemory.addTextures(-entry.bytes);
		}
		this.retiredTextures.length = 0;
		this.retiringTextures.length = 0;
	}
}
