import { expect, it } from 'bun:test';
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
