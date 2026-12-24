// The sketch and the solver read the same block of numbers, so their two lists of places must agree.
import { expect, test } from 'bun:test';
import * as layout from './layout';

const RUST = new URL('../../../crates/null3d-cloth-wasm/src/layout.rs', import.meta.url);

test('the solver and the sketch put every number at the same place', async () => {
	const source = await Bun.file(RUST).text();
	const solver = Object.fromEntries(
		[...source.matchAll(/pub const (\w+): (?:usize|f32) = (-?[\d.]+);/g)].map((m) => [
			m[1] as string,
			Number(m[2]),
		]),
	);
	const sketch = Object.entries(layout).filter(([, value]) => typeof value === 'number');
	expect(sketch.length).toBeGreaterThan(40);
	const shared = sketch.filter(([name]) => name in solver);
	expect(shared.length).toBeGreaterThan(40);
	for (const [name, value] of shared) expect([name, solver[name]]).toEqual([name, value as number]);
});
