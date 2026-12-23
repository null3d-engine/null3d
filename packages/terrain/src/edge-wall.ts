// The wall under the ground's border. The ground is an open sheet, so a low sun would shine in
// under a hill that the border cuts. The wall hangs from the border down to the ground's lowest
// point, and only shadow maps draw it.
import type { Heightfield } from './heightfield';

/**
 * The wall's vertices and triangles, or undefined where the whole border lies at the lowest
 * height. Its top lies `drop` meters below the ground, so it stays under the coarser surface of a
 * far block.
 */
export function edgeWall(
	field: Heightfield,
	drop: number,
): { positions: Float32Array; indices: Uint32Array } | undefined {
	const { heights, resolution, min, size } = field;
	const last = resolution - 1;
	const step = size / last;
	const around = last * 4;
	const positions = new Float32Array(around * 6);
	const indices = new Uint32Array(around * 6);
	let stands = false;
	for (let k = 0; k < around; k++) {
		// One lap of the border: each side starts at the corner where the side before it ends.
		const side = Math.floor(k / last);
		const along = side < 2 ? k % last : last - (k % last);
		const across = side === 1 || side === 2 ? last : 0;
		const [column, row] = side % 2 === 0 ? [along, across] : [across, along];
		const top = (heights[row * resolution + column] as number) - drop;
		if (top > min) stands = true;
		const x = column * step - size / 2;
		const z = row * step - size / 2;
		positions.set([x, Math.max(top, min), z, x, min, z], k * 6);
		const next = (k + 1) % around;
		indices.set([k * 2, k * 2 + 1, next * 2, next * 2, k * 2 + 1, next * 2 + 1], k * 6);
	}
	return stands ? { positions, indices } : undefined;
}
