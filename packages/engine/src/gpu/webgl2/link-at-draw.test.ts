// Tests of a program that the driver refuses after a waiting frame's step has started its link,
// without background compiles: the program's first draw reads the link, reports the fault once
// and skips the draw, and the frame's other programs draw.

import { describe, expect, it, spyOn } from 'bun:test';
import * as G from '../../generated/gpu';
import { type DeviceShaders, loadGlslShaders, type ShaderVariants } from '../../generated/shaders';
import { WebGL2Backend } from './backend';

/** A WebGL2 context without extensions that lists its calls; every program links. */
function fakeContext(answer: (name: string, args: unknown[]) => unknown = () => undefined) {
	const calls: string[] = [];
	let constants = 0;
	const values = new Map<string, number>();
	const constant = (name: string) => {
		if (!values.has(name)) values.set(name, ++constants);
		return values.get(name);
	};
	const gl = new Proxy(
		{},
		{
			get(_, name: string) {
				if (/^[A-Z0-9_]+$/.test(name)) return constant(name);
				return (...args: unknown[]) => {
					calls.push(name);
					const answered = answer(name, args);
					if (answered !== undefined) return answered;
					if (name === 'checkFramebufferStatus') return constant('FRAMEBUFFER_COMPLETE');
					if (name === 'getExtension') return null;
					if (name === 'getParameter') return 4;
					if (name === 'getProgramParameter') return true;
					if (name === 'isContextLost') return false;
					if (name.startsWith('create')) return {};
					return null;
				};
			},
		},
	);
	return { gl: gl as WebGL2RenderingContext, calls };
}

const stage = { source: '', uniformBlocks: [], textures: [] };
const shader: ShaderVariants = {
	table: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
};

function pipelineOperands(id: number, template: number): number[] {
	return [id, template, 0, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL, 0, 0];
}

/** A list that creates `created` at its front and draws with each pipeline of `drawn`. */
function frameList(created: [number, number][], drawn: number[]): number[] {
	const words: number[] = [];
	const push = (op: number, operands: number[]) =>
		words.push(op | ((operands.length + 1) << 8), ...operands);
	for (const [id, template] of created)
		push(G.OP_CREATE_RENDER_PIPELINE, pipelineOperands(id, template));
	const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
	push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
	push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
	for (const id of drawn) {
		push(G.OP_SET_PIPELINE, [id]);
		push(G.OP_DRAW, [3, 1, 0, 0]);
	}
	push(G.OP_END_RENDER_PASS, []);
	return words;
}

describe('a waiting frame whose program the driver refuses, without background compiles', () => {
	it('checks each link at its first draw after the step starts them: the refused one is reported and skipped, the other draws', async () => {
		let now = 1000;
		let started = false;
		let drawing = false;
		const refused = new Set<unknown>();
		let nextId = 0;
		const { gl, calls } = fakeContext((name, args) => {
			if (name === 'createProgram') return { id: nextId++ };
			if (name === 'getParameter') return 16;
			// The driver refuses the first program that the step starts, and its link again at its first
			// draw, which comes from new shaders.
			if (name === 'linkProgram' && started && refused.size === 0) refused.add(args[0]);
			if (name === 'linkProgram' && drawing && refused.size === 1) refused.add(args[0]);
			if (name === 'getProgramParameter') {
				now += 50;
				if (refused.has(args[0])) return false;
			}
			if (name === 'getProgramInfoLog') return refused.has(args[0]) ? 'L0001 link failed' : '';
			return undefined;
		});
		const canvas = { width: 4, height: 4 } as OffscreenCanvas;
		const backend = new WebGL2Backend(gl, canvas, await loadGlslShaders(0), true, 'reversed');
		const reports: [string, string][] = [];
		backend.refused = (pipeline, why) => reports.push([pipeline, why]);
		const [a, b] = [G.TEMPLATE_CUSTOM_FIRST, G.TEMPLATE_CUSTOM_FIRST + 1];
		const template = {
			shader,
			pipeline: 'main',
			meshPrepass: true,
			objects: true,
			skipsRefused: true,
		};
		backend.defineTemplate(a, template);
		backend.defineTemplate(b, template);
		const list = new Uint32Array(
			frameList(
				[
					[4, a],
					[5, b],
				],
				[4, 5],
			),
		);
		const clock = spyOn(performance, 'now').mockImplementation(() => now);
		try {
			const from = backend.prepare(list, 0, list.length);
			started = true;
			const atStep = calls.length;
			backend.compileStep();
			const step = calls.slice(atStep);
			const waiting = backend.building && backend.holding;
			backend.resetCounts();
			const atDraw = calls.length;
			drawing = true;
			backend.replay(list, new Float32Array(list.buffer), from, list.length, new ArrayBuffer(64));
			const drawn = calls.slice(atDraw);
			const firstDraw = drawn.indexOf('drawArraysInstanced');
			expect({
				stepLinks: step.filter((name) => name === 'linkProgram').length,
				stepReads: step.filter((name) => name === 'getProgramParameter').length,
				waiting,
				// The draw of the program that links reads its link status before it draws.
				readBeforeDraw: firstDraw > 0 && drawn.slice(0, firstDraw).includes('getProgramParameter'),
				reports: reports.map(([, why]) => why.includes('failed to link')),
				skipped: backend.counts.skippedDraws,
				drawCalls: backend.counts.drawCalls,
			}).toEqual({
				stepLinks: 2,
				stepReads: 0,
				waiting: false,
				readBeforeDraw: true,
				reports: [true],
				skipped: 1,
				drawCalls: 1,
			});
		} finally {
			clock.mockRestore();
		}
	});
});

describe('a program of the objects that the driver refuses twice', () => {
	// Templates that never draw the depth prepass: a caster, a line, a decal,
	// the moment layer and particles.
	for (const template of [
		G.TEMPLATE_SHADOW_DEPTH,
		G.TEMPLATE_LINE,
		G.TEMPLATE_DECAL,
		G.TEMPLATE_MOMENT_LIT,
		G.TEMPLATE_PARTICLE,
		G.TEMPLATE_PARTICLE_MAP,
	])
		it(`is reported and skipped, and the frame ends (template ${template})`, () => {
			let started = false;
			const { gl } = fakeContext((name) => {
				if (name === 'getParameter') return 16;
				if (name === 'getProgramParameter' && started) return false;
				if (name === 'getProgramInfoLog') return 'L0001 link failed';
				return undefined;
			});
			// Every shader of the engine has the one build above, for each of its pipelines.
			const build = { vertex: stage, fragment: stage };
			const every = { permutation: 0, wgsl: null, glsl: new Proxy({}, { get: () => build }) };
			const shaders = new Proxy({}, { get: () => ({ every }) }) as DeviceShaders;
			const canvas = { width: 4, height: 4 } as OffscreenCanvas;
			const backend = new WebGL2Backend(gl, canvas, shaders, true, 'reversed');
			started = true;
			const reports: string[] = [];
			backend.refused = (pipeline) => reports.push(pipeline);
			const list = new Uint32Array(frameList([[4, template]], [4]));
			backend.replay(list, new Float32Array(list.buffer), 0, list.length, new ArrayBuffer(64));
			expect(reports).toEqual([`engine template ${template}`]);
			expect([backend.counts.skippedDraws, backend.counts.drawCalls]).toEqual([1, 0]);
		});
});
