// Hidden draws on WebGL2: a driver finishes a program's shader at its first draw, not when it links,
// so a start draws one hidden pixel with each program as soon as it can. The draws fill a 1 by 1
// target of the pipeline's formats and sample count, with the pipeline's blend, masks and vertex
// layout, so the driver builds the pipeline that the scene's first draws use. A fence follows each
// draw, and a step waits for it for a short time: a warm driver signals it at once and the step
// goes on to the next waiting program, while a slow one ends the step and the next step polls the
// fence. So a warm start draws its programs in a few frames and a cold one keeps one hidden draw on
// its way at a time. The hidden draws draw only inside the drawing thread's requestAnimationFrame
// callback: that thread's frame loop steps them once per callback, and a step draws ready waiting
// programs while its time budget lasts. A command noted outside a callback waits for the next step.
// The module loads on demand from the WebGL2 backend, stops and frees every GL object once the
// scene shows, and does nothing on a lost context or where builds ahead stall the page.

import * as G from '../../generated/gpu';
import { drawsTwoColors } from '../build-kinds';
import {
	forEachFallbackAttribute,
	forEachVertexAttribute,
	type VertexAttribute,
	vertexStride,
} from '../vertex-format';
import {
	MIN_UNIFORM_BLOCK_SLOTS,
	type ProgramRole,
	programRole,
	slotOf,
	UPLOAD_UNIT,
} from './program-bindings';
import type { GlslTemplate, Program } from './programs';
import { glAttribute, pointAttribute } from './vertex-gl';
import { warmKeyOf } from './warm-key';

/** A target format that a hidden draw's framebuffer attachment needs. */
export interface WarmTargetFormat {
	readonly internal: number;
	readonly attachment: number;
}

/** What the hidden draws ask of the WebGL2 backend that owns their GL objects and state. */
export interface WarmHost {
	/** Looks over the background program compiles, so a program that finished is seen. */
	look(): void;
	/** The program of a template, permutation and role, if it exists. */
	program(template: number, permutation: number, role: ProgramRole): Program | undefined;
	/** The template of a render pipeline template id, with its vertex layout. */
	template(template: number): GlslTemplate | undefined;
	/** True when the program can be drawn now, without waiting for its compile or refusing to link. */
	canDraw(program: Program): boolean;
	/**
	 * Binds the program and the pipeline state that `command` names for one hidden draw, and gives
	 * the primitive mode it draws, or undefined when the program cannot draw.
	 */
	begin(program: Program, command: Uint32Array): number | undefined;
	/** Ends a hidden draw, restoring the state that the next draw needs. */
	end(): void;
	/** True when hidden draws must stop: a lost context, builds stalled, or the scene already shown. */
	stopped(): boolean;
	/** The device's largest sample count. */
	readonly maxSamples: number;
	/** The GL format that a draw list's format code names. */
	format(code: number): WarmTargetFormat | undefined;
	/** Binds a uniform buffer to a block binding slot and lets the next draw bind that slot again. */
	bindBlock(slot: number, buffer: WebGLBuffer): void;
	/** Binds a texture on a unit through the backend's state cache. */
	bindTexture(unit: number, target: number, texture: WebGLTexture | null): void;
	/** Binds a sampler on a unit through the backend's state cache. */
	bindSampler(unit: number, sampler: WebGLSampler | null): void;
	/** Binds a vertex array through the backend's state cache. */
	bindVertexArray(vao: WebGLVertexArrayObject | null): void;
	/** Forgets the backend's cached texture binding on a unit, after a hidden draw's texture went. */
	forgetTextureUnit(unit: number): void;
}

/** A command that a hidden draw may warm: a pipeline the frame created, or one that a list named. */
export interface WarmCommand {
	readonly kind: 'created' | 'listed';
	readonly words: Uint32Array;
}

/** A hidden draw's target: a framebuffer and the renderbuffers that hold its color and depth. */
interface WarmTarget {
	readonly framebuffer: WebGLFramebuffer;
	readonly renderbuffers: readonly WebGLRenderbuffer[];
}

/** The draw buffers of a target with no color attachment. */
const NO_DRAW_BUFFERS = [0];
/** The second color attachment, and the draw buffers of a target with both. */
const COLOR_ATTACHMENT1 = 0x8ce1;
const TWO_DRAW_BUFFERS = [0x8ce0, COLOR_ATTACHMENT1];

/** The least time between two steps, in ms, measured from the frame callback's timestamps. */
const LOOK_MS = 4;
/**
 * The most time that a step spends drawing, in ms. Until the first frame draws the frames are held
 * and the loading card is up, so a step draws back to back as the held builds do, yet stays under
 * the wait that the stall watch of the builds ahead counts as a stall.
 */
const STEP_BUDGET_MS = 100;
/**
 * The most time that a step waits for a hidden draw's fence before it ends, in ms. A warm driver
 * signals it at once, so the next draw follows; a cold one makes the driver finish the shader,
 * which takes longer, and the step leaves the fence for the next callback to poll. So a warm start
 * draws its programs in a few frames and a cold one keeps one hidden draw on its way at a time.
 */
const FENCE_WAIT_MS = 8;
/** The steps between two questions about the background compiles, which are slow on some browsers. */
const COMPILE_LOOKS = 4;
/** The least time that the hidden draws get between two pauses, in ms. */
const PAUSE_GAP_MS = 100;
/**
 * How long a refused pause holds the hidden draws back, in ms, unless the engine asks again. It
 * outlasts the gap between two frames of a slow start, so the next frame can still get its pause.
 */
const REFUSED_PAUSE_MS = 500;

/**
 * Draws one hidden pixel with each program of the last start's list and of the pipelines that the
 * frames create before the first drawn frame.
 */
export class WarmDraws {
	private readonly pending = new Map<string, Uint32Array>();
	private readonly warmed = new Set<string>();
	private readonly seen = new Set<string>();
	private readonly targets = new Map<string, WarmTarget | null>();
	private readonly blanks = new Map<number, readonly [number, WebGLTexture]>();
	private readonly blankUnits = new Set<number>();
	private readonly uniformTypes = new WeakMap<Program, Map<string, number>>();
	private fence: WebGLSync | null = null;
	private zero: WebGLBuffer | null = null;
	private vertices: WebGLBuffer | null = null;
	private activeVao: WebGLVertexArrayObject | null = null;
	private stopped = false;
	/** The timestamp of the last step that ran, in ms, or -Infinity before the first. */
	private lastStep = Number.NEGATIVE_INFINITY;
	/** The steps so far, of which each `COMPILE_LOOKS`th asks about the background compiles. */
	private looks = 0;
	/** When the pause ends, in ms: never for a granted one, until `resume`. */
	private pausedUntil = 0;
	/** When the last pause ended, in ms. */
	private resumedAt = -PAUSE_GAP_MS;

	constructor(
		private readonly host: WarmHost,
		private readonly gl: WebGL2RenderingContext,
		pending: readonly WarmCommand[] = [],
	) {
		for (const command of pending)
			if (command.kind === 'created') this.created(command.words);
			else this.listed(command.words);
	}

	/** True once the hidden draws stopped. */
	get isStopped(): boolean {
		return this.stopped;
	}

	/** Schedules a hidden draw for a render pipeline that a frame created. */
	created(words: Uint32Array): void {
		this.schedule(warmKeyOf(words, 0), words);
	}

	/** Schedules a hidden draw for a render pipeline that a pipeline list named. */
	listed(words: Uint32Array): void {
		this.schedule(warmKeyOf(words, 0), words);
	}

	/** Notes that a real draw used a pipeline, which cancels its hidden draw and its later ones. */
	used(key: string | undefined): void {
		if (this.stopped || key === undefined) return;
		this.seen.add(key);
		this.pending.delete(key);
	}

	/**
	 * Holds the hidden draws back while the engine times how long the GPU's queue takes, and says
	 * whether none is on its way there, so the timing can start. A granted pause lasts until
	 * `resume`. While a draw is still on its way, the pause is refused: a later call asks again, and
	 * the draws go on after `REFUSED_PAUSE_MS` when none comes. The draws keep `PAUSE_GAP_MS` between
	 * two pauses, so timings in a row do not hold them up.
	 */
	pause(): boolean {
		if (this.stopped) return true;
		const now = performance.now();
		if (now >= this.pausedUntil && now - this.resumedAt < PAUSE_GAP_MS) return false;
		const granted = this.fence === null;
		this.pausedUntil = granted ? Number.POSITIVE_INFINITY : now + REFUSED_PAUSE_MS;
		return granted;
	}

	/** Ends a pause. */
	resume(): void {
		if (this.pausedUntil === 0) return;
		this.pausedUntil = 0;
		this.resumedAt = performance.now();
	}

	private schedule(key: string, words: Uint32Array): void {
		if (this.stopped || this.seen.has(key) || this.warmed.has(key) || this.pending.has(key)) return;
		this.pending.set(key, words);
	}

	/**
	 * Takes one step inside the drawing thread's animation frame callback: looks over the compiles,
	 * waits for the last step's fence, and draws ready waiting programs while `STEP_BUDGET_MS`
	 * lasts. After each draw it waits up to `FENCE_WAIT_MS` for that draw's fence and leaves the
	 * rest of the work for later steps when the driver is not done. Steps run at most once in
	 * `LOOK_MS` of the callback's timestamps. Nothing draws outside a callback.
	 */
	step(timestamp: number): void {
		if (this.stopped) return;
		if (timestamp - this.lastStep < LOOK_MS) return;
		this.lastStep = timestamp;
		const { gl, host } = this;
		if (gl.isContextLost() || host.stopped()) {
			this.stop();
			return;
		}
		if (this.looks++ % COMPILE_LOOKS === 0) host.look();
		if (this.fence) {
			if (gl.getSyncParameter(this.fence, gl.SYNC_STATUS) !== gl.SIGNALED) return;
			gl.deleteSync(this.fence);
			this.fence = null;
		}
		if (timestamp < this.pausedUntil) return;
		const until = performance.now() + STEP_BUDGET_MS;
		for (const [key, command] of this.pending) {
			if (performance.now() >= until) break;
			const program = host.program(
				command[1] as number,
				command[2] as number,
				programRole(command, 0),
			);
			if (!program || !host.canDraw(program)) continue;
			this.pending.delete(key);
			let mode: number | undefined;
			try {
				mode = host.begin(program, command);
			} catch {
				mode = undefined;
			}
			if (mode === undefined) {
				if (host.stopped() || gl.isContextLost()) return;
				continue;
			}
			let drew = false;
			try {
				drew = this.draw(program, command, mode);
				if (drew) this.warmed.add(key);
			} catch {
				// A hidden draw must never fail the start: the scene's own draw reports its error.
			} finally {
				if (this.activeVao) {
					host.bindVertexArray(null);
					gl.deleteVertexArray(this.activeVao);
					this.activeVao = null;
				}
				host.end();
			}
			if (drew) {
				// A fence follows each draw. A warm driver signals it within the wait, and the next
				// draw of this step follows; a slow one leaves the fence to the next step's poll.
				if (this.fence) {
					gl.deleteSync(this.fence);
					this.fence = null;
				}
				const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
				gl.flush();
				if (fence) {
					const left = until - performance.now();
					const waited =
						left > 0
							? gl.clientWaitSync(fence, 0, Math.min(left, FENCE_WAIT_MS) * 1e6)
							: gl.TIMEOUT_EXPIRED;
					if (waited !== gl.ALREADY_SIGNALED && waited !== gl.CONDITION_SATISFIED) {
						this.fence = fence;
						return;
					}
					gl.deleteSync(fence);
				}
				if (this.looks++ % COMPILE_LOOKS === 0) host.look();
			}
		}
	}

	/** The target of a pipeline's formats, with the weighted layer's second color where `two` asks. */
	private target(color: number, depth: number, samples: number, two: boolean): WarmTarget | null {
		const name = `${color} ${depth} ${samples} ${two}`;
		const known = this.targets.get(name);
		if (known !== undefined) return known;
		const { gl, host } = this;
		const framebuffer = gl.createFramebuffer();
		if (!framebuffer) {
			this.targets.set(name, null);
			return null;
		}
		const renderbuffers: WebGLRenderbuffer[] = [];
		let complete = true;
		gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
		for (const [at, code] of [color, depth, two ? G.FORMAT_R16_FLOAT : G.FORMAT_NONE].entries()) {
			if (code === G.FORMAT_NONE) continue;
			const format = host.format(code);
			const renderbuffer = format && gl.createRenderbuffer();
			if (!format || !renderbuffer) {
				complete = false;
				break;
			}
			renderbuffers.push(renderbuffer);
			gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
			if (samples > 1)
				gl.renderbufferStorageMultisample(
					gl.RENDERBUFFER,
					Math.min(samples, host.maxSamples),
					format.internal,
					1,
					1,
				);
			else gl.renderbufferStorage(gl.RENDERBUFFER, format.internal, 1, 1);
			const attachment = at === 2 ? COLOR_ATTACHMENT1 : format.attachment;
			gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, renderbuffer);
		}
		if (complete && two) gl.drawBuffers(TWO_DRAW_BUFFERS);
		else if (complete && color === G.FORMAT_NONE) gl.drawBuffers(NO_DRAW_BUFFERS);
		if (!complete || gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.deleteFramebuffer(framebuffer);
			for (const renderbuffer of renderbuffers) gl.deleteRenderbuffer(renderbuffer);
			this.targets.set(name, null);
			return null;
		}
		const made: WarmTarget = { framebuffer, renderbuffers };
		this.targets.set(name, made);
		return made;
	}

	private blank(type: number): readonly [number, WebGLTexture] {
		const known = this.blanks.get(type);
		if (known) return known;
		const { gl, host } = this;
		const one = gl.TEXTURE_2D,
			many = gl.TEXTURE_2D_ARRAY,
			cube = gl.TEXTURE_CUBE_MAP,
			deep = gl.TEXTURE_3D;
		const kinds: Record<number, readonly [number, number]> = {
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
		if (!kind) throw new Error(`no blank texture for sampler type ${type}`);
		const [target, internal] = kind;
		const texture = gl.createTexture();
		if (!texture) throw new Error('WebGL2 could not create a texture');
		host.bindTexture(UPLOAD_UNIT, target, texture);
		if (target === many || target === deep) gl.texStorage3D(target, 1, internal, 1, 1, 1);
		else gl.texStorage2D(target, 1, internal, 1, 1);
		gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		if (internal === gl.DEPTH_COMPONENT24)
			gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
		const made: readonly [number, WebGLTexture] = [target, texture];
		this.blanks.set(type, made);
		return made;
	}

	/** The sampler type of each active uniform of a program, which its textures bind by. */
	private activeTypes(program: Program): Map<string, number> {
		let types = this.uniformTypes.get(program);
		if (types) return types;
		types = new Map();
		const { gl } = this;
		const count = gl.getProgramParameter(program.program, gl.ACTIVE_UNIFORMS) as number;
		for (let k = 0; k < count; k++) {
			const active = gl.getActiveUniform(program.program, k);
			if (active) types.set(active.name, active.type);
		}
		this.uniformTypes.set(program, types);
		return types;
	}

	/** Draws the hidden pixel with `program` into `target`, and says whether it drew. */
	private draw(program: Program, command: Uint32Array, mode: number): boolean {
		const { gl, host } = this;
		const template = host.template(command[1] as number);
		if (!template) return false;
		const target = this.target(
			command[3] as number,
			command[4] as number,
			command[5] as number,
			drawsTwoColors(command[1] as number, command[2] as number),
		);
		if (!target) return false;
		if (!this.zero) {
			const zero = gl.createBuffer();
			const vertices = gl.createBuffer();
			if (!zero || !vertices) throw new Error('WebGL2 could not create a hidden draw buffer');
			gl.bindBuffer(gl.UNIFORM_BUFFER, zero);
			gl.bufferData(gl.UNIFORM_BUFFER, 65536, gl.STATIC_DRAW);
			gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
			gl.bufferData(gl.ARRAY_BUFFER, 4096, gl.STATIC_DRAW);
			this.zero = zero;
			this.vertices = vertices;
		}
		for (const stage of [program.source.vertex, program.source.fragment])
			for (const block of stage.uniformBlocks) {
				const slot = slotOf(block.group, block.binding);
				if (slot < MIN_UNIFORM_BLOCK_SLOTS) host.bindBlock(slot, this.zero);
			}
		const types = this.activeTypes(program);
		for (const stage of [program.source.vertex, program.source.fragment])
			for (const texture of stage.textures) {
				const type = types.get(texture.name);
				if (type === undefined) continue;
				const slot = slotOf(texture.group, texture.binding);
				const units = program.textureUnits;
				for (let k = 0; k < units.length; k += 3) {
					if (units[k + 1] !== slot) continue;
					const unit = units[k] as number;
					const [kind, blank] = this.blank(type);
					host.bindTexture(unit, kind, blank);
					host.bindSampler(unit, null);
					this.blankUnits.add(unit);
				}
			}
		const vao = gl.createVertexArray();
		if (!vao) throw new Error('WebGL2 could not create a vertex array');
		this.activeVao = vao;
		host.bindVertexArray(vao);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.vertices);
		const layout = template.vertices;
		if (layout) {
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
				gl.vertexAttribDivisor(location, layout.stepMode === 'instance' ? 1 : 0);
			}
		} else {
			// A template without a layout of its own draws meshes, from their vertex format, even
			// when its program has no prepass build. A full-screen pass reads no vertex input, so
			// the extra attributes do nothing there.
			const format = command[7] as number;
			const stride = vertexStride(format);
			const point = (attribute: VertexAttribute) => pointAttribute(gl, stride, attribute);
			forEachVertexAttribute(format, point);
			forEachFallbackAttribute(format, point);
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
		gl.drawArraysInstanced(mode, 0, 3, 1);
		return true;
	}

	/** Stops the hidden draws and frees every GL object that they made. */
	stop(): void {
		if (this.stopped) return;
		this.stopped = true;
		const { gl, host } = this;
		if (!gl.isContextLost()) {
			if (this.fence) {
				gl.deleteSync(this.fence);
				this.fence = null;
			}
			if (this.activeVao) {
				host.bindVertexArray(null);
				gl.deleteVertexArray(this.activeVao);
				this.activeVao = null;
			}
			for (const target of this.targets.values()) {
				if (!target) continue;
				gl.deleteFramebuffer(target.framebuffer);
				for (const renderbuffer of target.renderbuffers) gl.deleteRenderbuffer(renderbuffer);
			}
			for (const [, texture] of this.blanks.values()) gl.deleteTexture(texture);
			for (const unit of this.blankUnits) host.forgetTextureUnit(unit);
			host.forgetTextureUnit(UPLOAD_UNIT);
			if (this.zero) gl.deleteBuffer(this.zero);
			if (this.vertices) gl.deleteBuffer(this.vertices);
		}
		this.fence = null;
		this.zero = null;
		this.vertices = null;
		this.targets.clear();
		this.blanks.clear();
		this.blankUnits.clear();
		this.pending.clear();
		this.warmed.clear();
	}
}
