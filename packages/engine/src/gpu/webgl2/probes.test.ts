import { expect, it } from 'bun:test';
import { PROBE_MAP_FIRST_LAYER } from '../../generated/core';
import type { GpuMemory } from '../memory';
import { type ProbeTexture, probeFilter } from './probes';
import type { ProgramHost } from './programs';

/** A WebGL2 context that draws nothing and lists the programs and samplers that it is given. */
function contextOf(): { gl: WebGL2RenderingContext; used: unknown[] } {
	const used: unknown[] = [];
	const calls: Record<string, unknown> = {
		getParameter: () => 256,
		useProgram: (program: unknown) => used.push(program),
		bindSampler: (_unit: number, sampler: unknown) => sampler && used.push(sampler),
	};
	const gl = new Proxy(calls, {
		get: (known, name: string) =>
			known[name] ?? (name === name.toUpperCase() ? 1 : () => ({ made: name })),
	});
	return { gl: gl as unknown as WebGL2RenderingContext, used };
}

/** A program host whose programs name it. */
function hostOf(gl: WebGL2RenderingContext, name: string): ProgramHost {
	const program = ({ pipeline }: { pipeline: string }) => `${name} ${pipeline}`;
	return {
		gl,
		program,
		programLater: async (template: { pipeline: string }) => program(template),
		unit: () => 0,
		slot: () => 0,
	} as unknown as ProgramHost;
}

const texture = (width: number): ProbeTexture =>
	({ texture: {}, target: 1, width, mips: 2 }) as unknown as ProbeTexture;

it('filters with programs of its own once a lost context came back with a new program host', async () => {
	const { gl, used } = contextOf();
	const filter = probeFilter({} as Parameters<typeof probeFilter>[0]);
	const memory = { addBuffers: () => {} } as unknown as GpuMemory;
	const run = (host: ProgramHost) => {
		used.length = 0;
		const faces = Array.from({ length: 6 }, () => texture(64));
		filter.run(host, texture(64), texture(128), 0, faces, 0, memory);
		return [...used];
	};
	const first = hostOf(gl, 'first');
	await filter.prepare(first);
	const [sampler, ...programs] = run(first);
	expect(programs).toEqual(['first gather', 'first prefilter']);
	expect(run(first)[0]).toBe(sampler);
	const second = hostOf(gl, 'second');
	await filter.prepare(second);
	const [fresh, ...built] = run(second);
	expect(built).toEqual(['second gather', 'second prefilter']);
	expect(fresh).not.toBe(sampler);
});

it("draws a probe's map into its own layer, after the light tables' layers", async () => {
	const probes = texture(64);
	const drawn: [level: number, layer: number][] = [];
	const { gl } = contextOf();
	const watched = new Proxy(gl, {
		get: (known, name: string) =>
			name === 'framebufferTextureLayer'
				? (_target: number, _place: number, to: unknown, level: number, layer: number) => {
						if (to === probes.texture) drawn.push([level, layer]);
					}
				: (known as unknown as Record<string, unknown>)[name],
	});
	const filter = probeFilter({} as Parameters<typeof probeFilter>[0]);
	const host = hostOf(watched, 'probe');
	await filter.prepare(host);
	const memory = { addBuffers: () => {} } as unknown as GpuMemory;
	const faces = Array.from({ length: 6 }, () => texture(64));
	filter.run(host, probes, texture(128), 2, faces, 0, memory);
	// The tables hold the clouds' map, two area light tables and the height map.
	expect(PROBE_MAP_FIRST_LAYER).toBe(4);
	expect(drawn).toEqual([
		[0, 6],
		[1, 6],
	]);
});
