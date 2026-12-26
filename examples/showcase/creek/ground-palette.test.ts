// The ground's cover seeds the palette's classes the fidelity reviewer counts: a grey rock, a dark
// green and a gold, and the zones that carry them over most of its top. The rendered shares are
// measured in the round; this holds the seed tones and the zones' areas, so the ground cannot drift
// back into a moss carpet unnoticed.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
	GROUND_CLASS_TONES,
	type GroundZones,
	groundCover,
	groundTint,
	groundZones,
	onTop,
} from './land';

/** The hue in degrees, saturation and value of a linear colour. */
function hsv(colour: readonly number[]) {
	const [r, g, b] = [colour[0] as number, colour[1] as number, colour[2] as number];
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const range = max - min;
	let hue = 0;
	if (range > 0)
		hue = max === r ? ((g - b) / range) % 6 : max === g ? (b - r) / range + 2 : (r - g) / range + 4;
	return { hue: hue * 60, sat: max === 0 ? 0 : range / max, val: max };
}

test('the ground seeds a grey, a dark green and a gold for the palette classes', () => {
	const grey = hsv(GROUND_CLASS_TONES.grey);
	expect(grey.sat, 'the grey seed').toBeLessThan(0.15);
	const dark = hsv(GROUND_CLASS_TONES.dark);
	expect(dark.hue, 'the dark green seed hue').toBeGreaterThan(50);
	expect(dark.val, 'the dark green seed value').toBeLessThan(0.1);
	const gold = hsv(GROUND_CLASS_TONES.gold);
	expect(gold.hue, 'the gold seed hue').toBeGreaterThan(32);
	expect(gold.hue, 'the gold seed hue').toBeLessThan(50);
	expect(gold.val, 'the gold seed value').toBeGreaterThan(0.28);
});

test('the ground zones most of its top into shelves, mats and lichen', () => {
	const zones: GroundZones = { shelf: 0, mats: 0, lichen: 0 };
	let sites = 0;
	let shelf = 0;
	let mats = 0;
	let lichen = 0;
	for (let x = -25; x <= 25; x += 0.5) {
		for (let z = -25; z <= 25; z += 0.5) {
			if (!onTop(x, z)) continue;
			groundZones(x, z, 2, zones);
			sites++;
			shelf += zones.shelf;
			mats += zones.mats;
			lichen += zones.lichen;
		}
	}
	expect(sites).toBeGreaterThan(5000);
	expect(shelf / sites, 'the rock shelves').toBeGreaterThan(0.15);
	expect(mats / sites, 'the moss mats').toBeGreaterThan(0.1);
	expect(lichen / sites, 'the gold lichen').toBeGreaterThan(0.01);
});

test("a stone's foot on open ground wears the dark litter round it, not the pale rock", () => {
	const tint = [0, 0, 0];
	const cover = [0, 0, 0, 0];
	let sites = 0;
	for (let x = -25; x <= 25; x += 0.5) {
		for (let z = -25; z <= 25; z += 0.5) {
			if (!onTop(x, z)) continue;
			groundCover(x, z, cover);
			// The places that are nearly all litter: no moss mat, no shore and no gravel.
			if ((cover[1] as number) < 0.5) continue;
			groundTint(x, z, tint);
			sites++;
			expect(Math.max(...tint), `the tint at ${x}, ${z}`).toBeLessThan(0.8);
		}
	}
	expect(sites, 'the places of open ground').toBeGreaterThan(50);
});

test('moss in a damp crack stays green, where old moss on open rock turns brown', () => {
	const surface = readFileSync(new URL('./surfaces.ts', import.meta.url), 'utf8');
	const held = /let old = .*\* \(1\.0 - ([0-9.]+) \* material\.crevices\);/.exec(surface)?.[1];
	const cliff = readFileSync(new URL('./cliff.ts', import.meta.url), 'utf8');
	const cracks = /\bcrevices: ([0-9.]+),/.exec(cliff)?.[1];
	expect(
		1 - Number(held) * Number(cracks),
		"the share of the old moss's brown that the cliff's cracks keep",
	).toBeLessThan(0.4);
});
