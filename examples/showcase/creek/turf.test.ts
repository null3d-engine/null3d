// The turf at the cliff's edge: a thick sod that covers the rim's line, hangs over the rock and leaves
// the creek's channel open, with grass that hangs from its lip.
import { expect, test } from 'bun:test';
import { landArrays, streamHalf, streamZ } from './land';
import { fringeArrays, sodArrays, sodLip } from './turf';

const { rim } = landArrays(48);
const lips = sodLip(rim);

test('the sod stands out past the rim and hangs down, but for the creek and some gaps of bare rock', () => {
	const { positions, indices } = sodArrays(lips);
	const at = positions as Float32Array;
	const rows = at.length / 3 / lips.length;
	const drawn = new Set(indices as Uint32Array);
	let bare = 0;
	lips.forEach((lip, k) => {
		if (!drawn.has(k * rows)) {
			bare++;
			return;
		}
		let [low, high, out] = [Infinity, -Infinity, 0];
		for (let row = 0; row < rows; row++) {
			const v = (k * rows + row) * 3;
			low = Math.min(low, at[v + 1] as number);
			high = Math.max(high, at[v + 1] as number);
			out = Math.max(
				out,
				Math.hypot(at[v] as number, at[v + 2] as number) - Math.hypot(lip.x, lip.z),
			);
		}
		expect(out).toBeLessThan(0.6);
		// The sod thins toward a gap, and it is thick everywhere else.
		if (lip.grown < 0.95) return;
		expect(high - low).toBeGreaterThan(0.12);
		expect(out).toBeGreaterThan(0.03);
	});
	expect(bare / lips.length).toBeGreaterThan(0.12);
	expect(bare / lips.length).toBeLessThan(0.55);
	// Some gaps lie away from the creek, where the rock's own edge shows.
	const away = lips.filter(
		(lip) => lip.grown === 0 && Math.abs(lip.z - streamZ(lip.x)) > streamHalf(lip.x) * 2 + 1,
	);
	expect(away.length).toBeGreaterThan(20);
});

test('the grass and the roots hang below the rim, and none hangs in the creek', () => {
	const { positions } = fringeArrays(lips);
	const at = positions as Float32Array;
	expect(at.length / 3).toBeGreaterThan(5000);
	let below = 0;
	let read = 0;
	for (let v = 0; v < at.length; v += 3) {
		if (v % 7 === 0) {
			const [x, z] = [at[v] as number, at[v + 2] as number];
			const lip = lips.reduce((best, lip) =>
				Math.hypot(lip.x - x, lip.z - z) < Math.hypot(best.x - x, best.z - z) ? lip : best,
			);
			read++;
			if ((at[v + 1] as number) < lip.y - 0.05) below++;
		}
		expect(Math.abs((at[v + 2] as number) - streamZ(at[v] as number))).toBeGreaterThan(
			streamHalf(at[v] as number),
		);
	}
	expect(below / read).toBeGreaterThan(0.25);
});
