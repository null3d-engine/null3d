// The WebGL2 backend: owns every GL object in tables indexed by the core's resource ids, and
// replays binary draw lists into WebGL2 calls. A state cache skips calls that would set what is
// already set. The replay loop reads 32-bit words from views on engine memory, uploads straight
// from them, and allocates nothing per command, except when a command creates a GL object. Where
// WebGL refuses views on shared memory, uploads first copy their words out of it into a staging
// buffer.
//
// A texture's first write goes straight into it. Later writes into a data texture of 32-bit
// values, which may land in a texture that the GPU still reads for an earlier frame, go through a
// pixel unpack buffer, so the GPU copies them in order with its other work (`texture-rewrites.ts`).
// A direct write there makes Safari wait until the GPU has finished every frame that reads the
// texture. Color textures keep direct writes: through an unpack buffer, Chrome on a Mac stored sRGB
// texels brighter.
//
// GL counts rows from the bottom, and the engine keeps GL's row order in what a render pass draws.
// The backend flips viewport and scissor rectangles, which the draw list gives from the top, so each
// covers the same part of the image as on WebGPU. Writes, uploads and copies address texels as
// stored, the same on both paths.
//
// Draw lists give depth as WebGPU's reversed depth. The backend draws it in its depth mode, and
// turns clear values and viewport depth ranges around for standard depth.

import { messageOf } from '../../errors/message';
import * as G from '../../generated/gpu';
import type { DeviceShaders, FirstUseShaders, ShaderVariants } from '../../generated/shaders';
import type { DepthMode } from '../../page/switches';
import { DEV } from '../../shared/dev';
import { ImageTable } from '../../shared/images';
import type { MemoryViews, ViewHolder } from '../../shared/memory-views';
import { AheadWaits } from '../ahead-waits';
import { newBuildTimes, newBuildVersions } from '../build-times';
import { type DeviceShaderSet, NEW_WGSL_REFUSED } from '../device-shaders';
import { EarlyBuilds, type ListedPipelines, listsSoftSun, PipelineListing } from '../early-builds';
import { JOINED_SHADER, JoinedBuilds } from '../effect-join';
import {
	CLOUD_FIELD_WORD,
	CLOUD_STEPS_WORD,
	LAYER_WORD,
	LIGHT_BUFFER_WORD,
} from '../environment-words';
import { floatOfBits } from '../float-bits';
import { GpuMemory, textureBytes } from '../memory';
import { pipelineName } from '../pipeline-name';
import type { ReadSink } from '../readback';
import { STUCK_BUILD_MS } from '../running-builds';
import { ShaderLoadError } from '../shader-load-error';
import { readsSun, SOFT_REFUSED, SunJoin } from '../sun-join';
import {
	MissingVariantError,
	reportMissingVariant,
	reportUnavailableShader,
	variantFor,
} from '../variants';
import {
	forEachFallbackAttribute,
	forEachVertexAttribute,
	isNormalized,
	takesJoints,
	type VertexAttribute,
	vertexStride,
} from '../vertex-format';
import type { ProgramTimes } from './call-timing';
import { type DepthSetup, setDepthMode } from './depth';
import type { CubeGenerator } from './environment';
import type { Generators, ProbeTexture } from './probes';
import {
	buildPermutation,
	createProgram,
	customTemplate,
	engineTemplates,
	type GlslTemplate,
	LinkFailure,
	linkLogs,
	MIN_UNIFORM_BLOCK_SLOTS,
	metalFault,
	mipmapTemplate,
	type Pipeline,
	type Program,
	type ProgramHost,
	ProgramQueue,
	type ProgramRole,
	prepareProgram,
	programHost,
	programKey,
	programRole,
	refusedProgram,
	relink,
	slotOf,
	startProgram,
	UPLOAD_UNIT,
} from './programs';
import { TextureRewrites } from './texture-rewrites';

/** The unit that the mip level shader samples: its source texture's group 0, binding 0. */
const MIP_UNIT = 0;
/** The key of the mip level program among the programs of pipelines. */
const MIP_PROGRAM = 'mipmap';
/** The key of the program that copies a layer texel by texel. */
const COPY_PROGRAM = 'mipmap copy';
/** The key of the program that draws a texture into a corner of another at a size of its own. */
const SCALE_PROGRAM = 'mipmap scale';

/**
 * Bits of the scale draw's instance that hold the texels across the destination: a light's image
 * takes at most 512, so they fit in ten. The source's layer sits above them. The mipmap shader's
 * scale pipeline reads both.
 */
const SCALE_SIZE_BITS = 10;

// Attachment names, for invalidating what a pass does not store.
const COLOR_ATTACHMENT0 = 0x8ce0;
const DEPTH_ATTACHMENT = 0x8d00;
const DISCARD_COLOR = [COLOR_ATTACHMENT0];
const DISCARD_DEPTH = [DEPTH_ATTACHMENT];
/** The second color attachment, which only the weighted layer's pass draws into. */
const COLOR_ATTACHMENT1 = 0x8ce1;
/** The draw buffers of a framebuffer with two color targets. */
const TWO_DRAW_BUFFERS = [COLOR_ATTACHMENT0, COLOR_ATTACHMENT1];
/** The draw buffer of a pass that draws into depth alone. */
const NO_DRAW_BUFFERS = [0];
const DISCARD_BOTH = [COLOR_ATTACHMENT0, DEPTH_ATTACHMENT];
/**
 * The time in ms after which one step of the queue of a context without background compiles
 * starts no further compile.
 */
const QUEUED_COMPILE_BUDGET_MS = 4;
/**
 * The same while frames are held, as during a warm-up or a held frame: the compiles then run back
 * to back, and the thread still answers its messages between steps.
 */
const HELD_COMPILE_BUDGET_MS = 100;
/**
 * How long in ms after the queue's last step, with no list replayed since, the frames count as
 * held. It is longer than the time from a step to the replay of the frame that follows it.
 */
const HELD_AFTER_MS = 100;
/** The color that a cleared texture's layer takes: black, fully transparent. */
const CLEAR_ZERO = new Float32Array([0, 0, 0, 0]);
/** GL's `BACK`, the faces that a context culls until it is told otherwise. */
const CULL_BACK = 0x0405;
/** GL's `TRIANGLES`, the mode of every pipeline that does not draw lines. */
const TRIANGLES = 0x0004;
/**
 * Features whose builds vary in every material bit, tens of programs for each device. A scene's
 * materials draw with a few of them, so a preload compiles none, and `scene.warmUp()` builds those.
 */
const WARM_UP_FEATURES: ReadonlySet<string> = new Set(['skinning', 'morph']);

/** Where drawing into the canvas goes during a capture: an offscreen stand-in of the same size. */
export interface CanvasTarget {
	framebuffer: WebGLFramebuffer;
	width: number;
	height: number;
}

interface GlBuffer {
	buffer: WebGLBuffer;
	size: number;
	/** Counts the writes into the buffer, each of which leaves its texture copies out of date. */
	writes: number;
	/** Texture copies of ranges of the buffer (see `copyOfBlock`). */
	copies: BlockCopy[] | null;
}

/** A texture that holds a uniform buffer range, one `RGBA32UI` texel per 16 bytes, in one row. */
interface BlockCopy {
	texture: WebGLTexture;
	/** The range's start in the buffer. */
	offset: number;
	width: number;
	/** The buffer's write count when the texture last took the range's bytes. */
	writes: number;
}

/** A `ReadBuffer` whose bytes wait for the GPU to run the commands before it. */
interface PendingRead {
	/** The buffer's id in the draw list. */
	buffer: number;
	offset: number;
	size: number;
	/** Where the bytes land in engine memory, and the control slot that then rises. */
	destination: number;
	slot: number;
	/** The fence that signals once the GPU has run the commands before the read. */
	fence: WebGLSync | null;
}

/** How GL stores a texture format, and how texels of it upload. */
interface GlFormat {
	/** The draw list's code of the format. */
	readonly code: number;
	/** The sized internal format. */
	readonly internal: number;
	/** The format and type of uploaded texels: bytes of blocks for a compressed format. */
	readonly format: number;
	readonly type: number;
	/** Bytes of one block of texels: one texel unless the format is compressed. */
	readonly bytes: number;
	/** Texels on each side of a block: more than 1 for a compressed format. */
	readonly block: number;
	/** Where a render target of the format attaches to a framebuffer. */
	readonly attachment: number;
}

/**
 * A texture, a render target that WebGL2 keeps in a renderbuffer, or a view of one mip level and
 * one layer of a texture. Its size is the size of the level that it draws into. A multisampled
 * depth target that shaders read has both: passes draw into the renderbuffer, and bind groups
 * read the texture, a copy of one sample that each render pass that stores the depth updates.
 */
interface GlTexture {
	readonly texture: WebGLTexture | null;
	readonly renderbuffer: WebGLRenderbuffer | null;
	/**
	 * `TEXTURE_2D`, `TEXTURE_2D_ARRAY`, `TEXTURE_CUBE_MAP` or `TEXTURE_3D` for a texture or a view,
	 * and 0 for a renderbuffer.
	 */
	readonly target: number;
	readonly width: number;
	readonly height: number;
	readonly format: GlFormat;
	/** The mip levels of the texture. */
	readonly mips: number;
	/** True when GL's own `generateMipmap` makes its levels: see `linearMips`. */
	readonly nativeMips: boolean;
	/** The mip level and the layer that a render pass draws into. */
	readonly level: number;
	readonly layer: number;
	/** True for a view, which shares its texture and never deletes it. */
	readonly view: boolean;
	/** The GPU bytes of the texture and the renderbuffer, or 0 for a view. */
	readonly bytes: number;
	/** True once a write has gone into the texture, so later writes go through an unpack buffer. */
	written: boolean;
	/**
	 * The framebuffer of passes that draw into this color target with a depth target, and that
	 * depth target.
	 */
	framebuffer: WebGLFramebuffer | null;
	framebufferDepth: GlTexture | null;
	/**
	 * A framebuffer with only this target in it: for passes that draw into it without depth, passes
	 * that draw depth only, and resolves.
	 */
	soloFramebuffer: WebGLFramebuffer | null;
	/** The framebuffer of the one-sample copy of a multisampled depth target that shaders read. */
	copyFramebuffer: WebGLFramebuffer | null;
	/**
	 * The framebuffer of passes that draw into this color target and a second one, as the weighted
	 * layer's pass draws into its two sums, with the second target and the depth target.
	 */
	pairFramebuffer: WebGLFramebuffer | null;
	pairSecond: GlTexture | null;
	pairDepth: GlTexture | null;
}

interface BindEntry {
	binding: number;
	kind: number;
	resource: number;
	offset: number;
	size: number;
}

/** A vertex page's vertex array object, and the buffers and vertex format it was made for. */
interface VertexArray {
	vao: WebGLVertexArrayObject;
	vertices: WebGLBuffer;
	indices: WebGLBuffer;
	format: number;
}

/** The vertex array of a buffer that a template's own layout describes, and what it was made for. */
interface LayoutArray {
	vao: WebGLVertexArrayObject;
	vertices: WebGLBuffer;
	layout: GPUVertexBufferLayout;
}

/** GL's size, type and normalization of a WebGPU vertex format that the backend reads. */
function glAttribute(
	gl: WebGL2RenderingContext,
	format: GPUVertexFormat,
): [number, number, boolean] {
	switch (format) {
		case 'uint32':
			return [1, gl.UNSIGNED_INT, false];
		case 'float32x2':
			return [2, gl.FLOAT, false];
		case 'float32x3':
			return [3, gl.FLOAT, false];
		case 'float32x4':
			return [4, gl.FLOAT, false];
		case 'unorm8x4':
			return [4, gl.UNSIGNED_BYTE, true];
		default:
			throw new Error(`the WebGL2 backend reads no vertex format ${format}`);
	}
}

/** GL's types of vertex attribute values. */
const GL_FLOAT = 0x1406;
const GL_BYTE = 0x1400;
const GL_UNSIGNED_BYTE = 0x1401;
const GL_SHORT = 0x1402;
const GL_UNSIGNED_SHORT = 0x1403;

/** GL's type of each vertex attribute type's values, by code. */
const GL_VERTEX_TYPES: Readonly<Record<number, number>> = {
	[G.VERTEX_TYPE_F32]: GL_FLOAT,
	[G.VERTEX_TYPE_UNORM8]: GL_UNSIGNED_BYTE,
	[G.VERTEX_TYPE_SNORM8]: GL_BYTE,
	[G.VERTEX_TYPE_UNORM16]: GL_UNSIGNED_SHORT,
	[G.VERTEX_TYPE_SNORM16]: GL_SHORT,
	[G.VERTEX_TYPE_UINT8]: GL_UNSIGNED_BYTE,
	[G.VERTEX_TYPE_SINT8]: GL_BYTE,
	[G.VERTEX_TYPE_UINT16]: GL_UNSIGNED_SHORT,
	[G.VERTEX_TYPE_SINT16]: GL_SHORT,
};

/** The provoking vertex extension, which the DOM types may lack. */
interface ProvokingVertex {
	readonly FIRST_VERTEX_CONVENTION_WEBGL: number;
	provokingVertexWEBGL(convention: number): void;
}

/**
 * Makes each primitive's flat values come from its first vertex, where the device has
 * `WEBGL_provoking_vertex`. The shaders' flat values come from WGSL's `@interpolate(flat, either)`,
 * so any vertex of a primitive may give them. GLSL's default is the last vertex, which Metal does not
 * have, so ANGLE on Metal rewrites the bound index buffer into a new buffer before each draw that
 * reads a flat value, and that buffer is as large as the whole index buffer. The first vertex is
 * Metal's own convention, which needs no rewrite.
 */
export function useFirstProvokingVertex(gl: WebGL2RenderingContext): void {
	const provoking = gl.getExtension('WEBGL_provoking_vertex') as ProvokingVertex | null;
	provoking?.provokingVertexWEBGL(provoking.FIRST_VERTEX_CONVENTION_WEBGL);
}

/**
 * Points a vertex array's location at a mesh attribute. Attributes that shaders read as whole
 * numbers take the integer pointer. The others take the float pointer, which reads normalized
 * integers as fractions and plain integers as whole values, as glTF reads them.
 */
function pointAttribute(gl: WebGL2RenderingContext, stride: number, a: VertexAttribute): void {
	const type = GL_VERTEX_TYPES[a.type] as number;
	gl.enableVertexAttribArray(a.location);
	if (a.integer) gl.vertexAttribIPointer(a.location, a.size, type, stride, a.offset);
	else gl.vertexAttribPointer(a.location, a.size, type, isNormalized(a), stride, a.offset);
}

/**
 * A framebuffer that a live context refused. The backend skips the frame and asks again on the
 * next one, because a driver can answer a lost context's check with a refusal before the loss flag
 * is set; the same refusal on the next frame is a format the device does not draw into.
 */
export class WebGL2TargetRefused extends Error {}

/** Prototype: draws once with each listed or created pipeline as soon as its program has linked. */
class WarmDraws {
	private readonly pending = new Map<string, Uint32Array>();
	private readonly warmed = new Set<string>();
	private readonly seen = new Set<string>();
	private readonly listed = new Set<string>();
	private readonly record = new Map<string, number[]>();
	private fence: WebGLSync | null = null;
	private busy = '';
	private began = 0;
	private zero: WebGLBuffer | null = null;
	private vertices: WebGLBuffer | null = null;
	private readonly targets = new Map<string, WebGLFramebuffer | null>();
	private readonly blanks = new Map<number, [number, WebGLTexture]>();
	private readonly log: unknown[] = [];
	private told = 0;
	private linked = new Set<string>();
	constructor(
		// biome-ignore lint/suspicious/noExplicitAny: a prototype
		private readonly b: any,
		private readonly gl: WebGL2RenderingContext,
		private readonly flags: number,
	) {
		setInterval(() => this.step(), 4);
		setInterval(() => this.tell(), 500);
	}
	note(what: string, more: Record<string, unknown> = {}): void {
		this.log.push({ at: performance.timeOrigin + performance.now(), what, ...more });
	}
	private tell(): void {
		if (this.log.length > 0) console.log(`PROTO ${JSON.stringify(this.log.splice(0))}`);
		if (this.record.size === this.told) return;
		this.told = this.record.size;
		const list = [...this.record.values()].flat();
		if (this.b.sunJoin.asked) list.push(0xff);
		console.log(`PROTOLIST ${JSON.stringify(list)}`);
	}
	/** The program, formats, samples, blend, masks and vertex layout: what a driver builds for. */
	private keyOf(w: Uint32Array, a: number): string {
		const flags =
			(w[a + 6] as number) &
			(G.STATE_BLEND | G.STATE_NO_COLOR_WRITE | G.STATE_ALPHA_TO_COVERAGE | G.STATE_LINE_LIST);
		return `${programKey(w[a + 1] as number, w[a + 2] as number, programRole(w, a))}/${w[a + 3]}/${w[a + 4]}/${w[a + 5]}/${flags}/${w[a + 7]}`;
	}
	expect(list: Uint32Array): void {
		for (let i = 0; i < list.length; ) {
			const op = list[i] as number;
			if (op === G.OP_CREATE_RENDER_PIPELINE) {
				const w = new Uint32Array(10);
				w.set(list.subarray(i + 1, i + 10), 1);
				this.listed.add(this.keyOf(w, 0));
				this.want(w);
				i += 10;
			} else if (op === G.OP_CREATE_COMPUTE_PIPELINE) i += 3;
			else break;
		}
		this.note('list', { pipelines: this.listed.size });
	}
	private want(w: Uint32Array): void {
		const key = this.keyOf(w, 0);
		if ((this.flags & 2) !== 0 && !this.warmed.has(key) && !this.seen.has(key))
			this.pending.set(key, w);
	}
	created(words: Uint32Array, a: number): void {
		const key = this.keyOf(words, a);
		const w = words.slice(a, a + 10);
		const all = [...w.subarray(1)].join();
		if (!this.record.has(all))
			this.record.set(all, [G.OP_CREATE_RENDER_PIPELINE, ...w.subarray(1)]);
		if (this.listed.size > 0 && !this.listed.has(key)) this.note('not listed', { key });
		this.want(w);
	}
	/** Notes the first real draw of a pipeline: warmed in time or not. */
	used(p: Pipeline): void {
		if (this.drawing) return;
		const key = this.keyOf((p as unknown as { words: Uint32Array }).words, 0);
		if (this.seen.has(key)) return;
		this.seen.add(key);
		this.pending.delete(key);
		this.note('used', { key, warm: this.warmed.has(key), busy: this.busy === key });
	}
	private drawing = false;
	private step(): void {
		const { gl, b } = this;
		if (gl.isContextLost()) return;
		if (this.flags !== 0) b.queue.look();
		for (const [key, p] of b.programs) {
			if (this.linked.has(key) || b.queue.has(p) || p.waiting) continue;
			this.linked.add(key);
			this.note('linked', { key, early: p.early });
		}
		if (this.fence) {
			if (gl.getSyncParameter(this.fence, gl.SYNC_STATUS) !== gl.SIGNALED) return;
			gl.deleteSync(this.fence);
			this.fence = null;
			this.note('warmed', { key: this.busy, ms: performance.now() - this.began });
			this.busy = '';
		}
		for (const [key, w] of this.pending) {
			const p = b.programs.get(programKey(w[1] as number, w[2] as number, programRole(w, 0))) as
				| Program
				| undefined;
			if (!p || p.waiting || b.queue.has(p) || p.joined?.failed || p.objects?.refused) continue;
			this.pending.delete(key);
			this.busy = key;
			this.began = performance.now();
			this.drawing = true;
			try {
				if (this.draw(p, w)) this.warmed.add(key);
				else this.note('skipped', { key });
			} catch (error) {
				this.note('failed', { key, error: String(error) });
			}
			this.drawing = false;
			this.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
			gl.flush();
			return;
		}
	}
	private target(
		color: number,
		depth: number,
		samples: number,
	): WebGLFramebuffer | null | undefined {
		const { gl, b } = this;
		const name = `${color} ${depth} ${samples}`;
		if (this.targets.has(name)) return this.targets.get(name);
		let made: WebGLFramebuffer | null | undefined;
		if (color === G.FORMAT_CANVAS && depth === G.FORMAT_NONE && samples <= 1) made = null;
		else {
			made = gl.createFramebuffer();
			gl.bindFramebuffer(gl.FRAMEBUFFER, made);
			for (const code of [color, depth]) {
				if (code === G.FORMAT_NONE) continue;
				const format = b.format(code) as GlFormat;
				gl.bindRenderbuffer(gl.RENDERBUFFER, gl.createRenderbuffer());
				if (samples > 1)
					gl.renderbufferStorageMultisample(
						gl.RENDERBUFFER,
						Math.min(samples, b.maxSamples),
						format.internal,
						1,
						1,
					);
				else gl.renderbufferStorage(gl.RENDERBUFFER, format.internal, 1, 1);
				gl.framebufferRenderbuffer(
					gl.FRAMEBUFFER,
					format.attachment,
					gl.RENDERBUFFER,
					gl.getParameter(gl.RENDERBUFFER_BINDING),
				);
			}
			if (color === G.FORMAT_NONE) gl.drawBuffers(NO_DRAW_BUFFERS);
			if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) made = undefined;
		}
		this.targets.set(name, made as WebGLFramebuffer | null);
		return made;
	}
	private blank(type: number): [number, WebGLTexture] {
		const known = this.blanks.get(type);
		if (known) return known;
		const { gl, b } = this;
		const one = gl.TEXTURE_2D,
			many = gl.TEXTURE_2D_ARRAY,
			cube = gl.TEXTURE_CUBE_MAP,
			deep = gl.TEXTURE_3D;
		const kinds: Record<number, [number, number]> = {
			[gl.SAMPLER_2D]: [one, gl.RGBA8],
			[gl.SAMPLER_2D_ARRAY]: [many, gl.RGBA8],
			[gl.SAMPLER_CUBE]: [cube, gl.RGBA8],
			[gl.SAMPLER_3D]: [deep, gl.RGBA8],
			[gl.INT_SAMPLER_2D]: [one, gl.RGBA32I],
			[gl.INT_SAMPLER_2D_ARRAY]: [many, gl.RGBA32I],
			[gl.UNSIGNED_INT_SAMPLER_2D]: [one, gl.RGBA32UI],
			[gl.UNSIGNED_INT_SAMPLER_2D_ARRAY]: [many, gl.RGBA32UI],
			[gl.SAMPLER_2D_SHADOW]: [one, gl.DEPTH_COMPONENT24],
			[gl.SAMPLER_2D_ARRAY_SHADOW]: [many, gl.DEPTH_COMPONENT24],
			[gl.SAMPLER_CUBE_SHADOW]: [cube, gl.DEPTH_COMPONENT24],
		};
		const kind = kinds[type];
		if (!kind) throw new Error(`no blank for sampler type ${type}`);
		const [target, internal] = kind;
		const texture = gl.createTexture() as WebGLTexture;
		b.editTexture(UPLOAD_UNIT, target, texture);
		if (target === many || target === deep) gl.texStorage3D(target, 1, internal, 1, 1, 1);
		else gl.texStorage2D(target, 1, internal, 1, 1);
		gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		if (internal === gl.DEPTH_COMPONENT24)
			gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
		const made: [number, WebGLTexture] = [target, texture];
		this.blanks.set(type, made);
		return made;
	}
	private draw(program: Program, w: Uint32Array): boolean {
		const { gl, b } = this;
		const template = b.templates[w[1] as number] as GlslTemplate;
		const target = this.target(w[3] as number, w[4] as number, w[5] as number);
		if (target === undefined) return false;
		const flags = w[6] as number;
		const depth = w[4] !== G.FORMAT_NONE;
		b.setPipeline({
			program,
			cull: b.cullOf(flags),
			depth,
			depthWrite: false,
			depthFunc: b.depthFuncOf(flags),
			colorWrite: (flags & G.STATE_NO_COLOR_WRITE) === 0,
			blend: flags & G.STATE_BLEND,
			alphaToCoverage: (flags & G.STATE_ALPHA_TO_COVERAGE) !== 0,
			offsetUnits: 0,
			offsetFactor: 0,
			vertexFormat: w[7],
			mode: gl.TRIANGLES,
			vertices: template.vertices,
		});
		if (b.skipDraws) return false;
		if (!this.zero) {
			this.zero = gl.createBuffer();
			gl.bindBuffer(gl.UNIFORM_BUFFER, this.zero);
			gl.bufferData(gl.UNIFORM_BUFFER, 65536, gl.STATIC_DRAW);
			this.vertices = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices);
			gl.bufferData(gl.ARRAY_BUFFER, 4096, gl.STATIC_DRAW);
		}
		for (const stage of [program.source.vertex, program.source.fragment])
			for (const block of stage.uniformBlocks) {
				const slot = slotOf(block.group, block.binding);
				if (slot >= MIN_UNIFORM_BLOCK_SLOTS) continue;
				gl.bindBufferRange(gl.UNIFORM_BUFFER, slot, this.zero, 0, 65536);
				b.blockBuffers[slot] = undefined;
			}
		const count = gl.getProgramParameter(program.program, gl.ACTIVE_UNIFORMS) as number;
		const types = new Map<string, number>();
		for (let k = 0; k < count; k++) {
			const active = gl.getActiveUniform(program.program, k);
			if (active) types.set(active.name, active.type);
		}
		for (const stage of [program.source.vertex, program.source.fragment])
			for (const texture of stage.textures) {
				const type = types.get(texture.name);
				if (type === undefined) continue;
				const slot = slotOf(texture.group, texture.binding);
				const units = program.textureUnits;
				for (let k = 0; k < units.length; k += 3) {
					if (units[k + 1] !== slot) continue;
					const [kind, blank] = this.blank(type);
					b.bindTexture(units[k] as number, kind, blank);
					b.bindUnitSampler(units[k] as number, null);
				}
			}
		const vao = gl.createVertexArray();
		b.useVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices);
		const layout = template.vertices;
		if (layout)
			for (const attribute of layout.attributes) {
				const [size, type, normalized] = glAttribute(gl, attribute.format);
				gl.enableVertexAttribArray(attribute.shaderLocation);
				if (attribute.format.startsWith('uint') || attribute.format.startsWith('sint'))
					gl.vertexAttribIPointer(
						attribute.shaderLocation,
						size,
						type,
						layout.arrayStride,
						attribute.offset,
					);
				else
					gl.vertexAttribPointer(
						attribute.shaderLocation,
						size,
						type,
						normalized,
						layout.arrayStride,
						attribute.offset,
					);
				gl.vertexAttribDivisor(attribute.shaderLocation, layout.stepMode === 'instance' ? 1 : 0);
			}
		else if (program.objects) {
			const format = w[7] as number;
			const stride = vertexStride(format);
			const point = (attribute: VertexAttribute) => pointAttribute(gl, stride, attribute);
			forEachVertexAttribute(format, point);
			forEachFallbackAttribute(format, point);
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, target);
		b.setViewport(0, 0, 1, 1);
		b.setScissorTest(false);
		gl.drawArraysInstanced((flags & G.STATE_LINE_LIST) !== 0 ? gl.LINES : gl.TRIANGLES, 0, 3, 1);
		b.useVertexArray(null);
		gl.deleteVertexArray(vao);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		b.current = undefined;
		b.unitsChanged = true;
		if ((this.flags & 4) !== 0) {
			const error = gl.getError();
			if (error !== 0) this.note('gl error', { error, key: this.busy });
		}
		return true;
	}
}

/**
 * How GL stores each texture format, by format code, for a canvas with alpha or without. A
 * compressed format is there only when the context turned on its extension, which the backend
 * asks for by name.
 */
function glFormats(gl: WebGL2RenderingContext, canvasAlpha: boolean): (GlFormat | undefined)[] {
	const formats: (GlFormat | undefined)[] = [];
	const add = (
		code: number,
		internal: number,
		format: number,
		type: number,
		attachment: number,
	) => {
		formats[code] = {
			code,
			internal,
			format,
			type,
			attachment,
			bytes: G.FORMAT_BLOCK_BYTES[code] ?? 0,
			block: G.FORMAT_BLOCK_SIZE[code] ?? 1,
		};
	};
	// A compressed format's writes read bytes.
	const compressed = (code: number, internal: number) =>
		add(code, internal, 0, gl.UNSIGNED_BYTE, 0);
	const astc = gl.getExtension('WEBGL_compressed_texture_astc');
	if (astc) {
		compressed(G.FORMAT_ASTC_4X4_UNORM, astc.COMPRESSED_RGBA_ASTC_4x4_KHR);
		compressed(G.FORMAT_ASTC_4X4_UNORM_SRGB, astc.COMPRESSED_SRGB8_ALPHA8_ASTC_4x4_KHR);
	}
	const bptc = gl.getExtension('EXT_texture_compression_bptc');
	if (bptc) {
		compressed(G.FORMAT_BC7_RGBA_UNORM, bptc.COMPRESSED_RGBA_BPTC_UNORM_EXT);
		compressed(G.FORMAT_BC7_RGBA_UNORM_SRGB, bptc.COMPRESSED_SRGB_ALPHA_BPTC_UNORM_EXT);
		compressed(G.FORMAT_BC6H_RGB_UFLOAT, bptc.COMPRESSED_RGB_BPTC_UNSIGNED_FLOAT_EXT);
	}
	const etc = gl.getExtension('WEBGL_compressed_texture_etc');
	if (etc) {
		compressed(G.FORMAT_ETC2_RGB8_UNORM, etc.COMPRESSED_RGB8_ETC2);
		compressed(G.FORMAT_ETC2_RGB8_UNORM_SRGB, etc.COMPRESSED_SRGB8_ETC2);
		compressed(G.FORMAT_ETC2_RGBA8_UNORM, etc.COMPRESSED_RGBA8_ETC2_EAC);
		compressed(G.FORMAT_ETC2_RGBA8_UNORM_SRGB, etc.COMPRESSED_SRGB8_ALPHA8_ETC2_EAC);
	}
	const color = gl.COLOR_ATTACHMENT0;
	// The canvas holds three channels when its context has no alpha, and a multisampled image
	// resolves only into the same format.
	if (canvasAlpha) add(G.FORMAT_CANVAS, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, color);
	else add(G.FORMAT_CANVAS, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, color);
	add(G.FORMAT_RGBA8_UNORM, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, color);
	add(G.FORMAT_RGBA8_UNORM_SRGB, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, color);
	add(G.FORMAT_RGBA16_FLOAT, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT, color);
	add(G.FORMAT_RG16_FLOAT, gl.RG16F, gl.RG, gl.HALF_FLOAT, color);
	add(G.FORMAT_RG11B10_UFLOAT, gl.R11F_G11F_B10F, gl.RGB, gl.UNSIGNED_INT_10F_11F_11F_REV, color);
	add(G.FORMAT_RGB9E5_UFLOAT, gl.RGB9_E5, gl.RGB, gl.UNSIGNED_INT_5_9_9_9_REV, color);
	add(G.FORMAT_RGBA32_FLOAT, gl.RGBA32F, gl.RGBA, gl.FLOAT, color);
	add(G.FORMAT_R32_UINT, gl.R32UI, gl.RED_INTEGER, gl.UNSIGNED_INT, color);
	add(G.FORMAT_R32_FLOAT, gl.R32F, gl.RED, gl.FLOAT, color);
	add(G.FORMAT_RGBA32_UINT, gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, color);
	add(G.FORMAT_R16_FLOAT, gl.R16F, gl.RED, gl.HALF_FLOAT, color);
	add(G.FORMAT_R8_UNORM, gl.R8, gl.RED, gl.UNSIGNED_BYTE, color);
	const depth = gl.DEPTH_ATTACHMENT;
	add(G.FORMAT_DEPTH24_PLUS, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, depth);
	add(G.FORMAT_DEPTH32_FLOAT, gl.DEPTH_COMPONENT32F, gl.DEPTH_COMPONENT, gl.FLOAT, depth);
	add(G.FORMAT_DEPTH16_UNORM, gl.DEPTH_COMPONENT16, gl.DEPTH_COMPONENT, gl.UNSIGNED_SHORT, depth);
	return formats;
}

/** The name of each format that a framebuffer's attachments may take. */
const FORMAT_NAMES: Readonly<Record<number, string>> = {
	[G.FORMAT_CANVAS]: 'the canvas',
	[G.FORMAT_RGBA8_UNORM]: 'RGBA8',
	[G.FORMAT_RGBA8_UNORM_SRGB]: 'sRGB8',
	[G.FORMAT_RGBA16_FLOAT]: 'RGBA16F',
	[G.FORMAT_RG16_FLOAT]: 'RG16F',
	[G.FORMAT_RG11B10_UFLOAT]: 'R11G11B10F',
	[G.FORMAT_RGB9E5_UFLOAT]: 'RGB9E5',
	[G.FORMAT_RGBA32_FLOAT]: 'RGBA32F',
	[G.FORMAT_R32_UINT]: 'R32UI',
	[G.FORMAT_R32_FLOAT]: 'R32F',
	[G.FORMAT_RGBA32_UINT]: 'RGBA32UI',
	[G.FORMAT_R16_FLOAT]: 'R16F',
	[G.FORMAT_R8_UNORM]: 'R8',
	[G.FORMAT_DEPTH24_PLUS]: 'depth24',
	[G.FORMAT_DEPTH32_FLOAT]: 'depth32f',
	[G.FORMAT_DEPTH16_UNORM]: 'depth16',
};

/** A framebuffer's attachments by name and GL's own format number, for a driver report. */
function describeFramebuffer(
	first: GlTexture,
	depth: GlTexture | null,
	second: GlTexture | null,
): string {
	const name = (target: GlTexture) =>
		`${FORMAT_NAMES[target.format.code] ?? `format ${target.format.code}`} (0x${target.format.internal.toString(16)})`;
	const parts = [`color ${name(first)}`];
	if (second) parts.push(`second color ${name(second)}`);
	if (depth) parts.push(`depth ${name(depth)}`);
	return parts.join(', ');
}

/** The linear color formats that WebGL2 both renders into and filters, so `generateMipmap` takes them. */
const NATIVE_MIP_FORMATS: ReadonlySet<number> = new Set([
	G.FORMAT_RGBA8_UNORM,
	G.FORMAT_RGBA16_FLOAT,
	G.FORMAT_RG11B10_UFLOAT,
]);

/** True when `error` is a link that the driver refused, on a context that is not lost. */
function linkRefused(gl: WebGL2RenderingContext, error: unknown): error is LinkFailure {
	return error instanceof LinkFailure && !gl.isContextLost();
}

/**
 * True when GL's own `generateMipmap` makes a texture's levels: a render target of the frame, which
 * takes no uploads, with one layer and more levels, in a linear format that WebGL2 renders into and
 * filters. The engine's own draws make the levels of other textures, such as uploaded images
 * (`generateMipmaps` in the backend says why).
 */
function linearMips(format: number, usage: number, layers: number, mips: number): boolean {
	const target = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_COPY_DST;
	return (
		mips > 1 &&
		layers === 1 &&
		(usage & target) === G.TEXTURE_USAGE_RENDER_ATTACHMENT &&
		NATIVE_MIP_FORMATS.has(format)
	);
}

/** A program that takes the place of another once it has linked. */
interface ProgramSwap {
	/** What the console says before why it failed. */
	readonly refusal: string;
	/** The template that gives its sources. */
	readonly defined: GlslTemplate;
}

/** A new program under the key of the one whose place it takes. */
interface Replacement {
	readonly program: Program;
	readonly refusal: string;
	/** True once it has linked a second time after Safari's random Metal fault. */
	relinked: boolean;
}

function glTexture(
	texture: WebGLTexture | null,
	renderbuffer: WebGLRenderbuffer | null,
	target: number,
	width: number,
	height: number,
	format: GlFormat,
	mips: number,
	level: number,
	layer: number,
	view: boolean,
	bytes: number,
	nativeMips = false,
): GlTexture {
	return {
		texture,
		renderbuffer,
		target,
		width,
		height,
		format,
		mips,
		nativeMips,
		level,
		layer,
		view,
		bytes,
		written: false,
		framebuffer: null,
		framebufferDepth: null,
		soloFramebuffer: null,
		copyFramebuffer: null,
		pairFramebuffer: null,
		pairSecond: null,
		pairDepth: null,
	};
}

export class WebGL2Backend implements ViewHolder {
	private readonly buffers: (GlBuffer | undefined)[] = [];
	private readonly textures: (GlTexture | undefined)[] = [];
	/**
	 * The targets that hold a framebuffer with another target in it, and the texture views. The table
	 * of textures is sparse and long, and a target's release must find these without walking it.
	 */
	private readonly joined = new Set<GlTexture>();
	private readonly views = new Set<GlTexture>();
	/**
	 * The texture that each bind view of a layer range names. GL binds a texture array whole, so a
	 * view's layer range reaches the shader through the pass's block instead.
	 */
	private readonly bindViewBase: (number | undefined)[] = [];
	private readonly samplers: (WebGLSampler | undefined)[] = [];
	/** Images for uploads, by id, which outlive the backend when the drawing thread owns them. */
	private readonly images: ImageTable;
	private readonly ownsImages: boolean;
	private readonly pipelines: (Pipeline | undefined)[] = [];
	/** The programs of the templates and permutations in use, which their pipelines share. */
	private readonly programs = new Map<string, Program>();
	/** The spare programs whose shader variant the loaded set lacks, by key. */
	private readonly spareMissing = new Set<string>();
	private readonly templates: (GlslTemplate | undefined)[];
	/** The template of the program that draws mip levels. */
	private readonly mipTemplate: GlslTemplate;
	private readonly copyTemplate: GlslTemplate;
	private readonly scaleTemplate: GlslTemplate;
	private readonly bindGroups: (BindEntry[] | undefined)[] = [];
	private readonly vertexArrays: (VertexArray | undefined)[] = [];
	/** Vertex arrays of the buffers that templates with their own vertex layout draw from, by id. */
	private readonly layoutArrays: (LayoutArray | undefined)[] = [];
	private readonly formats: (GlFormat | undefined)[];
	/** GL's address modes and min filters, by the draw list's codes. */
	private readonly addressModes: number[] = [];
	/** GL's texture target for each binding view dimension. */
	private readonly targets: number[] = [];
	private readonly minFilters: number[][] = [];
	private readonly multiDraw: WEBGL_multi_draw | null;
	/**
	 * `KHR_parallel_shader_compile`, where the context has it and the device uses it: programs then
	 * compile in the background, and the backend asks whether each has finished.
	 */
	private readonly parallel: KHR_parallel_shader_compile | null;
	/** Programs that may still be compiling in the background. */
	private readonly compiling: Program[] = [];
	/**
	 * The programs that wait for their turn to compile: a few at a time in the background where the
	 * context can, else one at a time in the steps between frames. Without background compiles,
	 * only programs of the scene's objects wait in it, in the order their pipelines came, and those
	 * that a prepared frame draws with go first, which the frames wait for.
	 */
	private readonly queue: ProgramQueue;
	/** The programs of the pipelines built ahead that still build, gathered by `waitsFor`. */
	private readonly aheadPrograms = new Set<Program>();
	/** When a program of `compiling` last compiled, or when they began to compile after none did. */
	private compileProgressAt = 0;
	/** When the last program from the queue finished its compile, from `performance.now()`. */
	private queuedAt = -Infinity;
	/**
	 * The state of the queue's steps, one of two:
	 *
	 * - `replayed`: a frame's list replayed since the last step that compiled, with its draws or
	 *   without. The next step, before a frame or in a capture's wait, is a frame's step: it compiles
	 *   one slow program at most.
	 * - `stepped`: no frame's list replayed since that step. Once a while has passed, the frames are
	 *   held: a step compiles every program that they wait for, or in play compiles for longer.
	 *   Reads of `building` take only these.
	 *
	 * A frame's replay moves to `replayed`, and a step that compiles moves to `stepped`. A capture's
	 * replay draws no frame, so it moves nowhere. The start is `stepped`, long ago, so the first
	 * frame's programs compile together.
	 */
	private stepState: 'replayed' | 'stepped' = 'stepped';
	/** True once a list has replayed with its draws. */
	private drawn = false;
	/**
	 * True while the frames wait for builds, as from the start or in a hold, so that no frame skips
	 * a draw: a prepared list's later pipelines start to build before it draws, and a draw whose
	 * program waits in the queue compiles it at once.
	 */
	waitForPrograms = true;
	/**
	 * True until a frame of such a wait has drawn. The programs that take the place of drawn ones
	 * then start together, and the frames wait for them. Afterwards the old ones draw on, and the
	 * new ones compile one a step.
	 */
	waitForReplacements = true;
	/**
	 * The shaders that pipelines which a prepared list creates after other commands wait for, with
	 * each pipeline's template, permutation and role. The frames wait for them
	 * too, and once one arrives, its program starts as `compileAhead` starts it.
	 */
	private readonly awaited = new Map<string, readonly [number, number, ProgramRole]>();
	/**
	 * The keys of the programs that a prepared frame which waits for builds draws with, before they
	 * exist: each joins the programs that the frame waits for once it is created.
	 */
	private readonly drawnLater = new Set<string>();
	/** The builds of joined effects' shaders, which never stop the engine when they fail. */
	readonly joins: JoinedBuilds;
	/** The pipelines that can never be built, by id, until the frame replay reports them. */
	readonly lostBuilds: number[] = [];
	/** The soft edges of the sun's shadow, which the shaders of lit programs take when a light asks. */
	private readonly sunJoin: SunJoin;
	/** True once a frame has drawn: a new program then waits for no code of the soft edges. */
	private firstDrawn = false;
	private warm: WarmDraws | undefined;
	/** True once a list has replayed, after which no frame waits for a joined shader's compile. */
	private replayed = false;
	/**
	 * How many frames in a row a live context has refused a target, and the target's message, so
	 * the next frame may refuse one again before the engine ends: a lost context can answer the
	 * check this way before its flag is set, and a cadence can put two targets in the way.
	 */
	private refusedFrames = 0;
	private refusedTarget = '';
	/** The opcode and word of the command that the replay is carrying out. */
	private replayOp = -1;
	private replayWord = -1;
	/**
	 * The operands of each `CreateRenderPipeline` whose custom material's shader has not reached
	 * this thread yet, by pipeline id. Each is created once its shader arrives; until then, its
	 * draws draw nothing.
	 */
	private readonly parked = new Map<number, Uint32Array>();
	/** The preloaded builds that compile once the first frame is on the screen, by their template. */
	private readonly forPlay: [template: number, permutation: number][] = [];
	/**
	 * The pipelines created in the background that may still wait for their shader or compile, by
	 * id, each with true where a list that builds another preset ahead created it. `waitsFor` drops
	 * each once it is settled. Joined shaders' pipelines, which no frame waits for, stay out.
	 */
	private readonly pending = new Map<number, boolean>();
	/** True while `prepare` takes the creates of a list that builds another preset ahead. */
	private creatingAhead = false;
	/**
	 * While true, a pipeline that a list asks for in the background waits instead of starting to
	 * build. The renderer sets it from the first drawn frame until the GPU has finished that frame.
	 * A browser that builds pipelines one after another on its GPU thread, as Safari does, would
	 * otherwise build a later frame's before it shows the first one.
	 */
	holdBuilds = false;
	/**
	 * While true, once a build ahead stalled a frame, a program that a list building ahead asks for
	 * waits instead of starting to compile, and so does one that such a list asked for before. It
	 * compiles once a list that does not build ahead draws with it, as at a switch to its preset.
	 */
	holdAhead = false;
	/**
	 * The pipelines that the last list building ahead under `holdAhead` creates or draws with that
	 * are not built: what the switch to its preset builds, whichever list first asked for each.
	 */
	aheadUnbuilt = 0;
	/** The pipelines that `prepare` found not built in a list building ahead, reused between lists. */
	private readonly unbuilt = new Set<number>();
	/** The pipelines that lists building ahead asked for, which still build. */
	private readonly aheadWaits = new AheadWaits((id) => this.waits(id));
	/** In development builds, how long each shader's programs took to build. */
	private readonly buildTimes = newBuildTimes();
	private readonly buildVersions = newBuildVersions(true);
	/** The create commands of the pipelines that the lists before the first frame create. */
	private readonly listing = new PipelineListing();
	/** The compiles of the programs that the last start's first frame built, until this first frame. */
	private early: EarlyBuilds<never> | undefined;
	/**
	 * The programs that take the place of others, each under the key of the one it replaces once it
	 * has linked: with soft shadow edges, or in development builds with a custom material's edited
	 * shader. Without background compiles, those whose compile has not started wait here for a step.
	 */
	private readonly swapping = new Map<string, Replacement>();
	/** The programs whose new version has taken over from the old one. */
	replaced = 0;
	/**
	 * How many replays drew a frame. A program that a replay sets keeps its number, so the queue
	 * knows which programs the newest frame drew with (`Program.setIn`).
	 */
	private replays = 0;
	/**
	 * The new programs whose compile has not started, each under the key of the program it replaces.
	 */
	private readonly swapsToBuild = new Map<string, ProgramSwap>();
	/**
	 * The device shaders that load another module when a pipeline needs builds with other fixed
	 * bits. Without it, every pipeline's build must be in the shaders that the backend got.
	 */
	moreShaders: DeviceShaderSet | undefined;
	/**
	 * Hears each program of the scene's objects that the driver refused to link twice, by its
	 * pipeline's name and the link's logs. Its draws draw nothing from then on, and the frames go
	 * on without them.
	 */
	refused: ((pipeline: string, reason: string) => void) | undefined;
	/**
	 * True while the current pipeline's program is compiling, or after the driver refused it: draws
	 * draw nothing until it is set again.
	 */
	private skipDraws = false;
	private readonly anisotropic: EXT_texture_filter_anisotropic | null;
	private readonly maxAnisotropy: number;
	private readonly maxSamples: number;
	private readonly depth: DepthSetup;
	/** A vertex array with no attributes, for draws whose vertex shaders make their vertices. */
	private shaderVertices: WebGLVertexArrayObject | null = null;
	/** The framebuffer through which copies read their source. */
	private copyFramebuffer: WebGLFramebuffer | null = null;
	/**
	 * Where the bytes of `ReadBuffer` commands land, which the frame replay sets. Without it, as
	 * when a test replays a list outside a running engine, a read still runs, and copies nowhere.
	 */
	readSink: ReadSink | undefined;
	/** The reads whose fences have not signalled yet, in the order of their commands. */
	private readonly pendingReads: PendingRead[] = [];
	/** Finished reads, which later reads use again, so a read in every frame allocates nothing. */
	private readonly freeReads: PendingRead[] = [];
	/** The bytes that a read copies out of its buffer, before they go into engine memory. */
	private readBytes = new Uint8Array(0);
	/** The pixel unpack buffers that texture rewrites go through. */
	private readonly rewrites: TextureRewrites;
	/** The framebuffer through which a mip level is drawn, and the sampler that reads the level before. */
	private mipFramebuffer: WebGLFramebuffer | null = null;
	/** The framebuffer that clears a range of a texture's layers. */
	private clearFramebuffer: WebGLFramebuffer | null = null;
	private mipSampler: WebGLSampler | null = null;
	/** How the texture generators draw with programs of their own. */
	private readonly programHost: ProgramHost;
	/**
	 * The texture that each mip level, and each copied layer of an array, draws into before it
	 * copies into its place, by format.
	 */
	private readonly spares = new Map<number, GlTexture>();
	/** The GPU memory of every buffer, texture and renderbuffer that the backend holds. */
	readonly gpuMemory = new GpuMemory();
	/** Where drawing into the canvas goes during a capture; the canvas itself otherwise. */
	canvasTarget: CanvasTarget | undefined;
	/**
	 * True during a capture's replay, which the frame replay sets (`replayForCapture`). That replay
	 * draws no frame, so it leaves the queue's step state as it was.
	 */
	capturing = false;
	/**
	 * What the replays since the last reset uploaded, drew and built, the other objects they made,
	 * and the draw commands they skipped because the program was still compiling. The triangles and
	 * instances are those that the draws drew.
	 */
	readonly counts = {
		uploadBytes: 0,
		drawCalls: 0,
		pipelines: 0,
		objects: 0,
		skippedDraws: 0,
		triangles: 0,
		instances: 0,
	};

	// Views on engine memory, dropped when it grows and made again at the next replay, and copies for
	// browsers that refuse views on shared memory. The replay's own views give the words and the
	// floats.
	private memory: ArrayBufferLike | undefined;
	private bytes: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
	private halves: Uint16Array<ArrayBufferLike> = new Uint16Array(0);
	private ints: Int32Array<ArrayBufferLike> = new Int32Array(0);
	private uints: Uint32Array<ArrayBufferLike> = new Uint32Array(0);
	private floats: Float32Array<ArrayBufferLike> = new Float32Array(0);
	private copying = false;
	private staging = new ArrayBuffer(0);
	private stagingBytes = new Uint8Array(0);
	private stagingHalves = new Uint16Array(0);
	private stagingFloats = new Float32Array(0);
	private stagingUints = new Uint32Array(0);
	private stagingInts = new Int32Array(0);
	/** A multi-draw call's counts, offsets and instance counts, one after another. */
	private drawLists = new Int32Array(3 * G.SIZE_MULTI_DRAW_RECORDS);

	// The state cache.
	private program: WebGLProgram | null = null;
	private vertexArray: WebGLVertexArrayObject | null = null;
	private activeUnit = -1;
	private readonly unitTextures: (WebGLTexture | null | undefined)[] = [];
	private readonly unitSamplers: (WebGLSampler | null)[] = [];
	/** The texture that bind groups set at each slot, which the program's unit for the slot gets. */
	private readonly slotTextures: (WebGLTexture | null)[] = [];
	/** The target of each slot's texture. */
	private readonly slotTargets: number[] = [];
	/** The sampler that bind groups set at each slot, which the units that read it get. */
	private readonly slotSamplers: (WebGLSampler | null)[] = [];
	/**
	 * True when the program, the bind groups' textures or samplers, or a unit that a spare program
	 * borrowed changed since the program's units were set.
	 */
	private unitsChanged = true;
	private readonly blockBuffers: (GlBuffer | null | undefined)[] = [];
	private readonly blockOffsets: number[] = [];
	private readonly blockSizes: number[] = [];
	/** The faces that GL culls: `BACK` or `FRONT`, or 0 while culling is off. */
	private cullFace = 0;
	/** The faces that GL culls while culling is on, which starts as GL's default. */
	private cullMode = CULL_BACK;
	private depthTest = false;
	private depthMask = true;
	/** GL's depth function, which starts as the depth mode's own. */
	private depthFunc: number;
	private colorMask = true;
	private blend = 0;
	private alphaToCoverage = false;
	private offsetFactor = 0;
	private offsetUnits = 0;
	// Fractions passed to WebGL become new number objects, so the clear values and the depth range
	// are set only when they change. The depth values are the draw list's, before any turn.
	private readonly clearColor = [0, 0, 0, 0];
	private clearDepth: number;
	private readonly viewport = [0, 0, 0, 0];
	private depthNear = 0;
	private depthFar = 1;
	private scissorTest = false;
	private readonly scissor = [0, 0, 0, 0];

	// The pass and draw state the list set last.
	private current: Pipeline | undefined;
	private vertexBuffer = 0;
	private indexBuffer = 0;
	private indexType = 0;
	private indexBytes = 2;
	private passFramebuffer: WebGLFramebuffer | null = null;
	private passWidth = 0;
	private passHeight = 0;
	private passResolve = G.NO_TARGET;
	/** The pass's depth target, whose one-sample copy the pass's end updates when it has one. */
	private passDepth: GlTexture | null = null;
	/** The pass's color target, or null for the canvas and for a depth-only pass. */
	private passColor: GlTexture | null = null;
	private passFlags = 0;
	private passToCanvas = false;

	/** Times each program's compile, first use and first draw, for ?gl-timing=programs. */
	programTimes: ProgramTimes | undefined;

	/**
	 * `shaders` are the GLSL builds that the device loaded (`loadGlslShaders`), with the bits
	 * that it fixes. `sharedUploads` is false where WebGL refuses views on shared memory, so uploads
	 * and multi-draw arrays go through copies. `depthMode` is how the backend stores depth.
	 * `images` holds the images that uploads read, which the thread that draws keeps across GPU
	 * devices; by default the backend has its own. `parallelCompile` lets programs compile in the
	 * background where the context has `KHR_parallel_shader_compile`. `canvasAlpha` says whether
	 * the canvas's context has alpha. `multiDraw` says whether the device draws many ranges in one
	 * call, and defaults to the context's own answer.
	 */
	constructor(
		private readonly gl: WebGL2RenderingContext,
		private readonly canvas: OffscreenCanvas | HTMLCanvasElement,
		shaders: DeviceShaders,
		private readonly sharedUploads: boolean,
		depthMode: DepthMode,
		images?: ImageTable,
		parallelCompile = true,
		canvasAlpha = false,
		multiDraw = gl.getExtension('WEBGL_multi_draw') !== null,
	) {
		this.templates = engineTemplates(shaders);
		this.mipTemplate = mipmapTemplate(shaders, 'main');
		this.copyTemplate = mipmapTemplate(shaders, 'copy');
		this.scaleTemplate = mipmapTemplate(shaders, 'scale');
		this.images = images ?? new ImageTable();
		this.sunJoin = new SunJoin('glsl', this.images.preloads, () =>
			Promise.all([import('../sun-joiner'), import('../../generated/shaders-sun-join-glsl')]),
		);
		this.ownsImages = !images;
		this.joins = new JoinedBuilds(this.images.shaders);
		this.multiDraw = multiDraw ? gl.getExtension('WEBGL_multi_draw') : null;
		this.parallel = parallelCompile ? gl.getExtension('KHR_parallel_shader_compile') : null;
		this.queue = new ProgramQueue(gl, this.parallel?.COMPLETION_STATUS_KHR, this.buildTimes);
		// Float render targets, for HDR color, where the device draws them: WebGL turns them on only
		// when the extensions are asked for by name.
		gl.getExtension('EXT_color_buffer_float');
		gl.getExtension('EXT_color_buffer_half_float');
		useFirstProvokingVertex(gl);
		this.anisotropic = gl.getExtension('EXT_texture_filter_anisotropic');
		this.maxAnisotropy = this.anisotropic
			? (gl.getParameter(this.anisotropic.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number)
			: 1;
		this.maxSamples = gl.getParameter(gl.MAX_SAMPLES) as number;
		this.formats = glFormats(gl, canvasAlpha);
		this.targets[G.VIEW_2D] = gl.TEXTURE_2D;
		this.targets[G.VIEW_2D_ARRAY] = gl.TEXTURE_2D_ARRAY;
		this.targets[G.VIEW_CUBE] = gl.TEXTURE_CUBE_MAP;
		this.targets[G.VIEW_3D] = gl.TEXTURE_3D;
		this.addressModes[G.ADDRESS_CLAMP_TO_EDGE] = gl.CLAMP_TO_EDGE;
		this.addressModes[G.ADDRESS_REPEAT] = gl.REPEAT;
		this.addressModes[G.ADDRESS_MIRROR_REPEAT] = gl.MIRRORED_REPEAT;
		this.minFilters[G.FILTER_NEAREST] = [];
		this.minFilters[G.FILTER_LINEAR] = [];
		(this.minFilters[G.FILTER_NEAREST] as number[])[G.FILTER_NEAREST] = gl.NEAREST_MIPMAP_NEAREST;
		(this.minFilters[G.FILTER_NEAREST] as number[])[G.FILTER_LINEAR] = gl.NEAREST_MIPMAP_LINEAR;
		(this.minFilters[G.FILTER_LINEAR] as number[])[G.FILTER_NEAREST] = gl.LINEAR_MIPMAP_NEAREST;
		(this.minFilters[G.FILTER_LINEAR] as number[])[G.FILTER_LINEAR] = gl.LINEAR_MIPMAP_LINEAR;
		this.indexType = gl.UNSIGNED_SHORT;
		this.depth = setDepthMode(gl, depthMode);
		this.programHost = programHost(gl, this.depth, this.parallel);
		this.rewrites = new TextureRewrites(gl, this.gpuMemory, {
			rewrites: (id) => this.rewritten(this.textures[id]),
			write: (offset, source, bytes) =>
				this.writeBytes(gl.PIXEL_UNPACK_BUFFER, offset, source, bytes),
		});
		const host = this.programHost;
		this.images.warmGeneratorsWith((code) => {
			const { environment, probes } = code as Generators;
			return Promise.all([environment.prepare(host), probes.prepare(host)]);
		});
		this.depthFunc = this.nearerPasses();
		// GL clears depth to 1 until told otherwise, which is the draw list's 0 in standard depth.
		this.clearDepth = this.depth.standard ? 0 : 1;
		// Texel rows in engine memory are tightly packed, whatever their width.
		gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
		this.prebuildSparePrograms();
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
	 * Adds a render pipeline template, which `CreateRenderPipeline` then builds programs from. The
	 * id must be one that no engine template has.
	 */
	defineTemplate(id: number, template: GlslTemplate): void {
		if (this.templates[id]) throw new Error(`render pipeline template ${id} already exists`);
		this.templates[id] = template;
	}

	/** Hands the backend an image for `UploadImage` commands to copy from, under the draw list's id. */
	setImage(id: number, image: ImageBitmap): void {
		this.images.set(id, image);
	}

	/**
	 * Starts to build each pipeline that the list in `words[start, end)` creates before its first
	 * other command, and returns where the rest of the list starts. Programs compile without
	 * blocking where the context has `KHR_parallel_shader_compile`. Until one has compiled,
	 * `building` is true and the draws that use it draw nothing. Without the extension, a program's
	 * first draw waits for its compile. `ahead` marks a list that builds another preset's pipelines
	 * ahead, whose compiles keep no held frame waiting unless it draws with them (`waitsFor`).
	 */
	prepare(words: Uint32Array, start: number, end: number, ahead = false, preset = -1): number {
		this.replayWord = -1;
		this.creatingAhead = ahead;
		let i = start;
		try {
			while (i < end && ((words[i] as number) & 0xff) === G.OP_CREATE_RENDER_PIPELINE) {
				this.listing.add(G.OP_CREATE_RENDER_PIPELINE, words, i + 1);
				this.createPipeline(words, i + 1, true);
				i += (words[i] as number) >>> 8;
			}
		} finally {
			this.creatingAhead = false;
		}
		if (!ahead && this.holdAhead && this.parked.size > 0) this.releaseAhead(words, i, end);
		if (ahead) {
			this.countUnbuilt(words, start, end);
			if (this.holdAhead) this.aheadUnbuilt = this.unbuilt.size;
			else if (preset >= 0) this.aheadWaits.note(this.unbuilt, preset);
		}
		// A list building ahead draws nothing, and no frame of the scene waits for what it builds, so
		// its programs take no early start and no place at the front of the queue.
		if (ahead) return i;
		this.compileAhead(words, i, end, this.waitForPrograms || !this.parallel);
		if (
			!this.queue.background &&
			(this.queue.waitingCount > 0 ||
				(this.waitForPrograms && this.awaited.size + this.parked.size > 0))
		)
			this.wantDrawn(words, i, end);
		return i;
	}

	aheadWaiting(): number {
		// A pipeline that a list destroyed meanwhile waits for nothing.
		return this.aheadWaits.waiting();
	}

	/** Gathers in `unbuilt` the pipelines that the list creates or draws with that are not built. */
	private countUnbuilt(words: Uint32Array, start: number, end: number): void {
		const unbuilt = this.unbuilt;
		unbuilt.clear();
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			if (header >>> 8 === 0) break;
			const op = header & 0xff;
			const id = words[i + 1] as number;
			if (
				(op === G.OP_CREATE_RENDER_PIPELINE || op === G.OP_SET_PIPELINE) &&
				(this.pipelines[id] === undefined || this.waits(id))
			)
				unbuilt.add(id);
			i += header >>> 8;
		}
	}

	/**
	 * Lets each program held as built ahead that the list in `words[start, end)` draws with
	 * compile as the scene's own.
	 */
	private releaseAhead(words: Uint32Array, start: number, end: number): void {
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			if (header >>> 8 === 0) return;
			const id = words[i + 1] as number;
			if ((header & 0xff) === G.OP_SET_PIPELINE && this.pending.get(id) === true)
				this.pending.set(id, false);
			i += header >>> 8;
		}
	}

	/**
	 * Moves each queued program that the list in `words[start, end)` draws with to the programs
	 * that compile first, which the frame waits for. The rest of the queue compiles after them.
	 * While the frames wait for builds, so does each program that the list draws with but that does
	 * not exist yet: one of a pipeline that the list creates among its draws, or that waits for its
	 * shader's file. It joins them once it is created, so the first frame's programs compile
	 * together.
	 */
	private wantDrawn(words: Uint32Array, start: number, end: number): void {
		const later = this.drawnLater;
		later.clear();
		let created: Map<number, string> | undefined;
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const length = header >>> 8;
			if (length === 0) return;
			const op = header & 0xff;
			if (op === G.OP_CREATE_RENDER_PIPELINE) {
				created ??= new Map();
				created.set(words[i + 1] as number, this.keyOf(words, i + 1));
			} else if (op === G.OP_SET_PIPELINE) {
				const id = words[i + 1] as number;
				const parked = this.parked.get(id);
				const key = created?.get(id) ?? (parked && this.keyOf(parked, 0));
				const program = key === undefined ? this.pipelines[id]?.program : this.programs.get(key);
				if (program) {
					if (program.waiting) this.queue.want(program);
				} else if (key !== undefined && this.waitForPrograms) later.add(key);
			}
			i += length;
		}
	}

	/** The key of the program of the `CreateRenderPipeline` command with its operands at `a`. */
	private keyOf(words: Uint32Array, a: number): string {
		return programKey(words[a + 1] as number, words[a + 2] as number, programRole(words, a));
	}

	/**
	 * Starts to build the program of each pipeline that the list in `words[start, end)` creates
	 * after other commands. Where the context compiles in the background, the frame then waits for
	 * them, as for the programs of the pipelines at the list's front. Otherwise they wait in the
	 * queue, and while the frames wait, the frame's step compiles those that it draws with together
	 * with its other programs (`wantDrawn`). The frame waits for the
	 * shaders that they still need, rather than skip their draws. Without background compiles it
	 * runs in play too: the frame loop names a frame as drawn with every pipeline built before the
	 * frame's replay creates these, so their programs must be building by then, or a frame that a
	 * still view counts would skip their draws. In play with background compiles, `starts` is false:
	 * a program whose shader is here compiles at its pipeline's first draw, which waits for it, so
	 * the walk only notes the shaders still to come, whose pipelines would otherwise wait parked
	 * after the frame was named as drawn with every pipeline built.
	 */
	private compileAhead(words: Uint32Array, start: number, end: number, starts: boolean): void {
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const length = header >>> 8;
			if (length === 0) return;
			if ((header & 0xff) === G.OP_CREATE_RENDER_PIPELINE) {
				const template = words[i + 2] as number;
				const permutation = words[i + 3] as number;
				try {
					if (this.joins.joined(template)) {
						// A joined shader's program compiles when its pipeline comes.
					} else {
						const role = programRole(words, i + 1);
						if (this.templateReady(template, permutation, role)) {
							if (starts) this.programOf(template, permutation, true, role);
						} else
							this.awaited.set(programKey(template, permutation, role), [
								template,
								permutation,
								role,
							]);
					}
				} catch {
					// The pipeline's own command meets the error.
				}
			}
			i += length;
		}
	}

	/**
	 * Where the draw section of the list in `words[start, end)` begins, after the pipelines it
	 * creates. It walks the same ops as `prepare` and starts no build.
	 */
	restStart(words: Uint32Array, start: number, end: number): number {
		let i = start;
		while (i < end && ((words[i] as number) & 0xff) === G.OP_CREATE_RENDER_PIPELINE)
			i += (words[i] as number) >>> 8;
		return i;
	}

	/**
	 * The programs that may still compile, for the two-step probe: those compiling in the
	 * background, and those that wait for the steps of a context without background compiles.
	 */
	get compilingCount(): number {
		const swaps = this.queue.background ? 0 : this.swapsPending;
		return this.compiling.length + this.queue.wantedCount + this.queue.waitingCount + swaps;
	}

	/** True when the context has `KHR_parallel_shader_compile` and the device compiles with it. */
	get parallelCompile(): boolean {
		return this.parallel !== null;
	}

	/**
	 * True while a program is compiling in the background or waits in the queue, or a pipeline
	 * waits for its custom material's shader. Pipelines whose shaders arrived are created first.
	 */
	get building(): boolean {
		if (DEV && this.images.replaced.length > 0) this.swapReplaced();
		if (!this.holdBuilds && this.sunJoin.arrived()) this.swapHardEdged();
		if (this.swapsPending > 0) this.finishSwaps();
		if (this.parked.size > 0 && !this.holdBuilds) this.unpark();
		if (this.forPlay.length > 0 && this.firstDrawn && !this.holdBuilds) this.compileForPlay();
		if (this.awaited.size > 0) this.checkAwaited();
		this.queue.look();
		if (this.steps && this.held()) this.compileQueued(true);
		const compiling = this.compiling;
		for (let k = compiling.length - 1; k >= 0; k--) {
			const program = compiling[k] as Program;
			if (this.compiled(program)) {
				if (program.joined) this.joinCompiled(program);
				compiling[k] = compiling[compiling.length - 1] as Program;
				compiling.pop();
				this.compileProgressAt = performance.now();
			}
		}
		return this.holding || this.queue.waitingCount > 0 || this.swapsPending > 0;
	}

	/**
	 * True while a build that a prepared frame draws with runs, as `building` last found it: the
	 * frames wait for these, and not for the queued programs that no frame has drawn with yet, nor
	 * for the pipelines held as built ahead after a stall. Without background compiles, a program
	 * that takes the place of another holds only the frames up to the first one that draws after the
	 * start or in a hold, and only when the newest frame drew with the other. Later the old program
	 * draws until the new one has linked.
	 */
	get holding(): boolean {
		return (
			this.compiling.length > 0 ||
			this.queue.wantedCount > 0 ||
			this.parked.size > this.heldAhead() ||
			this.awaited.size > 0 ||
			(this.swapsPending > 0 &&
				(this.queue.background || (this.swapsWaitedFor && this.swapsDrawn())))
		);
	}

	/**
	 * True while a program that the newest frame drew with waits for a new version, as `building`
	 * last found it. A capture waits for these, so it shows what the frames are about to show.
	 */
	get replacing(): boolean {
		return this.swapsDrawn();
	}

	/** True while the frames wait for the new versions of the programs that they draw with. */
	private get swapsWaitedFor(): boolean {
		return this.waitForPrograms && this.waitForReplacements;
	}

	/** True when the newest frame drew with a program that another takes the place of. */
	private swapsDrawn(): boolean {
		for (const key of this.swapsToBuild.keys()) if (this.drew(key)) return true;
		for (const key of this.swapping.keys()) if (this.drew(key)) return true;
		return false;
	}

	/** True when the newest frame drew with the program at `key`, and for each before the first. */
	private drew(key: string): boolean {
		return !this.drawn || this.programs.get(key)?.setIn === this.replays;
	}

	/** True while a program waits for one of the queue's steps, without background compiles. */
	private get steps(): boolean {
		if (this.queue.background) return false;
		return (
			this.queue.wantedCount + this.queue.waitingCount > 0 ||
			(this.swapping.size > 0 && this.nextSwap(false) !== undefined)
		);
	}

	/** The programs held as built ahead after a stall, which compile only once a list sets them. */
	private heldAhead(): number {
		if (!this.holdAhead) return 0;
		let held = 0;
		for (const id of this.parked.keys()) if (this.pending.get(id) === true) held++;
		return held;
	}

	/**
	 * True while a build that the scene of the list in `words[start, end)` needs runs: any build that
	 * `building` counts, apart from those of the pipelines that a list created to build a preset
	 * ahead, unless the list draws with one. A program that failed to link counts as compiled. Read
	 * it after `building`.
	 */
	waitsFor(words: Uint32Array, start: number, end: number): boolean {
		if (this.awaited.size > 0 || this.swapsPending > 0) return true;
		const ahead = this.aheadPrograms;
		ahead.clear();
		let aheadParked = 0;
		for (const [id, isAhead] of this.pending) {
			if (!this.waits(id)) {
				this.pending.delete(id);
				continue;
			}
			if (!isAhead) return true;
			if (this.parked.has(id)) aheadParked++;
			else ahead.add(this.pipelines[id]?.program as Program);
		}
		if (this.parked.size > aheadParked) return true;
		const scenes = (program: Program) => !ahead.has(program);
		if (this.compiling.some(scenes) || this.queue.some(scenes)) return true;
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const length = header >>> 8;
			if (length === 0) return false;
			if ((header & 0xff) === G.OP_SET_PIPELINE && this.waits(words[i + 1] as number)) return true;
			i += length;
		}
		return false;
	}

	/** True while the pipeline `id` waits for its shader or for its program's compile. */
	private waits(id: number): boolean {
		if (this.parked.has(id)) return true;
		const program = this.pipelines[id]?.program;
		return program !== undefined && !this.compiled(program);
	}

	/** In development builds, the shaders whose programs took longest, with their times. */
	slowestBuilds(): string[] | undefined {
		return this.buildTimes?.slowest((template) =>
			pipelineName(template, 0, this.images.shaders.get(template)?.label),
		);
	}

	/** In development builds, a warning for each of the sketch's shaders that is built many times. */
	versionWarnings(): string[] | undefined {
		return this.buildVersions?.warnings((template) =>
			pipelineName(template, 0, this.images.shaders.get(template)?.label),
		);
	}

	/**
	 * The programs that compile now, queued ones included, from the start of each compile to its
	 * end or failure: none that waits for its shader file or a hold. None once none has compiled
	 * for a stuck build's time (`STUCK_BUILD_MS`). Read it after `building`.
	 */
	get buildsCompiling(): number {
		const stuck = performance.now() - this.compileProgressAt >= STUCK_BUILD_MS;
		return (stuck ? 0 : this.compiling.length) + this.swapping.size;
	}

	/** The programs that compile now, parked ones included, as `building` last found them. */
	get pendingBuilds(): number {
		return (
			this.compiling.length +
			this.queue.wantedCount +
			this.queue.waitingCount +
			this.parked.size -
			this.heldAhead() +
			this.awaited.size +
			this.swapsPending
		);
	}

	/** The programs that a new one replaces, which waits for its build, compiles or links. */
	private get swapsPending(): number {
		return this.swapsToBuild.size + this.swapping.size;
	}

	/**
	 * Takes one step of the queue, as its state allows (`stepState`). The frame loop calls it once
	 * before each frame, and a capture while it waits. So a slow compile holds at most one frame,
	 * however slowly the frames come, and every wait goes on: a frame that waits replays nothing,
	 * and its steps turn held. The programs that a waiting frame draws with start at any step, as
	 * the step does not wait for them.
	 */
	compileStep(): void {
		if (!this.steps || (this.waitForPrograms && this.compileWanted())) return;
		const held = this.held();
		if (held || this.stepState === 'replayed') this.compileQueued(held);
	}

	/**
	 * True while the frames are held, as in a hold or a warm-up: no list replayed since the queue's
	 * last step, which ran a while ago. Time alone does not hold them: a phone that draws a frame
	 * every few hundred ms still draws.
	 */
	private held(): boolean {
		return this.stepState === 'stepped' && performance.now() - this.queuedAt >= HELD_AFTER_MS;
	}

	/**
	 * Compiles programs of the queue and waits for each: the first, and more while their time stays
	 * within a small share of a frame. Without background compiles, the context compiles each
	 * program in the foreground, so a frame that meets many new programs at once would wait for all
	 * of them. One step before each frame lets the frames draw on between the compiles. While the
	 * frames are held, as during a warm-up or a held frame, a step compiles for longer, so the
	 * compiles run back to back. Until a frame has drawn, a step compiles only the programs that a
	 * prepared frame draws with, so the first frame waits for no other. While the frames wait for
	 * builds, those start together in one step, whether a frame or a load-only replay came before
	 * it: the ones whose shader files are here while the rest download, and those that arrive later
	 * together in a later step. In play the frames wait
	 * for none: a resting view or a capture's wait holds them, and the input that ends it waits for
	 * one compile at most.
	 */
	private compileQueued(held: boolean): void {
		if (this.waitForPrograms && this.compileWanted()) return;
		const start = performance.now();
		const budget = held ? HELD_COMPILE_BUDGET_MS : QUEUED_COMPILE_BUDGET_MS;
		let compiled = false;
		do {
			const program = this.nextQueued();
			if (!program) break;
			compiled = true;
			this.compile(program);
		} while (performance.now() - start < budget);
		if (!compiled) return;
		this.queuedAt = performance.now();
		this.stepState = 'stepped';
	}

	/**
	 * In steps, takes the next program to compile: one that a prepared frame lacks, then one that
	 * takes the place of a program that the newest frame drew with, then those that no frame draws
	 * with, new ones before replacements. An object that shows before its turn compiles the version
	 * that it asked for, and its replacement after that: the frame that lacks it cannot wait for a
	 * replacement whose build of the shader may still load.
	 */
	private nextQueued(): Program | undefined {
		return (
			this.queue.next(false) ??
			this.nextSwap(true) ??
			this.queue.next(this.drawn) ??
			this.nextSwap(false)
		);
	}

	/**
	 * In steps, the first program that waits to take the place of another: with `drawn`, only of one
	 * that the newest frame drew with. It counts as waiting until it starts.
	 */
	private nextSwap(drawn: boolean): Program | undefined {
		for (const [key, { program }] of this.swapping)
			if (program.waiting && (!drawn || this.drew(key))) return program;
		return undefined;
	}

	/**
	 * Takes a program out of the queue and compiles it now. It counts as the queue's last compile,
	 * so the time it took does not hold the frames.
	 */
	private compileNow(program: Program): void {
		this.queue.remove(program);
		this.compile(program);
		this.queuedAt = performance.now();
	}

	/** Compiles a program of the queue and waits for its link, whose result waits for the compile. */
	private compile(program: Program): void {
		const linking = performance.now();
		startProgram(this.gl, program);
		const linked = performance.now();
		this.gl.getProgramParameter(program.program, this.gl.LINK_STATUS);
		this.programTimes?.started(program, linked - linking, performance.now() - linked);
	}

	/**
	 * Starts every program that a waiting frame draws with at once, those that take the place of
	 * another too while the frames wait for these, so the driver may overlap their compiles, and returns false when none waits. The
	 * step does not wait for their links: the browser links them apart from this
	 * thread, which meanwhile takes the next lists and asks for their shader files. Each program's
	 * first draw waits for what is left of its link.
	 */
	private compileWanted(): boolean {
		const programs = this.queue.takeWanted();
		const linking = performance.now();
		for (const program of programs) startProgram(this.gl, program);
		const nextSwap = () => (this.swapsWaitedFor ? this.nextSwap(true) : undefined);
		for (let swap = nextSwap(); swap; swap = nextSwap()) {
			startProgram(this.gl, swap);
			programs.push(swap);
		}
		if (programs.length === 0) return false;
		const linkMs = (performance.now() - linking) / programs.length;
		for (const program of programs) this.programTimes?.started(program, linkMs, 0);
		this.queuedAt = performance.now();
		this.stepState = 'stepped';
		return true;
	}

	/**
	 * Makes the program that takes the place of the one at `key`, and returns false while its build
	 * of the shader loads. It waits for its turn to compile: in the queue, or without background
	 * compiles in `swapping`, from where the queue's steps take it (`nextQueued`). When the program
	 * cannot be made, the one at `key` stays.
	 */
	private buildSwap(key: string, { refusal, defined }: ProgramSwap): boolean {
		// A program that its last pipeline let go meanwhile stays gone.
		if (!this.programs.has(key)) return true;
		const [owner, word, made] = key.split(' ');
		const role = made as ProgramRole;
		const template = Number(owner);
		const permutation = Number(word);
		try {
			// The builds of a shader that an edit has replaced load no more.
			if (defined === this.templates[template] && !this.buildsReady(template, permutation, role))
				return false;
			const program = createProgram(this.gl, defined, permutation, role, true, this.sunJoin);
			program.background = true;
			if (this.queue.background) this.queue.add(program);
			this.swapping.set(key, { program, relinked: false, refusal });
		} catch (error) {
			if (refusal === SOFT_REFUSED && error instanceof MissingVariantError)
				reportMissingVariant(pipelineName(template, permutation), error.word);
			else this.refuseSwap(key, refusal, messageOf(error));
		}
		return true;
	}

	/**
	 * Says why the program at `key` stays in place of a new one. When an edited shader failed, the
	 * program takes the soft edges that arrived meanwhile.
	 */
	private refuseSwap(key: string, refusal: string, reason: string): void {
		console.error(`${refusal}: ${reason}`);
		const held = this.programs.get(key);
		if (DEV && refusal === NEW_WGSL_REFUSED && this.sunJoin.ready && held) this.soften(key, held);
	}

	/**
	 * Compiles each program of a custom material whose shader a hot update replaced again, each once
	 * its build of the new shader has loaded, in the background where the context can, and swaps
	 * each in once it has linked. The old program draws until then, so no frame loses the material's
	 * objects. A link that fails with Safari's random Metal fault is done once more, also in the
	 * background. A program that fails to link otherwise keeps the old one and logs why.
	 */
	private swapReplaced(): void {
		if (!DEV) return;
		for (const template of this.images.replaced.splice(0)) {
			const shader = this.images.shaders.get(template);
			// A template that no pipeline has used takes the new shader at its first use.
			if (!shader || !this.templates[template]) continue;
			const defined = customTemplate(shader);
			this.templates[template] = defined;
			for (const key of this.programs.keys()) {
				const [owner] = key.split(' ');
				if (Number(owner) === template) this.swap(key, { refusal: NEW_WGSL_REFUSED, defined });
			}
		}
	}

	/** Compiles each program with hard shadow edges again once the code of the soft edges has arrived. */
	private swapHardEdged(): void {
		for (const [key, held] of this.programs) this.soften(key, held);
	}

	/**
	 * Compiles the program `held` at `key` again with soft edges if its own are hard, as
	 * `swapReplaced` does for a new shader, and from the shader that it has now. A program that still
	 * waits for its turn has compiled nothing yet, so it takes the soft edges in place, unless an edited
	 * shader's program is there to take over from it, which is made again in its turn.
	 */
	private soften(key: string, held: Program): void {
		const [owner, permutation, role] = key.split(' ');
		const newest = this.templates[Number(owner)];
		// A program that stands in for a missing build reads nothing.
		if (!newest || !readsSun(Number(permutation)) || held.objects?.refused) return;
		// The program of a surface that takes the clouds' shadows alone read none until now, so it
		// needs another build.
		const soft = role === 'clouds' ? undefined : this.sunJoin.glsl(held.source);
		if (soft === held.source) return;
		const edit = this.swapping.get(key) ?? this.swapsToBuild.get(key);
		if (edit) this.swap(key, { refusal: edit.refusal, defined: newest });
		else if (soft && held.waiting) held.source = soft;
		else this.swap(key, { refusal: SOFT_REFUSED, defined: held.defined ?? newest });
	}

	/** Asks for a program that takes the place of the one at `key`, and drops an earlier one. */
	private swap(key: string, swap: ProgramSwap): void {
		const earlier = this.swapping.get(key);
		if (earlier) this.deleteProgram(earlier.program);
		this.swapping.delete(key);
		this.swapsToBuild.set(key, swap);
		this.counts.pipelines++;
	}

	/**
	 * Makes each new program whose build of its shader has loaded, and swaps in each that has linked.
	 */
	private finishSwaps(): void {
		const gl = this.gl;
		for (const [key, swap] of [...this.swapsToBuild]) {
			this.swapsToBuild.delete(key);
			if (!this.buildSwap(key, swap)) this.swapsToBuild.set(key, swap);
		}
		for (const [key, swap] of this.swapping) {
			const program = swap.program;
			if (!this.compiled(program)) continue;
			const old = this.programs.get(key);
			const linked = gl.getProgramParameter(program.program, gl.LINK_STATUS);
			// A lost context links nothing, and the recovery's new backend takes the newest shaders.
			if (!linked && gl.isContextLost()) return;
			// The answer waits for a compile that a waiting frame started, which is no hold of the frames.
			if (!this.queue.background) this.queuedAt = performance.now();
			if (old && !linked && !swap.relinked && metalFault(gl, program)) {
				relink(gl, program, !this.queue.background);
				if (this.queue.background) this.queue.follow(program);
				swap.relinked = true;
				continue;
			}
			this.swapping.delete(key);
			if (!old || !linked) {
				if (old) this.refuseSwap(key, swap.refusal, linkLogs(gl, program));
				this.deleteProgram(program);
				continue;
			}
			this.programs.set(key, program);
			this.replaced++;
			this.pipelines.forEach((pipeline, id) => {
				if (pipeline?.program === old) this.pipelines[id] = { ...pipeline, program };
			});
			this.deleteProgram(old);
		}
	}

	/**
	 * True when a render pipeline template can create a program of `permutation` now: an engine
	 * template whose build for it is loaded, or a custom material's whose shader arrived, which it
	 * defines at its first use, once the set of its builds that holds the build has arrived too. A
	 * group's or a fold's shader is joined then too, once its host's file has arrived. Before the
	 * first frame, a pipeline that reads the sun's shadow waits for the code of its soft edges,
	 * unless its program was made before a light asked for them: a frame that was prepared then
	 * would skip the pipeline's draws.
	 */
	private templateReady(template: number, permutation: number, role: ProgramRole): boolean {
		if (!this.firstDrawn && readsSun(permutation) && this.sunJoin.waits()) {
			const made = this.programs.get(programKey(template, permutation, role));
			if (!made || made.early) return false;
		}
		let defined = this.templates[template];
		if (!defined) {
			const shader = this.images.shaders.get(template);
			if (!shader || !this.joins.ready(shader, this.moreShaders, 'glsl')) return false;
			defined = customTemplate(shader);
			this.templates[template] = defined;
		}
		if (!this.buildsReady(template, permutation, role)) return false;
		const build = buildPermutation(defined, permutation);
		return this.moreShaders?.ready(defined.shader, build, 'glsl') ?? true;
	}

	/**
	 * True when the builds that a program takes from a custom material's shader have loaded: its own,
	 * and the one that it draws with until the code of the clouds' shadows arrives.
	 */
	private buildsReady(template: number, permutation: number, role: ProgramRole): boolean {
		const defined = this.templates[template] as GlslTemplate;
		const first = this.sunJoin.buildOf(permutation, role === 'clouds');
		const ready = (word: number) =>
			this.images.buildsReady(template, buildPermutation(defined, word), 'glsl');
		const own = ready(permutation);
		return (first === permutation || ready(first)) && own;
	}

	/**
	 * Takes `module`, a module that the page or the sketch preloaded, whose builds need `features`.
	 *
	 * A program compiles once a pipeline asks for it, as a file holds a build for each mix of the
	 * features and the scene draws with a few of them: the first frame would wait for all of them.
	 * That holds for the shaders of the full-screen passes too, as the frame plan names the builds
	 * that its passes draw with. A material's come with `scene.warmUp()`. Only the templates that
	 * say so compile ahead of their pipelines (`GlslTemplate.early`), so the first of their objects
	 * that a sketch adds during play draw at once.
	 */
	precompile(features: readonly string[], module: FirstUseShaders): void {
		if (features.some((feature) => WARM_UP_FEATURES.has(feature))) return;
		const held = this.moreShaders?.shaders as Readonly<Record<string, ShaderVariants>> | undefined;
		for (const [name, builds] of Object.entries(module)) {
			const variants = held?.[name];
			if (!variants) continue;
			const list = Object.values(builds as ShaderVariants);
			this.templates.forEach((template, id) => {
				if (template?.shader !== variants || !template.early) return;
				for (const { glsl, permutation } of list) {
					if (!glsl?.[template.pipeline]) continue;
					if (template.early === 'start') this.compileEarly(id, permutation);
					else this.forPlay.push([id, permutation]);
				}
			});
		}
	}

	/**
	 * Starts to compile the preloaded builds whose first objects may come during play. Without
	 * background compiles each would hold a frame, so there they wait for their pipelines.
	 */
	private compileForPlay(): void {
		if (this.queue.background)
			for (const [template, permutation] of this.forPlay) this.compileEarly(template, permutation);
		this.forPlay.length = 0;
	}

	/**
	 * Starts to compile the programs of `list`, a pipeline list of the pipelines that the first frame
	 * of the sketch's last start built (`gpu/early-builds.ts`). Each compile starts once its shader
	 * is there, and a pipeline of the same template and permutation takes the program. No frame
	 * waits for a program that no pipeline takes. A joined shader's program compiles when its
	 * pipeline comes, as its failure sends the effects back to a pass each. Without background
	 * compiles, a program of the scene's objects waits for its pipeline and the queue.
	 */
	buildEarly(given: Uint32Array): void {
		let list = given;
		if (list[0] === 0xfe) {
			this.warm = new WarmDraws(this as never, this.gl, list[1] as number);
			list = list.slice(2);
			this.warm.expect(list);
		}
		this.early?.stop();
		if (listsSoftSun(list)) this.sunJoin.want();
		this.early = new EarlyBuilds<never>(list, (op, operands) => {
			const template = operands[1] as number;
			const permutation = operands[2] as number;
			if (op !== G.OP_CREATE_RENDER_PIPELINE || this.joins.joined(template)) return null;
			const role = programRole(operands, 0);
			if (!this.templateReady(template, permutation, role)) return undefined;
			const glsl = this.need(this.templates, template, 'render pipeline template');
			// Without background compiles, a program of the scene's objects waits in the queue, as
			// on a first visit: here its compile would hold the first frame.
			if (!this.queue.background && glsl.objects === true) return null;
			this.compileEarly(template, permutation, 'listed', role);
			return null;
		});
	}

	/**
	 * Starts to compile a program ahead of the pipelines that may take it, as `early` names it: one
	 * of the last start's list, whose use ends with the first frame, or one that a preload asked
	 * for. No frame waits for it until a pipeline takes it. In the background it waits its turn
	 * behind the programs that frames wait for.
	 */
	private compileEarly(
		template: number,
		permutation: number,
		early: 'listed' | 'preloaded' = 'preloaded',
		role?: ProgramRole,
	): void {
		const key = programKey(template, permutation, role);
		if (this.programs.has(key)) return;
		const glsl = this.need(this.templates, template, 'render pipeline template');
		const waits = this.queue.background;
		const program = createProgram(this.gl, glsl, permutation, role, waits, this.sunJoin);
		program.early = early;
		if (glsl.meshPrepass) program.objects = { template, permutation, refused: false };
		if (waits) this.queue.add(program);
		this.programs.set(key, program);
	}

	/**
	 * Ends the list of the pipelines that the frames up to the first drawn one created, and returns
	 * it, once: that frame has drawn. The compiles of the last start's list that have not started
	 * stop.
	 */
	takeListing(): ListedPipelines | undefined {
		this.firstDrawn = true;
		if (this.warm) this.warm.note('first frame drawn');
		else {
			this.early?.stop();
			this.early = undefined;
			for (const program of this.programs.values())
				if (program.early === 'listed' && program.waiting) this.deleteProgram(program);
		}
		return this.listing.take(this.sunJoin.asked);
	}

	/**
	 * Creates each parked pipeline whose custom material's shader has arrived. A pipeline whose
	 * shader file failed to load is dropped, with a drawer that draws nothing, so no frame waits
	 * for it.
	 */
	private unpark(): void {
		for (const [id, operands] of this.parked) {
			const template = operands[1] as number;
			const permutation = operands[2] as number;
			let ready: boolean;
			try {
				ready = this.templateReady(template, permutation, programRole(operands, 0));
			} catch (error) {
				if (!(error instanceof ShaderLoadError)) throw error;
				this.parked.delete(id);
				this.counts.pipelines--;
				this.installPipeline(operands, 0, this.unavailableProgram(template, permutation, error));
				continue;
			}
			if (!ready || (this.holdAhead && this.pending.get(id) === true)) continue;
			this.parked.delete(id);
			this.counts.pipelines--;
			this.createPipeline(operands, 0, true);
		}
	}

	/**
	 * Starts the program of each awaited shader that has arrived, so a build runs for it before the
	 * frame loop names a frame as drawn with every pipeline built, and forgets each whose file
	 * failed to load: the pipeline's own command meets that error.
	 */
	private checkAwaited(): void {
		for (const [key, [template, permutation, role]] of this.awaited) {
			try {
				if (!this.templateReady(template, permutation, role)) continue;
			} catch (error) {
				if (!(error instanceof ShaderLoadError)) throw error;
				this.awaited.delete(key);
				continue;
			}
			this.awaited.delete(key);
			try {
				this.programOf(template, permutation, true, role);
			} catch {
				// The pipeline's own command meets the error.
			}
		}
	}

	/**
	 * True once a program may be used without waiting: it has compiled and linked, or failed to, or
	 * its first draw waits for its compile.
	 */
	private compiled(p: Program): boolean {
		return p.ready || !p.background || !this.queue.has(p);
	}

	/**
	 * Creates the pipeline of a `CreateRenderPipeline` command with its operands at `a`. A new
	 * program compiles in the background when `background` is set; otherwise its first draw waits
	 * for it. With `holds`, the pipeline waits while the builds are held (`holdBuilds`). Without
	 * background compiles, only a pipeline of the scene's objects waits there, as its program would
	 * wait in the queue: a pass's program compiles at its creation, since a skipped pass draws no
	 * picture.
	 */
	private createPipeline(
		words: Uint32Array,
		a: number,
		background: boolean,
		holds = background,
	): void {
		const template = words[a + 1] as number;
		const permutation = words[a + 2] as number;
		const role = programRole(words, a);
		if (DEV) this.buildVersions?.note(words, a);
		this.warm?.created(words, a);
		if (background && !this.joins.joined(template)) {
			const id = words[a] as number;
			this.pending.set(id, this.creatingAhead || this.pending.get(id) === true);
		}
		try {
			const ready = this.templateReady(template, permutation, role);
			const held =
				ready &&
				holds &&
				this.holdBuilds &&
				(this.queue.background || this.templates[template]?.objects === true);
			// Once a build ahead stalled a frame, a pipeline that a list building ahead asks for waits.
			const heldAhead = ready && background && this.creatingAhead && this.holdAhead;
			if (!ready || held || heldAhead) {
				// The command's header, before its operands, gives its length in words.
				this.parked.set(
					words[a] as number,
					words.slice(a, a - 1 + ((words[a - 1] as number) >>> 8)),
				);
				this.counts.pipelines++;
				return;
			}
			this.installPipeline(words, a, this.programOf(template, permutation, background, role));
		} catch (error) {
			if (!(error instanceof ShaderLoadError)) throw error;
			this.installPipeline(words, a, this.unavailableProgram(template, permutation, error));
		}
	}

	/** Stores the pipeline of a create command that draws with `program`. */
	private installPipeline(words: Uint32Array, a: number, program: Program): void {
		const template = words[a + 1] as number;
		const flags = words[a + 6] as number;
		const depth = words[a + 4] !== G.FORMAT_NONE;
		// The list's bias is in reversed depth. Standard depth stores the near plane as 0, so a bias
		// toward the camera turns negative there.
		const sign = this.depth.standard ? -1 : 1;
		this.pipelines[words[a] as number] = {
			program,
			cull: this.cullOf(flags),
			depth,
			depthWrite: depth && (flags & (G.STATE_NO_DEPTH_WRITE | G.STATE_NO_DEPTH_TEST)) === 0,
			depthFunc: this.depthFuncOf(flags),
			colorWrite: (flags & G.STATE_NO_COLOR_WRITE) === 0,
			blend: flags & G.STATE_BLEND,
			alphaToCoverage: (flags & G.STATE_ALPHA_TO_COVERAGE) !== 0,
			offsetUnits: sign * ((words[a + 8] as number) | 0),
			offsetFactor: sign * floatOfBits(words[a + 9] as number),
			vertexFormat: words[a + 7] as number,
			mode: flags & G.STATE_LINE_LIST ? this.gl.LINES : this.gl.TRIANGLES,
			vertices: this.templates[template]?.vertices,
			words: words.slice(a, a + 10),
		} as never;
		this.counts.pipelines++;
		if (program.objects?.refused && !this.joins.joined(template))
			this.lostBuilds.push(words[a] as number);
	}

	/**
	 * A stand-in for a pipeline whose shader file did not load. Its draws draw nothing, as a
	 * pipeline that the driver refused twice does, and the engine warns once. A joined shader's
	 * effects fall back to a pass each, which its own warning says.
	 */
	private unavailableProgram(
		template: number,
		permutation: number,
		error: ShaderLoadError,
	): Program {
		if (this.joins.joined(template)) this.joins.failed(template, error);
		else reportUnavailableShader(pipelineName(template, permutation), error.message);
		return refusedProgram(this.gl, template, permutation);
	}

	resetCounts(): void {
		this.counts.uploadBytes = 0;
		this.counts.drawCalls = 0;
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
		if ((this.current as Pipeline).mode === TRIANGLES)
			this.counts.triangles += Math.floor(count / 3) * instances;
	}

	/** Has `views` tell the backend when the memory grows, so that it drops its views of it. */
	watchMemory(views: MemoryViews): void {
		views.holdViews(this);
	}

	/** Forgets the views of engine memory, which the next replay makes again. */
	dropViews(): void {
		this.memory = undefined;
		this.bytes = new Uint8Array(0);
		this.halves = new Uint16Array(0);
		this.ints = new Int32Array(0);
		this.uints = new Uint32Array(0);
		this.floats = new Float32Array(0);
	}

	/**
	 * Replays the draw list in `words[start, end)`. `floats` views the same memory as `words`, for
	 * float operands; `memory` is the engine memory that uploads read from. A target that a live
	 * context refuses ends the replay without an error, and the next frame asks again before the
	 * refusal is reported: a lost context can answer the check that way before its flag is set.
	 */
	replay(
		words: Uint32Array,
		floats: Float32Array,
		start: number,
		end: number,
		memory: ArrayBufferLike,
		draws = true,
	): void {
		if (memory !== this.memory) {
			this.memory = memory;
			this.bytes = new Uint8Array(memory);
			this.halves = new Uint16Array(memory);
			this.ints = new Int32Array(memory);
			this.copying =
				!this.sharedUploads &&
				typeof SharedArrayBuffer === 'function' &&
				memory instanceof SharedArrayBuffer;
		}
		this.uints = words;
		this.floats = floats;
		this.rewrites.begin();
		this.programTimes?.replayStarted();
		if (!this.capturing) this.stepState = 'replayed';
		if (draws && !this.capturing) this.replays++;
		try {
			this.replayOps(words, floats, start, end, draws);
			this.programTimes?.replayEnded();
		} catch (error) {
			if (!(error instanceof WebGL2TargetRefused)) throw error;
			// A live context refused a target. The driver can answer a lost context's check this
			// way before the loss flag is set, so this frame draws nothing and the next frame asks
			// again. A cadence can put two targets in the way on alternating frames, so the retry
			// counts frames, not names.
			if (this.refusedFrames > 0) {
				const before = this.refusedTarget;
				throw new WebGL2TargetRefused(
					before === error.message
						? error.message
						: `${error.message}; the frame before refused ${before}`,
				);
			}
			this.refusedFrames = 1;
			this.refusedTarget = error.message;
			// The frame's finished reads still go, as at the end of every replay: a read that waits
			// for a frame which never draws again would hold its page waiting.
			this.flushReads();
			return;
		}
		this.refusedFrames = 0;
		this.refusedTarget = '';
		this.flushReads();
		this.replayed = true;
		if (draws) this.drawn = true;
	}

	/**
	 * Replays a draw list's commands, as `replay` describes them. With `draws` false, the list's
	 * draws are skipped and every other command, such as a texture upload or a mip generation, runs.
	 */
	private replayOps(
		words: Uint32Array,
		floats: Float32Array,
		start: number,
		end: number,
		draws: boolean,
	): void {
		const gl = this.gl;
		for (let i = start; i < end; ) {
			const header = words[i] as number;
			const op = header & 0xff;
			const length = header >>> 8;
			if (length === 0 || i + length > end) throw new Error(`draw list is truncated at word ${i}`);
			const a = i + 1;
			this.replayOp = op;
			this.replayWord = i;
			switch (op) {
				case G.OP_CREATE_BUFFER:
					// A capture draws the frame again, and the buffers of that frame exist already:
					// making one again would destroy the buffer that a read waits on.
					if (this.canvasTarget && this.buffers[words[a] as number]) break;
					this.counts.objects++;
					this.createBuffer(words[a] as number, words[a + 1] as number, words[a + 2] as number);
					break;
				case G.OP_WRITE_BUFFER: {
					const record = this.need(this.buffers, words[a] as number, 'buffer');
					const offset = words[a + 1] as number;
					const source = words[a + 2] as number;
					const bytes = words[a + 3] as number;
					record.writes++;
					// Units that read a texture copy of the buffer copy it again before they draw.
					if (record.copies) this.unitsChanged = true;
					gl.bindBuffer(gl.COPY_WRITE_BUFFER, record.buffer);
					this.writeBytes(gl.COPY_WRITE_BUFFER, offset, source, bytes);
					this.counts.uploadBytes += bytes;
					break;
				}
				case G.OP_DESTROY_BUFFER:
					this.destroyBuffer(words[a] as number);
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
					this.createBindView(words, a);
					break;
				case G.OP_CLEAR_TEXTURE:
					this.clearTexture(words, a);
					break;
				case G.OP_DESTROY_TEXTURE:
					this.destroyTexture(words[a] as number);
					break;
				case G.OP_WRITE_TEXTURE:
					this.writeTexture(words, a, end);
					break;
				case G.OP_UPLOAD_IMAGE:
					this.uploadImage(words, a);
					break;
				case G.OP_RELEASE_IMAGE:
					this.images.release(words[a] as number);
					break;
				case G.OP_DESTROY_PIPELINE:
					this.destroyPipeline(words[a] as number);
					break;
				case G.OP_PROBE_FILTER:
					// A load-only frame skips the capture's draws, so the faces hold the clear color. Filtering
					// them would replace the probe's map with the background, so the map keeps its last capture.
					if (draws) this.filterProbe(words, a);
					break;
				case G.OP_GENERATE_TEXTURE:
				case G.OP_SKY_MAP_STEP:
					this.generateTexture(op, words, floats, a);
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
				case G.OP_COPY_TEXTURE_TO_BUFFER:
					if (!this.canvasTarget) this.copyTextureToBuffer(words, a);
					break;
				case G.OP_READ_BUFFER:
					if (!this.canvasTarget) this.readBuffer(words, a);
					break;
				case G.OP_CREATE_SAMPLER:
					this.counts.objects++;
					this.createSampler(words, floats, a);
					break;
				case G.OP_RESIZE_CANVAS: {
					const width = words[a] as number;
					const height = words[a + 1] as number;
					if (this.canvas.width !== width || this.canvas.height !== height) {
						this.canvas.width = width;
						this.canvas.height = height;
					}
					break;
				}
				case G.OP_CREATE_RENDER_PIPELINE:
					// A list that creates a pipeline after other commands waits for it at its first draw.
					// Without background compiles, a program of the scene's objects waits in the queue, as
					// at the list's front, and a draw while the frames wait compiles it at once. The hold
					// on builds leaves it alone: the frame loop names the frame as drawn with every
					// pipeline built before its replay comes here, and a capture skips no draw.
					this.listing.add(op, words, a);
					this.createPipeline(words, a, !this.parallel, false);
					break;
				case G.OP_CREATE_BIND_GROUP: {
					this.counts.objects++;
					const entries: BindEntry[] = [];
					for (let k = 0; k < (words[a + 2] as number); k++) {
						const e = a + 3 + k * 5;
						entries.push({
							binding: words[e] as number,
							kind: words[e + 1] as number,
							resource: words[e + 2] as number,
							offset: words[e + 3] as number,
							size: words[e + 4] as number,
						});
					}
					this.bindGroups[words[a] as number] = entries;
					break;
				}
				case G.OP_BEGIN_RENDER_PASS:
					this.beginPass(words, floats, a, length);
					break;
				case G.OP_END_RENDER_PASS:
					this.endPass();
					break;
				case G.OP_SET_VIEWPORT:
					this.setViewport(
						words[a] as number,
						words[a + 1] as number,
						words[a + 2] as number,
						words[a + 3] as number,
					);
					this.setDepthRange(floats[a + 4] as number, floats[a + 5] as number);
					break;
				case G.OP_SET_SCISSOR:
					this.setScissor(
						words[a] as number,
						words[a + 1] as number,
						words[a + 2] as number,
						words[a + 3] as number,
					);
					break;
				case G.OP_SET_PIPELINE: {
					const id = words[a] as number;
					// A pipeline that waits for its custom material's shader draws nothing.
					if (this.parked.has(id)) this.skipDraws = true;
					else this.setPipeline(this.need(this.pipelines, id, 'render pipeline'));
					break;
				}
				case G.OP_SET_BIND_GROUP:
					this.setBindGroup(words, a);
					break;
				case G.OP_SET_VERTEX_BUFFER:
					if (words[a] !== 0) throw new Error('the WebGL2 backend reads vertices from slot 0 only');
					this.vertexBuffer = words[a + 1] as number;
					break;
				case G.OP_SET_INDEX_BUFFER:
					this.indexBuffer = words[a] as number;
					this.indexType =
						words[a + 1] === G.INDEX_FORMAT_UINT32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
					this.indexBytes = words[a + 1] === G.INDEX_FORMAT_UINT32 ? 4 : 2;
					break;
				case G.OP_DRAW:
					if (!draws) break;
					if (this.skipDraws) {
						this.counts.skippedDraws++;
						break;
					}
					this.useVertexArray(this.drawVertexArray());
					this.prepareDraw(words[a + 3] as number);
					gl.drawArraysInstanced(
						(this.current as Pipeline).mode,
						words[a + 2] as number,
						words[a] as number,
						words[a + 1] as number,
					);
					this.countDraw(words[a] as number, words[a + 1] as number);
					this.programTimes?.drew(gl, (this.current as Pipeline).program);
					break;
				case G.OP_DRAW_INDEXED: {
					if (!draws) break;
					if (this.skipDraws) {
						this.counts.skippedDraws++;
						break;
					}
					if (words[a + 3] !== 0) throw new Error('WebGL2 has no base vertex for draws');
					this.useMeshVertexArray();
					this.prepareDraw(words[a + 4] as number);
					gl.drawElementsInstanced(
						(this.current as Pipeline).mode,
						words[a] as number,
						this.indexType,
						(words[a + 2] as number) * this.indexBytes,
						words[a + 1] as number,
					);
					this.countDraw(words[a] as number, words[a + 1] as number);
					this.programTimes?.drew(gl, (this.current as Pipeline).program);
					break;
				}
				case G.OP_MULTI_DRAW_INDEXED:
					if (!draws) break;
					if (this.skipDraws) this.counts.skippedDraws++;
					else this.multiDrawIndexed(words, a);
					break;
				case G.OP_SUBMIT:
					break;
				default:
					throw new Error(`the WebGL2 backend cannot replay draw list command ${op} at word ${i}`);
			}
			i += length;
		}
	}

	/**
	 * The program that draws mip levels, or the one that copies a layer, which starts compiling the
	 * first time.
	 */
	private spareProgramOf(
		key: typeof MIP_PROGRAM | typeof COPY_PROGRAM | typeof SCALE_PROGRAM,
	): Program {
		let program = this.programs.get(key);
		if (!program) {
			const template =
				key === MIP_PROGRAM
					? this.mipTemplate
					: key === COPY_PROGRAM
						? this.copyTemplate
						: this.scaleTemplate;
			program = createProgram(this.gl, template, 0);
			this.programs.set(key, program);
		}
		return program;
	}

	/**
	 * Starts compiling the programs that draw mip levels, copy layers and scale one texture into
	 * another, so that the driver can compile them before the first texture needs them. Nothing
	 * waits for their link here. A program that fails to start is made again at first use, which
	 * reports the failure.
	 */
	private prebuildSparePrograms(): void {
		for (const key of [MIP_PROGRAM, COPY_PROGRAM, SCALE_PROGRAM] as const) {
			try {
				this.spareProgramOf(key);
			} catch {}
		}
	}

	/**
	 * The program that draws mip levels, or the one that copies a layer, in use. Its first use
	 * waits for its link when the driver has not finished it. Undefined when the loaded set lacks
	 * its shader, which skips the pass.
	 */
	private spareProgram(
		key: typeof MIP_PROGRAM | typeof COPY_PROGRAM | typeof SCALE_PROGRAM,
	): Program | undefined {
		const program = this.spareProgramFor(key);
		if (program) this.useProgram(program);
		return program;
	}

	/**
	 * The program that draws mip levels, copies a layer or scales a texture, or undefined when the
	 * loaded set lacks its variant, which the engine reports once.
	 */
	private spareProgramFor(
		key: typeof MIP_PROGRAM | typeof COPY_PROGRAM | typeof SCALE_PROGRAM,
	): Program | undefined {
		if (this.spareMissing.has(key)) return undefined;
		try {
			return this.spareProgramOf(key);
		} catch (error) {
			if (!(error instanceof MissingVariantError)) throw error;
			this.spareMissing.add(key);
			reportMissingVariant(`the ${key} shader`, error.word);
			return undefined;
		}
	}

	/**
	 * Puts a program of the scene's objects in use, as `useProgram` does, and returns true. A link
	 * that the driver refused links once more, from new shaders: a driver can run short of memory
	 * while it links. A second refusal marks the program, so its draws draw nothing from then on,
	 * reports it, and returns false. Any other failure, such as a material with more textures than
	 * the stages hold, still stops the replay, and so does a link on a lost context, which the
	 * renderer recovers from as a loss.
	 */
	private useObjectsProgram(program: Program): boolean {
		const objects = program.objects as NonNullable<Program['objects']>;
		try {
			this.useProgram(program);
			return true;
		} catch (error) {
			if (!linkRefused(this.gl, error)) throw error;
		}
		relink(this.gl, program);
		try {
			this.useProgram(program);
			return true;
		} catch (error) {
			if (!linkRefused(this.gl, error)) throw error;
			objects.refused = true;
			this.pipelines.forEach((pipeline, id) => {
				if (pipeline?.program === program) this.lostBuilds.push(id);
			});
			this.refused?.(pipelineName(objects.template, objects.permutation), error.message);
			return false;
		}
	}

	/** Puts a program in use, first checking its link and binding its slots at its first use. */
	private useProgram(program: Program): void {
		if (!program.ready) {
			const start = performance.now();
			prepareProgram(this.gl, program, this.depth);
			this.programTimes?.prepared(program, performance.now() - start);
			this.program = program.program;
		}
		if (this.program !== program.program) {
			this.gl.useProgram(program.program);
			this.program = program.program;
		}
	}

	/**
	 * Forgets a render pipeline, and deletes its program once no other pipeline uses it. A pipeline
	 * that is gone already, as when a capture replays a list again, changes nothing.
	 */
	private destroyPipeline(id: number): void {
		this.parked.delete(id);
		this.pending.delete(id);
		const program = this.pipelines[id]?.program;
		this.pipelines[id] = undefined;
		if (!program || this.pipelines.some((p) => p?.program === program)) return;
		this.deleteProgram(program);
	}

	/**
	 * Deletes a program and its shaders, and forgets it. The program that waits to take its place
	 * goes too, or it would take the place of a later one of the same key.
	 */
	private deleteProgram(program: Program): void {
		for (const [key, held] of this.programs) {
			if (held !== program) continue;
			this.programs.delete(key);
			const swap = this.swapping.get(key);
			if (!swap) continue;
			this.swapping.delete(key);
			this.deleteProgram(swap.program);
		}
		const compiling = this.compiling.indexOf(program);
		if (compiling >= 0) this.compiling.splice(compiling, 1);
		this.queue.remove(program);
		for (const shader of program.shaders) this.gl.deleteShader(shader);
		this.gl.deleteProgram(program.program);
	}

	/**
	 * The program of a template and permutation, which starts compiling the first time, in the
	 * background when `background` is set and the context can. `role` says what else than its
	 * template's shading it draws.
	 */
	private programOf(
		template: number,
		permutation: number,
		background: boolean,
		role?: ProgramRole,
	): Program {
		const key = programKey(template, permutation, role);
		let program = this.programs.get(key);
		if (!program) {
			const glsl = this.need(this.templates, template, 'render pipeline template');
			// In the background, a program waits for its turn among the compiles that run. Without
			// background compiles, a program of the scene's objects waits its turn, and compiles once
			// a frame draws with it, so a frame waits only for the programs that it draws with. A
			// program of a pass or a sprite compiles at once: a frame that skipped a full-screen pass
			// would show no picture at all.
			const joins = this.joins.joined(template);
			const waits = this.queue.background
				? background || joins
				: background && glsl.objects === true && !joins;
			const linking = performance.now();
			try {
				program = createProgram(this.gl, glsl, permutation, role, waits, this.sunJoin);
			} catch (error) {
				// A pipeline whose word the loaded set lacks skips its draws, as one the driver
				// refused twice does. A joined shader's effects fall back to a pass each.
				if (!(error instanceof MissingVariantError)) throw error;
				program = refusedProgram(this.gl, template, permutation);
				const joined = this.joins.joined(template);
				reportMissingVariant(
					joined ? JOINED_SHADER : pipelineName(template, permutation),
					error.word,
					(permutation & G.PERMUTATION_SKIN) !== 0 &&
						takesJoints(this.images.shaders.get(template)?.locations),
				);
				if (joined) this.joins.failed(template, error);
				this.programs.set(key, program);
				return program;
			}
			this.programs.set(key, program);
			this.programTimes?.created(
				program,
				pipelineName(template, permutation),
				template,
				permutation,
				waits && !this.queue.background ? (this.drawn ? 'queued' : 'first') : 'now',
				performance.now() - linking,
			);
			const joined = this.joins.joined(template)
				? { template, start: performance.now(), failed: false }
				: undefined;
			if (joined) program.joined = joined;
			if (glsl.meshPrepass) program.objects = { template, permutation, refused: false };
			if (waits) {
				// In steps, no frame waits for the program until a prepared frame draws with it.
				program.background = true;
				if (this.queue.background) {
					if (this.compiling.length === 0) this.compileProgressAt = performance.now();
					this.compiling.push(program);
				}
				this.queue.add(program);
				if (this.drawnLater.delete(key)) this.queue.want(program);
			} else if (joined && this.replayed) {
				// Without background compiles, the first draw would wait for the compile, so the
				// effects stay one pass each after the first frame, which waits for every program.
				joined.failed = true;
				this.joins.keptApart(template);
			}
		} else if (program.early) {
			// A program that compiled ahead of its pipeline: the frames wait for it from now on.
			program.early = undefined;
			if (background && this.queue.background) {
				program.background = true;
				if (this.compiling.length === 0) this.compileProgressAt = performance.now();
				this.compiling.push(program);
				this.queue.hurry(program);
			}
		}
		return program;
	}

	/**
	 * Notes a joined shader's program whose background compile finished: its time, or its failure
	 * to link, which sends its effects back to a pass each.
	 */
	private joinCompiled(program: Program): void {
		const joined = program.joined;
		if (!joined || joined.failed) return;
		if (this.gl.getProgramParameter(program.program, this.gl.LINK_STATUS) !== true)
			this.joinFailed(program, linkLogs(this.gl, program) || 'its link failed');
		else this.joins.built(joined.template, performance.now() - joined.start);
	}

	/** Marks a joined shader's program as failed, so its draws draw nothing, and reports it. */
	private joinFailed(program: Program, reason: string): void {
		const joined = program.joined;
		if (!joined || joined.failed) return;
		joined.failed = true;
		this.joins.failed(joined.template, reason);
	}

	/** Makes the staging buffer hold at least `bytes`. */
	private ensureStaging(bytes: number): void {
		if (this.staging.byteLength >= bytes) return;
		this.staging = new ArrayBuffer(Math.max(bytes, this.staging.byteLength * 2));
		this.stagingBytes = new Uint8Array(this.staging);
		this.stagingHalves = new Uint16Array(this.staging);
		this.stagingFloats = new Float32Array(this.staging);
		this.stagingUints = new Uint32Array(this.staging);
		this.stagingInts = new Int32Array(this.staging);
	}

	/**
	 * Copies bytes out of shared memory into the staging buffer, and returns them. Uploads start and
	 * end on four-byte boundaries, so a loop copies whole words, which makes no view per upload.
	 */
	private stage(source: number, bytes: number): Uint8Array {
		this.ensureStaging(bytes);
		const from = source >>> 2;
		const staged = this.stagingInts;
		const ints = this.ints;
		for (let k = 0; k < bytes >>> 2; k++) staged[k] = ints[from + k] as number;
		return this.stagingBytes;
	}

	/** True for the GL types whose texels uploads read as whole 32-bit words: packed and integer. */
	private wordTexels(type: number): boolean {
		const gl = this.gl;
		return (
			type === gl.UNSIGNED_INT ||
			type === gl.UNSIGNED_INT_5_9_9_9_REV ||
			type === gl.UNSIGNED_INT_10F_11F_11F_REV
		);
	}

	/** The view of values of GL type `type` that texel uploads read: engine memory, or its staged copy. */
	private texels(type: number): ArrayBufferView {
		const gl = this.gl;
		const staged = this.copying;
		if (type === gl.FLOAT) return staged ? this.stagingFloats : this.floats;
		if (this.wordTexels(type)) return staged ? this.stagingUints : this.uints;
		if (type === gl.HALF_FLOAT) return staged ? this.stagingHalves : this.halves;
		return staged ? this.stagingBytes : this.bytes;
	}

	/**
	 * The index in the view of `texels(type)` of the value `offset` bytes after byte `source` of
	 * engine memory. A staged upload starts at the staging buffer's first byte.
	 */
	private texelIndex(type: number, source: number, offset: number): number {
		const byte = (this.copying ? 0 : source) + offset;
		const gl = this.gl;
		if (type === gl.FLOAT || this.wordTexels(type)) return byte >>> 2;
		return type === gl.HALF_FLOAT ? byte >>> 1 : byte;
	}

	/** True for the GL targets whose layers or depth slices a call reaches with a third coordinate. */
	private layered(target: number): boolean {
		return target === this.gl.TEXTURE_2D_ARRAY || target === this.gl.TEXTURE_3D;
	}

	/**
	 * The GL target of one layer of a texture that calls in two dimensions reach: a cube's face, or
	 * the texture itself when it is 2D.
	 */
	private planeTarget(texture: GlTexture, layer: number): number {
		const gl = this.gl;
		return texture.target === gl.TEXTURE_CUBE_MAP
			? gl.TEXTURE_CUBE_MAP_POSITIVE_X + layer
			: texture.target;
	}

	private useVertexArray(vao: WebGLVertexArrayObject | null): void {
		if (this.vertexArray === vao) return;
		this.gl.bindVertexArray(vao);
		this.vertexArray = vao;
	}

	private bindTexture(unit: number, target: number, texture: WebGLTexture | null): void {
		if (this.unitTextures[unit] === texture) return;
		this.activate(unit);
		this.gl.bindTexture(target, texture);
		this.unitTextures[unit] = texture;
	}

	private activate(unit: number): void {
		if (this.activeUnit === unit) return;
		this.gl.activeTexture(this.gl.TEXTURE0 + unit);
		this.activeUnit = unit;
	}

	/**
	 * Binds a texture for the calls that change it, which act on the active unit: when the texture
	 * is bound already, a bind group may have made another unit active since.
	 */
	private editTexture(unit: number, target: number, texture: WebGLTexture | null): void {
		this.bindTexture(unit, target, texture);
		this.activate(unit);
	}

	private createBuffer(id: number, size: number, usage: number): void {
		const gl = this.gl;
		this.destroyBuffer(id);
		const buffer = gl.createBuffer();
		if (!buffer) throw new Error('WebGL2 could not create a buffer');
		// A buffer's first binding fixes its kind; an index buffer must first bind as one, which
		// also binds it to the current vertex array, so none may be current.
		const target =
			usage & G.BUFFER_USAGE_INDEX
				? gl.ELEMENT_ARRAY_BUFFER
				: usage & G.BUFFER_USAGE_UNIFORM
					? gl.UNIFORM_BUFFER
					: gl.ARRAY_BUFFER;
		this.useVertexArray(null);
		gl.bindBuffer(target, buffer);
		gl.bufferData(target, size, gl.DYNAMIC_DRAW);
		this.buffers[id] = { buffer, size, writes: 0, copies: null };
		this.gpuMemory.addBuffers(size);
	}

	private destroyBuffer(id: number): void {
		const old = this.buffers[id];
		if (!old) return;
		if (this.pendingReads.length > 0) this.dropReads(id);
		this.gl.deleteBuffer(old.buffer);
		this.gpuMemory.addBuffers(-old.size);
		if (old.copies)
			for (const copy of old.copies) {
				this.gl.deleteTexture(copy.texture);
				this.gpuMemory.addTextures(-copy.width * 16);
			}
		this.buffers[id] = undefined;
		for (let slot = 0; slot < this.blockBuffers.length; slot++)
			if (this.blockBuffers[slot] === old) this.blockBuffers[slot] = null;
	}

	private format(code: number): GlFormat {
		const format = this.formats[code];
		if (!format) throw new Error(`the WebGL2 backend has no texture format ${code}`);
		return format;
	}

	/**
	 * Creates a texture. A render target that nothing samples or copies lives in a renderbuffer,
	 * and so does every multisampled one, since WebGL2 has no multisampled textures. A multisampled
	 * depth target that shaders read also gets a texture of one sample, which they read instead:
	 * WebGPU's shaders read its sample 0, and WebGL2 copies one sample of each pixel.
	 */
	private createTexture(words: Uint32Array, a: number): void {
		const gl = this.gl;
		const id = words[a] as number;
		const width = words[a + 1] as number;
		const height = words[a + 2] as number;
		const layers = words[a + 3] as number;
		const format = this.format(words[a + 4] as number);
		const usage = words[a + 5] as number;
		const samples = words[a + 6] as number;
		const mips = words[a + 7] as number;
		this.destroyTexture(id);
		const read =
			G.TEXTURE_USAGE_TEXTURE_BINDING | G.TEXTURE_USAGE_COPY_SRC | G.TEXTURE_USAGE_COPY_DST;
		if (samples > 1 || (usage & G.TEXTURE_USAGE_RENDER_ATTACHMENT && !(usage & read))) {
			const renderbuffer = gl.createRenderbuffer();
			if (!renderbuffer) throw new Error('WebGL2 could not create a renderbuffer');
			gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
			const stored = samples > 1 ? Math.min(samples, this.maxSamples) : 1;
			if (samples > 1) {
				gl.renderbufferStorageMultisample(gl.RENDERBUFFER, stored, format.internal, width, height);
			} else {
				gl.renderbufferStorage(gl.RENDERBUFFER, format.internal, width, height);
			}
			const copied = samples > 1 && usage & G.TEXTURE_USAGE_TEXTURE_BINDING;
			const copy = copied ? this.depthCopy(width, height, format) : null;
			const target = copy ? gl.TEXTURE_2D : 0;
			const bytes =
				textureBytes(format.code, width, height, 1, 1, stored) +
				(copy ? textureBytes(format.code, width, height, 1, 1, 1) : 0);
			this.gpuMemory.addTextures(bytes);
			this.textures[id] = glTexture(
				copy,
				renderbuffer,
				target,
				width,
				height,
				format,
				1,
				0,
				0,
				false,
				bytes,
			);
			return;
		}
		const texture = gl.createTexture();
		if (!texture) throw new Error('WebGL2 could not create a texture');
		// WebGL2 fixes a texture's kind at its first binding, as compatibility mode fixes its view.
		const target = this.targets[words[a + 8] as number];
		if (target === undefined) throw new Error(`unknown texture view dimension ${words[a + 8]}`);
		this.editTexture(UPLOAD_UNIT, target, texture);
		if (this.layered(target)) gl.texStorage3D(target, mips, format.internal, width, height, layers);
		else gl.texStorage2D(target, mips, format.internal, width, height);
		// Shaders sample through sampler objects, which set their own filters. The texture's own
		// filters serve texelFetch, which needs a complete texture: 32-bit float and integer
		// textures are complete only with nearest filters.
		gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		const volume = target === gl.TEXTURE_3D;
		const bytes = textureBytes(format.code, width, height, layers, mips, 1, volume);
		this.gpuMemory.addTextures(bytes);
		this.textures[id] = glTexture(
			texture,
			null,
			target,
			width,
			height,
			format,
			mips,
			0,
			0,
			false,
			bytes,
			linearMips(format.code, usage, layers, mips),
		);
	}

	/** The texture of one sample that shaders read in place of a multisampled depth target. */
	private depthCopy(width: number, height: number, format: GlFormat): WebGLTexture {
		const gl = this.gl;
		if (format.attachment !== gl.DEPTH_ATTACHMENT)
			throw new Error('WebGL2 reads only multisampled depth targets, through a copy of one sample');
		const texture = gl.createTexture();
		if (!texture) throw new Error('WebGL2 could not create a texture');
		this.editTexture(UPLOAD_UNIT, gl.TEXTURE_2D, texture);
		gl.texStorage2D(gl.TEXTURE_2D, 1, format.internal, width, height);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		return texture;
	}

	/** A texture by id, which a view, a write, an upload or a copy can use: not a render-only one. */
	private textureOf(id: number): GlTexture {
		const record = this.need(this.textures, id, 'texture');
		if (!record.texture || record.view)
			throw new Error(`texture ${id} is a render target or a view, without texels of its own`);
		return record;
	}

	/** The texture that a bind group entry names, following a bind view to its texture. */
	private boundTextureOf(id: number): GlTexture {
		const base = this.bindViewBase[id];
		return this.textureOf(base === undefined ? id : base);
	}

	/**
	 * Names a range of a texture's array layers as a bind view. GL binds the whole array, so the
	 * recorded base texture is what a bind group sees.
	 */
	private createBindView(words: Uint32Array, a: number): void {
		const id = words[a] as number;
		this.bindViewBase[id] = words[a + 1] as number;
	}

	/** Clears a range of a texture's layers to zero, one layer at a time, outside the passes. */
	private clearTexture(words: Uint32Array, a: number): void {
		const gl = this.gl;
		const texture = this.textureOf(words[a] as number);
		const base = words[a + 1] as number;
		const count = words[a + 2] as number;
		if (!this.clearFramebuffer) this.clearFramebuffer = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.clearFramebuffer);
		const scissor = gl.isEnabled(gl.SCISSOR_TEST);
		gl.disable(gl.SCISSOR_TEST);
		gl.colorMask(true, true, true, true);
		for (let layer = 0; layer < count; layer++) {
			gl.framebufferTextureLayer(
				gl.FRAMEBUFFER,
				texture.format.attachment,
				texture.texture,
				0,
				base + layer,
			);
			gl.clearBufferfv(gl.COLOR, 0, CLEAR_ZERO);
		}
		if (scissor) gl.enable(gl.SCISSOR_TEST);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
	}

	private createView(words: Uint32Array, a: number): void {
		const id = words[a] as number;
		this.destroyTexture(id);
		const texture = this.textureOf(words[a + 1] as number);
		const level = words[a + 2] as number;
		const view = glTexture(
			texture.texture,
			null,
			texture.target,
			Math.max(1, texture.width >> level),
			Math.max(1, texture.height >> level),
			texture.format,
			texture.mips,
			level,
			words[a + 3] as number,
			true,
			0,
		);
		this.textures[id] = view;
		this.views.add(view);
	}

	private destroyTexture(id: number): void {
		const gl = this.gl;
		this.bindViewBase[id] = undefined;
		const old = this.textures[id];
		if (!old) return;
		this.textures[id] = undefined;
		this.forgetFramebuffers(old);
		this.views.delete(old);
		if (old.view) return;
		this.gpuMemory.addTextures(-old.bytes);
		if (old.texture) {
			this.generators?.release(gl, old.texture, this.gpuMemory);
			for (const other of this.views)
				if (other.texture === old.texture) this.forgetFramebuffers(other);
			gl.deleteTexture(old.texture);
			for (let unit = 0; unit < this.unitTextures.length; unit++)
				if (this.unitTextures[unit] === old.texture) this.unitTextures[unit] = null;
			for (let slot = 0; slot < this.slotTextures.length; slot++)
				if (this.slotTextures[slot] === old.texture) this.slotTextures[slot] = null;
		}
		if (old.renderbuffer) gl.deleteRenderbuffer(old.renderbuffer);
	}

	/** Deletes the framebuffers that draw into a target, and those that pair it as their depth. */
	private forgetFramebuffers(target: GlTexture): void {
		const gl = this.gl;
		if (target.framebuffer) gl.deleteFramebuffer(target.framebuffer);
		if (target.soloFramebuffer) gl.deleteFramebuffer(target.soloFramebuffer);
		if (target.copyFramebuffer) gl.deleteFramebuffer(target.copyFramebuffer);
		target.copyFramebuffer = null;
		target.framebuffer = null;
		target.framebufferDepth = null;
		target.soloFramebuffer = null;
		this.forgetPair(target);
		this.joined.delete(target);
		for (const other of this.joined) {
			if (other.pairSecond === target || other.pairDepth === target) this.forgetPair(other);
			if (other.framebufferDepth === target) {
				gl.deleteFramebuffer(other.framebuffer);
				other.framebuffer = null;
				other.framebufferDepth = null;
			}
			if (!other.framebufferDepth && !other.pairFramebuffer) this.joined.delete(other);
		}
	}

	/** Deletes the framebuffer that draws into `target` and a second color target. */
	private forgetPair(target: GlTexture): void {
		if (target.pairFramebuffer) this.gl.deleteFramebuffer(target.pairFramebuffer);
		target.pairFramebuffer = null;
		target.pairSecond = null;
		target.pairDepth = null;
	}

	/** Writes `bytes` bytes of engine memory from byte `source` into the buffer bound at `target`. */
	private writeBytes(target: number, offset: number, source: number, bytes: number): void {
		if (this.copying) this.gl.bufferSubData(target, offset, this.stage(source, bytes), 0, bytes);
		else this.gl.bufferSubData(target, offset, this.bytes, source, bytes);
	}

	/** True for a texture whose next write goes through a pixel unpack buffer. */
	private rewritten(texture: GlTexture | undefined): boolean {
		if (!texture?.written) return false;
		const { type } = texture.format;
		return type === this.gl.FLOAT || type === this.gl.UNSIGNED_INT;
	}

	/**
	 * Writes a box of texels, layer after layer, from tightly packed rows in engine memory. The
	 * layers of a cube are its faces, and those of a 3D texture its depth slices. A
	 * compressed format's rows are rows of blocks: WebGL2 takes the box in texels, cut by the
	 * level's edge, and the bytes of its whole blocks. The texture's first write reads engine
	 * memory directly. Later writes into a texture of 32-bit values read a pixel unpack buffer, as
	 * the GPU may still read the texture. The list goes on to word `end`.
	 */
	private writeTexture(words: Uint32Array, a: number, end: number): void {
		const gl = this.gl;
		const texture = this.textureOf(words[a] as number);
		const source = words[a + 8] as number;
		const bytes = words[a + 9] as number;
		const { format, type, internal } = texture.format;
		const compressed = texture.format.block > 1;
		const level = words[a + 1] as number;
		const x = words[a + 2] as number;
		const y = words[a + 3] as number;
		const z = words[a + 4] as number;
		const width = words[a + 5] as number;
		const height = words[a + 6] as number;
		const depth = words[a + 7] as number;
		const target = texture.target;
		this.editTexture(UPLOAD_UNIT, target, texture.texture);
		const layered = this.layered(target);
		// A cube's faces take one call each, as calls in two dimensions reach one face.
		const planeBytes = bytes / depth;
		const at = this.rewritten(texture) ? this.rewrites.place(words, a - 1, end) : -1;
		texture.written = true;
		if (at >= 0) {
			if (layered) gl.texSubImage3D(target, level, x, y, z, width, height, depth, format, type, at);
			else
				for (let k = 0; k < depth; k++)
					gl.texSubImage2D(
						this.planeTarget(texture, z + k),
						level,
						x,
						y,
						width,
						height,
						format,
						type,
						at + k * planeBytes,
					);
			// Image uploads and direct writes read no unpack buffer.
			gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
		} else {
			if (this.copying) this.stage(source, bytes);
			const data = this.texels(type);
			if (layered && compressed)
				gl.compressedTexSubImage3D(
					target,
					level,
					x,
					y,
					z,
					width,
					height,
					depth,
					internal,
					data,
					this.texelIndex(type, source, 0),
					bytes,
				);
			else if (layered)
				gl.texSubImage3D(
					target,
					level,
					x,
					y,
					z,
					width,
					height,
					depth,
					format,
					type,
					data,
					this.texelIndex(type, source, 0),
				);
			else
				for (let k = 0; k < depth; k++) {
					const plane = this.planeTarget(texture, z + k);
					const index = this.texelIndex(type, source, k * planeBytes);
					if (compressed)
						gl.compressedTexSubImage2D(
							plane,
							level,
							x,
							y,
							width,
							height,
							internal,
							data,
							index,
							planeBytes,
						);
					else gl.texSubImage2D(plane, level, x, y, width, height, format, type, data, index);
				}
		}
		this.counts.uploadBytes += bytes;
	}

	/**
	 * Copies part of an image into a texture. WebGL applies no flip and no premultiplication to an
	 * image bitmap, so the texture gets the bitmap as its decoder made it. The pixel store's skips
	 * pick the part, as WebGL2 applies them to images too.
	 */
	private uploadImage(words: Uint32Array, a: number): void {
		const gl = this.gl;
		const texture = this.textureOf(words[a] as number);
		const id = words[a + 7] as number;
		const image = this.images.need(id);
		const width = words[a + 5] as number;
		const height = words[a + 6] as number;
		const skipPixels = words[a + 9] as number;
		const skipRows = words[a + 10] as number;
		const { format, type } = texture.format;
		this.editTexture(UPLOAD_UNIT, texture.target, texture.texture);
		if (skipPixels) gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, skipPixels);
		if (skipRows) gl.pixelStorei(gl.UNPACK_SKIP_ROWS, skipRows);
		if (this.layered(texture.target)) {
			gl.texSubImage3D(
				texture.target,
				words[a + 1] as number,
				words[a + 2] as number,
				words[a + 3] as number,
				words[a + 4] as number,
				width,
				height,
				1,
				format,
				type,
				image,
			);
		} else {
			gl.texSubImage2D(
				this.planeTarget(texture, words[a + 4] as number),
				words[a + 1] as number,
				words[a + 2] as number,
				words[a + 3] as number,
				width,
				height,
				format,
				type,
				image,
			);
		}
		// Writes from engine memory read whole rows from their first texel.
		if (skipPixels) gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
		if (skipRows) gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
		this.counts.uploadBytes += width * height * texture.format.bytes;
		if ((words[a + 8] as number) & G.UPLOAD_RELEASE) this.images.release(id);
	}

	/**
	 * Makes mip levels 1 and up of one layer of a texture array, as the WebGPU backend does: a
	 * triangle over each level samples the level before it with a linear filter. Each level draws
	 * into the spare texture and then copies into its place, so no draw writes the texture it
	 * reads. Chrome on Adreno 830 refuses a draw into one level of a texture that the draw samples
	 * at another level, although WebGL allows it. A blit per level fails there too, and in Firefox
	 * it averages the stored bytes of sRGB texels, not their linear values. `generateMipmap` would
	 * remake every layer. A frame's render target of one layer in a linear format takes
	 * `generateMipmap` instead. Its levels are made in every frame, as the copy behind glass is, and
	 * a draw and a copy per level cost far more GPU time than the levels' own work. `levels` holds
	 * how many levels an image needs, or 0 for the texture's own count.
	 */
	private generateMipmaps(id: number, layer: number, levels = 0): void {
		const texture = this.textureOf(id);
		if (texture.nativeMips) {
			this.editTexture(MIP_UNIT, texture.target, texture.texture);
			this.gl.generateMipmap(texture.target);
			return;
		}
		const program = this.beginSpareDraws(
			MIP_PROGRAM,
			texture,
			texture.format,
			texture.width,
			texture.height,
		);
		if (!program) return;
		const count = levels === 0 ? texture.mips : Math.min(levels, texture.mips);
		for (let level = 1; level < count; level++) {
			const width = Math.max(1, texture.width >> level);
			const height = Math.max(1, texture.height >> level);
			this.drawIntoSpare(program, texture, level - 1, layer, width, height);
			this.copyFromSpare(texture, level, 0, 0, layer, 0, 0, width, height);
		}
		this.endSpareDraws(texture, texture.format);
	}

	/**
	 * Draws one layer of a source texture into the first texels of one layer of a light's image,
	 * at a size of its own, then makes that layer's mip levels: a spot light's picture that a
	 * sketch set as a texture. The image's corner is the smallest `size` by `size` texels of the
	 * layer, which the light tables' shaders read, so a source larger than the corner is reduced.
	 */
	private copyIntoImage(words: Uint32Array, a: number): void {
		const sourceId = words[a] as number;
		const sourceLayer = words[a + 1] as number;
		const destId = words[a + 2] as number;
		const destLayer = words[a + 3] as number;
		const size = words[a + 4] as number;
		const levels = words[a + 5] as number;
		const source = this.textureOf(sourceId);
		const dest = this.textureOf(destId);
		const program = this.beginSpareDraws(SCALE_PROGRAM, source, dest.format, size, size);
		if (!program) return;
		this.drawScaleIntoSpare(program, source, size | (sourceLayer << SCALE_SIZE_BITS), size, size);
		this.copyFromSpare(dest, 0, 0, 0, destLayer, 0, 0, size, size);
		this.endSpareDraws(source, dest.format);
		this.generateMipmaps(destId, destLayer, levels);
	}

	/** The generators' code once a generator ran, which frees a sky map with its texture. */
	private generators: CubeGenerator | undefined;

	/**
	 * Runs a generator that the table holds on a cube texture: the whole map, or one stage of a sky
	 * map, whose stages before the last write only what the generator keeps. The generator draws
	 * full-screen triangles with no depth test, culling, scissor or blending, and writes every
	 * channel. It changes bindings that the state cache holds, so the cache forgets them, and the
	 * next draws bind what they need again.
	 */
	private generateTexture(op: number, words: Uint32Array, floats: Float32Array, a: number): void {
		const texture = this.textureOf(words[a] as number);
		const id = words[a + 1] as number;
		const code = this.images.generatorCodeFor<Generators>(id).environment;
		this.generators = code;
		this.beforeGenerator();
		const target = texture.texture as WebGLTexture;
		const { width, mips } = texture;
		if (op === G.OP_SKY_MAP_STEP) {
			const from = words[a + 3] as number;
			const panorama = from === 0 ? null : (this.textureOf(from).texture as WebGLTexture);
			// The cloud tier's noise field exists once the tier's first frame made it, and the
			// generator reads it only while the tier draws.
			const cloudSteps = words[a + CLOUD_STEPS_WORD] as number;
			const field = words[a + CLOUD_FIELD_WORD] as number;
			const noise = cloudSteps > 0 && field !== 0 ? this.textureOf(field).texture : null;
			const host = this.programHost;
			// The page's sky layer, once its shader is here: the map's texels then hold the layer
			// that the background shows, and so do the reflections and the light taken from them.
			const template = words[a + LAYER_WORD] as number;
			const layer =
				template === 0
					? undefined
					: variantFor(this.images.shaders.get(template)?.variants ?? {}, 0, 'glsl');
			const capture = words[a + LIGHT_BUFFER_WORD] as number;
			// A capture draws the frame again to read it back, and the light capture already ran in
			// the frame that it draws again.
			const readback =
				capture === 0 || this.canvasTarget
					? undefined
					: (this.need(this.buffers, capture, 'buffer').buffer as WebGLBuffer);
			code.skyStage(
				host,
				target,
				width,
				mips,
				words,
				floats,
				a,
				this.gpuMemory,
				panorama,
				layer,
				readback,
				noise,
				this.canvasTarget !== undefined,
			);
		} else code.run(this.programHost, target, width, mips, this.images.generator(id)[0]);
		this.afterGenerator();
	}

	/** The six capture views' images of the probe that a filter makes, kept so it allocates none. */
	private readonly probeFaces: ProbeTexture[] = [];

	/**
	 * Makes a reflection probe's map from its six capture views' images, ahead of the frame's
	 * passes, with the filter of the generators' code under the command's image id.
	 */
	private filterProbe(words: Uint32Array, a: number): void {
		const probes = this.textureOf(words[a] as number);
		const chain = this.textureOf(words[a + 1] as number);
		const code = this.images.generatorCodeFor<Generators>(words[a + 3] as number).probes;
		for (let face = 0; face < 6; face++)
			this.probeFaces[face] = this.textureOf(words[a + 4 + face] as number);
		this.beforeGenerator();
		const layer = words[a + 2] as number;
		code.run(this.programHost, probes, chain, layer, this.probeFaces, this.gpuMemory);
		this.afterGenerator();
	}

	/** Sets the state that a generator's draws take: no depth test, culling, scissor or blending. */
	private beforeGenerator(): void {
		this.setScissorTest(false);
		this.setDepthTest(false);
		this.setCullFace(0);
		this.setColorMask(true);
		if (this.blend) this.setBlend(0);
		this.setAlphaToCoverage(false);
		this.useVertexArray(null);
		for (let unit = 0; unit < this.unitSamplers.length; unit++) this.bindUnitSampler(unit, null);
	}

	/**
	 * Forgets the bindings that a generator changed, so the next draws bind what they need. The
	 * caches keep their length, so a sky map's stage in every frame grows no array again.
	 */
	private afterGenerator(): void {
		this.program = null;
		this.activeUnit = -1;
		// Loops rather than `fill`, which takes the browser's slow path on these sparse arrays.
		for (let unit = 0; unit < this.unitTextures.length; unit++) this.unitTextures[unit] = undefined;
		for (let slot = 0; slot < this.blockBuffers.length; slot++) this.blockBuffers[slot] = undefined;
		this.viewport.fill(-1);
		this.unitsChanged = true;
	}

	/**
	 * Gets ready to draw layers of `source` into the spare texture of `format`, at least `width`
	 * by `height`, with the program that `key` names. The source is bound for sampling. The spare
	 * takes the format of what the draws go into, which a scale draw writes into another texture.
	 */
	private beginSpareDraws(
		key: typeof MIP_PROGRAM | typeof COPY_PROGRAM | typeof SCALE_PROGRAM,
		source: GlTexture,
		format: GlFormat,
		width: number,
		height: number,
	): Program | undefined {
		const program = this.spareProgram(key);
		if (!program) return undefined;
		const gl = this.gl;
		const spare = this.spareOf(format, width, height);
		if (!this.mipFramebuffer) this.mipFramebuffer = gl.createFramebuffer();
		if (!this.mipSampler) {
			this.mipSampler = gl.createSampler();
			gl.samplerParameteri(this.mipSampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.samplerParameteri(this.mipSampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
			gl.samplerParameteri(this.mipSampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		}
		// The copies read the spare through the same framebuffer that the draws write.
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.mipFramebuffer);
		const attachment = format.attachment;
		gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, spare.texture, 0);
		this.useVertexArray(this.emptyVertexArray());
		this.setScissorTest(false);
		this.setDepthTest(false);
		this.setCullFace(0);
		this.setColorMask(true);
		if (this.blend) this.setBlend(0);
		this.setAlphaToCoverage(false);
		this.editTexture(MIP_UNIT, gl.TEXTURE_2D_ARRAY, source.texture);
		this.bindUnitSampler(MIP_UNIT, this.mipSampler);
		this.unitsChanged = true;
		return program;
	}

	/**
	 * Draws one layer of the bound source into the spare's lower-left `width` by `height` texels.
	 * The program reads `level` of the source as its first level.
	 */
	private drawIntoSpare(
		program: Program,
		source: GlTexture,
		level: number,
		layer: number,
		width: number,
		height: number,
	): void {
		const gl = this.gl;
		if (program.firstInstance && program.firstInstanceValue !== layer) {
			gl.uniform1ui(program.firstInstance, layer);
			program.firstInstanceValue = layer;
		}
		this.editTexture(MIP_UNIT, gl.TEXTURE_2D_ARRAY, source.texture);
		gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_BASE_LEVEL, level);
		gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, level);
		this.setGlViewport(0, 0, width, height);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	}

	/**
	 * Draws the source into the spare's lower-left `width` by `height` texels at a size of its
	 * own: `instance` holds the destination's size and the source's layer, as the scale program
	 * reads them. The program reads the source's first level.
	 */
	private drawScaleIntoSpare(
		program: Program,
		source: GlTexture,
		instance: number,
		width: number,
		height: number,
	): void {
		const gl = this.gl;
		if (program.firstInstance && program.firstInstanceValue !== instance) {
			gl.uniform1ui(program.firstInstance, instance);
			program.firstInstanceValue = instance;
		}
		this.editTexture(MIP_UNIT, gl.TEXTURE_2D_ARRAY, source.texture);
		gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_BASE_LEVEL, 0);
		gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, 0);
		this.setGlViewport(0, 0, width, height);
		gl.drawArrays(gl.TRIANGLES, 0, 3);
	}

	/** Copies a rectangle of the spare into a level of `into`: a layer, a cube face or a 3D slice. */
	private copyFromSpare(
		into: GlTexture,
		level: number,
		x: number,
		y: number,
		layer: number,
		spareX: number,
		spareY: number,
		width: number,
		height: number,
	): void {
		const gl = this.gl;
		this.editTexture(MIP_UNIT, into.target, into.texture);
		if (this.layered(into.target))
			gl.copyTexSubImage3D(into.target, level, x, y, layer, spareX, spareY, width, height);
		else {
			const plane = this.planeTarget(into, layer);
			gl.copyTexSubImage2D(plane, level, x, y, spareX, spareY, width, height);
		}
	}

	/** Gives the source back all its levels, and takes the spare of `format` out of the framebuffer. */
	private endSpareDraws(source: GlTexture, format: GlFormat): void {
		const gl = this.gl;
		this.editTexture(MIP_UNIT, gl.TEXTURE_2D_ARRAY, source.texture);
		gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_BASE_LEVEL, 0);
		gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, source.mips - 1);
		// A framebuffer that is not bound keeps what it holds alive, so the spare leaves it.
		const attachment = format.attachment;
		gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, null, 0);
	}

	/**
	 * The spare texture of a format, at least `width` by `height`. A smaller spare gives way to
	 * one that fits both sizes. Each spare stays for the next draws of its format.
	 */
	private spareOf(format: GlFormat, width: number, height: number): GlTexture {
		const gl = this.gl;
		const old = this.spares.get(format.internal);
		const w = Math.max(1, width, old?.width ?? 0);
		const h = Math.max(1, height, old?.height ?? 0);
		if (old && old.width === w && old.height === h) return old;
		if (old) this.deleteSpare(old);
		const spare = gl.createTexture();
		if (!spare) throw new Error('WebGL2 could not create a texture');
		this.editTexture(UPLOAD_UNIT, gl.TEXTURE_2D, spare);
		gl.texStorage2D(gl.TEXTURE_2D, 1, format.internal, w, h);
		const bytes = textureBytes(format.code, w, h, 1, 1, 1);
		this.gpuMemory.addTextures(bytes);
		const made = glTexture(spare, null, gl.TEXTURE_2D, w, h, format, 1, 0, 0, false, bytes);
		this.spares.set(format.internal, made);
		return made;
	}

	/** Attaches one mip level and layer of a texture to a framebuffer. */
	private attachLevel(
		framebuffer: number,
		attachment: number,
		texture: GlTexture,
		level: number,
		layer: number,
	): void {
		const gl = this.gl;
		if (this.layered(texture.target))
			gl.framebufferTextureLayer(framebuffer, attachment, texture.texture, level, layer);
		else
			gl.framebufferTexture2D(
				framebuffer,
				attachment,
				this.planeTarget(texture, layer),
				texture.texture,
				level,
			);
	}

	/**
	 * Copies texels layer by layer. Rows count as stored, the same as on WebGPU. A layer of a color
	 * texture array draws into the spare texture, which then copies into the destination: Chrome
	 * on Adreno 830 copies layer 0 from a framebuffer that holds another layer of an array. Other
	 * sources attach to a framebuffer, which WebGL2 copies from.
	 */
	private copyTexture(words: Uint32Array, a: number): void {
		const gl = this.gl;
		const source = this.textureOf(words[a] as number);
		const sourceLevel = words[a + 1] as number;
		const sourceX = words[a + 2] as number;
		const sourceY = words[a + 3] as number;
		const sourceLayer = words[a + 4] as number;
		const destination = this.textureOf(words[a + 5] as number);
		const level = words[a + 6] as number;
		const x = words[a + 7] as number;
		const y = words[a + 8] as number;
		const layer = words[a + 9] as number;
		const width = words[a + 10] as number;
		const height = words[a + 11] as number;
		const layers = words[a + 12] as number;
		const attachment = source.format.attachment;
		if (source.target === gl.TEXTURE_2D_ARRAY && attachment === gl.COLOR_ATTACHMENT0) {
			const right = sourceX + width;
			const top = sourceY + height;
			const program = this.beginSpareDraws(COPY_PROGRAM, source, source.format, right, top);
			if (program) {
				for (let k = 0; k < layers; k++) {
					this.drawIntoSpare(program, source, sourceLevel, sourceLayer + k, right, top);
					this.copyFromSpare(destination, level, x, y, layer + k, sourceX, sourceY, width, height);
				}
				this.endSpareDraws(source, source.format);
				return;
			}
		}
		if (!this.copyFramebuffer) this.copyFramebuffer = gl.createFramebuffer();
		gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.copyFramebuffer);
		this.editTexture(UPLOAD_UNIT, destination.target, destination.texture);
		for (let k = 0; k < layers; k++) {
			this.attachLevel(gl.READ_FRAMEBUFFER, attachment, source, sourceLevel, sourceLayer + k);
			if (this.layered(destination.target)) {
				gl.copyTexSubImage3D(
					destination.target,
					level,
					x,
					y,
					layer + k,
					sourceX,
					sourceY,
					width,
					height,
				);
			} else {
				gl.copyTexSubImage2D(
					this.planeTarget(destination, layer + k),
					level,
					x,
					y,
					sourceX,
					sourceY,
					width,
					height,
				);
			}
		}
		// A framebuffer that is not bound keeps what it holds alive, so the source leaves it.
		gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, attachment, gl.TEXTURE_2D, null, 0);
	}

	/**
	 * Reads a box of texels of a texture into a buffer with `readPixels`, which GL runs after the
	 * commands recorded before it. The pack row length spaces the rows by the command's bytes per
	 * row, as WebGPU's copy does. The rows are the texture's stored rows, from `y` up.
	 */
	private copyTextureToBuffer(words: Uint32Array, a: number): void {
		const gl = this.gl;
		const source = this.textureOf(words[a] as number);
		const level = words[a + 1] as number;
		const layer = words[a + 4] as number;
		const record = this.need(this.buffers, words[a + 5] as number, 'buffer');
		const { attachment, format, type, bytes } = source.format;
		if (!this.copyFramebuffer) this.copyFramebuffer = gl.createFramebuffer();
		gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.copyFramebuffer);
		this.attachLevel(gl.READ_FRAMEBUFFER, attachment, source, level, layer);
		gl.readBuffer(attachment);
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, record.buffer);
		gl.pixelStorei(gl.PACK_ROW_LENGTH, (words[a + 7] as number) / bytes);
		gl.readPixels(
			words[a + 2] as number,
			words[a + 3] as number,
			words[a + 9] as number,
			words[a + 10] as number,
			format,
			type,
			words[a + 6] as number,
		);
		gl.pixelStorei(gl.PACK_ROW_LENGTH, 0);
		gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
		// A framebuffer that is not bound keeps what it holds alive, so the source leaves it.
		gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, attachment, gl.TEXTURE_2D, null, 0);
	}

	/**
	 * Puts a fence after the commands before a `ReadBuffer`, which `flushReads` waits for without
	 * stalling the GPU.
	 */
	private readBuffer(words: Uint32Array, a: number): void {
		const read = this.freeReads.pop() ?? {
			buffer: 0,
			offset: 0,
			size: 0,
			destination: 0,
			slot: 0,
			fence: null,
		};
		read.buffer = words[a] as number;
		read.offset = words[a + 1] as number;
		read.size = words[a + 2] as number;
		read.destination = words[a + 3] as number;
		read.slot = words[a + 4] as number;
		read.fence = this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
		this.pendingReads.push(read);
	}

	/**
	 * Finishes the reads whose fences have signalled: the GPU has run the commands before each, so
	 * its bytes copy into engine memory and its control slot rises by one. A read whose fence has
	 * not signalled waits for a later frame, so a read never stalls the GPU.
	 */
	private flushReads(): void {
		const reads = this.pendingReads;
		if (reads.length === 0) return;
		const gl = this.gl;
		let kept = 0;
		for (const read of reads) {
			const status = read.fence && gl.clientWaitSync(read.fence, 0, 0);
			if (status !== gl.ALREADY_SIGNALED && status !== gl.CONDITION_SATISFIED) {
				reads[kept++] = read;
				continue;
			}
			const sink = this.readSink;
			if (sink) {
				// WebGL may refuse a view on shared memory, so the bytes come out through a copy.
				if (this.readBytes.length !== read.size) this.readBytes = new Uint8Array(read.size);
				const record = this.need(this.buffers, read.buffer, 'buffer');
				gl.bindBuffer(gl.COPY_READ_BUFFER, record.buffer);
				gl.getBufferSubData(gl.COPY_READ_BUFFER, read.offset, this.readBytes);
				gl.bindBuffer(gl.COPY_READ_BUFFER, null);
				sink.bytes.set(this.readBytes, read.destination);
			}
			this.releaseRead(read);
			sink?.done(read.slot);
		}
		reads.length = kept;
	}

	/** Deletes a read's fence and keeps the read for later ones. */
	private releaseRead(read: PendingRead): void {
		if (read.fence) this.gl.deleteSync(read.fence);
		read.fence = null;
		this.freeReads.push(read);
	}

	/** Drops the reads of a buffer that is destroyed: their slots never rise. */
	private dropReads(buffer: number): void {
		const reads = this.pendingReads;
		let kept = 0;
		for (const read of reads) {
			if (read.buffer === buffer) this.releaseRead(read);
			else reads[kept++] = read;
		}
		reads.length = kept;
	}

	private createSampler(words: Uint32Array, floats: Float32Array, a: number): void {
		const gl = this.gl;
		const id = words[a] as number;
		this.destroySampler(id);
		const sampler = gl.createSampler();
		if (!sampler) throw new Error('WebGL2 could not create a sampler');
		gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, this.addressMode(words[a + 1] as number));
		gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, this.addressMode(words[a + 2] as number));
		gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_R, this.addressMode(words[a + 3] as number));
		const magnify = words[a + 4] === G.FILTER_LINEAR ? gl.LINEAR : gl.NEAREST;
		const minify = this.minFilters[words[a + 5] as number]?.[words[a + 6] as number];
		if (minify === undefined) throw new Error('unknown sampler filter');
		gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, magnify);
		gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, minify);
		gl.samplerParameterf(sampler, gl.TEXTURE_MIN_LOD, floats[a + 7] as number);
		gl.samplerParameterf(sampler, gl.TEXTURE_MAX_LOD, floats[a + 8] as number);
		const compare = words[a + 9] as number;
		if (compare !== G.COMPARE_NONE) {
			gl.samplerParameteri(sampler, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
			// WebGL's compare functions run from NEVER to ALWAYS in the draw list's order. Standard
			// depth stores one minus WebGPU's depth, which the shaders' reference values do not
			// match, so every comparison passes there: shadows then light every surface.
			const func = this.depth.standard ? gl.ALWAYS : gl.NEVER + compare - G.COMPARE_NEVER;
			gl.samplerParameteri(sampler, gl.TEXTURE_COMPARE_FUNC, func);
		}
		const anisotropy = words[a + 10] as number;
		// Without the extension, a sampler filters as well as the device can, without anisotropy.
		if (anisotropy > 1 && this.anisotropic)
			gl.samplerParameterf(
				sampler,
				this.anisotropic.TEXTURE_MAX_ANISOTROPY_EXT,
				Math.min(anisotropy, this.maxAnisotropy),
			);
		this.samplers[id] = sampler;
	}

	private addressMode(code: number): number {
		const mode = this.addressModes[code];
		if (mode === undefined) throw new Error(`unknown sampler address mode ${code}`);
		return mode;
	}

	private destroySampler(id: number): void {
		const old = this.samplers[id];
		if (!old) return;
		// Deleting a sampler unbinds it from every unit.
		this.gl.deleteSampler(old);
		this.samplers[id] = undefined;
		for (let slot = 0; slot < this.slotSamplers.length; slot++)
			if (this.slotSamplers[slot] === old) this.slotSamplers[slot] = null;
		for (let unit = 0; unit < this.unitSamplers.length; unit++)
			if (this.unitSamplers[unit] === old) this.unitSamplers[unit] = null;
		this.unitsChanged = true;
	}

	/** Attaches a render target to the bound framebuffer. */
	private attach(target: GlTexture): void {
		const gl = this.gl;
		const point = target.format.attachment;
		if (target.renderbuffer)
			gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, target.renderbuffer);
		else this.attachLevel(gl.FRAMEBUFFER, point, target, target.level, target.layer);
	}

	/**
	 * Makes a framebuffer with `first` in it, and `depth` when given. A `second` color target goes
	 * into the second color attachment, and the framebuffer then draws into both. It leaves the
	 * framebuffer bound.
	 */
	private makeFramebuffer(
		first: GlTexture,
		depth: GlTexture | null,
		second: GlTexture | null = null,
	): WebGLFramebuffer {
		const gl = this.gl;
		const framebuffer = gl.createFramebuffer();
		if (!framebuffer) throw new Error('WebGL2 could not create a framebuffer');
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		this.attach(first);
		if (depth) this.attach(depth);
		if (second) {
			this.attachLevel(gl.FRAMEBUFFER, COLOR_ATTACHMENT1, second, second.level, second.layer);
			gl.drawBuffers(TWO_DRAW_BUFFERS);
		}
		const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
		if (status !== gl.FRAMEBUFFER_COMPLETE) {
			gl.deleteFramebuffer(framebuffer);
			const target = describeFramebuffer(first, depth, second);
			const text = `${target} (status 0x${status.toString(16)})`;
			// A driver can answer a lost context's check with this status before the loss flag is
			// set. The renderer drops a frame error while the context is lost, and its recovery
			// then starts.
			if (gl.isContextLost())
				throw new Error(`WebGL2 lost its context inside a framebuffer check: ${text}`);
			throw new WebGL2TargetRefused(`WebGL2 cannot draw into ${text}`);
		}
		return framebuffer;
	}

	/**
	 * The framebuffer of passes that draw into `color`, with `depth` when given. A target that the
	 * render graph shares between a pass with depth and one without, as the scene color and a
	 * custom effect's target, keeps a framebuffer for each, so no frame makes one again: each new
	 * framebuffer's completeness check waits for the browser's GPU process, about 1.5 ms on a
	 * Pixel 10. A framebuffer is made again when its depth target changes.
	 */
	private colorFramebuffer(color: GlTexture, depth: GlTexture | null): WebGLFramebuffer {
		if (!depth) return this.soloFramebuffer(color);
		if (color.framebuffer && color.framebufferDepth === depth) return color.framebuffer;
		if (color.framebuffer) this.gl.deleteFramebuffer(color.framebuffer);
		color.framebuffer = this.makeFramebuffer(color, depth);
		color.framebufferDepth = depth;
		if (depth) this.joined.add(color);
		return color.framebuffer;
	}

	/**
	 * The framebuffer of a pass that draws into `color` and `second`, with `depth` when given, as
	 * the weighted layer's pass draws into its two sums. It is made again when a target changes.
	 */
	private pairFramebuffer(
		color: GlTexture,
		second: GlTexture,
		depth: GlTexture | null,
	): WebGLFramebuffer {
		if (color.pairFramebuffer && color.pairSecond === second && color.pairDepth === depth)
			return color.pairFramebuffer;
		this.forgetPair(color);
		color.pairFramebuffer = this.makeFramebuffer(color, depth, second);
		color.pairSecond = second;
		color.pairDepth = depth;
		this.joined.add(color);
		return color.pairFramebuffer;
	}

	/**
	 * The framebuffer with only `target` in it. A depth target draws with no draw buffer, so the
	 * pass never names a color that it does not write. Safari's WebGL2 path costs time for a color
	 * that a pass binds and invalidates without writing it, and that time follows the target's
	 * size (WebKit bug 328158).
	 */
	private soloFramebuffer(target: GlTexture): WebGLFramebuffer {
		if (!target.soloFramebuffer) {
			const framebuffer = this.makeFramebuffer(target, null);
			if (target.format.attachment === this.gl.DEPTH_ATTACHMENT)
				this.gl.drawBuffers(NO_DRAW_BUFFERS);
			target.soloFramebuffer = framebuffer;
		}
		return target.soloFramebuffer;
	}

	private beginPass(words: Uint32Array, floats: Float32Array, a: number, length: number): void {
		const gl = this.gl;
		this.skipDraws = false;
		const color = words[a] as number;
		const depth = words[a + 2] as number;
		// The weighted layer's pass names a second color target after the flags, before the label
		// and the scope. A pass without one leaves its word out, so the command is shorter.
		const second = length > 12 ? (words[a + 9] as number) : G.NO_TARGET;
		const flags = words[a + 8] as number;
		this.passResolve = words[a + 1] as number;
		this.passFlags = flags;
		this.passToCanvas = color === 0;
		this.passColor = null;
		const depthTarget = depth === G.NO_TARGET ? null : this.need(this.textures, depth, 'texture');
		this.passDepth = depthTarget;
		let framebuffer: WebGLFramebuffer | null;
		if (color === 0) {
			if (depthTarget) throw new Error('WebGL2 cannot draw into the canvas with a depth target');
			framebuffer = this.canvasTarget?.framebuffer ?? null;
			this.passWidth = this.canvasTarget?.width ?? this.canvas.width;
			this.passHeight = this.canvasTarget?.height ?? this.canvas.height;
		} else if (color === G.NO_TARGET) {
			if (!depthTarget) throw new Error('a render pass needs a color target or a depth target');
			framebuffer = this.soloFramebuffer(depthTarget);
			this.passWidth = depthTarget.width;
			this.passHeight = depthTarget.height;
		} else {
			const target = this.need(this.textures, color, 'texture');
			this.passColor = target;
			framebuffer =
				second === G.NO_TARGET
					? this.colorFramebuffer(target, depthTarget)
					: this.pairFramebuffer(target, this.need(this.textures, second, 'texture'), depthTarget);
			this.passWidth = target.width;
			this.passHeight = target.height;
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		this.passFramebuffer = framebuffer;
		// Each pass starts with its whole target, and with no vertex or index buffer, as on WebGPU.
		this.setViewport(0, 0, this.passWidth, this.passHeight);
		this.setDepthRange(0, 1);
		this.setScissorTest(false);
		this.vertexBuffer = 0;
		this.indexBuffer = 0;
		let clear = 0;
		if (flags & G.PASS_CLEAR_COLOR && color !== G.NO_TARGET) {
			this.setColorMask(true);
			const clearColor = this.clearColor;
			if (
				clearColor[0] !== floats[a + 3] ||
				clearColor[1] !== floats[a + 4] ||
				clearColor[2] !== floats[a + 5] ||
				clearColor[3] !== floats[a + 6]
			) {
				for (let k = 0; k < 4; k++) clearColor[k] = floats[a + 3 + k] as number;
				gl.clearColor(
					clearColor[0] as number,
					clearColor[1] as number,
					clearColor[2] as number,
					clearColor[3] as number,
				);
			}
			clear |= gl.COLOR_BUFFER_BIT;
		}
		if (flags & G.PASS_CLEAR_DEPTH && depthTarget) {
			if (!this.depthMask) {
				gl.depthMask(true);
				this.depthMask = true;
			}
			if (this.clearDepth !== floats[a + 7]) {
				this.clearDepth = floats[a + 7] as number;
				gl.clearDepth(this.depth.standard ? 1 - this.clearDepth : this.clearDepth);
			}
			clear |= gl.DEPTH_BUFFER_BIT;
		}
		if (clear) gl.clear(clear);
	}

	private endPass(): void {
		const gl = this.gl;
		// A resolve covers the whole target, as on WebGPU, but GL's scissor would limit it.
		this.setScissorTest(false);
		if (this.passToCanvas) return;
		const framebuffer = this.passFramebuffer;
		// Tile-based GPUs skip writing a target that the pass discards back to memory. A discard
		// comes while the pass's framebuffer is still the one drawn into, as ANGLE on Metal ends the
		// pass, with its stores, at a resolve's blit, which it draws as a pass of its own. The blit
		// reads the color, so a pass that resolves discards its color after the blit.
		const storeColor = (this.passFlags & G.PASS_STORE_COLOR) !== 0;
		const storeDepth = (this.passFlags & G.PASS_STORE_DEPTH) !== 0;
		const resolves = this.passResolve !== G.NO_TARGET;
		const keepsColor = storeColor || resolves;
		// Invalidate only the attachments the pass has. GL ignores one it lacks, but a color-only
		// pass, as each fullscreen step of an effect, need not name a depth it never bound: Safari
		// runs the invalidate on the thread that draws before it draws the pass. The lists are made
		// once, because this runs for every pass of every frame.
		const discardColor = this.passColor !== null && !keepsColor;
		const discardDepth = this.passDepth !== null && !storeDepth;
		if (discardColor && discardDepth) gl.invalidateFramebuffer(gl.DRAW_FRAMEBUFFER, DISCARD_BOTH);
		else if (discardColor) gl.invalidateFramebuffer(gl.DRAW_FRAMEBUFFER, DISCARD_COLOR);
		else if (discardDepth) gl.invalidateFramebuffer(gl.DRAW_FRAMEBUFFER, DISCARD_DEPTH);
		if (resolves) {
			const into =
				this.passResolve === 0
					? (this.canvasTarget?.framebuffer ?? null)
					: this.soloFramebuffer(this.need(this.textures, this.passResolve, 'texture'));
			gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
			gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, into);
			this.setColorMask(true);
			const width = this.passWidth;
			const height = this.passHeight;
			gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
		}
		const depth = this.passDepth;
		if (storeDepth && depth?.renderbuffer && depth.texture) this.copyDepth(framebuffer, depth);
		if (resolves && !storeColor) {
			gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
			gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, DISCARD_COLOR);
		}
	}

	/**
	 * Copies one sample of each pixel of a multisampled depth target into the texture that shaders
	 * read in its place. GL copies a multisampled depth through a blit, of the whole target.
	 */
	private copyDepth(framebuffer: WebGLFramebuffer | null, depth: GlTexture): void {
		const gl = this.gl;
		if (!depth.copyFramebuffer) {
			const copy = gl.createFramebuffer();
			if (!copy) throw new Error('WebGL2 could not create a framebuffer');
			gl.bindFramebuffer(gl.FRAMEBUFFER, copy);
			gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth.texture, 0);
			depth.copyFramebuffer = copy;
		}
		gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
		gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, depth.copyFramebuffer);
		if (!this.depthMask) {
			gl.depthMask(true);
			this.depthMask = true;
		}
		const { width, height } = depth;
		gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
	}

	/** Sets the viewport from a rectangle given from the target's top, as GL counts from its bottom. */
	private setViewport(x: number, y: number, width: number, height: number): void {
		this.setGlViewport(x, this.passHeight - y - height, width, height);
	}

	/** Sets GL's viewport, a rectangle counted from the target's bottom. */
	private setGlViewport(x: number, bottom: number, width: number, height: number): void {
		const viewport = this.viewport;
		if (
			viewport[0] === x &&
			viewport[1] === bottom &&
			viewport[2] === width &&
			viewport[3] === height
		)
			return;
		this.gl.viewport(x, bottom, width, height);
		viewport[0] = x;
		viewport[1] = bottom;
		viewport[2] = width;
		viewport[3] = height;
	}

	private setDepthRange(near: number, far: number): void {
		if (this.depthNear === near && this.depthFar === far) return;
		if (this.depth.standard) this.gl.depthRange(1 - far, 1 - near);
		else this.gl.depthRange(near, far);
		this.depthNear = near;
		this.depthFar = far;
	}

	/** The faces that a pipeline's state flags cull: GL's `BACK` or `FRONT`, or 0 for none. */
	private cullOf(flags: number): number {
		if (flags & G.STATE_CULL_NONE) return 0;
		return flags & G.STATE_CULL_FRONT ? this.gl.FRONT : this.gl.BACK;
	}

	/** Culls `face`, GL's `BACK` or `FRONT`, or nothing for 0. */
	private setCullFace(face: number): void {
		const gl = this.gl;
		const was = this.cullFace;
		if (was === face) return;
		if (face === 0) gl.disable(gl.CULL_FACE);
		else {
			if (was === 0) gl.enable(gl.CULL_FACE);
			if (face !== this.cullMode) {
				gl.cullFace(face);
				this.cullMode = face;
			}
		}
		this.cullFace = face;
	}

	private setDepthTest(on: boolean): void {
		if (this.depthTest === on) return;
		if (on) this.gl.enable(this.gl.DEPTH_TEST);
		else this.gl.disable(this.gl.DEPTH_TEST);
		this.depthTest = on;
	}

	private setScissorTest(on: boolean): void {
		if (this.scissorTest === on) return;
		if (on) this.gl.enable(this.gl.SCISSOR_TEST);
		else this.gl.disable(this.gl.SCISSOR_TEST);
		this.scissorTest = on;
	}

	/** Sets the scissor from a rectangle given from the target's top, as GL counts from its bottom. */
	private setScissor(x: number, y: number, width: number, height: number): void {
		this.setScissorTest(true);
		const bottom = this.passHeight - y - height;
		const scissor = this.scissor;
		if (scissor[0] === x && scissor[1] === bottom && scissor[2] === width && scissor[3] === height)
			return;
		this.gl.scissor(x, bottom, width, height);
		scissor[0] = x;
		scissor[1] = bottom;
		scissor[2] = width;
		scissor[3] = height;
	}

	private setPipeline(p: Pipeline): void {
		this.warm?.used(p);
		const program = p.program;
		program.setIn = this.replays;
		if (program.waiting && this.waitForPrograms) this.compileNow(program);
		this.skipDraws =
			program.joined?.failed === true ||
			program.objects?.refused === true ||
			!this.compiled(program);
		if (this.skipDraws) return;
		if (program.joined) {
			try {
				this.useProgram(program);
			} catch (error) {
				this.joinFailed(program, error instanceof Error ? error.message : String(error));
				this.skipDraws = true;
				return;
			}
		} else if (program.objects) {
			if (!this.useObjectsProgram(program)) {
				this.skipDraws = true;
				return;
			}
		} else this.useProgram(program);
		if (this.current?.program !== program && program.textureUnits.length > 0)
			this.unitsChanged = true;
		this.current = p;
		this.setCullFace(p.cull);
		this.setDepthTest(p.depth);
		if (p.depthWrite !== this.depthMask) {
			this.gl.depthMask(p.depthWrite);
			this.depthMask = p.depthWrite;
		}
		if (p.depthFunc !== this.depthFunc) {
			this.gl.depthFunc(p.depthFunc);
			this.depthFunc = p.depthFunc;
		}
		this.setColorMask(p.colorWrite);
		this.setPolygonOffset(p.offsetFactor, p.offsetUnits);
		if (p.blend !== this.blend) this.setBlend(p.blend);
		this.setAlphaToCoverage(p.alphaToCoverage);
	}

	/** GL's depth function that passes nearer surfaces in the backend's depth mode. */
	private nearerPasses(): number {
		return this.depth.standard ? this.gl.LESS : this.gl.GREATER;
	}

	/**
	 * GL's depth function of a pipeline's state flags. A pipeline without the depth test still
	 * keeps GL's test on, with a function that passes every fragment: GL writes no depth while its
	 * test is off, and the pipeline writes none either way. After the depth prepass, the opaque
	 * pass draws only at the depth that the prepass found, in every depth mode. A background at the
	 * far plane draws where the target still holds the far plane.
	 */
	private depthFuncOf(flags: number): number {
		const gl = this.gl;
		if (flags & G.STATE_NO_DEPTH_TEST) return gl.ALWAYS;
		if (flags & G.STATE_DEPTH_OR_EQUAL) return this.depth.standard ? gl.LEQUAL : gl.GEQUAL;
		return flags & G.STATE_DEPTH_EQUAL ? gl.EQUAL : this.nearerPasses();
	}

	/** Lets draws write color, or keeps the color targets as they are. */
	private setColorMask(on: boolean): void {
		if (on === this.colorMask) return;
		this.gl.colorMask(on, on, on, on);
		this.colorMask = on;
	}

	/**
	 * Sets GL's blending for a blend mode, whose fragments write color premultiplied by alpha, as
	 * the WebGPU backend's blend states do.
	 */
	private setBlend(mode: number): void {
		const gl = this.gl;
		if (!mode) gl.disable(gl.BLEND);
		else {
			if (!this.blend) gl.enable(gl.BLEND);
			if (mode === G.STATE_BLEND_ADDITIVE) gl.blendFunc(gl.ONE, gl.ONE);
			else if (mode === G.STATE_BLEND_MULTIPLY)
				gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
			else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
		}
		this.blend = mode;
	}

	/** Turns GL's alpha to coverage on or off, which only multisampled targets heed. */
	private setAlphaToCoverage(on: boolean): void {
		if (on === this.alphaToCoverage) return;
		if (on) this.gl.enable(this.gl.SAMPLE_ALPHA_TO_COVERAGE);
		else this.gl.disable(this.gl.SAMPLE_ALPHA_TO_COVERAGE);
		this.alphaToCoverage = on;
	}

	/** Sets GL's polygon offset, switched on only while it moves depth. */
	private setPolygonOffset(factor: number, units: number): void {
		if (this.offsetFactor === factor && this.offsetUnits === units) return;
		const gl = this.gl;
		const on = factor !== 0 || units !== 0;
		if (on !== (this.offsetFactor !== 0 || this.offsetUnits !== 0)) {
			if (on) gl.enable(gl.POLYGON_OFFSET_FILL);
			else gl.disable(gl.POLYGON_OFFSET_FILL);
		}
		if (on) gl.polygonOffset(factor, units);
		this.offsetFactor = factor;
		this.offsetUnits = units;
	}

	private setBindGroup(words: Uint32Array, a: number): void {
		const gl = this.gl;
		const group = words[a] as number;
		const entries = this.need(this.bindGroups, words[a + 1] as number, 'bind group');
		const offsets = words[a + 2] as number;
		// The group's dynamic offsets apply to its buffer entries, in order.
		let dynamic = 0;
		for (let k = 0; k < entries.length; k++) {
			const entry = entries[k] as BindEntry;
			const slot = slotOf(group, entry.binding);
			if (entry.kind === G.RESOURCE_BUFFER) {
				const buffer = this.need(this.buffers, entry.resource, 'buffer');
				const offset = entry.offset + (dynamic < offsets ? (words[a + 3 + dynamic] as number) : 0);
				dynamic++;
				const size = entry.size || buffer.size - offset;
				if (
					this.blockBuffers[slot] !== buffer ||
					this.blockOffsets[slot] !== offset ||
					this.blockSizes[slot] !== size
				) {
					// A slot past the binding points that every device has holds a range only for
					// programs that read it as a texture.
					if (slot < MIN_UNIFORM_BLOCK_SLOTS)
						gl.bindBufferRange(gl.UNIFORM_BUFFER, slot, buffer.buffer, offset, size);
					this.blockBuffers[slot] = buffer;
					this.blockOffsets[slot] = offset;
					this.blockSizes[slot] = size;
					// A program that reads the slot as a texture reads a copy of the range.
					this.slotTextures[slot] = null;
					this.unitsChanged = true;
				}
			} else if (entry.kind === G.RESOURCE_TEXTURE) {
				const texture = this.boundTextureOf(entry.resource);
				if (this.slotTextures[slot] !== texture.texture) {
					this.slotTextures[slot] = texture.texture;
					this.slotTargets[slot] = texture.target;
					this.unitsChanged = true;
				}
				// The slot's texture replaces a buffer range that a program read through a copy, so
				// the range binds again when a bind group next leaves it there.
				this.blockBuffers[slot] = undefined;
			} else if (entry.kind === G.RESOURCE_SAMPLER) {
				const sampler = this.need(this.samplers, entry.resource, 'sampler');
				if (this.slotSamplers[slot] !== sampler) {
					this.slotSamplers[slot] = sampler;
					this.unitsChanged = true;
				}
			}
		}
	}

	/**
	 * The vertex array of a draw without indices: the current vertex buffer in the layout of the
	 * pipeline's template, or none where the template's vertex shader makes its vertices. Such a
	 * draw ignores a vertex buffer that earlier draws of the pass bound, as WebGPU does: the
	 * background draws after the depth prepass's meshes in one pass.
	 */
	private drawVertexArray(): WebGLVertexArrayObject {
		const layout = this.current?.vertices;
		return layout ? this.layoutVertexArray(layout) : this.emptyVertexArray();
	}

	/** The vertex array of the current vertex buffer in a template's own layout. */
	private layoutVertexArray(layout: GPUVertexBufferLayout): WebGLVertexArrayObject {
		const vertices = this.need(this.buffers, this.vertexBuffer, 'buffer').buffer;
		const cached = this.layoutArrays[this.vertexBuffer];
		if (cached && cached.vertices === vertices && cached.layout === layout) return cached.vao;
		if (cached) this.gl.deleteVertexArray(cached.vao);
		return this.createLayoutVertexArray(vertices, layout);
	}

	/**
	 * Makes the vertex array of the current vertex buffer in a template's layout. It runs only when
	 * the buffer or the layout change.
	 */
	private createLayoutVertexArray(
		vertices: WebGLBuffer,
		layout: GPUVertexBufferLayout,
	): WebGLVertexArrayObject {
		const gl = this.gl;
		const vao = gl.createVertexArray();
		if (!vao) throw new Error('WebGL2 could not create a vertex array');
		this.useVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
		// An attribute of the instance's step moves on once for each instance. Integer formats
		// reach the shader as integers.
		const divisor = layout.stepMode === 'instance' ? 1 : 0;
		for (const attribute of layout.attributes) {
			const [size, type, normalized] = glAttribute(gl, attribute.format);
			const location = attribute.shaderLocation;
			gl.enableVertexAttribArray(location);
			if (attribute.format.startsWith('uint') || attribute.format.startsWith('sint'))
				gl.vertexAttribIPointer(location, size, type, layout.arrayStride, attribute.offset);
			else
				gl.vertexAttribPointer(
					location,
					size,
					type,
					normalized,
					layout.arrayStride,
					attribute.offset,
				);
			gl.vertexAttribDivisor(location, divisor);
		}
		this.layoutArrays[this.vertexBuffer] = { vao, vertices, layout };
		return vao;
	}

	/**
	 * A vertex array with no attributes, for draws that read no vertex buffer: their vertex shaders
	 * make vertices.
	 */
	private emptyVertexArray(): WebGLVertexArrayObject {
		if (!this.shaderVertices) {
			this.shaderVertices = this.gl.createVertexArray();
			if (!this.shaderVertices) throw new Error('WebGL2 could not create a vertex array');
		}
		return this.shaderVertices;
	}

	/**
	 * Binds the vertex array of the current vertex and index buffers, which holds every attribute
	 * of the current pipeline's vertex format. A program reads the attributes it declares, and any
	 * other location reads GL's constant default.
	 */
	private useMeshVertexArray(): void {
		const gl = this.gl;
		const p = this.current;
		if (!p) throw new Error('draw list draws before it sets a pipeline');
		const format = p.vertexFormat;
		const vertices = this.need(this.buffers, this.vertexBuffer, 'buffer').buffer;
		const indices = this.need(this.buffers, this.indexBuffer, 'buffer').buffer;
		const cached = this.vertexArrays[this.vertexBuffer];
		if (
			cached &&
			cached.vertices === vertices &&
			cached.indices === indices &&
			cached.format === format
		) {
			this.useVertexArray(cached.vao);
			return;
		}
		if (cached) gl.deleteVertexArray(cached.vao);
		this.createMeshVertexArray(vertices, indices, format);
	}

	/**
	 * Makes and binds the vertex array of the current vertex buffer. It runs only when the buffers
	 * or the format change, and keeps its closure out of the function that every draw calls.
	 */
	private createMeshVertexArray(vertices: WebGLBuffer, indices: WebGLBuffer, format: number): void {
		const gl = this.gl;
		const vao = gl.createVertexArray();
		if (!vao) throw new Error('WebGL2 could not create a vertex array');
		this.useVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
		const stride = vertexStride(format);
		const point = (attribute: VertexAttribute) => pointAttribute(gl, stride, attribute);
		forEachVertexAttribute(format, point);
		forEachFallbackAttribute(format, point);
		gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
		this.vertexArrays[this.vertexBuffer] = { vao, vertices, indices, format };
	}

	/** Readies the current program for a draw: its first instance, and its units' samplers. */
	private prepareDraw(firstInstance: number): void {
		const gl = this.gl;
		const p = this.current?.program;
		if (!p) throw new Error('draw list draws before it sets a pipeline');
		if (p.firstInstance && p.firstInstanceValue !== firstInstance) {
			gl.uniform1ui(p.firstInstance, firstInstance);
			p.firstInstanceValue = firstInstance;
		}
		if (!this.unitsChanged) return;
		// Each unit that the program reads gets the texture of its slot, and the sampler that its
		// triple names, or none for texelFetch, which a comparison sampler left on the unit would
		// break.
		const units = p.textureUnits;
		for (let k = 0; k < units.length; k += 3) {
			const unit = units[k] as number;
			const slot = units[k + 1] as number;
			const sampler = units[k + 2] as number;
			const texture = this.slotTextures[slot];
			if (texture) this.bindTexture(unit, this.slotTargets[slot] as number, texture);
			else if (this.blockBuffers[slot])
				this.bindTexture(unit, this.gl.TEXTURE_2D, this.copyOfBlock(slot));
			this.bindUnitSampler(unit, sampler < 0 ? null : (this.slotSamplers[sampler] ?? null));
		}
		this.unitsChanged = false;
	}

	/**
	 * The texture copy of the uniform buffer range that a bind group left at a slot, for a shader
	 * that reads the slot as a texture: one texel of four unsigned integers per 16 bytes, in one
	 * row. The multi-draw vertex shaders read their draw records so, since some Adreno drivers fail
	 * to link a program whose vertex shader reads a uniform array at the draw index. The copy runs on
	 * the GPU, from the buffer, and again only after a write into the buffer.
	 */
	private copyOfBlock(slot: number): WebGLTexture {
		const gl = this.gl;
		const buffer = this.blockBuffers[slot] as GlBuffer;
		const offset = this.blockOffsets[slot] as number;
		const width = (this.blockSizes[slot] as number) >> 4;
		buffer.copies ??= [];
		const copies = buffer.copies;
		let copy: BlockCopy | undefined;
		for (let k = 0; k < copies.length && !copy; k++) {
			const known = copies[k] as BlockCopy;
			if (known.offset === offset && known.width === width) copy = known;
		}
		// A copy that no draw has read since the buffer's last write takes the new range, so the
		// textures stay as many as the ranges that draws read between two writes. Ranges move each
		// frame with the ring's slots, so the copies are taken over in place, which allocates nothing.
		for (let k = 0; k < copies.length && !copy; k++) {
			const stale = copies[k] as BlockCopy;
			if (stale.writes !== buffer.writes && stale.width === width) {
				stale.offset = offset;
				stale.writes = -1;
				copy = stale;
			}
		}
		if (!copy) {
			const texture = gl.createTexture();
			if (!texture) throw new Error('WebGL2 could not create a texture');
			this.editTexture(UPLOAD_UNIT, gl.TEXTURE_2D, texture);
			gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32UI, width, 1);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
			this.gpuMemory.addTextures(width * 16);
			copy = { texture, offset, width, writes: -1 };
			copies.push(copy);
		}
		if (copy.writes !== buffer.writes) {
			this.editTexture(UPLOAD_UNIT, gl.TEXTURE_2D, copy.texture);
			gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, buffer.buffer);
			gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, offset);
			gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
			copy.writes = buffer.writes;
		}
		return copy.texture;
	}

	/** Binds a sampler to a texture unit, or none. */
	private bindUnitSampler(unit: number, sampler: WebGLSampler | null): void {
		if ((this.unitSamplers[unit] ?? null) === sampler) return;
		this.gl.bindSampler(unit, sampler);
		this.unitSamplers[unit] = sampler;
	}

	/**
	 * Draws a run of buckets in one multi-draw call. Safari reads all of an array that a multi-draw
	 * call gets, not just the entries its draws use, so a view on engine memory would cost time in
	 * proportion to the memory: over 200 ms a call at 16 MB. The draws' three lists therefore go
	 * into a small array of their own, which a loop fills without making a view.
	 */
	private multiDrawIndexed(words: Uint32Array, a: number): void {
		const ext = this.multiDraw;
		if (!ext) throw new Error('this WebGL2 context has no WEBGL_multi_draw');
		const count = words[a] as number;
		const ints = this.ints;
		const counts = (words[a + 1] as number) / 4;
		const offsets = (words[a + 2] as number) / 4;
		const instances = (words[a + 3] as number) / 4;
		this.useMeshVertexArray();
		this.prepareDraw(0);
		const mode = (this.current as Pipeline).mode;
		// Even one draw takes the multi-draw call: a plain draw leaves gl_DrawID undefined, and a
		// build that reads it for its draw record would read another record's data. The call
		// defines it as the draw's place, 0 for the first.
		if (this.drawLists.length < 3 * count) this.drawLists = new Int32Array(3 * count);
		const lists = this.drawLists;
		let drawn = 0;
		let triangles = 0;
		for (let k = 0; k < count; k++) {
			const instanceCount = ints[instances + k] as number;
			lists[k] = ints[counts + k] as number;
			lists[count + k] = ints[offsets + k] as number;
			lists[2 * count + k] = instanceCount;
			drawn += instanceCount;
			triangles += Math.floor((ints[counts + k] as number) / 3) * instanceCount;
		}
		this.counts.instances += drawn;
		if (mode === TRIANGLES) this.counts.triangles += triangles;
		ext.multiDrawElementsInstancedWEBGL(
			mode,
			lists,
			0,
			this.indexType,
			lists,
			count,
			lists,
			2 * count,
			count,
		);
		this.counts.drawCalls += count;
		this.programTimes?.drew(this.gl, (this.current as Pipeline).program);
	}

	destroy(): void {
		this.early?.stop();
		this.early = undefined;
		this.queue.clear();
		const gl = this.gl;
		for (let id = 0; id < this.buffers.length; id++) this.destroyBuffer(id);
		for (let id = 0; id < this.textures.length; id++) this.destroyTexture(id);
		for (let id = 0; id < this.samplers.length; id++) this.destroySampler(id);
		if (this.ownsImages) this.images.clear();
		for (const p of this.programs.values()) gl.deleteProgram(p.program);
		for (const v of this.vertexArrays) if (v) gl.deleteVertexArray(v.vao);
		for (const v of this.layoutArrays) if (v) gl.deleteVertexArray(v.vao);
		if (this.shaderVertices) gl.deleteVertexArray(this.shaderVertices);
		if (this.copyFramebuffer) gl.deleteFramebuffer(this.copyFramebuffer);
		this.rewrites.destroy();
		if (this.mipFramebuffer) gl.deleteFramebuffer(this.mipFramebuffer);
		if (this.mipSampler) gl.deleteSampler(this.mipSampler);
		for (const spare of this.spares.values()) this.deleteSpare(spare);
		this.spares.clear();
	}

	/** Deletes a spare texture, and takes its bytes off the memory total. */
	private deleteSpare(spare: GlTexture): void {
		this.gl.deleteTexture(spare.texture);
		this.gpuMemory.addTextures(-spare.bytes);
	}
}
