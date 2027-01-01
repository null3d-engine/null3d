// The plain tier of the Creek: a page that starts in it loads none of the garden's scans or its
// ground picture, and draws the lanterns with their own maps.
import { describe, expect, it } from 'bun:test';
import { loadScans, plainLanternOptions } from './surfaces';

describe('the Creek’s plain tier', () => {
	it('loads no scans and builds no ground picture at a tier start', async () => {
		const ctx = {
			assets: {
				loadTexture() {
					throw new Error('a plain tier start loads no scan');
				},
			},
			textures: {
				fromData() {
					throw new Error('a plain tier start builds no ground picture');
				},
			},
			quality: { governor: { lowest: true }, settings: { parallax: false } },
		} as never;
		expect(await loadScans(ctx)).toEqual({ plain: true });
	});

	it('draws a lantern with its own maps and no ground picture', () => {
		const map = { id: 'color' } as never;
		const normalMap = { id: 'normal' } as never;
		expect(plainLanternOptions({})).toEqual({ vertexColors: true, roughness: 0.92 });
		expect(plainLanternOptions({ map, normalMap })).toEqual({
			vertexColors: true,
			roughness: 0.92,
			map,
			normalMap,
		});
		expect('ground' in plainLanternOptions({ map })).toBe(false);
	});
});
