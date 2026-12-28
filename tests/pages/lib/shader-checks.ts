// Compiles shaders in this browser. Each GLSL program must compile and link in WebGL2, and every
// uniform block and texture that its reflection names must be declared in its source. A driver may
// remove a declared one that the program never reads, as GLSL allows: the engine then binds nothing
// to it, and the page lists it as removed. Each WGSL module must compile in WebGPU when the browser
// has it. Failures carry the browser's info logs. A link that fails with Safari's random Metal
// fault is done once more, as the engine does, and the program is listed as linked again.
import type { GlslProgram } from '../../../packages/engine/src/generated/shaders';
import {
	declaresUniform,
	METAL_FAULT,
	RELINK_TAIL,
} from '../../../packages/engine/src/gpu/webgl2/program-checks';
import { expectEnd, progress } from './result';
import { expectedEndSeconds } from './runner-rules';
import { MULTI_DRAW_EXTENSION, NO_MULTI_DRAW } from './shader-list';

/** A shader that the browser rejected, with the stage and the browser's log. */
export interface ShaderFailure {
	shader: string;
	stage: string;
	log: string;
}

/** A uniform block or texture that the driver removed from a linked program. */
export interface RemovedUniform {
	shader: string;
	stage: string;
	name: string;
}

/** A program whose compile and link the driver may still run. */
interface PendingProgram {
	name: string;
	program: GlslProgram;
	vertex: WebGLShader;
	fragment: WebGLShader;
	linked: WebGLProgram;
}

/** The time between two reads of the programs' completion status. */
const POLL_MS = 10;

/**
 * Fails the page with a message that names a lost context, and how far the page got. After a loss,
 * every call returns null or false, which would otherwise read as a fault of the next program.
 */
function checkContext(gl: WebGL2RenderingContext, checked: number, total: number): void {
	if (gl.isContextLost())
		throw new Error(
			`WebGL2 context lost after ${checked} of ${total} programs: the browser took the GPU context away, so the page cannot check the rest`,
		);
}

/**
 * Starts one program's compile and link without waiting for either. `tail` goes at the end of both
 * sources.
 */
function startProgram(
	gl: WebGL2RenderingContext,
	name: string,
	program: GlslProgram,
	tail = '',
): PendingProgram {
	const vertex = gl.createShader(gl.VERTEX_SHADER);
	const fragment = gl.createShader(gl.FRAGMENT_SHADER);
	if (!vertex || !fragment)
		throw new Error(
			gl.isContextLost()
				? `WebGL2 context lost while the page started ${name}: the browser took the GPU context away`
				: `createShader returned null for ${name}`,
		);
	gl.shaderSource(vertex, program.vertex.source + tail);
	gl.shaderSource(fragment, program.fragment.source + tail);
	gl.compileShader(vertex);
	gl.compileShader(fragment);
	const linked = gl.createProgram();
	gl.attachShader(linked, vertex);
	gl.attachShader(linked, fragment);
	gl.linkProgram(linked);
	return { name, program, vertex, fragment, linked };
}

/**
 * Waits, without blocking the page, until the driver has finished every program. A status read
 * before then blocks the page until that program is done.
 */
async function finished(
	gl: WebGL2RenderingContext,
	parallel: KHR_parallel_shader_compile,
	pending: readonly PendingProgram[],
): Promise<void> {
	let next = 0;
	while (next < pending.length) {
		const linked = pending[next]?.linked;
		if (linked && gl.getProgramParameter(linked, parallel.COMPLETION_STATUS_KHR) !== true) {
			await new Promise((resolve) => setTimeout(resolve, POLL_MS));
		} else {
			next++;
		}
	}
}

/** True when both stages compiled and the link failed with Safari's random Metal fault. */
function metalFault(gl: WebGL2RenderingContext, p: PendingProgram): boolean {
	return (
		gl.getShaderParameter(p.vertex, gl.COMPILE_STATUS) &&
		gl.getShaderParameter(p.fragment, gl.COMPILE_STATUS) &&
		!gl.getProgramParameter(p.linked, gl.LINK_STATUS) &&
		(gl.getProgramInfoLog(p.linked)?.includes(METAL_FAULT) ?? false)
	);
}

/** Deletes a finished program and its shaders. */
function release(gl: WebGL2RenderingContext, p: PendingProgram): void {
	gl.deleteProgram(p.linked);
	gl.deleteShader(p.vertex);
	gl.deleteShader(p.fragment);
}

/**
 * Records a finished program's failures: its compiles, its link, and each name its reflection lists
 * that its source does not declare. Declared names that the linked program lacks go to `removed`.
 */
function checkProgram(
	gl: WebGL2RenderingContext,
	{ name, program, vertex, fragment, linked }: PendingProgram,
	failures: ShaderFailure[],
	removed: RemovedUniform[],
): void {
	let compiled = true;
	for (const [stage, shader] of [
		['vertex', vertex],
		['fragment', fragment],
	] as const) {
		if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) continue;
		compiled = false;
		failures.push({ shader: name, stage, log: gl.getShaderInfoLog(shader) ?? '' });
	}
	if (!compiled) return;
	if (!gl.getProgramParameter(linked, gl.LINK_STATUS)) {
		failures.push({ shader: name, stage: 'link', log: gl.getProgramInfoLog(linked) ?? '' });
		return;
	}
	for (const [stage, reflection] of [
		['vertex', program.vertex],
		['fragment', program.fragment],
	] as const) {
		const missing = (kind: string, uniform: string) => {
			if (declaresUniform(reflection.source, uniform))
				removed.push({ shader: name, stage, name: uniform });
			else failures.push({ shader: name, stage, log: `the source declares no ${kind} ${uniform}` });
		};
		for (const block of reflection.uniformBlocks)
			if (gl.getUniformBlockIndex(linked, block.name) === gl.INVALID_INDEX)
				missing('uniform block', block.name);
		for (const texture of reflection.textures)
			if (gl.getUniformLocation(linked, texture.name) === null)
				missing('texture uniform', texture.name);
	}
}

/**
 * The programs that the page compiles at once. The driver holds each one's compiled code until the
 * page deletes it, and all of the engine's programs at once run a low-memory tablet out of memory:
 * its browser reloads the runner page, which opens the same page again, over and over.
 */
const BATCH = 32;

/**
 * How many times a program whose link met Safari's random Metal fault is linked again. The fault is
 * random, and a page can meet it twice in a row for the same program, so one retry leaves a job to
 * chance.
 */
const RELINK_ATTEMPTS = 2;

/** The seconds that the page expects for its WGSL modules, after its GLSL programs. */
const AFTER_GLSL_SECONDS = 30;

/**
 * Compiles and links GLSL programs, each with its name, a batch at a time. Programs that read the
 * draw index are skipped, with a note, when the browser lacks `WEBGL_multi_draw`. Every compile and
 * link of a batch starts before its first status read, so a driver that compiles in the background
 * works on many programs at once. Where the browser has `KHR_parallel_shader_compile`, the page
 * waits for them without blocking, so the runner page around it keeps its own clock. A program whose
 * link met Safari's random Metal fault is linked again, up to `RELINK_ATTEMPTS` times, with the
 * engine's comment at the end of each source. One that links goes to `relinked` with the first
 * attempt's log; one that meets the fault until its attempts run out counts as a failure. Each batch
 * is checked and deleted before the next starts, and the page yields between batches, so that
 * status reads get answers without that extension too.
 */
export async function checkGlslPrograms(
	programs: readonly (readonly [string, GlslProgram])[],
	failures: ShaderFailure[],
) {
	const gl = new OffscreenCanvas(1, 1).getContext('webgl2');
	if (!gl) throw new Error('no WebGL2 context');
	// Extensions are requested by name; the multi-draw programs need this one enabled to compile.
	const multiDraw = gl.getExtension(MULTI_DRAW_EXTENSION) !== null;
	const parallel = gl.getExtension('KHR_parallel_shader_compile');
	const skipped: string[] = [];
	const removed: RemovedUniform[] = [];
	const compiled = programs.filter(([name, program]) => {
		if (multiDraw || !program.vertex.source.includes('GL_ANGLE_multi_draw')) return true;
		skipped.push(`${name}: ${NO_MULTI_DRAW}`);
		return false;
	});
	const relinked: ShaderFailure[] = [];
	const start = performance.now();
	for (let first = 0; first < compiled.length; first += BATCH) {
		checkContext(gl, first, compiled.length);
		const pending = compiled
			.slice(first, first + BATCH)
			.map(([name, program]) => startProgram(gl, name, program));
		if (parallel) await finished(gl, parallel, pending);
		checkContext(gl, first, compiled.length);
		/** The programs whose link met Safari's random Metal fault, with the first attempt's log. */
		const retries: { pending: PendingProgram; log: string }[] = [];
		for (const p of pending) {
			if (metalFault(gl, p)) {
				const log = gl.getProgramInfoLog(p.linked) ?? '';
				retries.push({ pending: startProgram(gl, p.name, p.program, RELINK_TAIL), log });
			} else {
				checkProgram(gl, p, failures, removed);
			}
			release(gl, p);
		}
		// The fault can strike twice in one page, so a program whose retry met it again is retried
		// while its attempts last. A note is written only for a retry that linked; otherwise the
		// program's own failure entry is the whole truth about it.
		for (let attempt = 0; attempt < RELINK_ATTEMPTS && retries.length > 0; attempt++) {
			if (parallel)
				await finished(
					gl,
					parallel,
					retries.map(({ pending: p }) => p),
				);
			checkContext(gl, first, compiled.length);
			const again: { pending: PendingProgram; log: string }[] = [];
			for (const { pending: p, log } of retries) {
				const before = failures.length;
				checkProgram(gl, p, failures, removed);
				if (gl.getProgramParameter(p.linked, gl.LINK_STATUS) === true) {
					relinked.push({ shader: p.name, stage: 'link', log });
				} else if (metalFault(gl, p) && attempt + 1 < RELINK_ATTEMPTS) {
					failures.length = before;
					again.push({ pending: startProgram(gl, p.name, p.program, RELINK_TAIL), log });
				}
				release(gl, p);
			}
			retries.length = 0;
			retries.push(...again);
		}
		const checked = first + pending.length;
		progress(
			`GLSL: ${checked} of ${compiled.length} programs checked, ${failures.length} failed, ${relinked.length} linked again`,
		);
		expectEnd(
			expectedEndSeconds(performance.now(), start, checked, compiled.length, AFTER_GLSL_SECONDS),
		);
		await new Promise((resolve) => setTimeout(resolve, 0));
	}
	// Read only by the test harness, to refuse a software GPU in real-GPU runs.
	const info = gl.getExtension('WEBGL_debug_renderer_info');
	const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : '';
	// Frees the driver's copy of every program now. Safari can keep a removed frame's context, and
	// its compiled programs, for minutes, which the next part of the checks would pay for.
	gl.getExtension('WEBGL_lose_context')?.loseContext();
	return {
		programs: compiled.length,
		multiDraw,
		parallel: parallel !== null,
		skipped,
		removed,
		relinked,
		renderer,
	};
}

/** How many WGSL modules the page checks between the steps it notes in its trail. */
const WGSL_PROGRESS_EVERY = 20;

/** True for a WGSL module that does math in 16-bit floats, which needs `shader-f16`. */
const enablesF16 = (code: string) => /^enable f16;/m.test(code);

/**
 * Compiles WGSL modules, each with its name, when the browser has WebGPU. The modules that use
 * 16-bit floats compile where the adapter offers `shader-f16`, and count as skipped elsewhere, as
 * the engine never loads them there.
 */
export async function checkWgslModules(
	modules: readonly (readonly [string, string])[],
	failures: ShaderFailure[],
): Promise<{ webgpu: boolean; modules: number; skipped: number }> {
	const adapter = await navigator.gpu?.requestAdapter();
	if (!adapter) return { webgpu: false, modules: 0, skipped: 0 };
	const f16 = adapter.features.has('shader-f16');
	const device = await adapter.requestDevice({ requiredFeatures: f16 ? ['shader-f16'] : [] });
	let checked = 0;
	let skipped = 0;
	for (const [name, code] of modules) {
		if (!f16 && enablesF16(code)) {
			skipped++;
			continue;
		}
		device.pushErrorScope('validation');
		const module = device.createShaderModule({ code });
		const info = await module.getCompilationInfo();
		const error = await device.popErrorScope();
		const messages = info.messages
			.filter((m) => m.type === 'error')
			.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`);
		if (error) messages.push(error.message);
		if (messages.length > 0)
			failures.push({ shader: name, stage: 'wgsl', log: messages.join('\n') });
		checked++;
		if (checked % WGSL_PROGRESS_EVERY === 0) progress(`WGSL: ${checked} modules checked`);
	}
	device.destroy();
	return { webgpu: true, modules: checked, skipped };
}
