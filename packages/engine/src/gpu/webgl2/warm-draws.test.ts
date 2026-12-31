import { describe, expect, it, spyOn } from 'bun:test';
import * as G from '../../generated/gpu';
import type { GlslTemplate, Program } from './programs';
import { WarmDraws, type WarmHost } from './warm-draws';
import { warmKeyOf } from './warm-key';

/** A WebGL2 context stand-in that records the objects it makes and the draws it takes. */
function fakeContext() {
	const calls: string[] = [];
	let next = 0;
	const live = new Set<string>();
	const make = (kind: string) => {
		const id = `${kind}${++next}`;
		live.add(id);
		return { id };
	};
	const dead = (kind: string) => (object: { id?: string } | null) => {
		if (object?.id) {
			calls.push(`delete${kind}`);
			live.delete(object.id);
		}
	};
	let lost = false;
	let signaled = false;
	const constant = (name: string) => {
		const values: Record<string, number> = {
			FRAMEBUFFER_COMPLETE: 36053,
			SIGNALED: 37147,
			ALREADY_SIGNALED: 37146,
			CONDITION_SATISFIED: 37148,
			TIMEOUT_EXPIRED: 37147 + 1000,
			WAIT_FAILED: 37149,
			TRIANGLES: 4,
			LINES: 1,
			FRAMEBUFFER: 36160,
			RENDERBUFFER: 36161,
			TEXTURE_2D: 3553,
			TEXTURE_2D_ARRAY: 35866,
			TEXTURE_CUBE_MAP: 34067,
			TEXTURE_3D: 32879,
			RGBA8: 32856,
			RGBA32I: 33398,
			RGBA32UI: 33340,
			DEPTH_COMPONENT24: 33190,
			TEXTURE_MIN_FILTER: 10241,
			TEXTURE_MAG_FILTER: 10240,
			NEAREST: 9728,
			TEXTURE_COMPARE_MODE: 34892,
			COMPARE_REF_TO_TEXTURE: 34894,
			UNIFORM_BUFFER: 35345,
			ARRAY_BUFFER: 34962,
			STATIC_DRAW: 35044,
			ACTIVE_UNIFORMS: 35718,
			COLOR_ATTACHMENT0: 36064,
		};
		if (name in values) return values[name];
		values[name] = 1000 + Object.keys(values).length;
		return values[name] as number;
	};
	const gl = new Proxy(
		{},
		{
			get(_, name: string) {
				if (/^[A-Z0-9_]+$/.test(name)) return constant(name);
				if (name === 'isContextLost') return () => lost;
				if (name === 'getProgramParameter') return () => 0;
				if (name === 'getActiveUniform') return () => null;
				if (name === 'getSyncParameter') return () => (signaled ? constant('SIGNALED') : 0);
				if (name === 'clientWaitSync')
					return () => constant(signaled ? 'ALREADY_SIGNALED' : 'TIMEOUT_EXPIRED');
				if (name === 'createFramebuffer') return () => make('framebuffer');
				if (name === 'deleteFramebuffer') return dead('Framebuffer');
				if (name === 'createRenderbuffer') return () => make('renderbuffer');
				if (name === 'deleteRenderbuffer') return dead('Renderbuffer');
				if (name === 'createTexture') return () => make('texture');
				if (name === 'deleteTexture') return dead('Texture');
				if (name === 'createBuffer') return () => make('buffer');
				if (name === 'deleteBuffer') return dead('Buffer');
				if (name === 'createVertexArray') return () => make('vao');
				if (name === 'deleteVertexArray') return dead('VertexArray');
				if (name === 'fenceSync') return () => make('sync');
				if (name === 'deleteSync') return dead('Sync');
				if (name === 'checkFramebufferStatus') return () => constant('FRAMEBUFFER_COMPLETE');
				return (...args: unknown[]) => {
					calls.push(args.length > 0 && typeof args[0] === 'string' ? `${name} ${args[0]}` : name);
				};
			},
		},
	);
	return {
		gl: gl as unknown as WebGL2RenderingContext,
		calls,
		live,
		setLost: (value: boolean) => {
			lost = value;
		},
		finishFence: () => {
			signaled = true;
		},
		startFence: () => {
			signaled = false;
		},
	};
}

/** A program with no textures or uniform blocks, which the fake host can draw. */
function program(): Program {
	const stage = { source: '', uniformBlocks: [], textures: [] };
	return {
		program: { id: 'glProgram' },
		source: { vertex: stage, fragment: stage },
		shaders: [],
		firstInstance: null,
		firstInstanceValue: 0,
		textureUnits: [],
		ready: true,
		background: false,
	} as unknown as Program;
}

/** A hidden draw command of template 5, permutation 0. */
function command(overrides: Partial<Record<'samples' | 'flags' | 'color' | 'depth', number>> = {}) {
	return Uint32Array.of(
		0,
		5,
		0,
		overrides.color ?? G.FORMAT_RGBA8_UNORM,
		overrides.depth ?? G.FORMAT_NONE,
		overrides.samples ?? 1,
		overrides.flags ?? 0,
		G.VERTEX_ALL,
		0,
		0,
	);
}

function fakeHost(
	gl: WebGL2RenderingContext,
	options: {
		programs?: Map<string, Program>;
		look?: () => void;
		canDraw?: (program: Program) => boolean;
		onBegin?: (program: Program, value: Uint32Array) => number | undefined;
	} = {},
) {
	const calls: string[] = [];
	let stopped = false;
	const host: WarmHost = {
		look: () => options.look?.(),
		program: (template, permutation, role) =>
			(options.programs ?? new Map()).get(`${template} ${permutation} ${role ?? ''}`),
		template: () => ({ vertices: undefined }) as unknown as GlslTemplate,
		canDraw: (program) => options.canDraw?.(program) ?? true,
		begin: (drawn, value) => {
			calls.push('begin');
			return options.onBegin ? options.onBegin(drawn, value) : gl.TRIANGLES;
		},
		end: () => {
			calls.push('end');
		},
		stopped: () => stopped,
		maxSamples: 4,
		format: () => ({ internal: gl.RGBA8, attachment: gl.COLOR_ATTACHMENT0 }),
		bindBlock: (slot) => {
			calls.push(`block ${slot}`);
		},
		bindTexture: (unit) => {
			calls.push(`texture ${unit}`);
		},
		bindSampler: (unit) => {
			calls.push(`sampler ${unit}`);
		},
		bindVertexArray: (vao) => {
			calls.push(vao === null ? 'vao null' : 'vao set');
		},
		forgetTextureUnit: (unit) => {
			calls.push(`forget ${unit}`);
		},
	};
	return { host, calls, stop: () => (stopped = true) };
}

/** Frame callback timestamps for the steps, more than the least step spacing apart. */
function frameClock(start = 1000): () => number {
	let at = start;
	return () => (at += 16);
}

describe('the hidden draws', () => {
	it('draws one hidden pixel per program, waits on a fence before another step draws, and ignores a used pipeline', () => {
		const { gl, calls, finishFence, startFence } = fakeContext();
		const programs = new Map([['5 0 ', program()]]);
		const { host, calls: hostCalls } = fakeHost(gl, { programs });
		const frame = frameClock();
		const draws = new WarmDraws(host, gl);
		draws.created(command());
		draws.listed(command());
		// The same pipeline state, so the list's entry does not draw a second time.
		draws.step(frame());
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(1);
		expect(hostCalls).toEqual(['begin', 'vao set', 'vao null', 'end']);
		startFence();
		draws.step(frame());
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(1);
		draws.created(command({ flags: G.STATE_BLEND_NORMAL }));
		// The fence has not signalled, so a later step draws nothing.
		draws.step(frame());
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(1);
		finishFence();
		draws.step(frame());
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(2);
		// A real draw cancels the hidden draw that has not run yet.
		const cancelled = command({ flags: G.STATE_NO_COLOR_WRITE });
		draws.created(cancelled);
		draws.used(warmKeyOf(cancelled, 0));
		finishFence();
		draws.step(frame());
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(2);
		draws.stop();
	});

	it('draws a pipeline with other cull, depth or offset state instead of sharing its key', () => {
		const { gl, calls, finishFence } = fakeContext();
		const { host } = fakeHost(gl, { programs: new Map([['5 0 ', program()]]) });
		const draws = new WarmDraws(host, gl);
		const variants = [
			command({ flags: G.STATE_CULL_NONE }),
			command({ flags: G.STATE_CULL_FRONT }),
			command({ flags: G.STATE_NO_DEPTH_WRITE }),
			command({ flags: G.STATE_DEPTH_EQUAL }),
			command({ flags: G.STATE_NO_DEPTH_TEST }),
			command({ flags: G.STATE_BLEND_MIN }),
			command({ flags: G.STATE_COLOR_RED_ONLY }),
			command({ flags: G.STATE_MIRRORED }),
			command({ flags: G.STATE_MIRRORED | G.STATE_CULL_FRONT }),
		];
		variants.push(
			Uint32Array.of(0, 5, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL, 2, 0),
		);
		for (const one of variants) draws.created(one);
		finishFence();
		draws.step(frameClock()());
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(variants.length);
		draws.stop();
	});

	it('uses the pipeline target formats and sample count, and a vertex layout of its own', () => {
		const { gl, calls } = fakeContext();
		const programValue = program();
		const { host } = fakeHost(gl, {
			programs: new Map([['5 0 ', programValue]]),
		});
		const frame = frameClock();
		const draws = new WarmDraws(host, gl);
		draws.created(command({ samples: 4, depth: G.FORMAT_DEPTH32_FLOAT }));
		draws.step(frame());
		expect(calls).toContain('renderbufferStorageMultisample');
		expect(calls).toContain('framebufferRenderbuffer');
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(1);
		draws.stop();
	});

	it('binds mesh vertex attributes for a template without a layout and no prepass program', () => {
		const { gl, calls } = fakeContext();
		const { host } = fakeHost(gl, { programs: new Map([['5 0 ', program()]]) });
		const frame = frameClock();
		const draws = new WarmDraws(host, gl);
		draws.created(command());
		draws.step(frame());
		expect(calls.filter((call) => call === 'enableVertexAttribArray').length).toBeGreaterThan(0);
		expect(calls.filter((call) => call === 'vertexAttribPointer').length).toBeGreaterThan(0);
		expect(calls.filter((call) => call === 'vertexAttribIPointer').length).toBeGreaterThan(0);
		draws.stop();
	});

	it('frees every GL object it made when it stops, and nothing after', () => {
		const { gl, calls, live } = fakeContext();
		const { host } = fakeHost(gl, { programs: new Map([['5 0 ', program()]]) });
		const frame = frameClock();
		const draws = new WarmDraws(host, gl);
		draws.created(command({ samples: 4, depth: G.FORMAT_DEPTH32_FLOAT }));
		draws.step(frame());
		expect(live.size).toBeGreaterThan(0);
		draws.stop();
		expect([...live]).toEqual([]);
		const before = calls.length;
		draws.created(command());
		draws.step(frame());
		expect(calls.length).toBe(before);
		expect(draws.isStopped).toBe(true);
	});

	it('does nothing on a lost context, and deletes nothing there', () => {
		const { gl, calls, setLost } = fakeContext();
		setLost(true);
		const { host } = fakeHost(gl, { programs: new Map([['5 0 ', program()]]) });
		const frame = frameClock();
		const draws = new WarmDraws(host, gl);
		draws.created(command());
		draws.step(frame());
		expect(
			calls.filter((call) => call.startsWith('drawArrays') || call.startsWith('delete')),
		).toEqual([]);
		expect(draws.isStopped).toBe(true);
	});

	it('draws nothing where builds stall, and restores state when a hidden draw throws', () => {
		const stalled = fakeContext();
		const stalledHost = fakeHost(stalled.gl, { programs: new Map([['5 0 ', program()]]) });
		stalledHost.stop();
		const stalledFrame = frameClock();
		const first = new WarmDraws(stalledHost.host, stalled.gl);
		first.created(command());
		first.step(stalledFrame());
		expect(stalled.calls.filter((call) => call === 'drawArraysInstanced')).toEqual([]);
		expect(first.isStopped).toBe(true);

		const throwing = fakeContext();
		const hostCalls: string[] = [];
		const { host } = fakeHost(throwing.gl, {
			programs: new Map([['5 0 ', program()]]),
			onBegin: () => {
				hostCalls.push('begin');
				return throwing.gl.TRIANGLES;
			},
		});
		const originalEnd = host.end;
		host.end = () => {
			hostCalls.push('end');
			originalEnd();
		};
		const throwingFrame = frameClock();
		const draws = new WarmDraws(host, throwing.gl);
		draws.created(command());
		throwing.gl.drawArraysInstanced = () => {
			throw new Error('driver fault');
		};
		draws.step(throwingFrame());
		expect(hostCalls).toEqual(['begin', 'end']);
		expect([...throwing.live]).not.toContainEqual(expect.stringMatching(/^vao/));
		draws.stop();
	});

	it('draws nothing until a frame callback steps it', async () => {
		const { gl, calls } = fakeContext();
		const { host } = fakeHost(gl, { programs: new Map([['5 0 ', program()]]) });
		const draws = new WarmDraws(host, gl);
		draws.created(command());
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toEqual([]);
		draws.step(100);
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(1);
		draws.stop();
	});

	it('keeps the least time between two steps from the frame callback timestamps', () => {
		const { gl, calls, finishFence } = fakeContext();
		const { host } = fakeHost(gl, { programs: new Map([['5 0 ', program()]]) });
		const draws = new WarmDraws(host, gl);
		finishFence();
		draws.created(command());
		draws.step(100);
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(1);
		draws.created(command({ flags: G.STATE_CULL_NONE }));
		// A step within the least spacing does nothing, though the fence has signalled.
		draws.step(102);
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(1);
		draws.step(104);
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(2);
		draws.stop();
	});

	it('draws waiting programs until its budget ends, and the rest in a later step', () => {
		const { gl, calls, live, finishFence } = fakeContext();
		let time = 0;
		const clock = spyOn(performance, 'now').mockImplementation(() => time);
		try {
			finishFence();
			const { host } = fakeHost(gl, {
				programs: new Map([['5 0 ', program()]]),
				onBegin: () => {
					time += 60;
					return gl.TRIANGLES;
				},
			});
			const draws = new WarmDraws(host, gl);
			draws.created(command());
			draws.created(command({ flags: G.STATE_CULL_NONE }));
			draws.created(command({ flags: G.STATE_CULL_FRONT }));
			draws.step(100);
			expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(2);
			// The step ran out of budget after the second draw, so its fence waits for a later step.
			expect([...live].filter((name) => name.startsWith('sync'))).toHaveLength(1);
			draws.step(116);
			expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(3);
			draws.stop();
		} finally {
			clock.mockRestore();
		}
	});

	it('looks over the compiles as it draws, so a program that becomes ready joins the step', () => {
		const { gl, calls, finishFence } = fakeContext();
		finishFence();
		const late = program();
		const programs = new Map([['5 0 ', program()]]);
		for (let k = 0; k < 4; k++) programs.set(`${10 + k} 0 `, program());
		programs.set('6 0 ', late);
		let looks = 0;
		let ready = false;
		const { host } = fakeHost(gl, {
			programs,
			look: () => {
				if (++looks === 2) ready = true;
			},
			canDraw: (program) => program !== late || ready,
		});
		const draws = new WarmDraws(host, gl);
		for (let k = 0; k < 4; k++)
			draws.created(
				Uint32Array.of(0, 10 + k, 0, G.FORMAT_RGBA8_UNORM, G.FORMAT_NONE, 1, 0, G.VERTEX_ALL, 0, 0),
			);
		draws.created(command());
		draws.step(100);
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(5);
		draws.stop();
	});

	it('leaves a draw whose fence has not signalled for a later step, and draws the rest once it has', () => {
		const { gl, calls, finishFence } = fakeContext();
		const { host } = fakeHost(gl, { programs: new Map([['5 0 ', program()]]) });
		const draws = new WarmDraws(host, gl);
		draws.created(command());
		draws.created(command({ flags: G.STATE_CULL_NONE }));
		draws.created(command({ flags: G.STATE_CULL_FRONT }));
		draws.step(100);
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(1);
		draws.step(116);
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(1);
		finishFence();
		draws.step(132);
		expect(calls.filter((call) => call === 'drawArraysInstanced')).toHaveLength(3);
		draws.stop();
	});
});
