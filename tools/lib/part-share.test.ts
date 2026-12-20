import { describe, expect, it } from 'bun:test';
import { parsePartSpec, partShare } from './part-share';

describe('a split into parts', () => {
	it('puts each item in exactly one part, and keeps the parts close in weight', () => {
		const weights = [3, 90, 70, 200, 120, 120, 25, 40, 60];
		const items = weights.map((weight, at) => ({ name: `item-${at}`, weight }));
		for (const count of [1, 2, 3, 4]) {
			const shares = Array.from({ length: count }, (_, i) =>
				partShare(items, { index: i + 1, count }),
			);
			for (const { name } of items)
				expect(shares.filter((share) => share.has(name))).toHaveLength(1);
			const loads = shares.map((share) =>
				items.reduce((sum, item) => sum + (share.has(item.name) ? item.weight : 0), 0),
			);
			expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(Math.max(...weights));
		}
	});

	it('reads a part as <i>/<n>', () => {
		expect(parsePartSpec('2/6')).toEqual({ index: 2, count: 6 });
		for (const text of ['0/6', '7/6', '2', '2/', 'two/6', '-1/6'])
			expect(() => parsePartSpec(text)).toThrow('a part is <i>/<n>');
	});
});
