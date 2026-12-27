// The cliff's wall hangs from the land's own rim and closes round it: the ring's last column must
// stand exactly where its first does, with the same normal, at every height, or the view would pass
// through the cliff at the seam, and the noise that shapes the rock must wrap round the ring, or the
// rock would step where the ring joins. Where the camera may stand past the rim, the rock must stay
// within the reach that the camera's floor keeps clear of. Under each lip the rock must follow the
// falling water down close behind it, by the water add-on's own path for the fall. Away from the lips
// the ground must round down into the rock, or the rim cuts a straight edge against the sky.
import { expect, test } from 'bun:test';
import { brinkAt, drawnHalf, fallPlace, fallTime } from '../../../packages/water/src/fall';
import { scaledBudget } from '../../../tests/lib/run-budget.ts';
import {
	aroundNoise,
	pillars,
	relief,
	rimFringePlaces,
	rootOn,
	STREAM_KEEP,
	wallArrays,
	wallGrowth,
} from './cliff';
import {
	bearingOf,
	CLOUD_TOP,
	FALL,
	fromStream,
	groundHeight,
	LIPS,
	landArrays,
	OVER_WATER,
	rimLine,
	rimRadius,
	streamHalf,
	streamSlope,
	streamZ,
	WALL_REACH,
	WATER,
} from './land';

/** The land's detail for the test: coarse, since the seam does not depend on it. */
const QUADS = 48;

test("the wall's top row is the land's rim, and its last column closes on its first", () => {
	const { rim } = landArrays(QUADS);
	const wall = wallArrays(rim);
	const positions = wall.positions as Float32Array;
	const normals = wall.normals as Float32Array;
	const count = rim.length / 3;
	const columns = count + 1;
	const rows = positions.length / 3 / columns;
	expect(rows).toBeGreaterThan(30);
	// The top row: the rim's own vertices, so the wall meets the land with no seam.
	for (let k = 0; k < count; k++)
		for (let axis = 0; axis < 3; axis++)
			expect(positions[k * 3 + axis]).toBe(rim[k * 3 + axis] as number);
	let widest = 0;
	for (let row = 0; row < rows; row++) {
		const first = row * columns * 3;
		const last = (row * columns + count) * 3;
		for (let axis = 0; axis < 3; axis++) {
			expect(positions[last + axis]).toBe(positions[first + axis] as number);
			expect(normals[last + axis]).toBeCloseTo(normals[first + axis] as number, 6);
		}
		// The relief does move the rock off the rim's line below the top, so the check has teeth.
		widest = Math.max(
			widest,
			Math.hypot(
				(positions[first] as number) - (rim[0] as number),
				(positions[first + 2] as number) - (rim[2] as number),
			),
		);
	}
	expect(widest).toBeGreaterThan(0.3);
});

test('the front of the wall stands steep, so little of it leans back under the blue sky', () => {
	const { positions, indices } = wallArrays(rimLine());
	const at = positions as Float32Array;
	const corners = indices as Uint32Array;
	let area = 0;
	let leaning = 0;
	for (let i = 0; i < corners.length; i += 3) {
		const [a, b, c] = [0, 1, 2].map((k) => (corners[i + k] as number) * 3) as [
			number,
			number,
			number,
		];
		const middle = (axis: number) =>
			((at[a + axis] as number) + (at[b + axis] as number) + (at[c + axis] as number)) / 3;
		const depth = groundHeight(0, 24) - middle(1);
		if (middle(2) < 10 || depth < 1 || depth > 8) continue;
		const side = (to: number, axis: number) => (at[to + axis] as number) - (at[a + axis] as number);
		const x = side(b, 1) * side(c, 2) - side(b, 2) * side(c, 1);
		const y = side(b, 2) * side(c, 0) - side(b, 0) * side(c, 2);
		const z = side(b, 0) * side(c, 1) - side(b, 1) * side(c, 0);
		const size = Math.hypot(x, y, z);
		const out = Math.sign(x * middle(0) + z * middle(2));
		area += size;
		if (size > 0 && (out * y) / size > Math.sin(Math.PI / 9)) leaning += size;
	}
	expect(area).toBeGreaterThan(0);
	expect(leaning / area).toBeLessThan(0.05);
});

test('the noise along the rim wraps round, so the rock runs on across the ring with no step', () => {
	// The rim's length and the scales and heights that shape the rock: each reading at the ring's end
	// is the reading at its start, and the readings just either side of the join stay close.
	const length = 163.4;
	for (const scale of [0.025, 0.05, 0.08, 0.35, 1.2, 4])
		for (const y of [0, 3.7, 11.2]) {
			expect(aroundNoise(length, length, scale, y, 3)).toBeCloseTo(
				aroundNoise(0, length, scale, y, 3),
				6,
			);
			const step = 0.01;
			const across = Math.abs(
				aroundNoise(length - step, length, scale, y, 3) - aroundNoise(step, length, scale, y, 3),
			);
			expect(across, `the step across the join at scale ${scale}`).toBeLessThan(0.02);
		}
});

test('the rock repeats after a whole turn of the ring, so every noise along the rim wraps', () => {
	// A noise read straight along the rim, rather than round the ring, gives a different rock a turn
	// later, and so a step where the ring joins.
	const length = 163.4;
	const list = pillars(length);
	for (let k = 0; k < 240; k++) {
		const along = (k / 240) * length;
		for (const depth of [0.4, 3.7, 11.2, 19]) {
			const here = relief(list, length, along, depth);
			const turned = relief(list, length, along + length, depth);
			expect(turned.offset, `the rock a turn later at ${along.toFixed(1)} m`).toBeCloseTo(
				here.offset,
				6,
			);
			expect(turned.crack).toBeCloseTo(here.crack, 6);
			expect(turned.tone).toBeCloseTo(here.tone, 6);
		}
	}
});

test('at the heights the camera reaches past the rim, the rock stands within the walls’ reach', () => {
	const { rim } = landArrays(QUADS);
	const positions = wallArrays(rim).positions as Float32Array;
	// The camera keeps above the water's level past the rim, by its floor and its clearance.
	const lowest = WATER + OVER_WATER;
	let checked = 0;
	for (let v = 0; v < positions.length / 3; v++) {
		const [x, y, z] = [
			positions[v * 3] as number,
			positions[v * 3 + 1] as number,
			positions[v * 3 + 2] as number,
		];
		if (y < lowest) continue;
		checked++;
		expect(Math.hypot(x, z) - rimRadius(bearingOf(x, z))).toBeLessThan(WALL_REACH);
	}
	expect(checked).toBeGreaterThan(100);
});

test("the rim's fringe keeps out of the creek's channel and leaves gaps, so no row forms", () => {
	const { rim } = landArrays(QUADS);
	const places = rimFringePlaces(rim);
	expect(places.length).toBeGreaterThan(20);
	for (const place of places)
		expect(
			Math.abs(place.z - streamZ(place.x)),
			`a fringe rock at ${place.x.toFixed(1)}, ${place.z.toFixed(1)} in the stream`,
		).toBeGreaterThanOrEqual(streamHalf(place.x) * STREAM_KEEP);
	// The gaps: some stretches of the rim carry no rock at all, so the fringe is no regular row.
	const gaps = places.filter(
		(place, k) =>
			k > 0 &&
			Math.hypot(
				place.x - (places[k - 1] as typeof place).x,
				place.z - (places[k - 1] as typeof place).z,
			) > 3,
	);
	expect(gaps.length).toBeGreaterThan(3);
});

test('under each lip the rock follows the falling water down, close behind its back', () => {
	const { rim } = landArrays(160);
	const wall = wallArrays(rim).positions as Float32Array;
	const columns = rim.length / 3 + 1;
	// The wall's columns stand about this far apart round the rim, so the water's drawn width holds
	// its share of them, whatever its width.
	let rimLength = 0;
	for (let k = 0; k < columns - 1; k++) {
		const [a, b] = [k * 3, ((k + 1) % (columns - 1)) * 3];
		rimLength += Math.hypot(
			(rim[b] as number) - (rim[a] as number),
			(rim[b + 2] as number) - (rim[a + 2] as number),
		);
	}
	const spacing = rimLength / (columns - 1);
	const rows = wall.length / 3 / columns;
	const path: [number, number] = [0, 0];
	const brink: [number, number] = [0, 0];
	for (const lip of [LIPS.west, LIPS.east]) {
		const away = Math.sign(lip);
		const length = Math.hypot(1, streamSlope(lip));
		const [dx, dz] = [away / length, (away * streamSlope(lip)) / length];
		const [ox, oz] = [lip, streamZ(lip)];
		for (const depth of [2, 6, 13]) {
			fallPlace(fallTime(depth), FALL.speed, path);
			const width = drawnHalf(streamHalf(lip) * FALL.width, FALL.spread, depth, FALL.narrow);
			const y = WATER - depth;
			const gaps: number[] = [];
			for (let column = 0; column < columns - 1; column++) {
				// The column's place at this depth, between the two rows round it.
				for (let row = 0; row < rows - 1; row++) {
					const a = (row * columns + column) * 3;
					const b = a + columns * 3;
					const [ya, yb] = [wall[a + 1] as number, wall[b + 1] as number];
					if (ya < y || yb > y) continue;
					const t = ya === yb ? 0 : (ya - y) / (ya - yb);
					const x = (wall[a] as number) + ((wall[b] as number) - (wall[a] as number)) * t;
					const z =
						(wall[a + 2] as number) + ((wall[b + 2] as number) - (wall[a + 2] as number)) * t;
					const across = -(x - ox) * dz + (z - oz) * dx;
					const forward = (x - ox) * dx + (z - oz) * dz;
					if (Math.abs(across) <= width && Math.abs(forward) < 6) {
						brinkAt(across / width, brink);
						gaps.push(path[0] + brink[0] - forward);
					}
					break;
				}
			}
			const at = `the ${away < 0 ? 'west' : 'east'} lip, ${depth} m down`;
			// Most of the columns that the water's width spans, and at least two, stand under it.
			const spanned = (2 * width) / spacing;
			expect(
				gaps.length,
				`${at}: rock under the fall, of about ${spanned.toFixed(1)} columns`,
			).toBeGreaterThanOrEqual(Math.max(2, Math.floor(spanned * 0.75)));
			// The water clears the rock everywhere across, and the rock leans back from it nowhere.
			expect(Math.min(...gaps), `${at}: the nearest rock`).toBeGreaterThan(0.25);
			gaps.sort((p, q) => p - q);
			expect(gaps[gaps.length >> 1], `${at}: the rock's middle`).toBeLessThan(0.8);
		}
	}
});

test('the ground rounds down into the rock along the rim, clear of the lips', () => {
	const falls: number[] = [];
	for (let k = 0; k < 720; k++) {
		const bearing = (k / 720) * 2 * Math.PI - Math.PI;
		const rim = rimRadius(bearing);
		const [dx, dz] = [Math.cos(bearing), Math.sin(bearing)];
		if (fromStream(dx * rim, dz * rim) < 2.5) continue;
		const height = (inside: number) => groundHeight(dx * (rim - inside), dz * (rim - inside));
		falls.push(height(0.7) - height(0.02));
	}
	falls.sort((a, b) => a - b);
	expect(falls.length).toBeGreaterThan(400);
	expect(falls[Math.floor(falls.length * 0.1)] as number, 'nearly everywhere').toBeGreaterThan(0.1);
	expect(falls[falls.length >> 1] as number, "the rim's middle").toBeGreaterThan(0.18);
});

test('the plants in the wall take less light the more of the rock stands out round them', () => {
	// The mesh of the finest land that most devices draw.
	const { rim } = landArrays(256);
	const wall = wallArrays(rim);
	const growth = wallGrowth(wall, rim.length / 3);
	const positions = wall.positions as Float32Array;
	expect(growth.length).toBeGreaterThan(50);
	/** How far the rock beside and above a plant stands out past its root, in meters. */
	const hidden = ({ x, y, z }: { x: number; y: number; z: number }) => {
		let most = 0;
		for (let v = 0; v < positions.length; v += 3) {
			const [px, py, pz] = [positions[v], positions[v + 1], positions[v + 2]] as number[] as [
				number,
				number,
				number,
			];
			if (py < y || py > y + 1.2 || Math.hypot(px - x, pz - z) > 2) continue;
			most = Math.max(most, Math.hypot(px, pz) - Math.hypot(x, z));
		}
		return most;
	};
	const byShelter = growth
		.map((plant) => ({ light: plant.light ?? 1, hidden: hidden(plant) }))
		.sort((a, b) => a.hidden - b.hidden);
	const mean = (plants: readonly { light: number }[]) =>
		plants.reduce((sum, { light }) => sum + light, 0) / plants.length;
	const third = Math.floor(byShelter.length / 3);
	expect(mean(byShelter.slice(-third))).toBeLessThan(0.75 * mean(byShelter.slice(0, third)));
	for (const { light } of byShelter) expect(light).toBeLessThanOrEqual(1);
});

test('the plants in the wall stand in small groups of different lengths, on rock that carries them', () => {
	const { rim } = landArrays(256);
	const wall = wallArrays(rim);
	const growth = wallGrowth(wall, rim.length / 3);
	const normals = wall.normals as Float32Array;
	const positions = wall.positions as Float32Array;
	const apart = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) =>
		Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
	let alone = 0;
	for (const plant of growth) {
		const near = growth.filter((other) => other !== plant && apart(plant, other) < 0.8);
		if (near.length === 0) alone++;
		for (const other of near)
			expect(apart(plant, other), 'the room between two').toBeGreaterThan(0.15);
		// Each roots at a vertex of the rock and faces out of it.
		let at = 0;
		let least = Infinity;
		for (let v = 0; v < positions.length; v += 3) {
			const [x, y, z] = [positions[v], positions[v + 1], positions[v + 2]] as [
				number,
				number,
				number,
			];
			const away = apart(plant, { x, y, z });
			if (away < least) [least, at] = [away, v];
		}
		expect(least).toBeLessThan(1e-4);
		const out =
			Math.sin(plant.yaw) * (normals[at] as number) +
			Math.cos(plant.yaw) * (normals[at + 2] as number);
		expect(out, 'how far it faces out of the rock').toBeGreaterThan(0);
	}
	expect(alone / growth.length, 'the share that stands alone').toBeLessThan(0.3);
	const sizes = growth.map(({ size }) => size).sort((a, b) => a - b);
	expect(
		(sizes.at(-1) as number) / (sizes[0] as number),
		'the longest over the shortest',
	).toBeGreaterThan(3);
});

test("the wall's deepest cracks keep a share of the rock's color, and moss lies on the sides of its gaps alone", () => {
	const { rim } = landArrays(QUADS);
	const colors = wallArrays(rim).colors as Float32Array;
	let darkest = 1;
	let mossy = 0;
	let below = 0;
	for (let v = 0; v < colors.length; v += 3) {
		const [r, g, b] = [colors[v] as number, colors[v + 1] as number, colors[v + 2] as number];
		darkest = Math.min(darkest, g);
		// Below the soil's hanging edge the rock's own colors hold blue, which keeps the moss away. Moss
		// lies on the sides of the gaps alone.
		if (v < colors.length / 4) continue;
		below++;
		if (b / Math.max(r, g) < 0.68) mossy++;
	}
	expect(darkest).toBeGreaterThan(0.008);
	expect(mossy / below, 'the share of the wall under moss').toBeGreaterThan(0.015);
	expect(mossy / below, 'the share of the wall under moss').toBeLessThan(0.2);
});

test('the smooth rock behind each fall wears no paint of the cracks that closed up there', () => {
	// The mesh of the finest land that most devices draw, whose columns stand close.
	const { rim } = landArrays(256);
	const { positions, colors } = wallArrays(rim) as {
		positions: Float32Array;
		colors: Float32Array;
	};
	const columns = rim.length / 3 + 1;
	for (const lip of [LIPS.west, LIPS.east]) {
		let jump = 0;
		let seen = 0;
		for (let k = columns; k < positions.length / 3 - 1; k++) {
			const [x, y, z] = [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]] as number[];
			if (Math.hypot(x - lip, z - streamZ(lip)) > streamHalf(lip) || y > -2 || y < CLOUD_TOP)
				continue;
			const [here, beside] = [colors[k * 3 + 1], colors[k * 3 + 4]] as number[];
			jump = Math.max(jump, Math.abs(here - beside) / Math.max(here, beside));
			seen++;
		}
		expect(seen, 'vertices behind the fall').toBeGreaterThan(20);
		expect(jump, 'the largest step between two columns').toBeLessThan(0.3);
	}
});

test("the cliff's outline is no saw: no vertex of the wall jumps out alone past the rows beside it", () => {
	const { rim } = landArrays(QUADS);
	const positions = wallArrays(rim).positions as Float32Array;
	const columns = rim.length / 3 + 1;
	const reach = (k: number) =>
		Math.hypot(positions[k * 3] as number, positions[k * 3 + 2] as number);
	let spikes = 0;
	for (let k = columns; k < positions.length / 3 - columns; k++) {
		if ((positions[k * 3 + 1] as number) < CLOUD_TOP) continue;
		const out = reach(k) - Math.max(reach(k - columns), reach(k + columns));
		if (out > 0.2) spikes++;
	}
	expect(spikes, 'vertices that stand out alone').toBe(0);
});

test('beside each fall the mesh paints no moss, so no patch there takes the shape of its columns', () => {
	const { rim } = landArrays(320);
	const wall = wallArrays(rim);
	const [at, tone] = [wall.positions as Float32Array, wall.colors as Float32Array];
	const count = rim.length / 3;
	const rows = at.length / 3 / (count + 1);
	let seen = 0;
	for (const lip of [LIPS.west, LIPS.east])
		for (let column = 0; column < count; column++) {
			const away = Math.hypot(
				(rim[column * 3] as number) - lip,
				(rim[column * 3 + 2] as number) - streamZ(lip),
			);
			if (away > streamHalf(lip) * 2.6 + 1.5) continue;
			for (let row = 1; row < rows; row++) {
				const v = (row * (count + 1) + column) * 3;
				// The turf's own soil lies over the first of the rock.
				if ((at[column * 3 + 1] as number) - (at[v + 1] as number) < 1) continue;
				const bright = Math.max(tone[v] as number, tone[v + 1] as number);
				expect(
					(tone[v + 2] as number) / bright,
					`${away.toFixed(1)} m from the fall`,
				).toBeGreaterThan(0.6);
				seen++;
			}
		}
	expect(seen, 'vertices beside the falls').toBeGreaterThan(1000);
});

test(
	'the plants on the wall root in its drawn face at every detail of the land',
	() => {
		const line = rimLine();
		const spots = wallGrowth(wallArrays(line, 48), line.length / 3);
		expect(spots.length).toBeGreaterThan(50);
		for (const [quads, most] of [
			[160, 0.2],
			[224, 0.1],
			[256, 0.1],
		] as const) {
			const { rim } = landArrays(quads);
			const moved = rootOn(wallArrays(rim), rim.length / 3, spots).map((spot, k) => {
				const from = spots[k] as (typeof spots)[number];
				return Math.hypot(spot.x - from.x, spot.z - from.z);
			});
			// The same place on every device, but for what a coarser face cuts off a crag, which is the most
			// on the coarsest land.
			moved.sort((a, b) => a - b);
			expect(moved[Math.floor(moved.length / 2)], `at ${quads}`).toBeLessThan(most);
		}
	},
	scaledBudget(60_000),
);
