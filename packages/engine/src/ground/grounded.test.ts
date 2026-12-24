import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Texture } from '../scene/textures';
import { groundedMaterial } from './grounded';
import type { GroundPicture } from './picture';

const texture = (name: string) => ({ name }) as unknown as Texture;
const ground: GroundPicture = {
	maps: { color: texture('colors'), surface: texture('surfaces') },
	layers: [{ tile: 2, roughness: 0.5 }, { normalStrength: 1.5 }],
	textures: { groundHeights: texture('heights'), groundTints: texture('tints') },
	uniforms: { groundArea: [0, 0, 1, 1], groundBase: 0 },
	destroy() {},
};
type Given = {
	textures: Record<string, Texture>;
	uniforms: Record<string, unknown>;
};
const context = { materials: { shader: (options: Given) => options } } as never;
const make = (options: object) =>
	groundedMaterial(context, { ground, ...options }) as unknown as Given;

/** The bits of the maps that the shader reads, from its own constants. */
const shader = readFileSync(join(import.meta.dirname, 'grounded.wgsl'), 'utf8');
const bit = (name: string) => Number(shader.match(`const ${name}: u32 = (\\d+)u`)?.[1]);

describe('groundedMaterial', () => {
	test('reads the picture, the maps of the ground and two of the object', () => {
		const { textures, uniforms } = make({ map: texture('own'), surfaceMap: texture('packed') });
		expect(Object.keys(textures).sort()).toEqual([
			'groundColors',
			'groundHeights',
			'groundSurfaces',
			'groundTints',
			'ownColor',
			'ownNormal',
		]);
		expect(uniforms.tiles).toEqual([2, 8, 8, 8]);
		expect(uniforms.layerRoughness).toEqual([0.5, 1, 1, 1]);
		expect(uniforms.layerNormals).toEqual([1, 1.5, 1, 1]);
		// The ground's surfaces, the object's normals and the rest of its packed map.
		expect(uniforms.maps).toBe(bit('GROUND_SURFACE') + bit('OWN_NORMALS') + bit('OWN_SURFACE'));
	});

	test('takes a plain normal map and a height from alpha', () => {
		expect(make({ normalMap: texture('n'), heightFrom: 'alpha' }).uniforms.maps).toBe(
			bit('GROUND_SURFACE') + bit('OWN_NORMALS') + bit('HEIGHT_IN_ALPHA'),
		);
	});

	test('refuses two normal maps, and values out of their ranges', () => {
		expect(() => make({ normalMap: texture('n'), surfaceMap: texture('s') })).toThrow(
			'it has room for one',
		);
		expect(() => make({ metalnessMap: texture('m') })).toThrow('no room for one');
		expect(() => make({ height: 0 })).toThrow('the height 0');
		expect(() => make({ edge: 2 })).toThrow('the edge 2');
	});
});
