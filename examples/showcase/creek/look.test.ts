// The Creek's look as one setting: its own tone curve, set with its stage, and its air, which the
// stage hands the scene's fog: thin over the garden in the sky's cool color, and growing with
// distance over the cloud sea. The air's share of a pixel follows the engine's height fog (fog.wgsl).
import { expect, test } from 'bun:test';
import { seaAir, twilight } from './clouds';
import { CLOUD_TOP } from './land';
import { AIR, createCreekStage, STAGE, TONE_CURVE } from './look';
import { WIDE } from './route';

interface Fog {
	color: readonly number[];
	density: number;
	height?: number;
	heightFalloff?: number;
}

/** The Creek's stage on a stand-in scene that keeps the last fog, the exposure and the post's settings. */
function staged() {
	const last: { fog?: Fog | null; toneMapping?: unknown; exposure: number } = {
		exposure: 0,
	};
	const context = {
		scene: {
			setBackground() {},
			setEnvironment() {},
			setFog: (fog: Fog | null) => {
				last.fog = fog && { ...fog, color: [...fog.color] };
			},
		},
		post: {
			set(settings: { toneMapping?: unknown; exposure?: number }) {
				last.exposure = settings.exposure ?? last.exposure;
				if ('toneMapping' in settings) last.toneMapping = settings.toneMapping;
			},
		},
		time: { now: 0 },
	};
	const sun = { setDirection() {}, setColor() {}, setIntensity() {} };
	const stage = createCreekStage(context as never, sun as never, {} as never, {} as never);
	return { stage, last };
}

/** The air's share of a pixel on a line of sight, by the engine's height fog and its curve. */
function airShare(density: number, from: readonly number[], to: readonly number[]): number {
	const distance = Math.hypot(
		(to[0] as number) - (from[0] as number),
		(to[1] as number) - (from[1] as number),
		(to[2] as number) - (from[2] as number),
	);
	const climb = AIR.falloff * ((to[1] as number) - (from[1] as number));
	const ratio = Math.abs(climb) < 1e-2 ? 1 - climb / 2 : (1 - Math.exp(-climb)) / climb;
	const atCamera = Math.exp(-AIR.falloff * ((from[1] as number) - CLOUD_TOP));
	const k = density * distance * atCamera * ratio;
	return 1 - Math.exp(-(AIR.curve === 'exp2' ? k * k : k));
}

test('the Creek sets its own tone curve, with a gentler color boost than the punchy look', () => {
	const { last } = staged();
	expect(last.toneMapping).toBe(TONE_CURVE);
	expect(TONE_CURVE).toContain('fn toneCurve');
	const boost = Number(/const SATURATION: f32 = ([0-9.]+);/.exec(TONE_CURVE)?.[1]);
	expect(boost, 'the color boost').toBeLessThan(1.4);
	expect(boost, 'the color boost').toBeGreaterThanOrEqual(1);
});

test("the stage hands the scene the Creek's air: from the cloud's tops, thinning above them, cool", () => {
	const { stage, last } = staged();
	stage.set('Midday');
	for (let k = 0; k < 240; k++) stage.update(1 / 60);
	const fog = last.fog as Fog;
	expect(fog.height).toBe(CLOUD_TOP);
	expect(fog.heightFalloff).toBe(AIR.falloff);
	expect(fog.density).toBeCloseTo(AIR.density * (STAGE.haze?.Midday ?? 1), 6);
	const [r, g, b] = fog.color as [number, number, number];
	expect(b, "the sky's cool color").toBeGreaterThan(r);
	expect(g, 'no green or magenta cast').toBeGreaterThanOrEqual(r);
	expect(g, 'no green or magenta cast').toBeLessThanOrEqual(b);
});

test('the air grows with distance over the garden and builds over the cloud sea', () => {
	const density = AIR.density * (STAGE.haze?.Morning ?? 1);
	const close = airShare(density, [4, 6, 22], [2, 0, 14]);
	const bank = airShare(density, WIDE, [7.7, 0.2, 16]);
	const farRim = airShare(density, WIDE, [-20, 0.5, 0]);
	const farCliff = airShare(density, WIDE, [-22, -8, 5]);
	const clouds = airShare(density, WIDE, [-60, CLOUD_TOP, -40]);
	expect(close, 'the close view').toBeLessThan(0.04);
	expect(bank, 'the front bank from the opening camera').toBeGreaterThan(close);
	expect(bank, 'the front bank from the opening camera').toBeLessThan(0.1);
	expect(farRim, "the garden's far rim").toBeGreaterThan(bank);
	expect(farCliff, 'the far cliff').toBeGreaterThan(farRim);
	expect(clouds, "the cloud's tops at 120 m").toBeGreaterThan(0.15);
	// The far cliff wall takes more air than the near wall's lower face, so it reads lighter.
	const nearWall = airShare(density, WIDE, [12, -12, 26]);
	const farWall = airShare(density, WIDE, [27, -4, 0]);
	expect(farWall, 'the far wall against the near').toBeGreaterThan(nearWall);
});

/** The share of the main light that an average billow of the sea sends to the eye. */
const SEA_MAIN_LIGHT = 0.0435;

/**
 * The light of the sea of cloud on the picture at an hour, at the stage's exposure: what the sky's
 * air gives it, and what the sun or the moon does; and how many times the twilight lifts the air's
 * light. The eye's own adaptation is left out.
 */
function seaThroughNight() {
	const { stage, last } = staged();
	const luminance = (c: readonly number[]) =>
		0.2126 * (c[0] as number) + 0.7152 * (c[1] as number) + 0.0722 * (c[2] as number);
	const air: [number, number, number] = [0, 0, 0];
	const dusk = { share: 0, dim: 0, sea: 0 };
	return (hour: number) => {
		stage.setHour(hour);
		for (let k = 0; k < 240; k++) stage.update(1 / 60);
		seaAir(stage.airColor, twilight(stage.sunToward[1], dusk), 1, air);
		const sky = last.exposure * luminance(air);
		const main = last.exposure * SEA_MAIN_LIGHT * luminance(stage.light.color);
		return { sky, main, light: sky + main, lift: dusk.sea };
	};
}

// A rise under two hundredths is far less than one level on the screen's scale.
const LEVEL = 1.02;

test('the sea of cloud only darkens from the late afternoon until the moon lights it', () => {
	const sea = seaThroughNight();
	let darkest = Infinity;
	for (let hour = 17.6; hour < 18.75; hour += 0.1) {
		const { light } = sea(hour);
		expect(light, `the sea at ${hour.toFixed(1)} h`).toBeLessThan(darkest * LEVEL);
		darkest = Math.min(darkest, light);
	}
	// Past that hour the moon's light grows on the sea, and the sky's keeps falling until night.
	let sky = Infinity;
	for (let hour = 18.4; hour < 19.35; hour += 0.1) {
		const now = sea(hour);
		expect(now.sky, `the sky's light on the sea at ${hour.toFixed(1)} h`).toBeLessThan(sky * LEVEL);
		sky = Math.min(sky, now.sky);
	}
});

test('the sea of cloud darkens faster than the eye opens after sunset', () => {
	// The eye stands closed toward the bright sunset and open in the dusk, a third of a stop each way.
	const opens = 2 ** (2 / 3);
	const sea = seaThroughNight();
	expect(sea(18.3).light * opens).toBeLessThan(sea(18).light);
});

test('after the twilight the climbing moon alone lights the sea of cloud, a little more each hour', () => {
	const sea = seaThroughNight();
	const first = sea(19.4);
	let brightest = 0;
	for (let hour = 19.4; hour < 23.05; hour += 0.2) {
		const { light, lift } = sea(hour);
		expect(lift, `the twilight's lift at ${hour.toFixed(1)} h`).toBeCloseTo(1, 2);
		expect(light, `the sea at ${hour.toFixed(1)} h`).toBeGreaterThan(brightest);
		brightest = light;
	}
	expect(brightest / first.light, 'the whole rise').toBeLessThan(2);
	// The moonlit sea stays far darker than the sea of the late afternoon.
	expect(brightest).toBeLessThan(sea(17.6).light / 3);
});
