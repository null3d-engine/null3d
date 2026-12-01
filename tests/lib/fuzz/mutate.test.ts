import { describe, expect, it } from 'bun:test';
import { BYTE_MUTATORS, caseRandom, hashOf, mutate, seeded, TEXT_MUTATORS } from './mutate';

const seeds = [
	new TextEncoder().encode('ply\nformat ascii 1.0\nelement vertex 3\nend_header\n0 1.5 -2\n'),
	Uint8Array.from({ length: 300 }, (_, k) => (k * 37) & 0xff),
];

describe('the fuzz harness changes', () => {
	it('gives one case the same input in every run, and each case its own', () => {
		const once = mutate(seeds, caseRandom(1, 'ply', 17), [...BYTE_MUTATORS, ...TEXT_MUTATORS]);
		const again = mutate(seeds, caseRandom(1, 'ply', 17), [...BYTE_MUTATORS, ...TEXT_MUTATORS]);
		expect(again.bytes).toEqual(once.bytes);
		expect(again.changes).toEqual(once.changes);
		const inputs = new Set<string>();
		for (let k = 0; k < 50; k++)
			inputs.add(mutate(seeds, caseRandom(1, 'ply', k), BYTE_MUTATORS).bytes.join());
		expect(inputs.size).toBeGreaterThan(45);
	});

	it('seeds a case by the run, the target and the case alone', () => {
		expect(hashOf('gltf', 1, 2)).toBe(hashOf('gltf', 1, 2));
		expect(new Set([hashOf('gltf', 1, 2), hashOf('gltf', 2, 2), hashOf('ktx2', 1, 2)]).size).toBe(
			3,
		);
		const random = seeded(9);
		for (let k = 0; k < 1000; k++) {
			const value = random(7);
			expect(Number.isInteger(value) && value >= 0 && value < 7).toBe(true);
		}
	});

	it('makes every change from any seed, an empty one too, without touching the seed', () => {
		const all = [new Uint8Array(0), ...seeds];
		const copies = all.map((seed) => seed.slice());
		for (const mutator of [...BYTE_MUTATORS, ...TEXT_MUTATORS])
			for (let k = 0; k < 40; k++) {
				const seed = all[k % all.length] as Uint8Array;
				const change = mutator(seed, seeded(k), all);
				expect(change.bytes).toBeInstanceOf(Uint8Array);
				expect(change.what.length).toBeGreaterThan(0);
			}
		expect(all).toEqual(copies);
	});
});
