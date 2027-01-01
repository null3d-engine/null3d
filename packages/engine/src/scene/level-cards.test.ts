import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leafCrown, quadBox } from '../../../../tests/lib/level-meshes.ts';
import {
	CARD_BAND,
	CARD_FLOOR,
	CARD_MARGIN,
	CARD_PULL,
	CARD_RANK_SCALE,
	CARD_SHARES,
	cardExtent,
	cardFloor,
	cardWidthFloor,
	findCards,
	planCards,
	rankPoints,
} from '../../levels/cards.js';
import { VERTEX_CARD_RANK_SCALE } from '../generated/gpu';

/** The farthest-point order as its definition gives it, one distance to every point each step. */
function slowRank(points: Float64Array, count: number): number[] {
	const min = [0, 1, 2].map((k) =>
		Math.min(...Array.from({ length: count }, (_, i) => points[i * 3 + k] as number)),
	);
	const max = [0, 1, 2].map((k) =>
		Math.max(...Array.from({ length: count }, (_, i) => points[i * 3 + k] as number)),
	);
	const centre = min.map((v, k) => (v + (max[k] as number)) / 2);
	const dist2 = (i: number, j: number) =>
		((points[i * 3] as number) - (points[j * 3] as number)) ** 2 +
		((points[i * 3 + 1] as number) - (points[j * 3 + 1] as number)) ** 2 +
		((points[i * 3 + 2] as number) - (points[j * 3 + 2] as number)) ** 2;
	let first = 0;
	let nearest = Infinity;
	for (let i = 0; i < count; i++) {
		const d = Math.hypot(
			(points[i * 3] as number) - (centre[0] as number),
			(points[i * 3 + 1] as number) - (centre[1] as number),
			(points[i * 3 + 2] as number) - (centre[2] as number),
		);
		if (d < nearest) {
			nearest = d;
			first = i;
		}
	}
	const order = [first];
	const best = Array.from({ length: count }, (_, i) => dist2(i, first));
	const ranked = new Set(order);
	while (order.length < count) {
		let pick = -1;
		for (let i = 0; i < count; i++)
			if (!ranked.has(i) && (pick < 0 || (best[i] as number) > (best[pick] as number))) pick = i;
		order.push(pick);
		ranked.add(pick);
		for (let i = 0; i < count; i++) best[i] = Math.min(best[i] as number, dist2(i, pick));
	}
	return order;
}

/** Points from a fixed seed in a box of the given sides. */
function scatter(count: number, sides: [number, number, number]): Float64Array {
	let seed = 99;
	const random = () => {
		seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
		return seed / 2 ** 32;
	};
	const points = new Float64Array(count * 3);
	for (let i = 0; i < count * 3; i++) points[i] = random() * (sides[i % 3] as number);
	return points;
}

describe('the farthest-point rank', () => {
	test('gives the order of its definition, in a ball and on a flat sheet', () => {
		for (const sides of [
			[10, 8, 10],
			[10, 0, 10],
			[1, 30, 1],
		] as [number, number, number][]) {
			const points = scatter(600, sides);
			expect(Array.from(rankPoints(points, 600))).toEqual(slowRank(points, 600));
		}
	});

	test('ranks every point once, including one point and none', () => {
		expect(Array.from(rankPoints(new Float64Array(3), 1))).toEqual([0]);
		expect(rankPoints(new Float64Array(0), 0).length).toBe(0);
		const same = new Float64Array(30).fill(2);
		expect([...rankPoints(same, 10)].sort((a, b) => a - b)).toEqual([...Array(10).keys()]);
	});

	test('reads only the points near each one that it ranks', () => {
		// The count of reads is the same on every machine, however busy. Eight thousand points take
		// about 160 reads each, where a look at every point each step would take 24,000.
		let reads = 0;
		const points = new Proxy(scatter(8000, [40, 20, 40]), {
			get(target, key) {
				reads++;
				return Reflect.get(target, key);
			},
		});
		expect(new Set(rankPoints(points, 8000)).size).toBe(8000);
		expect(reads / 8000).toBeLessThan(200);
	});

	test('ranks a hundred thousand points without a scan of them all for each', () => {
		// The rank takes about a second of the processor's time here, and more on a busy machine. A
		// scan of every point each step takes minutes, so the limit tells the two apart anywhere.
		const points = scatter(100_000, [40, 20, 40]);
		const start = process.cpuUsage();
		const order = rankPoints(points, 100_000);
		const used = process.cpuUsage(start);
		expect(new Set(order).size).toBe(100_000);
		expect((used.user + used.system) / 1000).toBeLessThan(10_000);
	});
});

describe('the card finder', () => {
	test('finds each tent as a card and keeps the stem boxes as other pieces', () => {
		const crown = leafCrown(40, [4, 3, 4], 0.8, 3);
		const found = findCards(crown.positions, crown.indices);
		expect(found?.cards.length).toBe(40);
		expect(found?.fixed.length).toBe(36);
		for (const card of found?.cards ?? []) {
			expect(card.triangles.length).toBe(4);
			expect(card.reach).toBeGreaterThan(0.5);
		}
	});

	test('takes a wall of quads that share their edges as one piece, no card', () => {
		const wall = quadBox(4);
		expect(findCards(wall.positions, wall.indices)?.cards.length ?? 0).toBe(0);
		expect(planCards(wall.positions, wall.indices)).toBeNull();
	});
});

describe('the thinning plan', () => {
	const crown = leafCrown(400, [4, 3, 4], 0.8, 2);
	const plan = planCards(crown.positions, crown.indices);
	if (!plan) throw new Error('the crown did not plan');
	const vertexCount = crown.positions.length / 3;
	// The two stem boxes' indices, which lead the sorted triangles.
	const stem = 2 * 12 * 3;

	test('sorts the triangles of no card first, then the cards by rank', () => {
		expect(plan.cards).toBe(400);
		expect(plan.indices.length).toBe(crown.indices.length);
		const ranks: number[] = [];
		for (let t = stem; t < plan.indices.length; t += 3)
			ranks.push(plan.record[(plan.indices[t] as number) * 4 + 3] as number);
		expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
		for (let t = 0; t < stem; t++) expect(plan.record[(plan.indices[t] as number) * 4 + 3]).toBe(0);
	});

	test("ranks each card by the share of the crown's card area it covers", () => {
		const uneven = leafCrown(64, [4, 3, 4], 0.8);
		const found = findCards(uneven.positions, uneven.indices);
		if (!found) throw new Error('the crown has cards');
		// Enlarge one card about its middle, so that its area share differs from its count share.
		const enlarged = found.cards[0] as (typeof found.cards)[number];
		for (const v of enlarged.vertices)
			for (let k = 0; k < 3; k++)
				uneven.positions[v * 3 + k] =
					(enlarged.middle[k] as number) +
					((uneven.positions[v * 3 + k] as number) - (enlarged.middle[k] as number)) * 1.8;
		const unevenPlan = planCards(uneven.positions, uneven.indices);
		if (!unevenPlan) throw new Error('the uneven crown did not plan');
		const areaOf = (triangles: number[]) => {
			let area = 0;
			for (const t of triangles) {
				const a = uneven.indices[t * 3] as number;
				const b = uneven.indices[t * 3 + 1] as number;
				const c = uneven.indices[t * 3 + 2] as number;
				const p = [a, b, c].map((v) => [0, 1, 2].map((k) => uneven.positions[v * 3 + k] as number));
				const u = [0, 1, 2].map((k) => (p[1]?.[k] as number) - (p[0]?.[k] as number));
				const v = [0, 1, 2].map((k) => (p[2]?.[k] as number) - (p[0]?.[k] as number));
				area +=
					0.5 *
					Math.hypot(
						(u[1] as number) * (v[2] as number) - (u[2] as number) * (v[1] as number),
						(u[2] as number) * (v[0] as number) - (u[0] as number) * (v[2] as number),
						(u[0] as number) * (v[1] as number) - (u[1] as number) * (v[0] as number),
					);
			}
			return area;
		};
		const cards = found.cards.map((card) => ({
			area: areaOf(card.triangles),
			rank: (unevenPlan.record[(card.vertices[0] as number) * 4 + 3] as number) / CARD_RANK_SCALE,
		}));
		cards.sort((a, b) => a.rank - b.rank);
		const total = cards.reduce((sum, card) => sum + card.area, 0);
		const drawn = cards
			.filter((card) => card.rank <= 0.5)
			.reduce((sum, card) => sum + card.area, 0);
		expect(drawn / total).toBeCloseTo(0.5, 1);
	});

	test('gives a vertex of no card its own position as its growth point', () => {
		const v = plan.indices[0] as number;
		for (let k = 0; k < 3; k++)
			expect(plan.record[v * 4 + k]).toBe(crown.positions[v * 3 + k] as number);
		expect(plan.record.length).toBe(vertexCount * 4);
	});

	test('keeps leading shares of the cards in its levels, down to the crown width floor', () => {
		expect(plan.floor).toBe(CARD_FLOOR);
		expect(plan.widthFloor).toBeLessThan(CARD_FLOOR);
		const kept = plan.levels.map((level) => level.share);
		const expected = CARD_SHARES.filter(
			(s) => ((1 - CARD_BAND) * s) / CARD_MARGIN ** 2 >= plan.widthFloor,
		);
		expect(kept.length).toBe(expected.length);
		// The camera keeps its floor; the lower levels serve a far map or a mirror that may go
		// under it, and their thresholds reach the crown's width floor.
		expect(
			(CARD_SHARES[CARD_SHARES.length - 1] as number) > 0 &&
				((1 - CARD_BAND) * (kept[kept.length - 1] as number)) / CARD_MARGIN ** 2 < CARD_FLOOR,
		).toBe(true);
		// A crown of equal cards keeps the area share that its count share names, within the
		// float steps that the rank's scale leaves.
		kept.forEach((share, i) => {
			expect(share).toBeCloseTo(expected[i] as number, 6);
		});
		for (const level of plan.levels) {
			// The level holds the stem and the cards ranked under its share.
			const cards = (level.indexCount - stem) / 12;
			expect(Math.abs(cards - level.share * 400)).toBeLessThanOrEqual(1);
			for (let t = level.indexCount; t < plan.indices.length; t += 3) {
				const rank = (plan.record[(plan.indices[t] as number) * 4 + 3] as number) / CARD_RANK_SCALE;
				expect(rank).toBeGreaterThanOrEqual(level.share);
			}
		}
	});

	test('places each growth point straight out from the crown by a share of its card reach, never past the middle', () => {
		const found = findCards(crown.positions, crown.indices);
		const growth = 1 / Math.sqrt(plan.floor);
		const low = [Infinity, Infinity, Infinity];
		const high = [-Infinity, -Infinity, -Infinity];
		for (const card of found?.cards ?? [])
			for (const v of card.vertices)
				for (let k = 0; k < 3; k++) {
					low[k] = Math.min(low[k] as number, crown.positions[v * 3 + k] as number);
					high[k] = Math.max(high[k] as number, crown.positions[v * 3 + k] as number);
				}
		const centre = low.map((v, k) => (v + (high[k] as number)) / 2);
		for (const card of found?.cards ?? []) {
			const v = card.vertices[0] as number;
			const anchor = [0, 1, 2].map((k) => plan.record[v * 4 + k] as number);
			const offset = Math.hypot(...anchor.map((a, k) => a - (card.middle[k] as number)));
			expect(offset).toBeLessThanOrEqual(CARD_PULL * card.reach + 1e-5);
			// The growth point lies on the line from the crown's middle through the card's middle.
			const out = card.middle.map((m, k) => m - (centre[k] as number));
			const step = anchor.map((a, k) => a - (card.middle[k] as number));
			const dot = out.reduce((sum, o, k) => sum + o * (step[k] as number), 0);
			expect(dot).toBeCloseTo(Math.hypot(...out) * offset, 4);
			// Grown to the most, the card's middle stays on its own side of the crown's middle.
			const moved = card.middle.map(
				(m, k) => (anchor[k] as number) + (m - (anchor[k] as number)) * growth,
			);
			const along = card.middle.reduce(
				(sum, m, k) =>
					sum + (m - (centre[k] as number)) * ((moved[k] as number) - (centre[k] as number)),
				0,
			);
			expect(along).toBeGreaterThanOrEqual(-1e-3);
		}
	});

	test('raises the floor of a narrow column, and keeps it for a wide crown', () => {
		expect(cardFloor(0.85, [3.81, 14.11, 3.84])).toBeCloseTo((0.85 / (0.45 * 3.84)) ** 2, 5);
		expect(cardFloor(1.02, [10.3, 7.17, 9.5])).toBe(CARD_FLOOR);
		// The width floor alone stays under the fixed floor for a wide crown.
		expect(cardWidthFloor(1.02, [10.3, 7.17, 9.5])).toBeCloseTo((1.02 / (0.45 * 9.5)) ** 2, 5);
		const extent = [0, 1, 2].map(
			(k) =>
				Math.max(...crown.positions.filter((_, i) => i % 3 === k)) -
				Math.min(...crown.positions.filter((_, i) => i % 3 === k)),
		);
		expect(plan.widthFloor).toBeCloseTo(cardWidthFloor(plan.size, extent), 6);
		expect(plan.widthFloor).toBeLessThanOrEqual(plan.floor);
		const column = leafCrown(400, [1, 6, 1], 0.8);
		const narrow = planCards(column.positions, column.indices);
		expect(narrow?.floor).toBeGreaterThan(0.2);
		expect(narrow?.widthFloor).toBeCloseTo(narrow?.floor ?? 0, 5);
		expect(
			narrow?.levels.every(
				(l) => ((1 - CARD_BAND) * l.share) / CARD_MARGIN ** 2 >= (narrow?.floor ?? 1),
			),
		).toBe(true);
	});

	test('plans nothing for too few cards, and takes a floor of its own', () => {
		const few = leafCrown(8);
		expect(planCards(few.positions, few.indices)).toBeNull();
		const raised = planCards(crown.positions, crown.indices, { floor: 0.3 });
		expect(raised?.floor).toBe(0.3);
		expect(raised?.widthFloor).toBe(0.3);
		expect(
			raised?.levels.every(
				(level) => ((1 - CARD_BAND) * level.share) / CARD_MARGIN ** 2 >= 0.3 - 1e-9,
			),
		).toBe(true);
	});

	test('reads a card box from card vertices only, skipping fixed pieces outside it', () => {
		const positions = new Float32Array([0, 0, 0, 2, 0, 0, 2, 1, 0, 0, 1, 0, 20, 20, 0]);
		const record = new Float32Array(5 * 4);
		for (let v = 0; v < 4; v++) record[v * 4 + 3] = 1;
		expect(cardExtent(positions, record)).toEqual([2, 1, 0]);
	});
});

describe('the vertex shader that thins the cards', () => {
	const wgsl = readFileSync(
		join(import.meta.dirname, '../../../../crates/null3d-shaders/wgsl/lib/vertex.wgsl'),
		'utf8',
	);
	const constant = (name: string) =>
		Number(new RegExp(`const ${name}: f32 = ([0-9.]+);`).exec(wgsl)?.[1]);

	test("keeps the planner's band and rank scale, so a level switches once its cards are gone", () => {
		expect(constant('CARD_BAND')).toBe(CARD_BAND);
		expect(constant('CARD_RANK_SCALE')).toBe(CARD_RANK_SCALE);
		expect(VERTEX_CARD_RANK_SCALE).toBe(CARD_RANK_SCALE);
	});

	test("covers with its shrinking cards the mean of a smoothstep's square over the band", () => {
		// The integral of (1 - (3t^2 - 2t^3))^2 from 0 to 1.
		expect(constant('CARD_BAND_COVER')).toBeCloseTo(9 / 5 - 2 + 4 / 7, 4);
	});
});
