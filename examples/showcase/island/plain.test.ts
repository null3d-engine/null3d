// The plain materials that a page starting in the lowest quality tier draws: the coast stones keep
// their maps without the waterline mask, the cut-out leaf cards are left out rather than drawn as
// solid quads, and the town's scan arrays load not at all.
import { describe, expect, it } from 'bun:test';
import { objectParts } from './objects';
import { loadTownScans, SCAN_FILES } from './surfaces';
import { plainWetStoneOptions } from './town';

describe('the Island’s plain tier materials', () => {
	it('draws a coast stone with its own map and no alpha mask', () => {
		const map = { id: 'stone' } as never;
		expect(plainWetStoneOptions({ maps: {} })).toEqual({ vertexColors: true, roughness: 1 });
		const withMap = plainWetStoneOptions({ maps: { map } });
		expect(withMap).toEqual({ vertexColors: true, roughness: 1, map });
		expect('alphaMode' in withMap).toBe(false);
		expect('alphaCutoff' in withMap).toBe(false);
	});

	it('leaves out the cut-out leaf parts that need the color arrays’ alpha', () => {
		expect(objectParts('broadleaf', false)).toEqual(['pot', 'leaves']);
		expect(objectParts('broadleaf', true)).toEqual(['pot']);
		expect(objectParts('fig', true)).toEqual(['pot']);
		expect(objectParts('flowers-b', true)).toEqual([]);
		expect(objectParts('flowers-a', true)).toEqual(['leaves']);
		expect(objectParts('cafe-table', true)).toEqual(['wood']);
	});

	it('loads none of the town’s scan arrays at a tier start, and all three above it', async () => {
		const loaded: { url: string; options: unknown }[] = [];
		const assets = {
			loadTexture(url: string, options: unknown) {
				loaded.push({ url, options });
				return Promise.resolve({ id: url });
			},
		};
		const ctx = (lowest: boolean, parallax: boolean) =>
			({
				assets,
				quality: { governor: { lowest }, settings: { parallax } },
			}) as never;
		const plain = await loadTownScans(ctx(true, false));
		expect(plain).toEqual({ deep: false, plain: true });
		expect(loaded).toEqual([]);
		const full = await loadTownScans(ctx(false, true), { group: 'town' });
		expect(full.plain).toBe(false);
		expect(loaded.map((one) => one.url)).toEqual([...SCAN_FILES]);
		expect(loaded.every((one) => (one.options as { group?: string }).group === 'town')).toBe(true);
		if (full.plain) throw new Error('the full scans are plain');
		expect(full.deep).toBe(true);
		expect(full.color).toEqual({ id: SCAN_FILES[0] } as never);
	});
});
