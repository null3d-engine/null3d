import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
	airPace,
	analyticVelocity,
	createPushRing,
	defaultFieldState,
	divergence,
	type FieldState,
	GUST_SLOT,
	lattice,
	PUSH_LIFE,
	type Push,
	profile,
	RING_SLOTS,
	SURGE_FALL,
	SURGE_LEAST_TURN,
	SURGE_REST,
	SURGE_RISE,
	SURGE_SPREAD,
	steadyVelocity,
	value3,
} from './analytic';

const still = (over: Partial<FieldState> = {}): FieldState => ({
	...defaultFieldState(),
	gustStrength: 0,
	swirl: 0,
	...over,
});

const at = (
	state: FieldState,
	x: number,
	y: number,
	z: number,
	t: number,
	pushes: readonly (Push | undefined)[] = [],
) => analyticVelocity(state, pushes, x, y, z, t, [0, 0, 0]);

/**
 * The engine library's value noise written again with exact whole-number arithmetic, as an
 * independent reference: the field's own form uses 32-bit multiplication, which this checks.
 */
function referenceValue3(px: number, py: number, pz: number): number {
	const U = 0xffffffffn;
	const pcg3d = (x: bigint, y: bigint, z: bigint): bigint[] => {
		let [p, q, r] = [x, y, z].map((v) => (v * 1664525n + 1013904223n) & U) as [
			bigint,
			bigint,
			bigint,
		];
		const mix = () => {
			p = (p + q * r) & U;
			q = (q + r * p) & U;
			r = (r + p * q) & U;
		};
		mix();
		p = (p ^ (p >> 16n)) & U;
		q = (q ^ (q >> 16n)) & U;
		r = (r ^ (r >> 16n)) & U;
		mix();
		return [p, q, r];
	};
	const unit = (hash: bigint): number => Number(hash >> 8n) / 16777216;
	const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
	const fx = BigInt(Math.floor(px));
	const fy = BigInt(Math.floor(py));
	const fz = BigInt(Math.floor(pz));
	const u = fade(px - Math.floor(px));
	const v = fade(py - Math.floor(py));
	const w = fade(pz - Math.floor(pz));
	const cell = (dx: bigint, dy: bigint, dz: bigint): number =>
		unit(pcg3d(fx + dx, fy + dy, fz + dz)[0] as bigint);
	const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
	return mix(
		mix(mix(cell(0n, 0n, 0n), cell(1n, 0n, 0n), u), mix(cell(0n, 1n, 0n), cell(1n, 1n, 0n), u), v),
		mix(mix(cell(0n, 0n, 1n), cell(1n, 0n, 1n), u), mix(cell(0n, 1n, 1n), cell(1n, 1n, 1n), u), v),
		w,
	);
}

describe('the noise the field is built from', () => {
	test('is the engine library’s value noise, which gives the same bits everywhere', () => {
		expect(value3(0, 0, 0)).toBeCloseTo(0.608_151_853_1, 9);
		for (let i = 0; i < 40; i++) {
			const p = [i * 0.713 - 4, i * 0.291 + 1, i * 0.517 - 2] as const;
			expect(value3(...p)).toBeCloseTo(referenceValue3(...p), 12);
		}
	});

	test('keeps its hash inside the whole numbers that the browser holds itself', () => {
		// A whole number of more than 30 bits is an object to the browser, and one field sample reads
		// 32 of these hashes. The noise needs the top 24 bits alone.
		for (let i = 0; i < 2000; i++) {
			const hash = lattice(i * 7919 - 3000, i * 104729 + 5, i * 37);
			expect(hash).toBeGreaterThanOrEqual(0);
			expect(hash).toBeLessThan(2 ** 24);
			expect(Number.isInteger(hash)).toBe(true);
		}
	});

	test('stays within 0 and 1 and varies smoothly', () => {
		for (let i = 0; i < 200; i++) {
			const n = value3(i * 0.37, i * 0.11, i * 0.73);
			expect(n).toBeGreaterThanOrEqual(0);
			expect(n).toBeLessThanOrEqual(1);
		}
		const near = value3(3.1, 2.2, 1.3);
		const next = value3(3.1001, 2.2, 1.3);
		expect(Math.abs(near - next)).toBeLessThan(0.01);
	});
});

describe('the pushes ring', () => {
	test('writes its own slots, so a push allocates nothing', () => {
		const ring = createPushRing();
		const first = ring.slots.map((slot) => slot);
		expect(first).toHaveLength(RING_SLOTS);
		for (let i = 0; i < 20; i++) ring.add(i, -i, 1, i, false);
		// The same objects come back, which a call that made a push object would break.
		for (let i = 0; i < RING_SLOTS; i++) expect(ring.slots[i]).toBe(first[i]);
		// Three push slots, so the newest three pushes are the ones that turn the air, and the
		// gust's own slot stays empty.
		expect(ring.slots.map((slot) => slot.x)).toEqual([18, 19, 17, 0]);
	});

	test('a slot that a caller takes and writes holds what a push writes', () => {
		const byAdd = createPushRing();
		const byTake = createPushRing();
		for (let i = 0; i < 8; i++) {
			byAdd.add(i, -i, i / 2, i * 0.25, false);
			const index = byTake.take(false);
			const slot = byTake.slots[index] as Push;
			slot.x = i;
			slot.z = -i;
			slot.strength = i / 2;
			slot.born = i * 0.25;
		}
		expect(byTake.slots).toEqual(byAdd.slots);
		// The gust keeps the slot after the pushes, which the pushes never take.
		expect(byTake.take(true)).toBe(GUST_SLOT);
		expect(byTake.take(false)).toBe(byAdd.add(0, 0, 0, 0, false));
	});

	test('a page’s pushes never push its gust out of the ring', () => {
		const ring = createPushRing();
		ring.add(-20, -14, 7, 0, true);
		for (let i = 1; i <= 12; i++) ring.add(i, -i, 4, i * 0.25, false);
		expect(ring.slots[GUST_SLOT]?.x).toBe(-20);
		expect(ring.slots[GUST_SLOT]?.strength).toBe(7);
	});

	test('an empty ring turns nothing, and a filled one turns the air', () => {
		const state = still();
		const ring = createPushRing();
		const quiet = at(state, 3, 4, 0, 0, ring.slots);
		expect(quiet).toEqual(at(state, 3, 4, 0, 0, []));
		// The ring is what a field reads: a push at the place turns the air there, so a field that
		// ignored its slots could not give this answer.
		ring.add(0, 0, 5, 0, false);
		expect(at(state, 3, 4, 0, 0, ring.slots)).not.toEqual(quiet);
	});
});

describe('the analytic field', () => {
	test('blows along its heading, slower near the ground', () => {
		const state = still({ speed: 5, heading: Math.PI / 2, ground: 0.6 });
		const high = at(state, 1, 20, 2, 0);
		expect(high[0]).toBeCloseTo(0, 6);
		expect(high[2]).toBeCloseTo(5, 3);
		const low = at(state, 1, 0, 2, 0);
		expect(low[2]).toBeCloseTo(5 * (1 - 0.6), 3);
		expect(profile(state, 0)).toBeCloseTo(0.4, 6);
		expect(profile(state, 50)).toBeCloseTo(1, 6);
	});

	test('moves a probe as the time passes, and holds it still when it is frozen', () => {
		const state = defaultFieldState();
		const a = at(state, 3, 4, -2, 1);
		const b = at(state, 3, 4, -2, 1.2);
		const moved = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
		expect(moved).toBeGreaterThan(0.05);

		// The check that the moving one gives teeth to: a field without a gust and without a swirl
		// cannot move, so this test fails when the field is frozen.
		const frozen = still();
		const c = at(frozen, 3, 4, -2, 1);
		const d = at(frozen, 3, 4, -2, 1.2);
		expect(Math.hypot(c[0] - d[0], c[1] - d[1], c[2] - d[2])).toBe(0);
	});

	test('a gust travels through the air', () => {
		const state = still({ gustStrength: 4, gustSpeed: 6, gustRadius: 6, gustWave: 1 });
		// The gust's center starts at the origin and moves along +x at 6 m a second.
		expect(Math.hypot(...(at(state, 0, 5, 0, 0) as [number, number, number]))).toBeGreaterThan(0.5);
		const later = at(state, 12, 5, 0, 2);
		expect(Math.abs(later[2]) + Math.abs(later[0] - 0)).toBeGreaterThan(0.5);
		// Far from the gust's wake, the air keeps its base wind alone.
		const quiet = at(state, 0, 5, 40, 2);
		expect(Math.abs(quiet[2])).toBeLessThan(0.01);
	});

	test('the steady air is the field without pushes, and a sent gust wanes in it', () => {
		const state = { ...defaultFieldState(), surgeStrength: 5 };
		const out = new Float64Array(2);
		const place = [3, -4, 6];
		steadyVelocity(state, [0, 0, 0, -1e9], place, out);
		const calm: [number, number, number] = [0, 0, 0];
		analyticVelocity(state, [], 3, 100, -4, 6, calm);
		expect([out[0], out[1]]).toEqual([calm[0], calm[2]]);
		// At the moment it is sent, the gust is the ring's own gust.
		const ring = createPushRing();
		ring.add(1, -2, 6, 6, true);
		const gusted: [number, number, number] = [0, 0, 0];
		analyticVelocity(state, ring.slots, 3, 100, -4, 6, gusted);
		steadyVelocity(state, [1, -2, 6, 6], place, out);
		expect(out[0] as number).toBeCloseTo(gusted[0], 9);
		expect(out[1] as number).toBeCloseTo(gusted[2], 9);
		expect(out[0]).not.toBe(calm[0]);
		// Past its life nothing of it is left.
		steadyVelocity(state, [1, -2, 6, -3], place, out);
		expect([out[0], out[1]]).toEqual([calm[0], calm[2]]);
	});

	test('a gust that a page sends travels from where it was sent, and a push stays there', () => {
		// The ambient gust is off, so only the slot that the page writes can turn the air.
		const state = still({ gustSpeed: 8, gustRadius: 5, gustWave: 1 });
		const ring = createPushRing();
		ring.add(0, 0, 6, 0, true);
		// Its wave's center has traveled 8 m along the heading by one second, so the air turns
		// beside that center and no longer beside the place it was sent from.
		const arrived = at(state, 8, 5, 3, 1, ring.slots);
		const arrivedBase = at(state, 8, 5, 3, 1);
		const moved = Math.abs(arrived[0] - arrivedBase[0]);
		expect(moved).toBeGreaterThan(0.5);
		const sent = at(state, 0, 5, 3, 1, ring.slots);
		const sentBase = at(state, 0, 5, 3, 1);
		// The wave's tail still reaches back, but it is a fraction of the turn at its center.
		expect(Math.abs(sent[0] - sentBase[0])).toBeLessThan(moved / 10);

		// A push at the same place turns the air where it was made, and its reach falls away.
		const pushes = createPushRing();
		pushes.add(0, 0, 6, 0, false);
		const stayed = at(state, 3, 5, 0, 1, pushes.slots);
		const stayedBase = at(state, 3, 5, 0, 1);
		expect(Math.abs(stayed[2] - stayedBase[2])).toBeGreaterThan(0.5);
		const far = at(state, 30, 5, 0, 1, pushes.slots);
		const farBase = at(state, 30, 5, 0, 1);
		expect(far[2]).toBeCloseTo(farBase[2], 6);
	});

	test('a push turns the air and fades away', () => {
		const state = still();
		const push: Push = { x: 0, z: 0, strength: 5, born: 1 };
		const near = at(state, 3, 4, 0, 1.1, [push]);
		const base = at(state, 3, 4, 0, 1.1);
		expect(Math.abs(near[2] - base[2])).toBeGreaterThan(0.5);
		const old = at(state, 3, 4, 0, 1 + PUSH_LIFE + 0.1, [push]);
		const oldBase = at(state, 3, 4, 0, 1 + PUSH_LIFE + 0.1);
		expect(old[2]).toBeCloseTo(oldBase[2], 12);
		// It turns about its center: the two points either side of it are turned opposite ways.
		const above = at(state, 0, 4, 3, 1.1, [push]);
		const aboveBase = at(state, 0, 4, 3, 1.1);
		const below = at(state, 0, 4, -3, 1.1, [push]);
		const belowBase = at(state, 0, 4, -3, 1.1);
		expect(Math.sign(above[0] - aboveBase[0])).toBe(-Math.sign(below[0] - belowBase[0]));
	});

	test('keeps the air’s volume: its divergence is near zero', () => {
		const state = defaultFieldState();
		const push: Push = { x: 4, z: -3, strength: 6, born: 0.5 };
		let most = 0;
		let speed = 0;
		for (let i = 0; i < 24; i++) {
			const x = Math.cos(i * 1.7) * 9 + i * 0.3;
			const z = Math.sin(i * 2.3) * 9;
			const y = (i % 5) * 1.5;
			most = Math.max(most, Math.abs(divergence(state, [push], x, y, z, 1.3)));
			const v = at(state, x, y, z, 1.3, [push]);
			speed = Math.max(speed, Math.hypot(v[0], v[2]));
		}
		// The base wind and every turn keep the volume of an air parcel. The residual is the short
		// step's rounding, about a hundred-thousandth of the speed. A source of air, such as a push
		// that spreads outward instead of turning, adds a thousand times this.
		expect(speed).toBeGreaterThan(1);
		expect(most).toBeLessThan(speed * 1e-3);
	});

	test('is deterministic: the same place and time give the same air', () => {
		const state = defaultFieldState();
		const a = at(state, 2.5, 3, -1.5, 4.25);
		const b = at(state, 2.5, 3, -1.5, 4.25);
		expect(a).toEqual(b);
		expect(a[0]).not.toBe(0);
	});

	test('a second seed gives a different swirl, so two pages may differ', () => {
		const one = still({ swirl: 2, seed: 0 });
		const two = still({ swirl: 2, seed: 11 });
		expect(at(one, 3, 4, 3, 1)[2]).not.toBeCloseTo(at(two, 3, 4, 3, 1)[2], 3);
	});
});

describe('the long gusts', () => {
	/** A field with only long gusts, so the air is the gusts alone. */
	const gusty = (over: Partial<FieldState> = {}): FieldState =>
		still({ speed: 0, surgeStrength: 8, heading: 0.4, ...over });
	/** The gusts' air across the ground at a time, at the full height. */
	const gustAt = (state: FieldState, t: number, x = 0, z = 0): [number, number] => {
		const v = at(state, x, 100, z, t);
		return [v[0], v[2]];
	};
	/** Each gust of two minutes, as the times it blew and its heading at its strongest. */
	const gustsOf = (state: FieldState) => {
		const found: { from: number; to: number; heading: number; strongest: number }[] = [];
		let current: (typeof found)[number] | undefined;
		for (let step = 0; step <= 2400; step++) {
			const t = step * 0.05;
			const [x, z] = gustAt(state, t);
			const speed = Math.hypot(x, z);
			if (speed > 0) {
				current ??= { from: t, to: t, heading: 0, strongest: 0 };
				current.to = t;
				if (speed > current.strongest) {
					current.strongest = speed;
					current.heading = Math.atan2(z, x);
				}
			} else if (current) {
				found.push(current);
				current = undefined;
			}
		}
		return found;
	};

	test('blow only when a page turns them on', () => {
		const calm = still({ speed: 0 });
		for (let t = 0; t < 60; t += 0.5) expect(gustAt(calm, t)).toEqual([0, 0]);
	});

	test('blow the same at every place, so the air keeps its volume', () => {
		const state = gusty({ swirl: 1.6 });
		const [gust] = gustsOf(gusty());
		const t = ((gust?.from ?? 0) + (gust?.to ?? 0)) / 2;
		const here = at(gusty(), 0, 100, 0, t);
		const there = at(gusty(), 73, 100, -41, t);
		expect(Math.hypot(here[0], here[2])).toBeGreaterThan(4);
		expect(there[0]).toBeCloseTo(here[0], 9);
		expect(there[2]).toBeCloseTo(here[2], 9);
		for (let i = 0; i < 12; i++)
			expect(Math.abs(divergence(state, [], i * 3.1, 1, -i * 2.3, t))).toBeLessThan(1e-3);
	});

	test('rise, hold and fall within their set times, with a calm between two', () => {
		const state = gusty();
		const gusts = gustsOf(state);
		expect(gusts.length).toBeGreaterThanOrEqual(8);
		const shortest = SURGE_RISE + state.surgeHold * (1 - SURGE_SPREAD) + SURGE_FALL;
		const longest = SURGE_RISE + state.surgeHold * (1 + SURGE_SPREAD) + SURGE_FALL;
		for (const gust of gusts.slice(0, -1)) {
			// The scan steps a twentieth of a second, and a gust's ends are zero, so its span reads
			// up to a step short.
			expect(gust.to - gust.from).toBeGreaterThan(shortest - 0.15);
			expect(gust.to - gust.from).toBeLessThan(longest + 0.05);
			// The pulse keeps a gust's strength from 0.8 to 1.2 of the set strength.
			expect(gust.strongest).toBeGreaterThan(0.8 * state.surgeStrength);
			expect(gust.strongest).toBeLessThanOrEqual(1.2 * state.surgeStrength + 1e-9);
		}
		for (let k = 1; k < gusts.length; k++) {
			const calm = (gusts[k]?.from ?? 0) - (gusts[k - 1]?.to ?? 0);
			expect(calm).toBeGreaterThan(SURGE_REST - 0.05);
		}
	});

	test('each come from a heading of their own, within the set turn of the wind’s', () => {
		const state = gusty();
		const headings = gustsOf(state).map((gust) => gust.heading);
		for (const heading of headings)
			expect(Math.abs(heading - state.heading)).toBeLessThanOrEqual(state.surgeTurn + 1e-9);
		const spread = Math.max(...headings) - Math.min(...headings);
		expect(spread).toBeGreaterThan(state.surgeTurn * 0.8);
		// Each gust blows from the other side of the wind than the one before, so two in a row
		// always differ by at least twice the least share of the turn.
		for (let i = 1; i < headings.length; i++)
			expect(Math.abs((headings[i] ?? 0) - (headings[i - 1] ?? 0))).toBeGreaterThanOrEqual(
				2 * SURGE_LEAST_TURN * state.surgeTurn - 1e-9,
			);
	});

	test('follow the time and the seed, so a held frame shows the same gust', () => {
		const state = gusty();
		const [gust] = gustsOf(state);
		const t = ((gust?.from ?? 0) + (gust?.to ?? 0)) / 2;
		expect(gustAt(state, t)).toEqual(gustAt(gusty(), t));
		expect(gustsOf(gusty({ seed: 5 }))[0]?.from).not.toBeCloseTo(gust?.from ?? 0, 1);
	});
});

/** The forms that make an object, a closure or an iterator in a function that runs each frame. */
const ALLOCATING: readonly (readonly [string, (node: ts.Node) => boolean])[] = [
	['an object literal', ts.isObjectLiteralExpression],
	['an array literal', ts.isArrayLiteralExpression],
	['a function expression', (node) => ts.isFunctionExpression(node) || ts.isArrowFunction(node)],
	['a for-of', ts.isForOfStatement],
	['a new expression', ts.isNewExpression],
];

/** The forms that allocate, anywhere in the functions of `analytic.ts` that a frame calls. */
function allocatingForms(): string[] {
	const source = readFileSync(new URL('./analytic.ts', import.meta.url), 'utf8');
	const file = ts.createSourceFile('analytic.ts', source, ts.ScriptTarget.ESNext, true);
	const wanted = new Set([
		'lattice',
		'toUnit',
		'fade',
		'blend',
		'noise',
		'value3',
		'profile',
		'slow',
		'swirlSlopes',
		'surgeAir',
		'analyticVelocity',
		'velocityAt',
		'steadyVelocity',
	]);
	const found: string[] = [];
	const walk = (node: ts.Node, name: string): void => {
		for (const [what, matches] of ALLOCATING)
			if (matches(node)) found.push(`${name}: ${what} at ${node.getText(file).slice(0, 40)}`);
		node.forEachChild((child) => walk(child, name));
	};
	file.forEachChild((node) => {
		if (!ts.isFunctionDeclaration(node) || !node.name || !wanted.delete(node.name.text)) return;
		walk(node, node.name.text);
	});
	// A renamed or removed function would otherwise leave its rule unchecked.
	expect([...wanted]).toEqual([]);
	return found;
}

describe('the functions that a frame calls', () => {
	test('hold none of the forms that allocate', () => {
		// A sample reads the noise four times and the pushes four times, so one object per call is
		// about seventy in a frame. The forms that made them are an object, an array, a function
		// expression, a for-of and a `new`, and the test reads the syntax tree for all five rather
		// than the text, which a form it did not name would pass. This is the only instrument that
		// sees it: the allocation gate reads the page, and the page never calls `sample`.
		expect(allocatingForms()).toEqual([]);
	});
});

/** The swing about the long gusts at a time, as the shaders' `wind_surge_spring` works it out. */
function springAir(state: FieldState, t: number, frequency: number, damping: number) {
	const omega = 2 * Math.PI * frequency;
	const decay = damping * omega;
	const swing = omega * Math.sqrt(1 - damping * damping);
	const longest = SURGE_RISE + state.surgeHold * (1 + SURGE_SPREAD) + SURGE_FALL + SURGE_REST;
	const cycle = Math.max(state.surgeEvery, longest);
	const unit = (slot: number, k: number) => lattice(slot, k, state.seed) / 16777216;
	const kick = (age: number) =>
		age <= 0 ? 0 : (Math.exp(-decay * age) * Math.sin(swing * age)) / swing;
	const out: [number, number] = [0, 0];
	for (let back = 0; back < 2; back++) {
		const slot = Math.floor(t / cycle) - back;
		const age = t - slot * cycle - unit(slot, 1) * (cycle - longest);
		const top = SURGE_RISE + state.surgeHold * (1 + SURGE_SPREAD * (2 * unit(slot, 2) - 1));
		const veer = SURGE_LEAST_TURN + (1 - SURGE_LEAST_TURN) * unit(slot, 3);
		const heading = state.heading + state.surgeTurn * (slot & 1 ? -1 : 1) * veer;
		const lead =
			(kick(age - SURGE_RISE) - kick(age)) / SURGE_RISE +
			(kick(age - top) - kick(age - top - SURGE_FALL)) / SURGE_FALL;
		out[0] += Math.cos(heading) * lead * state.surgeStrength;
		out[1] += Math.sin(heading) * lead * state.surgeStrength;
	}
	return out;
}

describe('the most that the air may do', () => {
	const gusty: FieldState = { ...defaultFieldState(), speed: 2.5, surgeStrength: 8 };
	/** The air with the swing about it, at a place and a time. */
	const airAt = (x: number, z: number, t: number, frequency: number) => {
		const v: [number, number, number] = [0, 0, 0];
		analyticVelocity(gusty, [], x, 100, z, t, v);
		const s = springAir(gusty, t, frequency, 0.2);
		return [v[0] + s[0], v[2] + s[1]] as const;
	};

	test('bounds the speed and the change of the air at every place, through the long gusts', () => {
		const pace: [number, number] = [0, 0];
		const step = 0.05;
		let [speeds, changes] = [0, 0];
		for (let k = 0; k < 8000; k++) {
			const t = 20 + k * 0.05;
			// Places about the traveling gust, whose turns are the steepest part of the field, and
			// copies that swing a little faster and slower than their material.
			const x = 6 * t + (((k * 37) % 60) - 30);
			const z = ((k * 23) % 60) - 30;
			const frequency = 0.4 * (0.85 + 0.3 * ((k % 7) / 6));
			const from = airAt(x, z, t, frequency);
			const to = airAt(x, z, t + step, frequency);
			airPace(gusty, [], t + step, 0.4, 0.2, pace);
			speeds = Math.max(speeds, Math.hypot(...to) / pace[0]);
			changes = Math.max(changes, Math.hypot(to[0] - from[0], to[1] - from[1]) / step / pace[1]);
		}
		expect(speeds).toBeLessThanOrEqual(1);
		expect(changes).toBeLessThanOrEqual(1);
		// The bound is near what the air does at its worst, so it is of use.
		expect(speeds).toBeGreaterThan(0.6);
		expect(changes).toBeGreaterThan(0.6);
	});

	test('falls in the calm between long gusts, and without them', () => {
		const pace: [number, number] = [0, 0];
		const changes: number[] = [];
		for (let t = 20; t < 150; t += 0.1) {
			airPace(gusty, [], t, 0.4, 0.2, pace);
			changes.push(pace[1]);
		}
		airPace({ ...gusty, surgeStrength: 0 }, [], 20, 0.4, 0.2, pace);
		expect(Math.min(...changes)).toBeLessThan(2 * pace[1]);
		expect(Math.max(...changes)).toBeGreaterThan(5 * pace[1]);
	});

	test('rises for a push while it lasts', () => {
		const calm = still({ speed: 0 });
		const ring = createPushRing();
		const pace: [number, number] = [0, 0];
		airPace(calm, ring.slots, 10, 0, 0, pace);
		expect(pace).toEqual([0, 0]);
		ring.add(0, 0, 5, 10, false);
		airPace(calm, ring.slots, 11, 0, 0, pace);
		expect(pace[0]).toBeGreaterThan(0);
		expect(pace[1]).toBeGreaterThan(0);
		airPace(calm, ring.slots, 10 + PUSH_LIFE, 0, 0, pace);
		expect(pace).toEqual([0, 0]);
	});
});
