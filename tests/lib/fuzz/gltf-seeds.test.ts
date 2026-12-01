// The glTF seeds that reach the parser's extension and primitive readers: each seed must keep
// reaching its reader, so a change to a seed or to the parser cannot quietly drop the coverage.
// The seeds themselves are written by `tests/lib/fuzz/seeds.ts`.

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGltf, readContainer } from '../../../packages/engine/src/scene/gltf-parse.ts';

const FIXTURES = join(import.meta.dirname, '../../fixtures/fuzz/gltf');
const URL_OF = 'https://example.com/fuzz/file.glb';

/** The parsed file `name`, through the fuzz target's own entry points. */
function parse(name: string) {
	const file = new Uint8Array(readFileSync(join(FIXTURES, name)));
	return parseGltf(readContainer(file, URL_OF), new Map(), URL_OF, {});
}

test('the material seed reaches every material extension', () => {
	const { materials } = parse('materials.glb');
	expect(materials.length).toBe(11);
	expect(materials[0]?.unlit).toBe(true);
	expect(materials[1]?.emissiveIntensity).toBe(2);
	expect(materials[2]?.specularIntensity).toBe(0.4);
	expect(materials[3]?.ior).toBe(1.4);
	expect(materials[4]?.transmission?.factor).toBe(0.6);
	expect(materials[4]?.dispersion).toBeGreaterThan(0);
	expect(materials[5]?.diffuseTransmission).toBeDefined();
	expect(materials[6]?.scatter?.radius).toBeCloseTo(0.525);
	expect(materials[7]?.layers).toBeDefined();
});

test('each other seed reaches its reader', () => {
	const sparse = parse('sparse.glb');
	expect(sparse.meshes[0]?.primitives[0]?.morph).toBeDefined();

	const lights = parse('lights.glb');
	expect(lights.lights.length).toBe(3);

	const clusters = parse('clusters.glb');
	expect(clusters.meshes[0]?.primitives[0]?.patches).toBeDefined();

	const needle = parse('needle.glb');
	expect(needle.lightMaps[0]).toBeGreaterThanOrEqual(0);
	expect(needle.nodes[0]?.lightMap?.index).toBe(0);

	const lod = parse('lod.glb');
	expect(lod.nodes[0]?.levels?.meshes).toEqual([1]);

	const stages = parse('stages.glb');
	expect(stages.nodes[0]?.stages?.levels.length).toBe(2);
	expect(stages.nodes[0]?.stages?.bands?.length).toBe(1);

	const stripFan = parse('strip-fan.glb');
	expect(stripFan.meshes[0]?.primitives.map((primitive) => primitive.indices?.length)).toEqual([
		102, 102,
	]);

	const pointer = parse('animation-pointer.glb');
	expect(pointer.animation?.clips[0]?.properties?.length).toBeGreaterThan(0);
});
