import { describe, expect, test } from 'bun:test';
import { timeOfDay } from '@null3d/engine';
import { mergeMeshes, placed, triangleCount } from '../../lib/compare-scene';
import { createSpriteRows, glowAtlas, puffAtlas, rainAtlas } from '../../lib/particles';
import {
	BLOCK_PITCH,
	BLOCK_SIZE,
	type BuildingDesign,
	buildingDesigns,
	buildingHeight,
	CARS_PER_BLOCK,
	carPose,
	createNightTown,
	EXHAUST_PER_CAR,
	eachWindow,
	FLICKER_LOW,
	FLYER_COUNT,
	FLYER_LANES,
	FLYERS_PER_LANE,
	facadeMaps,
	facadeMesh,
	flyerPose,
	GLOWS_PER_BLOCK,
	LIGHTS_PER_BLOCK,
	LOOP_HALF,
	LOOP_LENGTH,
	LOT_SIZE,
	LOTS_PER_BLOCK,
	lampLight,
	loopPose,
	lotOf,
	lotPlace,
	MAX_BLOCKS,
	NIGHT_HOLD,
	NIGHT_LOOK,
	NIGHT_RAMPS,
	nightBlocks,
	nightMeshes,
	nightObjects,
	nightTriangles,
	PANE_GLASS,
	PANE_GLASS_GROUND,
	PARKED_PER_BLOCK,
	paneWindows,
	parkedPose,
	RAIN_BOX,
	RAIN_DROPS,
	SIGNS_PER_BLOCK,
	SLAB_HEIGHT,
	STEAM_PER_BLOCK,
	signFlicker,
	signLight,
	signPlace,
	skyDomeMesh,
	streetMaps,
	townHash,
	trimMesh,
	writeExhaust,
	writeGlows,
	writeRain,
	writeSteam,
	writeWindowLight,
	writeWindowPanes,
} from './scene';

describe('Night town', () => {
	test('the count is lights, and the town grows by whole blocks of them', () => {
		expect(LIGHTS_PER_BLOCK).toBe(12);
		expect(nightBlocks(1)).toBe(1);
		expect(nightBlocks(12)).toBe(1);
		expect(nightBlocks(13)).toBe(2);
		expect(nightBlocks(1_020)).toBe(85);
		expect(nightBlocks(1e9)).toBe(MAX_BLOCKS);
		expect(nightObjects(120)).toBeGreaterThan(nightObjects(12));
	});

	test('the flying cars keep their lanes, move with the clock and wrap at the lane ends', () => {
		expect(FLYER_COUNT).toBe(FLYERS_PER_LANE * FLYER_LANES.length);
		const first = new Float64Array(4);
		const again = new Float64Array(4);
		flyerPose(0, 0, first);
		flyerPose(0, 0, again);
		expect([...again]).toEqual([...first]);
		// Each car stays on its lane's line and height as it crosses.
		for (let i = 0; i < FLYER_COUNT; i++) {
			flyerPose(0, i, first);
			for (let t = 0; t < 240; t += 7) {
				flyerPose(t, i, again);
				expect(again[1]).toBe(first[1]);
				const lane = FLYER_LANES[i % FLYER_LANES.length];
				if (lane?.axis === 'x') expect(again[2]).toBe(first[2]);
				else expect(again[0]).toBe(first[0]);
			}
		}
		// The lanes sit at distinct heights, and a car moves along its own.
		flyerPose(0, 0, first);
		flyerPose(3, 0, again);
		expect(again[0]).not.toBe(first[0]);
		const heights = new Set<number>();
		for (let i = 0; i < FLYER_COUNT; i++) {
			flyerPose(0, i, again);
			heights.add(again[1] as number);
		}
		expect(heights.size).toBe(FLYER_LANES.length);
	});

	test('the ramps stay under the 1,024 lights that both engines list at once, and the hold fits', () => {
		for (const plan of Object.values(NIGHT_RAMPS)) {
			expect(plan.max).toBeLessThanOrEqual(1_024);
			expect(plan.start).toBeLessThan(plan.max);
		}
		expect(NIGHT_HOLD.count % LIGHTS_PER_BLOCK).toBe(0);
	});

	test('the look is the night of timeOfDay under its own sky, with the moon low down the street', () => {
		const night = timeOfDay(NIGHT_LOOK.time.hours, {
			heading: NIGHT_LOOK.time.heading,
			noonElevation: NIGHT_LOOK.time.noonElevation,
		});
		expect(night.sky.sunPosition).toEqual([...NIGHT_LOOK.sky.sunPosition]);
		// The haze's light grows with both numbers. The town's sky holds less of it than the time of
		// day's own sky, so it stays dark and blue over the town.
		const haze = (sky: { turbidity: number; mieCoefficient?: number }) =>
			sky.turbidity * (sky.mieCoefficient as number);
		expect(haze(NIGHT_LOOK.sky)).toBeLessThan(0.85 * haze(night.sky));
		// The town's air scatters more of the moon's light than the clear air that the time of day has
		// under a low moon. The same factor would light the town too much, so the town has its own.
		expect(NIGHT_LOOK.sky.rayleigh).toBeGreaterThan(night.sky.rayleigh as number);
		expect(NIGHT_LOOK.skyIntensity).toBeLessThan(night.skyIntensity);
		expect(NIGHT_LOOK.skyIntensity).toBeCloseTo(0.002284, 6);
		night.light.direction.forEach((c, k) => {
			expect(c).toBeCloseTo(NIGHT_LOOK.moon.direction[k] as number, 12);
		});
		expect(night.light.color).toEqual([...NIGHT_LOOK.moon.color]);
		expect(night.light.intensity).toBe(NIGHT_LOOK.moon.intensity);
		expect(night.exposure).toBe(NIGHT_LOOK.exposure);
		// Low over the far end of the street that the street shot looks down, along -Z.
		const [x, y, z] = NIGHT_LOOK.sky.sunPosition;
		expect(Math.asin(y) * (180 / Math.PI)).toBeLessThan(30);
		expect(Math.abs(Math.atan2(x, -z)) * (180 / Math.PI)).toBeLessThan(10);
	});

	test("the sky dome faces inward and stays inside the camera's far plane", () => {
		const { radius } = NIGHT_LOOK.dome;
		expect(radius).toBeLessThan(NIGHT_LOOK.camera.far);
		const dome = skyDomeMesh(radius);
		const p = dome.position;
		for (let i = 0; i < p.length; i += 3) {
			const length = Math.hypot(p[i] as number, p[i + 1] as number, p[i + 2] as number);
			expect(length).toBeCloseTo(radius, 3);
			// Each normal points to the center.
			expect((dome.normal[i] as number) * (p[i] as number)).toBeLessThanOrEqual(1e-6);
		}
		// Each triangle winds counterclockwise seen from the center: its face normal points inward.
		const at = (k: number) => [p[k * 3], p[k * 3 + 1], p[k * 3 + 2]] as [number, number, number];
		for (let t = 0; t < dome.index.length; t += 3) {
			const [a, b, c] = [0, 1, 2].map((k) => at(dome.index[t + k] as number));
			const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
			const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
			const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
			const m = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
			// The top ring meets at the pole, where every other triangle has no area.
			if (Math.hypot(n[0], n[1], n[2]) < 1e-3) continue;
			expect(n[0] * m[0] + n[1] * m[1] + n[2] * m[2]).toBeLessThan(0);
		}
	});

	test("the hash matches the shaders' integer math and spreads its values", () => {
		// Values the WGSL and GLSL give for the same inputs, worked out by hand from the same steps.
		expect(townHash(0, 0, 0)).toBe(0);
		const values = Array.from({ length: 4096 }, (_, i) => townHash(i, i * 7 - 2048, -i));
		const mean = values.reduce((a, b) => a + b, 0) / values.length;
		expect(mean).toBeGreaterThan(0.45);
		expect(mean).toBeLessThan(0.55);
		for (const v of values) {
			expect(v).toBeGreaterThanOrEqual(0);
			expect(v).toBeLessThan(1);
		}
	});

	test('every point of a building gives its lot, and the lots of a block differ', () => {
		const town = createNightTown(25);
		const lot = new Int32Array(2);
		const place = new Float64Array(3);
		const seen = new Set<string>();
		for (let b = 0; b < 25; b++)
			for (let l = 0; l < LOTS_PER_BLOCK; l++) {
				lotPlace(town, b, l, place);
				const design = town.designs[town.lotDesign[b * LOTS_PER_BLOCK + l] as number];
				const reach = Math.max(design?.width ?? 0, design?.depth ?? 0) / 2;
				expect(reach).toBeLessThan(LOT_SIZE / 2);
				const keys = new Set<string>();
				for (const [dx, dz] of [
					[-reach, -reach],
					[reach, reach],
					[0, 0],
				] as const) {
					lotOf((place[0] as number) + dx, (place[1] as number) + dz, lot);
					keys.add(`${lot[0]},${lot[1]}`);
				}
				expect(keys.size).toBe(1);
				const key = [...keys][0] as string;
				expect(seen.has(key)).toBe(false);
				seen.add(key);
			}
	});

	test("a sign's light flickers with its tubes' lot, and mostly stays on", () => {
		const town = createNightTown(4);
		const lot = new Int32Array(2);
		const place = new Float64Array(3);
		const tubes = new Int32Array(2);
		signPlace(town, 2, 1, place, lot);
		// The tubes' shader takes the lot of the board's origin, just outside the wall.
		lotOf(place[0] as number, place[1] as number, tubes);
		expect([...tubes]).toEqual([...lot]);
		let low = 0;
		for (let step = 0; step < 6000; step++)
			if (signFlicker(step / 15, lot[0] as number, lot[1] as number) === FLICKER_LOW) low++;
		expect(low / 6000).toBeGreaterThan(0.01);
		expect(low / 6000).toBeLessThan(0.07);
	});

	test("the cars' loop is closed, smooth and stays in its lane", () => {
		const a = new Float64Array(3);
		const b = new Float64Array(3);
		loopPose(0, a);
		loopPose(LOOP_LENGTH, b);
		expect(b[0]).toBeCloseTo(a[0] as number, 6);
		expect(b[1]).toBeCloseTo(a[1] as number, 6);
		for (let s = 0; s < LOOP_LENGTH; s += 0.25) {
			loopPose(s, a);
			loopPose(s + 0.01, b);
			// Each step moves along the heading, and never leaves the lane's square.
			const heading = a[2] as number;
			const dx = (b[0] as number) - (a[0] as number);
			const dz = (b[1] as number) - (a[1] as number);
			expect(Math.hypot(dx, dz)).toBeCloseTo(0.01, 4);
			expect(dx * Math.sin(heading) + dz * Math.cos(heading)).toBeGreaterThan(0.0099);
			expect(Math.max(Math.abs(a[0] as number), Math.abs(a[1] as number))).toBeLessThanOrEqual(
				LOOP_HALF + 1e-9,
			);
			expect(Math.max(Math.abs(a[0] as number), Math.abs(a[1] as number))).toBeGreaterThan(
				BLOCK_SIZE / 2 + 1,
			);
		}
	});

	test('moving cars never touch parked cars or each other', () => {
		const town = createNightTown(9);
		const car = new Float64Array(3);
		const other = new Float64Array(3);
		for (let t = 0; t < 20; t += 0.1)
			for (let b = 0; b < 9; b++)
				for (let c = 0; c < CARS_PER_BLOCK; c++) {
					carPose(town, b, c, t, car);
					for (let p = 0; p < PARKED_PER_BLOCK; p++) {
						parkedPose(town, b, p, other);
						expect(
							Math.hypot(
								(car[0] as number) - (other[0] as number),
								(car[1] as number) - (other[1] as number),
							),
						).toBeGreaterThan(1.9);
					}
					for (let d = c + 1; d < CARS_PER_BLOCK; d++) {
						carPose(town, b, d, t, other);
						expect(
							Math.hypot(
								(car[0] as number) - (other[0] as number),
								(car[1] as number) - (other[1] as number),
							),
						).toBeGreaterThan(5);
					}
				}
	});

	test('lamps and signs light the street from over the sidewalk, and blocks sit on their grid', () => {
		const town = createNightTown(9);
		const at = new Float64Array(3);
		const lot = new Int32Array(2);
		for (let b = 0; b < 9; b++) {
			const cx = town.center[b * 2] as number;
			const cz = town.center[b * 2 + 1] as number;
			expect(Math.abs(cx % BLOCK_PITCH)).toBe(0);
			expect(Math.abs(cz % BLOCK_PITCH)).toBe(0);
			lampLight(town, b, 0, at);
			expect(at[1]).toBeGreaterThan(5);
			for (let s = 0; s < SIGNS_PER_BLOCK; s++) {
				signLight(town, b, s, at, lot);
				expect(at[1]).toBeGreaterThan(4);
				expect(Math.abs((at[2] as number) - cz)).toBeLessThan(BLOCK_SIZE / 2);
			}
		}
	});

	test('the meshes merge within the 16-bit index, and the triangle count grows with the town', () => {
		const designs = buildingDesigns();
		for (const [d, design] of designs.entries()) {
			const facade = facadeMesh(design);
			const trim = trimMesh(design, d);
			expect(facade.position.length / 3).toBeLessThan(65_536);
			expect(trim.position.length / 3).toBeLessThan(65_536);
			// The roof lies at the building's height.
			let top = 0;
			for (let i = 1; i < facade.position.length; i += 3)
				top = Math.max(top, facade.position[i] as number);
			expect(top).toBeCloseTo(buildingHeight(design), 4);
		}
		const town = createNightTown(25);
		const meshes = nightMeshes(25, town.designs);
		expect(nightTriangles(town, 300, meshes)).toBeGreaterThan(nightTriangles(town, 12, meshes));
		const merged = mergeMeshes([meshes.carBody, placed(meshes.carCabin, Math.PI, 1, 0, 0)]);
		expect(triangleCount(merged)).toBe(
			triangleCount(meshes.carBody) + triangleCount(meshes.carCabin),
		);
	});

	test('every window is a pane on its building wall, and its light follows the town hash', () => {
		const town = createNightTown(9);
		const at = new Float64Array(3);
		const seen = { upper: 0, ground: 0 };
		const lit = { upper: 0, ground: 0 };
		let total = 0;
		eachWindow(town, 3, 0, (pane) => {
			total++;
			const design = town.designs[
				town.lotDesign[pane.block * LOTS_PER_BLOCK + pane.lot] as number
			] as BuildingDesign;
			lotPlace(town, pane.block, pane.lot, at);
			const yaw = at[2] as number;
			const dx = pane.x - (at[0] as number);
			const dz = pane.z - (at[1] as number);
			const cos = Math.cos(yaw);
			const sin = Math.sin(yaw);
			// The pane's place in its building's own frame, which is a box around the lot's middle.
			const lx = cos * dx - sin * dz;
			const lz = sin * dx + cos * dz;
			const offWall = Math.min(
				Math.abs(Math.abs(lx) - design.width / 2),
				Math.abs(Math.abs(lz) - design.depth / 2),
			);
			expect(offWall).toBeLessThan(0.02);
			// The face looks out of the wall, away from the building's middle.
			expect(Math.sin(pane.yaw) * dx + Math.cos(pane.yaw) * dz).toBeGreaterThan(0);
			// The glass stands above the sidewalk and below the roof.
			expect(pane.y).toBeGreaterThan(SLAB_HEIGHT);
			expect(pane.y).toBeLessThan(SLAB_HEIGHT + buildingHeight(design));
			// The pane's own light is the shader's hash of its bay, floor and lot: a switch.
			expect(pane.lit === 0 || pane.lit === 1).toBe(true);
			expect(pane.warm === 0 || pane.warm === 1).toBe(true);
			expect(pane.cool === 0 || pane.cool === 1).toBe(true);
			expect(pane.phase).toBeGreaterThanOrEqual(0);
			expect(pane.phase).toBeLessThan(1);
			if (pane.ground) {
				seen.ground++;
				lit.ground += pane.lit;
			} else {
				seen.upper++;
				lit.upper += pane.lit;
			}
		});
		expect(total).toBe(paneWindows(town, 3, false) + paneWindows(town, 3, true));
		// The floors above light at a share of their windows, and the shops at most of theirs.
		expect(lit.upper / seen.upper).toBeGreaterThan(0.2);
		expect(lit.upper / seen.upper).toBeLessThan(0.6);
		expect(lit.ground / seen.ground).toBeGreaterThan(0.7);
		// A shop window is wider than a window above it.
		expect(PANE_GLASS_GROUND[0]).toBeGreaterThan(PANE_GLASS[0]);
	});

	test('the pane rows hold one row for each window, and their light changes with the clock', () => {
		const town = createNightTown(4);
		const size = (count: number) => ({
			positions: new Float32Array(count * 3),
			rotations: new Float32Array(count * 4),
			scales: new Float32Array(count * 3),
			values: new Float32Array(count * 4),
		});
		const upperCount = paneWindows(town, 3, false);
		const groundCount = paneWindows(town, 3, true);
		const upper = size(upperCount);
		const ground = size(groundCount);
		expect(
			writeWindowPanes(
				town,
				3,
				false,
				upper.positions,
				upper.rotations,
				upper.scales,
				upper.values,
			),
		).toBe(upperCount);
		expect(
			writeWindowPanes(
				town,
				3,
				true,
				ground.positions,
				ground.rotations,
				ground.scales,
				ground.values,
			),
		).toBe(groundCount);
		// Each row is a unit turn about +Y, and a quad with a width and a height.
		for (let k = 0; k < upperCount; k++) {
			expect(upper.rotations[k * 4]).toBe(0);
			expect(upper.rotations[k * 4 + 2]).toBe(0);
			expect(upper.rotations[k * 4 + 1] ** 2 + upper.rotations[k * 4 + 3] ** 2).toBeCloseTo(1, 6);
			expect(upper.scales[k * 3] as number).toBeGreaterThan(0.5);
			expect(upper.scales[k * 3 + 1] as number).toBeGreaterThan(0.5);
			expect(upper.scales[k * 3 + 2]).toBe(1);
		}
		// A later time writes the lit value again and leaves the rest of the row alone.
		const before = upper.values.slice();
		expect(writeWindowLight(town, 3, false, upper.values, 23)).toBe(upperCount);
		for (let k = 0; k < upperCount; k++) {
			expect(upper.values[k * 4] === 0 || upper.values[k * 4] === 1).toBe(true);
			expect(upper.values[k * 4 + 1]).toBe(before[k * 4 + 1]);
			expect(upper.values[k * 4 + 2]).toBe(before[k * 4 + 2]);
			expect(upper.values[k * 4 + 3]).toBe(before[k * 4 + 3]);
		}
	});

	test('the textures are made at their sizes, with windows in the facade map', () => {
		const brick = facadeMaps('brick');
		let glass = 0;
		for (let i = 3; i < brick.color.data.length; i += 4) if (brick.color.data[i] === 255) glass++;
		const share = glass / (brick.color.size * brick.color.size);
		expect(share).toBeGreaterThan(0.1);
		expect(share).toBeLessThan(0.6);
		const street = streetMaps();
		expect(street.puddles.data.length).toBe(street.puddles.size ** 2 * 4);
		for (const { texture } of [rainAtlas(), puffAtlas(), glowAtlas()])
			expect(texture.data.length).toBe(texture.size ** 2 * 4);
	});

	test('the particle writers fill their rows from the time alone', () => {
		const town = createNightTown(9);
		const steam = createSpriteRows(9 * STEAM_PER_BLOCK);
		const exhaust = createSpriteRows(9 * CARS_PER_BLOCK * EXHAUST_PER_CAR);
		const glows = createSpriteRows(9 * GLOWS_PER_BLOCK);
		const rain = createSpriteRows(RAIN_DROPS);
		expect(writeSteam(town, 4, steam)).toBe(9 * STEAM_PER_BLOCK);
		expect(writeExhaust(town, 4, exhaust)).toBe(9 * CARS_PER_BLOCK * EXHAUST_PER_CAR);
		expect(writeGlows(town, 4, glows)).toBe(9 * GLOWS_PER_BLOCK);
		const camera = [10, 2, -5];
		expect(writeRain(4, camera, rain)).toBe(RAIN_DROPS);
		for (let i = 0; i < RAIN_DROPS; i++) {
			expect(Math.abs((rain.positions[i * 3] as number) - 10)).toBeLessThanOrEqual(
				RAIN_BOX.half + 1e-4,
			);
			expect(Math.abs((rain.positions[i * 3 + 2] as number) + 5)).toBeLessThanOrEqual(
				RAIN_BOX.half + 1e-4,
			);
		}
		// The same time writes the same rows.
		const again = createSpriteRows(9 * STEAM_PER_BLOCK);
		writeSteam(town, 4, again);
		expect(again.positions).toEqual(steam.positions);
		for (let i = 3; i < steam.colors.length; i += 4)
			expect(steam.colors[i]).toBeGreaterThanOrEqual(0);
	});
});
