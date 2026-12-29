// The Creek's own lights: the dusk's sky light stands in Dusk alone, and the falls' spray light
// keeps within what the particles take, with its hue, at the bright noon air.
import { expect, test } from 'bun:test';
import { MOODS } from '../../lib/stage';
import {
	createLanternFire,
	createMoodSkies,
	LANTERN_FIRE,
	leafGlow,
	MOOD_SKIES,
	sprayLight,
} from './lights';

test("each mood's own sky light shines in that mood alone, eased in and out of it", () => {
	const made: { skyColor: unknown; groundColor: unknown; intensity: number }[] = [];
	const strengths: number[] = [];
	const scene = {
		createHemisphereLight: (options: (typeof made)[number]) => {
			const k = made.push(options) - 1;
			strengths[k] = Number.NaN;
			return { setIntensity: (value: number) => (strengths[k] = value) };
		},
	};
	const skies = createMoodSkies(scene as never);
	const entries = Object.entries(MOOD_SKIES);
	expect(made).toHaveLength(entries.length);
	entries.forEach(([, { sky, ground, gain }], k) => {
		expect(made[k]?.skyColor).toEqual(sky);
		expect(made[k]?.groundColor).toEqual(ground);
		expect(made[k]?.intensity, 'dark until a look turns it up').toBe(0);
		expect(gain).toBeGreaterThan(0);
	});
	for (const mood of MOODS) {
		skies.setLook({ from: mood, to: mood, share: 0 });
		entries.forEach(([owner, { gain }], k) => {
			const at = `the ${owner} light in ${mood}`;
			if (owner === mood) expect(strengths[k], at).toBeCloseTo(gain, 6);
			else expect(strengths[k], at).toBe(0);
		});
	}
	skies.setLook({ from: 'Afternoon', to: 'Dusk', share: 0.5 });
	expect(strengths[entries.findIndex(([m]) => m === 'Dusk')]).toBeCloseTo(
		MOOD_SKIES.Dusk.gain / 2,
		6,
	);
});

test('the lanterns burn in the dark moods alone, and the leaves glow by day', () => {
	const strengths: number[] = [];
	let flame = Number.NaN;
	const flameMaterial = {
		set: (values: { emissiveIntensity: number }) => {
			flame = values.emissiveIntensity;
		},
	};
	const ctx = {
		scene: {
			createMesh() {},
			createPointLight() {
				const k = strengths.push(Number.NaN) - 1;
				return { setIntensity: (value: number) => (strengths[k] = value) };
			},
		},
		geometry: { sphere() {} },
		materials: {
			standard: () => flameMaterial,
		},
	};
	const fire = createLanternFire(ctx as never, [
		[0, 1, 0],
		[2, 1, 0],
	]);
	const burns: Partial<Record<string, number>> = LANTERN_FIRE.burns;
	for (const mood of MOODS) {
		const look = { from: mood, to: mood, share: 0 };
		fire.setLook(look);
		expect(flame, `the flame in ${mood}`).toBeCloseTo(LANTERN_FIRE.flame * (burns[mood] ?? 0), 6);
		for (const light of strengths)
			expect(light, `the light in ${mood}`).toBeCloseTo(LANTERN_FIRE.light * (burns[mood] ?? 0), 6);
		// The baked bounce of the same fire takes this share.
		expect(fire.burn, `the share in ${mood}`).toBeCloseTo(burns[mood] ?? 0, 6);
	}
	// A bake takes the fire whole.
	fire.light();
	expect([fire.burn, flame, ...strengths]).toEqual([
		1,
		LANTERN_FIRE.flame,
		LANTERN_FIRE.light,
		LANTERN_FIRE.light,
	]);
	// The flame's ball adds nothing beside its light, and every other material keeps its own.
	expect(fire.glow(flameMaterial as never)).toEqual([0, 0, 0]);
	expect(fire.glow({} as never)).toBeUndefined();
	expect(leafGlow({ from: 'Morning', to: 'Morning', share: 0 })).toBe(1);
	expect(leafGlow({ from: 'Night', to: 'Night', share: 0 })).toBeLessThan(0.3);
});

test("the spray light keeps within one in each part, and keeps the air's hue at noon", () => {
	const out: [number, number, number] = [0, 0, 0];
	// A dim air passes as it is: a light under one is not scaled.
	sprayLight([0.02, 0.02, 0.025], out);
	const dim = [...out];
	expect(Math.max(...dim)).toBeLessThan(1);
	// The bright noon air would give a light past one: it is scaled as a whole.
	const noon: [number, number, number] = [0.19, 0.19, 0.21];
	sprayLight(noon, out);
	expect(Math.max(...out)).toBeCloseTo(1, 6);
	for (const part of out) expect(part).toBeLessThanOrEqual(1);
	// Its parts keep their ratios, so the faint lilac stays: the blue part is still the largest.
	const grey = 0.2126 * noon[0] + 0.7152 * noon[1] + 0.0722 * noon[2];
	const raw = noon.map(
		(part, c) => (grey + (part - grey) * 0.15) * ([1, 0.975, 1.02][c] as number),
	);
	const top = Math.max(...raw);
	out.forEach((part, c) => {
		expect(part, `part ${c} against the unscaled light`).toBeCloseTo((raw[c] as number) / top, 6);
	});
	expect(out[2]).toBeGreaterThan(out[1]);
});
