import { describe, expect, it } from 'bun:test';
import { evenTypes, type VertexFile, withinPicture } from './even-types';

const QUAD = [0, 1, 2, 0, 2, 3];

/** One square of four corners, with its colors and texture coordinates as floats. */
function square(uvs: number[], colors: number[]): VertexFile {
	const parts = [
		new Uint8Array(new Uint16Array(QUAD).buffer),
		new Uint8Array(new Float32Array(uvs).buffer),
		new Uint8Array(new Float32Array(colors).buffer),
	];
	const bin = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	const bufferViews = parts.map((part) => {
		bin.set(part, at);
		at += part.length;
		return { buffer: 0, byteOffset: at - part.length, byteLength: part.length };
	});
	const size = colors.length / 4;
	return {
		json: {
			nodes: [{ name: 'part', mesh: 0 }],
			meshes: [{ primitives: [{ indices: 0, attributes: { TEXCOORD_0: 1, COLOR_0: 2 } }] }],
			accessors: [
				{ bufferView: 0, componentType: 5123, count: 6, type: 'SCALAR' },
				{ bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
				{ bufferView: 2, componentType: 5126, count: 4, type: `VEC${size}` },
			],
			bufferViews,
			buffers: [{ byteLength: bin.length }],
		},
		bin,
	};
}

/** The floats that the square's attribute holds. */
function read({ json, bin }: VertexFile, name: string): number[] {
	const index = json.meshes?.[0]?.primitives[0]?.attributes[name] as number;
	const accessor = json.accessors?.[index];
	const view = json.bufferViews?.[accessor?.bufferView as number];
	const start = view?.byteOffset as number;
	return [...new Float32Array(bin.slice(start, start + (view?.byteLength as number)).buffer)];
}

const WHITE = Array.from({ length: 12 }, () => 1);

describe('one set of number types', () => {
	it('takes small overlaps at a picture edge away', () => {
		const file = evenTypes(square([-0.002, 0, 1.009, 0, 1, 1, 0, 1], WHITE));
		expect(read(file, 'TEXCOORD_0')).toEqual([0, 0, 1, 0, 1, 1, 0, 1]);
	});

	it('moves a piece that lies on another copy of its picture', () => {
		const uvs = Float64Array.from([0.25, -1.75, 0.75, -1.75, 0.75, -1.25, 0.25, -1.25]);
		const wanted = [0.25, 0.25, 0.75, 0.25, 0.75, 0.75, 0.25, 0.75];
		withinPicture(uvs, QUAD)?.forEach((value, k) => {
			expect(value).toBeCloseTo(wanted[k] as number, 4);
		});
		expect.assertions(wanted.length);
	});

	it('leaves a small patch at the edge that it lies at', () => {
		const uvs = [0.995, 0, 1, 0, 1, 0.004, 0.995, 0.004];
		read(evenTypes(square(uvs, WHITE)), 'TEXCOORD_0').forEach((value, k) => {
			expect(value).toBeCloseTo(uvs[k] as number, 4);
		});
	});

	it('rounds a picture to 16 bits, so a sliver on it is flat before the asset tool looks', () => {
		const [, , , , , y] = read(
			evenTypes(square([0, 0, 1, 0, 0.5, 1e-6, 0, 1], WHITE)),
			'TEXCOORD_0',
		);
		expect(y).toBe(0);
	});

	it('leaves a surface that repeats its picture as it is', () => {
		const uvs = [0, 0, 4, 0, 4, 4, 0, 4];
		expect(read(evenTypes(square(uvs, WHITE)), 'TEXCOORD_0')).toEqual(uvs);
	});

	it('moves a named part out of the range from 0 to 1 by a whole picture', () => {
		const file = evenTypes(square([0, 0, 1, 0, 1, 1, 0, 1], WHITE), ['part']);
		expect(read(file, 'TEXCOORD_0')).toEqual([1, 0, 2, 0, 2, 1, 1, 1]);
	});

	it('holds colors at 1 and drops an alpha that lets no light through', () => {
		const colors = [1.25, 0.5, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1];
		const file = evenTypes(square([0, 0, 1, 0, 1, 1, 0, 1], colors));
		expect(read(file, 'COLOR_0')).toEqual([1, 0.5, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
	});

	it('refuses colors that let light through', () => {
		const colors = Array.from({ length: 16 }, () => 0.5);
		expect(() => evenTypes(square([0, 0, 1, 0, 1, 1, 0, 1], colors))).toThrow('light through');
	});
});
