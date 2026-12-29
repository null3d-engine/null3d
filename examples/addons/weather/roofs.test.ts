// The roofs that keep the rain out: the four nearest the camera reach the material, and the rain
// takes the shader that reads them only in a scene that has roofs.
import { describe, expect, it } from 'bun:test';
import { falling, roofed } from './rain';
import { createDryPlaces, type Roof } from './roofs';

const roof = (x: number, top = 10): Roof => ({ x, z: 0, width: 4, depth: 6, top });

describe('the places that a roof keeps dry', () => {
	it('gives the material the four nearest roofs, nearest first', () => {
		const places = createDryPlaces([50, 10, 90, 20, 0, 70].map((x) => roof(x, x + 5)));
		expect(places.follow([11, 2, 0])).toBe(true);
		expect(places.uniforms.tops).toEqual([15, 25, 5, 55]);
		const { west, east, north, south } = places.uniforms;
		expect([west[0], east[0], north[0], south[0]]).toEqual([8, 12, -3, 3]);
		// The same roofs in the same order leave the material alone.
		expect(places.follow([11.5, 2, 0])).toBe(false);
		expect(places.follow([85, 2, 0])).toBe(true);
		expect(places.uniforms.tops).toEqual([95, 75, 55, 25]);
	});

	it('leaves the places without a roof out', () => {
		const places = createDryPlaces([roof(3)]);
		places.follow([0, 0, 0]);
		expect(places.uniforms.tops).toEqual([10, -1e9, -1e9, -1e9]);
	});

	it('draws the plain rain, with the roofs’ test alone added', () => {
		expect(falling).not.toContain('under_roof');
		const start = roofed.indexOf('// 1 under a roof');
		const end = roofed.indexOf('fn surface(');
		const plain = (roofed.slice(0, start) + roofed.slice(end))
			.replace('west: vec4f, east: vec4f, north: vec4f, south: vec4f, tops: vec4f, ', '')
			.replace('(1.0 - under_roof(input.worldPosition)) * ', '');
		expect(plain).toBe(falling);
	});
});
