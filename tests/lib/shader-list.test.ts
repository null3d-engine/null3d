import { describe, expect, it } from 'bun:test';
import { coverModules, coverOf, coverPartsOf } from '../pages/lib/shader-list.ts';

/** Permutation bits, two of which hold another's name. */
const BITS = ['draw_index', 'skin', 'tone_map', 'alpha_mask', 'alpha_mask_edge', 'fxaa', 'morph'];

/** Every build of `bits` over the variant `base`, but those that `never` refuses. */
const buildsOf = (
	base: string,
	bits: readonly string[],
	never: (on: readonly string[]) => boolean = () => false,
) =>
	Array.from({ length: 2 ** bits.length }, (_, set) => bits.filter((_, i) => (set >> i) & 1))
		.filter((on) => !never(on))
		.map((on) => [base, ...on].join('_'));

/** The bits of a build, read from its name another way than the cover does: from the left. */
function bitsOf(name: string): Set<string> {
	const variant = name.split('.')[1] ?? '';
	const at = BITS.map((bit) => `_${bit}`)
		.sort((a, b) => b.length - a.length)
		.join('|');
	return new Set(
		[...variant.matchAll(new RegExp(`(?:${at})(?=_|$)`, 'g'))].map(([m]) => m.slice(1)),
	);
}

/** Every way that some of `names` joins its bits, as text: each pair in four ways, each three on. */
function waysOf(names: Iterable<string>): Set<string> {
	const ways = new Set<string>();
	for (const name of names) {
		const [shader, , pipeline] = name.split('.');
		const on = bitsOf(name);
		const state = (bit: string) => `${on.has(bit) ? '' : 'no '}${bit}`;
		for (const a of BITS)
			for (const b of BITS) {
				ways.add(`${shader} ${pipeline}: ${state(a)}, ${state(b)}`);
				for (const c of BITS)
					if (on.has(a) && on.has(b) && on.has(c))
						ways.add(`${shader} ${pipeline}: ${a} ${b} ${c}`);
			}
	}
	return ways;
}

describe('the cover of the shader builds', () => {
	const programs = [
		...buildsOf('webgl2', BITS, (on) => on.includes('fxaa') && on.includes('morph')).flatMap(
			(variant) => [`lit.${variant}.main`, `lit.${variant}.mask`],
		),
		...buildsOf('webgl2', ['skin', 'tone_map']).map((variant) => `shadow.${variant}.main`),
	];
	const cover = coverOf(programs, BITS);

	it('shows every pair of bits in each way that a build has them, and every three together', () => {
		expect([...cover].every((name) => programs.includes(name))).toBe(true);
		expect([...waysOf(programs)].filter((way) => !waysOf(cover).has(way))).toEqual([]);
		// A small share of the builds shows them all.
		expect(cover.size).toBeLessThan(programs.length / 5);
	});

	it('holds the build with the most bits of each shader and pipeline', () => {
		const most = (start: string, end: string) =>
			Math.max(
				...programs
					.filter((name) => name.startsWith(start) && name.endsWith(end))
					.map((name) => bitsOf(name).size),
			);
		for (const [start, end] of [
			['lit.', '.main'],
			['lit.', '.mask'],
			['shadow.', '.main'],
		] as const)
			expect(
				[...cover].some(
					(name) =>
						name.startsWith(start) && name.endsWith(end) && bitsOf(name).size === most(start, end),
				),
			).toBe(true);
	});

	it('covers a new bit, a new variant and a new shader by their names alone', () => {
		const grown = [
			...programs,
			...buildsOf('webgl2', ['skin', 'tone_map', 'new_bit']).map(
				(variant) => `lit.${variant}.main`,
			),
			...buildsOf('webgl2_caster', ['skin']).map((variant) => `lit.${variant}.main`),
			'fresh.webgl2.main',
		];
		const cover = [...coverOf(grown, [...BITS, 'new_bit'])];
		expect(cover).toContain('fresh.webgl2.main');
		expect(cover).toContain('lit.webgl2_caster.main');
		expect(cover).toContain('lit.webgl2_caster_skin.main');
		expect(cover.some((name) => name.includes('skin_tone_map_new_bit'))).toBe(true);
		expect(cover.some((name) => name.includes('webgl2_new_bit'))).toBe(true);
	});

	it('depends on the names and not on their order', () => {
		const other = coverOf([...programs].reverse(), [...BITS].reverse());
		expect([...other].sort()).toEqual([...cover].sort());
	});
});

describe('the modules of the cover', () => {
	it('takes each chosen program from one module, one that another program needs where it can', () => {
		const held = new Map([
			['a.js', ['p', 'other']],
			['b.js', ['p', 'q']],
			['c.js', ['r']],
			['d.js', ['r', 'other']],
		]);
		expect(coverModules(new Set(['p', 'q', 'r']), held)).toEqual([
			{ file: 'b.js', programs: ['p', 'q'] },
			{ file: 'c.js', programs: ['r'] },
		]);
	});

	it('shares whole modules between the parts, with about as many programs in each', () => {
		const modules = Array.from({ length: 20 }, (_, i) => ({
			file: `${i}.js`,
			programs: Array.from({ length: 1 + (i % 4) }, (_, j) => `${i}.${j}`),
		}));
		const parts = coverPartsOf(modules, 3);
		expect(
			parts
				.flat()
				.map(({ file }) => file)
				.sort(),
		).toEqual(modules.map(({ file }) => file).sort());
		const sizes = parts.map((part) => part.flatMap(({ programs }) => programs).length);
		expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
	});
});
