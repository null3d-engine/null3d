import { describe, expect, it } from 'bun:test';
import { GltfBuilder } from '../../../../tests/pages/lib/gltf-files';
import { EngineError } from '../errors/engine-error';
import type { CoreGlue } from '../shared/core';
import { LEFT_OUT_PARTS, type LeftOutPart } from '../shared/left-out';
import { type GltfContext, makePrefab } from './gltf';
import { parseGltf, readContainer } from './gltf-parse';
import { CoreMemory } from './memory';
import { Post } from './post';
import { Materials } from './resources';
import { Scene } from './scene';

const URL_OF = 'https://example.com/models/lamp.glb';

/** A file with one light of the glTF type `type`, and no mesh. */
function lampFile(type: 'point' | 'spot' | 'directional'): Uint8Array {
	const b = new GltfBuilder();
	b.uses('KHR_lights_punctual');
	b.json.extensions = { KHR_lights_punctual: { lights: [{ type, intensity: 10 }] } };
	b.node({ name: 'Lamp', extensions: { KHR_lights_punctual: { light: 0 } } });
	return b.glb();
}

/** Builds a model of the file `file` on an engine whose core is `core`, with the makers faked. */
function loadLamp(core: CoreMemory, file: Uint8Array) {
	const error = (code: string, message: string) => new EngineError(code as 'E1416', message);
	const context = {
		core,
		textures: {},
		geometry: { destroyMeshes: () => {} },
		materials: { shaders: { need: () => {}, needListed: () => {} } },
		scene: { checks: { error } },
		error,
		extensionHandlers: new Map(),
	} as unknown as GltfContext;
	const data = parseGltf(readContainer(file, URL_OF), new Map(), URL_OF);
	return makePrefab(context, data, [], new URL(URL_OF), 'assets.loadGltf');
}

/** A core that left `parts` out, whose post-processing calls succeed. */
function coreOf(parts: readonly LeftOutPart[]): CoreMemory {
	const glue = { setAo: () => 0, setSsr: () => 0 } as unknown as CoreGlue;
	const core = new CoreMemory(glue, new WebAssembly.Memory({ initial: 1 }));
	core.leftOut = parts;
	return core;
}

/** What each call that turns a kind of lighting on does on an engine that left `parts` out. */
function calls(parts: readonly LeftOutPart[]) {
	const core = coreOf(parts);
	const on = <T>(prototype: T) => Object.assign(Object.create(prototype as object), { core }) as T;
	const scene = on(Scene.prototype);
	const post = on(Post.prototype) as unknown as Record<string, (...args: unknown[]) => void>;
	const values = new Float32Array(256);
	return {
		local_lights: [
			() => scene.createPointLight({ range: 5 } as never),
			() => scene.createSpotLight({ range: 5 } as never),
			() => loadLamp(core, lampFile('point')),
			() => loadLamp(core, lampFile('spot')),
		],
		area_lights: [
			() => scene.createRectAreaLight({ range: 5 } as never),
			() => scene.createTubeLight({ range: 5 } as never),
		],
		environment: [() => scene.setEnvironment({} as never)],
		probes: [
			() => scene.createReflectionProbe({} as never),
			() => scene.setLightProbeGrid({} as never),
		],
		screen_light: [
			() => post.setAo?.({}, values),
			() => scene.setCapsuleShadows([0, 0.25, 0, 0, 1.35, 0, 0.25]),
		],
		screen_reflections: [() => post.setSsr?.({}, values)],
		shadow_catcher: [() => on(Materials.prototype).shadowCatcher()],
	} satisfies Record<LeftOutPart, (() => unknown)[]>;
}

/** The code of the error that `call` throws, or rejects with, or undefined. */
async function codeOf(call: () => unknown): Promise<unknown> {
	try {
		await call();
	} catch (error) {
		return (error as { code?: unknown }).code;
	}
	return undefined;
}

describe('lighting that the page left out', () => {
	for (const part of LEFT_OUT_PARTS)
		it(`stops each call that turns ${part} on, and no call of the other kinds`, async () => {
			for (const [kind, list] of Object.entries(calls([part])))
				for (const call of list)
					if (kind === part) expect(await codeOf(call)).toBe('E1449');
					else expect(await codeOf(call)).not.toBe('E1449');
		});

	it("lets a file's sun through, which is no local light", async () => {
		expect(
			await codeOf(() => loadLamp(coreOf(['local_lights']), lampFile('directional'))),
		).not.toBe('E1449');
	});

	it('notes each kind that the scene used, for the list of those it never used', async () => {
		const core = coreOf([]);
		const scene = Object.assign(Object.create(Scene.prototype), { core }) as Scene;
		await codeOf(() => scene.createPointLight({ range: 5 } as never));
		await codeOf(() => loadLamp(core, lampFile('spot')));
		expect([...core.usedLighting]).toEqual(['local_lights']);
	});
});

describe('lighting that a release build left out', () => {
	it('reports the first use of each kind once in the console, and keeps its pass off', () => {
		const memory = JSON.stringify(`${import.meta.dirname}/memory.ts`);
		const post = JSON.stringify(`${import.meta.dirname}/post.ts`);
		const scene = JSON.stringify(`${import.meta.dirname}/scene.ts`);
		const code = `
			const { CoreMemory } = await import(${memory});
			const { Post } = await import(${post});
			const { Scene } = await import(${scene});
			const passes = [];
			const glue = { setAo: (on) => (passes.push(['ao', on]), 0), setSsr: (on) => (passes.push(['ssr', on]), 0), setCapsules: (count) => (passes.push(['capsules', count]), 0) };
			const coreOf = () => Object.assign(new CoreMemory(glue, new WebAssembly.Memory({ initial: 1 })), { leftOut: ['screen_light', 'screen_reflections'] });
			const errors = [];
			console.error = (error) => errors.push(error.code + ' ' + /(\\w+)\\(\\) needs/.exec(error.message)?.[1]);
			const post = Object.assign(Object.create(Post.prototype), { core: coreOf(), occlusionTargets: true, shaders: { need: () => {} } });
			const values = new Float32Array(256);
			const scene = Object.assign(Object.create(Scene.prototype), { core: coreOf(), screenTargets: true });
			for (let k = 0; k < 2; k++) { scene.setCapsuleShadows([0, 0.25, 0, 0, 1.35, 0, 0.25]); post.setAo({}, values); post.setSsr({}, values); }
			process.stdout.write(JSON.stringify({ errors, passes, ao: post.ao, ssr: post.ssr }));
		`;
		const run = Bun.spawnSync([process.execPath, '--define', '__NULL3D_DEV__=false', '-e', code]);
		if (run.exitCode !== 0) throw new Error(run.stderr.toString());
		expect(JSON.parse(run.stdout.toString())).toEqual({
			errors: ['E1449 setCapsuleShadows', 'E1449 set', 'E1449 set'],
			passes: [
				['ao', false],
				['ssr', false],
				['ao', false],
				['ssr', false],
			],
			ao: false,
			ssr: false,
		});
	});
});
