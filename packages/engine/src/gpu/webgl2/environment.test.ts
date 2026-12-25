import { describe, expect, it } from 'bun:test';
import type { GlslProgram, ShaderVariant } from '../../generated/shaders';
import { ENVIRONMENT_SHADER } from '../../generated/shaders-environment-glsl';
import { PROBE_SHADER } from '../../generated/shaders-probe-glsl';
import { buildLayer, environmentGenerator } from './environment';
import { probeFilter } from './probes';
import { type ProgramHost, textureUnitOf, textureUnitsOf } from './programs';

/** The environment shader's WebGL2 build, by pipeline, which a map's generator is given. */
const GLSL = ENVIRONMENT_SHADER.webgl2.glsl as Readonly<Record<string, GlslProgram>>;

/** The variant of the layer that a page sends; the stand-in host reads none of its text. */
const LAYER = { permutation: 0, wgsl: null, glsl: GLSL } as ShaderVariant<string>;

/** A uniform location for the numbering, which counts a texture whose uniform the build declares. */
const LOCATION = {} as WebGLUniformLocation;

/**
 * The texture unit that the backend gives a binding of a build, through the backend's own
 * numbering. The build lists only the textures that each program reads, so every one has a uniform
 * here, where a linked program drops the textures its driver never reads.
 */
function unitOf(built: GlslProgram, group: number, binding: number): number {
	return textureUnitOf(
		textureUnitsOf(built, () => LOCATION),
		group,
		binding,
	);
}

/**
 * A program host that links no GL program: it names a program by its pipeline, and answers each
 * texture unit from the shader build, as the backend's own lookup does.
 */
function hostOf(glsl: Readonly<Record<string, GlslProgram>>): ProgramHost {
	return {
		program(template: { pipeline: string }) {
			return { pipeline: template.pipeline } as unknown as WebGLProgram;
		},
		unit(asked: WebGLProgram, group: number, binding: number) {
			const { pipeline } = asked as unknown as { pipeline: string };
			return unitOf(glsl[pipeline] as GlslProgram, group, binding);
		},
	} as unknown as ProgramHost;
}

describe("a sky layer's texture units", () => {
	it('takes the cube from the capture, which is the one program of the layer that samples it', () => {
		const programs = buildLayer(hostOf(GLSL), LAYER);
		// A layer's draw of the sky samples no cube, so the backend refuses a unit asked of it.
		expect(() => hostOf(GLSL).unit(programs.sky, 0, 1)).toThrow(
			'a WebGL2 program reads no texture at group 0, binding 1',
		);
		expect(programs.units.cube).toBe(unitOf(GLSL.feedback as GlslProgram, 0, 1));
		expect(programs.units.panorama).toBe(unitOf(GLSL.panorama as GlslProgram, 0, 3));
	});
});

describe("a sky map's blend", () => {
	it('reads the map and the new levels on two units of its own program', () => {
		const blend = GLSL.blend as GlslProgram;
		const map = unitOf(blend, 0, 1);
		const fresh = unitOf(blend, 0, 7);
		expect(map).not.toBe(fresh);
	});
});

describe('the programs of a device', () => {
	/** A context whose every call gives an object, which the devices of the test share. */
	const gl = new Proxy({}, { get: () => () => ({}) }) as WebGL2RenderingContext;
	/** A device's host on that context, with the pipelines that it compiled. */
	const device = () => {
		const compiled: string[] = [];
		const host = {
			gl,
			programLater: async ({ pipeline }: { pipeline: string }) => {
				compiled.push(pipeline);
				return {};
			},
			unit: () => 0,
		} as unknown as ProgramHost;
		return { host, compiled };
	};

	it('are its own, also on the context that an earlier device lost', async () => {
		const { webgl2: probe } = PROBE_SHADER;
		for (const made of [environmentGenerator(LAYER as never), probeFilter(probe as never)]) {
			const lost = device();
			const next = device();
			await made.prepare(lost.host);
			await made.prepare(next.host);
			await made.prepare(next.host);
			expect(lost.compiled.length).toBeGreaterThan(0);
			expect(next.compiled).toEqual(lost.compiled);
		}
	});
});
