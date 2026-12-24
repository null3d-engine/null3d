// The rock at each lip carries the creek over the cliff's edge. It must lie under the water all across
// the fall, stand behind the falling sheet at every depth, and break the edge into steps and notches
// that a viewer can see. The ground's coarse mesh must lie hidden under it.
import { expect, test } from 'bun:test';
import { fallPlace, fallTime } from '../../../packages/water/src/fall';
import {
	FALL,
	groundHeight,
	LIPS,
	landArrays,
	streamHalf,
	streamSlope,
	streamZ,
	WATER,
} from './land';
import { lipLedge } from './lip';

/** A mesh's vertices about a lip: how far out from its edge, how far along it, and how high. */
function aboutLip(lip: number, positions: Float32Array) {
	const slope = streamSlope(lip);
	const away = Math.sign(lip) / Math.hypot(1, slope);
	const [ox, oz] = [away, away * slope];
	const points: { out: number; along: number; y: number }[] = [];
	for (let v = 0; v < positions.length; v += 3) {
		const [dx, dz] = [(positions[v] as number) - lip, (positions[v + 2] as number) - streamZ(lip)];
		points.push({
			out: dx * ox + dz * oz,
			along: -dx * oz + dz * ox,
			y: positions[v + 1] as number,
		});
	}
	return points;
}

for (const lip of [LIPS.west, LIPS.east]) {
	const name = lip < 0 ? 'west' : 'east';
	const half = streamHalf(lip) * FALL.width;
	const rock = aboutLip(lip, lipLedge(lip).positions as Float32Array);
	test(`the ${name} lip's far mesh follows the near one with under a third of its triangles`, () => {
		const [near, far] = [lipLedge(lip), lipLedge(lip, 1)];
		const count = ({ indices }: typeof near) => (indices as Uint32Array).length / 3;
		expect(count(far)).toBeLessThan(count(near) / 3);
		const reach = (positions: Float32Array) => {
			const points = aboutLip(lip, positions);
			return [
				Math.max(...points.map(({ out }) => out)),
				Math.min(...points.map(({ out }) => out)),
				Math.max(...points.map(({ y }) => y)),
				Math.min(...points.map(({ y }) => y)),
			];
		};
		const wide = reach(far.positions as Float32Array);
		reach(near.positions as Float32Array).forEach((edge, k) => {
			expect(Math.abs(edge - (wide[k] as number))).toBeLessThan(0.15);
		});
	});

	const slope = streamSlope(lip);
	const away = Math.sign(lip) / Math.hypot(1, slope);
	// The channel's own bed, clear of the banks that rise out of it at its sides.
	const inBed = (along: number) =>
		groundHeight(lip - away * slope * along, streamZ(lip) + away * along) < WATER - 0.12;
	const under = rock.filter(({ along }) => Math.abs(along) < half && inBed(along));

	test(`the ${name} lip's rock lies under the water and behind the fall`, () => {
		const path: [number, number] = [0, 0];
		for (const { out, y } of under) {
			expect(y).toBeLessThan(WATER - 0.04);
			if (y > WATER - 0.4) continue;
			fallPlace(fallTime(WATER - y), FALL.speed, path);
			expect(out, `at ${y.toFixed(2)} m`).toBeLessThan(path[0] + 0.02);
		}
	});

	test(`the ${name} lip's edge is broken by steps and notches`, () => {
		/** The spread of some lengths without the tenth at either end. */
		const spread = (lengths: number[]) => {
			lengths.sort((a, b) => a - b);
			const at = (share: number) => lengths[Math.floor(share * lengths.length)] as number;
			return at(0.9) - at(0.1);
		};
		const heights = under
			.filter(({ out, y }) => out < -0.35 && out > -0.8 && y > WATER - 0.7)
			.map(({ y }) => y);
		expect(spread(heights), 'the swing of the worn steps').toBeGreaterThan(0.08);
		expect(spread(heights)).toBeLessThan(0.4);
		// How far out the rock's top runs before it drops, in narrow strips along the edge.
		const strips = new Map<number, number>();
		for (const { out, along, y } of under) {
			// The step under a notch lies lower than the top.
			if (y < WATER - 0.1) continue;
			const strip = Math.round(along / 0.16);
			strips.set(strip, Math.max(strips.get(strip) ?? Number.NEGATIVE_INFINITY, out));
		}
		expect(strips.size).toBeGreaterThan(12);
		expect(spread([...strips.values()]), 'the depth of the notches').toBeGreaterThan(0.05);
		expect(spread([...strips.values()])).toBeLessThan(0.5);
	});

	test(`the ${name} lip's edge rises close under the water, so a low view meets rock there`, () => {
		const sill = under.filter(({ out, y }) => out > -0.3 && out < -0.2 && y > WATER - 0.4);
		expect(sill.length).toBeGreaterThan(20);
		for (const { y } of sill) expect(y).toBeGreaterThan(WATER - 0.12);
	});

	test(`the ${name} lip's banks run to the edge whole, with no notch against the sky`, () => {
		const strips = new Map<number, number>();
		for (const { out, along, y } of rock) {
			const ground = groundHeight(
				lip - away * slope * along + away * out,
				streamZ(lip) + away * along + away * slope * out,
			);
			// The rock's top on the bank, clear of the sides where it sinks into the ground.
			if (ground < WATER + 0.1 || y < ground - 0.3 || Math.abs(along) > streamHalf(lip) * 1.1)
				continue;
			const strip = Math.round(along / 0.16);
			strips.set(strip, Math.max(strips.get(strip) ?? Number.NEGATIVE_INFINITY, out));
		}
		expect(strips.size).toBeGreaterThan(3);
		for (const reach of strips.values()) expect(reach).toBeGreaterThan(-0.03);
	});

	test(`the ground's coarse edge lies hidden under the ${name} lip's rock`, () => {
		const ground = aboutLip(lip, landArrays(256).arrays.positions as Float32Array);
		const near = ground.filter(
			({ out, along }) => out > -0.45 && out < 0.1 && Math.abs(along) < half && inBed(along),
		);
		expect(near.length).toBeGreaterThan(10);
		for (const { out, along, y } of near) {
			const over = rock.filter(
				(p) => Math.abs(p.along - along) < 0.09 && Math.abs(p.out - out) < 0.12,
			);
			if (over.length === 0) continue;
			expect(Math.max(...over.map((p) => p.y))).toBeGreaterThan(y);
		}
	});
}
