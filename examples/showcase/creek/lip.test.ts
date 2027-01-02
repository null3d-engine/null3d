// The rock at each lip carries the creek over the cliff's edge. It must lie under the water all across
// the fall, stand behind the falling sheet at every depth, and break the edge into steps and notches
// that a viewer can see. The water's own sheet must pass close over it and end inside both banks. The
// ground's coarse mesh must lie hidden under it.
import { expect, test } from 'bun:test';
import { fallPlace, fallTime } from '../../../packages/water/src/fall';
import { lipOut } from '../../../packages/water/src/lip';
import { bodyMesh } from '../../../packages/water/src/mesh';
import type { WaterShape } from '../../../packages/water/src/shape';
import {
	bearingOf,
	FALL,
	groundHeight,
	LIPS,
	landArrays,
	rimRadius,
	streamHalf,
	streamSlope,
	streamZ,
	WATER,
} from './land';
import { lipLedge, waterLip } from './lip';
import { creekSheet } from './river';

/** A place about a lip: how far out from its edge, how far along it, and how high, in meters. */
interface Place {
	out: number;
	along: number;
	y: number;
}

/** A mesh's vertices about a lip. */
function aboutLip(lip: number, positions: Float32Array): Place[] {
	const slope = streamSlope(lip);
	const away = Math.sign(lip) / Math.hypot(1, slope);
	const [ox, oz] = [away, away * slope];
	const points: Place[] = [];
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

/** The height of a mesh's highest surface over a place about a lip. */
function heightOver(points: Place[], indices: Uint32Array) {
	return (out: number, along: number): number => {
		let highest = Number.NEGATIVE_INFINITY;
		for (let t = 0; t < indices.length; t += 3) {
			const [a, b, c] = [0, 1, 2].map((k) => points[indices[t + k] as number]) as [
				Place,
				Place,
				Place,
			];
			const area = (b.along - c.along) * (a.out - c.out) + (c.out - b.out) * (a.along - c.along);
			if (Math.abs(area) < 1e-12) continue;
			const u = ((b.along - c.along) * (out - c.out) + (c.out - b.out) * (along - c.along)) / area;
			const v = ((c.along - a.along) * (out - c.out) + (a.out - c.out) * (along - c.along)) / area;
			if (Math.min(u, v, 1 - u - v) < -1e-6) continue;
			highest = Math.max(highest, u * a.y + v * b.y + (1 - u - v) * c.y);
		}
		return highest;
	};
}

/** The water's sheet as the add-on builds it, and the places in one of its rows across the creek. */
const sheet = creekSheet(300);

/** The sheet's last row of vertices, on a lip's line, in order along it. */
function lipRow(lip: number, shape: WaterShape): Place[] {
	const { positions } = bodyMesh(shape, { waves: [] } as never, WATER, shape.mesh ?? {});
	const points = aboutLip(lip, positions as Float32Array);
	// The rows follow each other from the west lip to the east one, so the lip's is the first or last,
	// up to where the vertices turn back to the other bank.
	if (lip > 0) points.reverse();
	const way = Math.sign((points[1] as Place).along - (points[0] as Place).along);
	const turn = points.findIndex(
		({ along }, k) => k > 0 && (along - (points[k - 1] as Place).along) * way < 0,
	);
	return points.slice(0, turn);
}

for (const lip of [LIPS.west, LIPS.east]) {
	const row = lipRow(lip, sheet);
	const name = lip < 0 ? 'west' : 'east';
	const half = streamHalf(lip) * FALL.width;
	const { lipForm } = waterLip(lip);
	const rock = aboutLip(lip, lipLedge(lip).positions as Float32Array);
	const slope = streamSlope(lip);
	const away = Math.sign(lip) / Math.hypot(1, slope);
	// The channel's own bed, clear of the banks that rise out of it at its sides.
	const inBed = (along: number) =>
		groundHeight(lip - away * slope * along, streamZ(lip) + away * along) < WATER - 0.12;
	const under = rock.filter(({ along }) => Math.abs(along) < half && inBed(along));

	test(`the ${name} lip's rock lies under the water and behind the fall`, () => {
		const path: [number, number] = [0, 0];
		for (const { out, along, y } of under) {
			expect(y).toBeLessThan(WATER - 0.04);
			fallPlace(fallTime(WATER - y), FALL.speed, path);
			const water = lipOut(lipForm, along) + path[0];
			expect(out, `${along.toFixed(2)} m along, at ${y.toFixed(2)} m`).toBeLessThan(water + 0.02);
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
		// A column of the mesh runs out over the rock's top and then turns down its face. The top ends
		// where the next point lies hardly further out.
		const columns = rock.findIndex(
			({ along }, k) => k > 0 && along < (rock[0] as Place).along + 1e-3,
		);
		expect(columns).toBeGreaterThan(20);
		let banks = 0;
		for (let column = 0; column < columns; column++) {
			let k = column;
			while ((rock[k + columns] as Place).out - (rock[k] as Place).out > 0.02) k += columns;
			const { out, along } = rock[k] as Place;
			if (Math.abs(along) > streamHalf(lip) * 1.1) continue;
			const ground = groundHeight(lip - away * slope * along, streamZ(lip) + away * along);
			if (ground < WATER + 0.1) continue;
			banks++;
			expect(out, `the edge ${along.toFixed(2)} m along`).toBeGreaterThan(-0.01);
		}
		expect(banks).toBeGreaterThan(3);
	});

	test(`the ${name} lip's rock lies close under the water's own last row`, () => {
		const { positions, indices } = lipLedge(lip);
		const top = heightOver(aboutLip(lip, positions as Float32Array), indices as Uint32Array);
		for (const back of [0.1, 0.25]) {
			const depths = row
				.filter(({ along }) => Math.abs(along) < half * 0.8 && inBed(along))
				.map(({ out, along, y }) => y - top(out - back, along))
				.sort((a, b) => a - b);
			expect(depths.length).toBeGreaterThan(20);
			const about = `${back} m behind the row`;
			expect(depths[0] as number, about).toBeGreaterThan(0.02);
			expect(depths[depths.length >> 1] as number, about).toBeLessThan(0.12);
		}
	});

	test(`the ${name} end of the water lies on the lip's own line, where the fall takes it`, () => {
		for (const columns of [160, 360]) {
			const end = lipRow(lip, creekSheet(columns));
			expect(end.length).toBeGreaterThan(sheet.mesh?.across ?? 0);
			for (const { out, along } of end) expect(out).toBeCloseTo(lipOut(lipForm, along), 3);
		}
	});

	test(`the ${name} end of the water runs into both banks, and not on past them`, () => {
		for (const corner of [row[0], row[row.length - 1]] as Place[]) {
			const { out, along } = corner;
			const [x, z] = [
				lip - away * slope * along + away * out,
				streamZ(lip) + away * along + away * slope * out,
			];
			// The bank covers the sheet's corner, so no wedge of air opens beside the water.
			const cover = groundHeight(x, z) - WATER;
			expect(cover, `the bank over the corner at ${x.toFixed(1)}`).toBeGreaterThan(0.05);
			// At the east lip the tour looks along the cliff's face, so a corner that lies outside the
			// rim must end where the bank begins to rise, or its flat end shows.
			const outside = Math.hypot(x, z) - rimRadius(bearingOf(x, z));
			if (lip > 0 && outside > 0.05) expect(cover).toBeLessThan(0.3);
		}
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

test("the cliff's edge beside a lip keeps the bank's height, with no notch in it", () => {
	const { rim } = landArrays(256);
	let beside = 0;
	for (let k = 0; k < rim.length; k += 3) {
		const [x, y, z] = [rim[k] as number, rim[k + 1] as number, rim[k + 2] as number];
		const ground = groundHeight(x, z);
		if (ground < WATER + 0.3) continue;
		if (Math.min(Math.abs(x - LIPS.east), Math.abs(x - LIPS.west)) < 4) beside++;
		expect(ground - y, `the edge at ${x.toFixed(2)}, ${z.toFixed(2)}`).toBeLessThan(0.02);
	}
	expect(beside).toBeGreaterThan(10);
});

test('the lowest tier builds each lip coarser, across the same rock', () => {
	const bounds = (arrays: ReturnType<typeof lipLedge>) => {
		const positions = arrays.positions as Float32Array;
		const out = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
		for (let v = 0; v < positions.length; v += 3)
			for (let a = 0; a < 3; a++) {
				out[a * 2] = Math.min(out[a * 2] as number, positions[v + a] as number);
				out[a * 2 + 1] = Math.max(out[a * 2 + 1] as number, positions[v + a] as number);
			}
		return out;
	};
	for (const lip of [LIPS.west, LIPS.east] as const) {
		const full = lipLedge(lip);
		const tier = lipLedge(lip, true);
		const [whole, light] = [full.indices as Uint32Array, tier.indices as Uint32Array];
		expect(light.length).toBeLessThan(whole.length / 8);
		const [a, b] = [bounds(full), bounds(tier)];
		for (let k = 0; k < 6; k++)
			expect(Math.abs((a[k] as number) - (b[k] as number))).toBeLessThan(1.5);
	}
});
