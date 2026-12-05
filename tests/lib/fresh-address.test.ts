import { describe, expect, it } from 'bun:test';
import { freshAddress } from './fresh-address.ts';

describe('a fresh texture address', () => {
	it('busts the cache of a real file with a query', () => {
		expect(freshAddress('https://example.com/a/quarters.ktx2', 'k1')).toBe(
			'https://example.com/a/quarters.ktx2?fresh=k1',
		);
	});

	it('keeps a query that the address already has', () => {
		expect(freshAddress('https://example.com/a.png?v=1', 'k1')).toBe(
			'https://example.com/a.png?v=1&fresh=k1',
		);
	});

	it('gives an inlined data URL a fragment, because a query cannot resolve against it', () => {
		expect(freshAddress('data:image/ktx2;base64,q0tU', 'k1')).toBe(
			'data:image/ktx2;base64,q0tU#fresh=k1',
		);
	});

	it('leaves the address as it is without a fresh value', () => {
		expect(freshAddress('https://example.com/a.png')).toBe('https://example.com/a.png');
		expect(freshAddress('data:image/png;base64,q0tU')).toBe('data:image/png;base64,q0tU');
	});
});
