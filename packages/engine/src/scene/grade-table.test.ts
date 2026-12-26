import { describe, expect, test } from 'bun:test';
import { GradeTable } from './grade-table';
import type { Texture, Textures } from './textures';

/** A texture store whose textures a test can free, as a scene swap frees them. */
function store() {
	let handles = 0;
	const made: { handle: number; live: boolean }[] = [];
	const written: number[] = [];
	const remakes: (() => void)[] = [];
	const textures = {
		remakesWith: (_: Texture, remake: () => void) => remakes.push(remake),
		fromVolumeData() {
			const texture = { handle: ++handles, live: true };
			made.push(texture);
			return texture as unknown as Texture;
		},
		setData(texture: Texture) {
			if (!(texture as unknown as { live: boolean }).live)
				throw new Error('the texture was destroyed');
			written.push(texture.handle);
		},
	} as unknown as Textures;
	return { table: new GradeTable(textures), made, written, remakes };
}

describe('grade table', () => {
	test('writes the texels of a texture that it made', () => {
		const { table, made, written } = store();
		expect(table.write(new Float32Array(8 * 8 * 8 * 4))).toBe(made[0]?.handle as number);
		expect(table.write(new Float32Array(8 * 8 * 8 * 4))).toBe(made[0]?.handle as number);
		expect(made.length).toBe(1);
		expect(written).toEqual([1]);
	});

	test('writes its newest texels again once the GPU that held them is lost', () => {
		const { table, written, remakes } = store();
		table.write(new Float32Array(8 * 8 * 8 * 4));
		remakes.at(-1)?.();
		expect(written).toEqual([1]);
	});

	test('makes another texture after a scene frees the first', () => {
		const { table, made, written } = store();
		table.write(new Float32Array(8 * 8 * 8 * 4));
		// The scene's teardown frees the texture that the table made.
		if (made[0]) made[0].live = false;
		expect(table.write(new Float32Array(8 * 8 * 8 * 4))).toBe(2);
		expect(made.length).toBe(2);
		// The table's next write goes to the texture that it made after the free.
		expect(table.write(new Float32Array(8 * 8 * 8 * 4))).toBe(2);
		expect(written).toEqual([2]);
	});
});
