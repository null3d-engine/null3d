// Tests of the dev server's shader swap in both compile modes, in steps and in the background:
// a swap counts as building while its build loads, a fault or a failed load keeps the old program,
// and a later edit replaces a swap that still loads.
import { describe, expect, it, spyOn } from 'bun:test';
import * as G from '../../generated/gpu';
import { loadGlslShaders } from '../../generated/shaders';
import { type CustomShader, ImageTable } from '../../shared/images';
import { WebGL2Backend } from './backend';

function fakeContext(
	uniforms = false,
	answer: (name: string, args: unknown[]) => unknown = () => undefined,
) {
	const calls: string[] = [];
	const log: [string, ...unknown[]][] = [];
	/** The attachment lists passed to `invalidateFramebuffer`, in call order. */
	const invalidates: number[][] = [];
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
					log.push([name, ...args]);
					const answered = answer(name, args);
					if (answered !== undefined) return answered;
					if (name === 'invalidateFramebuffer') invalidates.push((args[1] as number[]) ?? []);
					if (name === 'checkFramebufferStatus') return constant('FRAMEBUFFER_COMPLETE');
					if (name === 'getExtension') return null;
					if (name === 'getParameter') return 4;
					if (name === 'getProgramParameter') return true;
					if (name === 'isContextLost') return false;
					if (name.startsWith('create')) return {};
					if (name === 'getUniformLocation') return uniforms ? {} : null;
					return undefined;
				};
			},
		},
	);
	return { gl: gl as WebGL2RenderingContext, calls, invalidates, log };
}
function pipelineList(template: number, permutation: number): Uint32Array {
	const words: number[] = [];
	const push = (op: number, operands: number[]) =>
		words.push(op | ((operands.length + 1) << 8), ...operands);
	const usage = G.TEXTURE_USAGE_RENDER_ATTACHMENT | G.TEXTURE_USAGE_TEXTURE_BINDING;
	push(G.OP_CREATE_RENDER_PIPELINE, [
		...[1, template, permutation, G.FORMAT_RGBA16_FLOAT, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL],
		...[0, 0],
	]);
	push(G.OP_CREATE_TEXTURE, [1, 4, 4, 1, G.FORMAT_RGBA16_FLOAT, usage, 1, 1, G.VIEW_2D]);
	push(G.OP_BEGIN_RENDER_PASS, [1, G.NO_TARGET, G.NO_TARGET, 0, 0, 0, 0, 0, 0]);
	push(G.OP_SET_PIPELINE, [1]);
	push(G.OP_DRAW, [3, 1, 0, 0]);
	push(G.OP_END_RENDER_PASS, []);
	return new Uint32Array(words);
}

const TEMPLATE = G.TEMPLATE_CUSTOM_FIRST;
const shaderOf = (): CustomShader => ({
	variants: {},
	locations: [],
	textures: 0,
	builds: true,
	words: true,
});
const stage = { source: '', uniformBlocks: [], textures: [] };
const build = {
	plain: { permutation: 0, wgsl: null, glsl: { main: { vertex: stage, fragment: stage } } },
};

for (const mode of ['in steps', 'in the background'] as const)
	describe(`a dev-server shader swap ${mode}`, () => {
		async function setup() {
			const background = mode === 'in the background';
			const state = { done: true };
			const parallel = { COMPLETION_STATUS_KHR: 0x91b1 };
			const { gl, calls } = fakeContext(false, (name, args) => {
				if (!background) return undefined;
				if (name === 'getExtension' && args[0] === 'KHR_parallel_shader_compile') return parallel;
				if (name === 'getProgramParameter' && args[1] === parallel.COMPLETION_STATUS_KHR)
					return state.done;
				return undefined;
			});
			const canvas = { width: 4, height: 4 } as OffscreenCanvas;
			const images = new ImageTable();
			images.setShader(TEMPLATE, shaderOf());
			images.addBuilds(TEMPLATE, 0, build);
			const asks: number[] = [];
			images.askBuilds = (_, word) => asks.push(word);
			const backend = new WebGL2Backend(
				gl,
				canvas,
				await loadGlslShaders(0),
				true,
				'reversed',
				images,
			);
			const list = pipelineList(TEMPLATE, 0);
			backend.prepare(list, 0, list.length);
			let settled = backend.building;
			for (let k = 0; k < 8 && settled; k++) settled = backend.building;
			expect(settled).toBe(false);
			const links = () => calls.filter((name) => name === 'linkProgram').length;
			return { backend, images, asks, links, state, background };
		}

		it('counts the swap as building while its build loads, compiles it as the mode says, then swaps it in', async () => {
			const { backend, images, asks, links, state, background } = await setup();
			const before = links();
			images.setShader(TEMPLATE, shaderOf());
			expect([backend.building, backend.pendingBuilds, links(), asks]).toEqual([
				true,
				1,
				before,
				[0],
			]);
			// The compile of the new program has not finished in the background yet.
			state.done = false;
			images.addBuilds(TEMPLATE, 0, build);
			const first = backend.building;
			if (background) {
				// The swap compiles in the background queue: its link starts at once, and the old
				// program draws until the compile ends.
				expect([first, backend.pendingBuilds, links()]).toEqual([true, 1, before + 1]);
				expect([backend.building, backend.building]).toEqual([true, true]);
				state.done = true;
				let after = backend.building;
				for (let k = 0; k < 4 && after; k++) after = backend.building;
				expect([after, backend.pendingBuilds, links()]).toEqual([false, 0, before + 1]);
			} else {
				// In steps, the new program waits for the step before a frame, and links there.
				expect([first, backend.pendingBuilds, links()]).toEqual([true, 1, before]);
				backend.compileStep();
				expect([backend.building, backend.pendingBuilds, links()]).toEqual([false, 0, before + 1]);
			}
			// The count tells a still view to start again with the new program.
			expect([backend.replaced, backend.replacing]).toEqual([1, false]);
		});

		it('keeps the old program when the new WGSL has a fault or fails to load', async () => {
			const { backend, images, links } = await setup();
			const before = links();
			for (const [answer, message] of [
				[{ fault: 'the WGSL has a fault' }, 'the WGSL has a fault'],
				['Failed to fetch', 'E1424: the builds of a custom shader did not load: Failed to fetch.'],
			] as const) {
				const logged = spyOn(console, 'error').mockImplementation(() => {});
				images.setShader(TEMPLATE, shaderOf());
				expect(backend.building).toBe(true);
				images.addBuilds(TEMPLATE, 0, answer);
				expect([backend.building, backend.pendingBuilds, links()]).toEqual([false, 0, before]);
				expect(String(logged.mock.calls[0])).toContain(`keep the old shader: ${message}`);
				logged.mockRestore();
			}
			expect(backend.replaced).toBe(0);
		});

		it('replaces a swap still loading with the next edit, and compiles only the last', async () => {
			const { backend, images, links } = await setup();
			const before = links();
			images.setShader(TEMPLATE, shaderOf());
			expect([backend.building, backend.replacing]).toEqual([true, true]);
			images.setShader(TEMPLATE, shaderOf());
			expect([backend.building, backend.pendingBuilds]).toEqual([true, 1]);
			images.addBuilds(TEMPLATE, 0, build);
			let after = backend.building;
			for (let k = 0; k < 4 && after; k++) {
				backend.compileStep();
				after = backend.building;
			}
			expect([after, backend.pendingBuilds, links()]).toEqual([false, 0, before + 1]);
			expect(backend.replaced).toBe(1);
		});
	});
