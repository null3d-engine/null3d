// What the engine still holds after a sketch destroyed what it made, and the shader parts that a
// scene asks for. The real scene, geometry,
// materials and textures run over a core that answers every call.
import { expect, test } from 'bun:test';
import {
	RING_FIELD_CAPACITY,
	RING_FIELD_RECORDS,
	SHADING_PARTICLE,
	SHADING_PARTICLE_LIT,
	SHADING_PARTICLE_STRIP,
	SHADING_PARTICLE_STRIP_LIT,
} from '../generated/core';
import type { CoreGlue } from '../shared/core';
import { withCallValues } from './fake-call-values';
import { CoreMemory } from './memory';
import { Geometry, Materials } from './resources';
import { Scene } from './scene';
import { ShaderPreloads } from './shader-preloads';
import { ShaderTemplates } from './shader-templates';
import { type Texture, Textures } from './textures';
import { VertexDraw } from './vertex-draws';

/** Where every array of the core lies, past what a call's values take. No test reads one. */
const ARRAYS = 4096;
/** The one address of the ring's two places, so the ring is always empty. */
const RING_PLACE = 2048;
/** The objects that the scene holds, and the changes that its ring takes. */
const CAPACITY = 1024;

/** A core whose handles count up and which refuses nothing. */
function answeringCore(): CoreMemory {
	const memory = new WebAssembly.Memory({ initial: 4 });
	let made = 0;
	const known: Record<string, unknown> = {
		sceneCapacity: () => CAPACITY,
		textureStat: () => CAPACITY,
		commandRing: (field: number) =>
			field === RING_FIELD_CAPACITY ? CAPACITY : field === RING_FIELD_RECORDS ? ARRAYS : RING_PLACE,
	};
	const glue = new Proxy(known, {
		get: (_, name: string) => {
			known[name] ??= () => {
				if (/^(create|reserve)/.test(name)) return ++made;
				return /(arrays|data)$/i.test(name) ? ARRAYS : 0;
			};
			return known[name];
		},
	});
	return new CoreMemory(withCallValues(glue, memory) as unknown as CoreGlue, memory);
}

/** The entries of each set and map that `holder` keeps. */
function entries(holder: object): Record<string, number> {
	const kept: Record<string, number> = {};
	for (const [name, value] of Object.entries(holder))
		if (value instanceof Set || value instanceof Map) kept[name] = value.size;
	return kept;
}

test('meshes, materials, textures and draws that a sketch destroys leave no entry behind', async () => {
	const core = answeringCore();
	const geometry = new Geometry(core);
	const materials = new Materials(core);
	const textures = new Textures(core, () => {}, { frame: 1, now: 0 }, 0);
	const scene = new Scene(core, { frame: 1 }, false, undefined, undefined, { geometry, materials });
	const held = () => [scene, geometry, materials, textures].map(entries);
	const round = async () => {
		const map = textures.fromData({ width: 1, height: 1, data: new Uint8Array(4) });
		const mesh = geometry.box({});
		const material = materials.standard({ map });
		const object = scene.createMesh({ mesh, material });
		const batch = scene.createInstances(mesh, 2, { material });
		const particles = await scene.createParticleBuffer({ capacity: 4 });
		const lines = await scene.createLines({ positions: [0, 0, 0, 1, 0, 0] });
		const sprites = await scene.createSprites({ count: 2 });
		const within = held();
		particles.destroy();
		lines.destroy();
		sprites.destroy();
		batch.destroy();
		object.destroy();
		material.destroy();
		mesh.destroy();
		map.destroy();
		return within;
	};
	const within = await round();
	const after = held();
	expect(within).not.toEqual(after);
	for (let k = 0; k < 20; k++) await round();
	expect(held()).toEqual(after);
});

test('a vertex draw frees its material, unless the sketch did', () => {
	const core = answeringCore();
	const materials = new Materials(core);
	const scene = new Scene(core, { frame: 1 }, false);
	const mesh = new Geometry(core).box({});
	for (const first of [false, true]) {
		const material = materials.unlit({});
		const object = scene.createMesh({ mesh, material });
		const draw = new VertexDraw(core, 1, object, material as never, 'scene.createVertexDraw', 3, 1);
		if (first) material.destroy();
		draw.destroy();
		expect(material.live).toBe(false);
		draw.destroy();
	}
});

test('a scene destroys what it tracks once, and keeps what refuses to go', () => {
	const scene = new Scene(answeringCore(), { frame: 1 }, false);
	let calls = 0;
	let refuses = true;
	const gone = { destroy: () => void calls++ };
	const used = {
		destroy() {
			if (refuses) throw new Error('in use');
			calls++;
		},
	};
	scene.trackResource(gone);
	scene.trackResource(used);
	gone.destroy();
	expect(() => used.destroy()).toThrow('in use');
	refuses = false;
	scene.destroyContents();
	expect(calls).toBe(2);
});

test('a particle buffer asks for the shading and the shader files of its options', async () => {
	for (const [options, shading, files] of [
		[{}, SHADING_PARTICLE, []],
		[{ lit: true }, SHADING_PARTICLE_LIT, ['lit_particles']],
		[{ joined: true }, SHADING_PARTICLE_STRIP, ['joined_particles']],
		[{ joined: true, lit: true }, SHADING_PARTICLE_STRIP_LIT, ['joined_particles']],
	] as const) {
		const core = answeringCore();
		const made: number[] = [];
		const { createMaterial } = core.glue;
		core.glue.createMaterial = (kind: number, ...rest) => {
			made.push(kind);
			return createMaterial(kind, ...rest);
		};
		const geometry = new Geometry(core);
		const materials = new Materials(core);
		const needed: string[] = [];
		materials.shaders.need = (name: string) => void needed.push(name);
		const scene = new Scene(core, { frame: 1 }, false, undefined, undefined, {
			geometry,
			materials,
		} as never);
		await scene.createParticleBuffer({ capacity: 4, ...options });
		expect(made).toEqual([shading]);
		expect(needed).toEqual(['particles', ...files]);
	}
});

/** A scene over a core that answers every call, and what it asked the thread that draws for. */
function askingScene() {
	const asked: string[] = [];
	const preloads = new ShaderPreloads((features) => asked.push(...features));
	const core = answeringCore();
	const materials = new Materials(core, new ShaderTemplates(), preloads);
	const scene = new Scene(core, { frame: 1 }, false, undefined, undefined, {
		geometry: new Geometry(core),
		materials,
	});
	return { asked, preloads, scene };
}

test("a fog without a color asks for the sky's color once a physical sky draws", () => {
	const sky = { atmosphere: { sunPosition: [0, 1, 0] as const } };
	const { asked, scene } = askingScene();
	scene.setFog({ density: 0.01 });
	scene.setBackground(sky);
	expect(asked).toEqual(['physical_sky', 'sky_fog']);

	const colored = askingScene();
	colored.scene.setBackground(sky);
	colored.scene.setFog({ color: 0x808890, density: 0.01 });
	expect(colored.asked).toEqual(['physical_sky']);

	// The Low preset draws no physical sky, so its fog takes one color.
	const low = askingScene();
	low.preloads.setUsable('sky_fog', false);
	low.scene.setBackground(sky);
	low.scene.setFog({ density: 0.01 });
	expect(low.asked).toEqual(['physical_sky']);
	low.preloads.setUsable('sky_fog', true);
	expect(low.asked).toEqual(['physical_sky', 'sky_fog']);
});

test('a light probe grid asks for the code that reads it', () => {
	const { asked, scene } = askingScene();
	scene.setLightProbeGrid(null);
	expect(asked).toEqual([]);
	scene.setLightProbeGrid({
		texture: { handle: 1 } as unknown as Texture,
		origin: [0, 0, 0],
		spacing: [1, 1, 1],
		counts: [2, 2, 2],
	});
	expect(asked).toEqual(['probe_grid']);
});
