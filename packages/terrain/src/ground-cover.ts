// The ground as the engine reads it to tell which water it hides: the lowest height of each cell of
// a square grid. A ray that starts over a cell's lowest height and ends under it meets the ground.
import type { Heightfield } from './heightfield';

/** The most cells along each side that `scene.createGroundCover` takes. */
const MOST_CELLS = 512;

/**
 * The lowest height of each cell of a field, row by row from the least z. A field with more faces
 * than the engine takes cells gives each cell all the samples that it touches.
 */
export function coverCells({ resolution, heights }: Heightfield): {
	readonly cells: number;
	readonly lows: Float32Array;
} {
	const faces = resolution - 1;
	const cells = Math.min(faces, MOST_CELLS);
	const lows = new Float32Array(cells * cells);
	const first = (cell: number) => Math.floor((cell * faces) / cells);
	const last = (cell: number) => Math.ceil(((cell + 1) * faces) / cells);
	for (let z = 0; z < cells; z++)
		for (let x = 0; x < cells; x++) {
			let low = Number.POSITIVE_INFINITY;
			for (let row = first(z); row <= last(z); row++)
				for (let column = first(x); column <= last(x); column++)
					low = Math.min(low, heights[row * resolution + column] as number);
			lows[z * cells + x] = low;
		}
	return { cells, lows };
}
