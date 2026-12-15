import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression } from '@gltf-transform/extensions';
import { writeMeshoptCopies } from '../../../../tests/lib/meshopt-names.ts';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { parseGltf, readContainer } from '../../../engine/src/scene/gltf-parse.ts';
import { run as assets } from '../assets.js';
import { MODE } from './mesh-reader.js';
import { glTFIO } from './pipeline.js';
import { auditUvs, meshTriangles } from './uv-overlap.js';
import type { UvAuditReport, UvSingleReport } from './uv-page.js';
import { auditPage, chartTriangleCount } from './uv-page.js';

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
});

const scratch = mkdtempSync(join(tmpdir(), 'null3d-uv-audit-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
	error.mockRestore();
});

/** A quad's two triangles from (u0, v0) to (u1, v1), as six corners. */
const quad = (u0: number, v0: number, u1: number, v1: number) => [
	[u0, v0],
	[u1, v0],
	[u1, v1],
	[u0, v0],
	[u1, v1],
	[u0, v1],
];

/** The corners of an equilateral triangle that points up, or down, around a middle. */
function star(mu: number, mv: number, side: number, up: boolean) {
	const h = (side * Math.sqrt(3)) / 2;
	const sign = up ? 1 : -1;
	return [
		[mu - side / 2, mv - (sign * h) / 3],
		[mu + side / 2, mv - (sign * h) / 3],
		[mu, mv + (sign * 2 * h) / 3],
	];
}

interface MeshSpec {
	/** Each corner's coordinates in the measured set, three per triangle. */
	corners: number[][];
	/** The set that holds them, 1 unless named. */
	set?: number;
	mode?: (typeof MODE)[keyof typeof MODE];
	/** The primitive's indices into its corners, or none. */
	indices?: number[];
}

/** Writes a model with a mesh of one primitive for each entry, and returns its path. */
async function model(name: string, meshes: Record<string, MeshSpec[]>) {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const scene = doc.createScene();
	for (const [meshName, prims] of Object.entries(meshes)) {
		const mesh = doc.createMesh(meshName);
		for (const { corners, set = 1, mode = MODE.triangles, indices } of prims) {
			const positions = corners.flatMap(([u, v]) => [u!, v!, 0]);
			const prim = doc.createPrimitive();
			if (indices)
				prim.setIndices(
					doc
						.createAccessor()
						.setType('SCALAR')
						.setArray(new Uint32Array(indices))
						.setBuffer(buffer),
				);
			mesh.addPrimitive(
				prim
					.setMode(mode)
					.setAttribute(
						'POSITION',
						doc
							.createAccessor()
							.setType('VEC3')
							.setArray(new Float32Array(positions))
							.setBuffer(buffer),
					)
					.setAttribute(
						`TEXCOORD_${set}`,
						doc
							.createAccessor()
							.setType('VEC2')
							.setArray(new Float32Array(corners.flat()))
							.setBuffer(buffer),
					),
			);
		}
		scene.addChild(doc.createNode(`${meshName}-node`).setMesh(mesh));
	}
	const path = join(scratch, `${name}.glb`);
	await new NodeIO().write(path, doc);
	return path;
}

/** A seeded number from 0 to 1, the same in each run. */
function seeded(seed: number) {
	let state = seed;
	return () => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 2 ** 32;
	};
}

/** Runs `assets uv-audit` with the arguments, and returns its exit code and what it printed. */
async function audit(...args: string[]) {
	const code = await assets(['uv-audit', ...args]);
	return {
		code,
		out: log.mock.calls.map((call) => String(call[0])).join('\n'),
		err: error.mock.calls.map((call) => String(call[0])).join('\n'),
	};
}

/** One mesh of each fault, and meshes without faults. */
const faults = () =>
	model('faults', {
		clean: [{ corners: quad(0.05, 0.05, 0.45, 0.45) }],
		flat: [
			{
				corners: [...quad(0.6, 0.15, 0.9, 0.3), [0.6, 0.1], [0.7, 0.1], [0.8, 0.1]],
			},
		],
		stacked: [{ corners: [...quad(0.5, 0.5, 0.9, 0.9), ...quad(0.5, 0.5, 0.9, 0.9)] }],
		offset: [{ corners: [...quad(0.1, 0.1, 0.5, 0.5), ...quad(0.32, 0.28, 0.72, 0.68)] }],
		// Two triangles that cross as a star: no corner lies inside the other, but each middle does.
		star: [{ corners: [...star(0.3, 0.32, 0.4, true), ...star(0.3, 0.32, 0.4, false)] }],
		outside: [{ corners: quad(0.9, 0.8, 1.3, 0.9) }],
		// A strip of four vertices draws a quad; the points beside it draw no triangle.
		strip: [
			{
				corners: [
					[0.1, 0.6],
					[0.3, 0.6],
					[0.1, 0.8],
					[0.3, 0.8],
				],
				mode: MODE.strip,
			},
			{ corners: [[0.5, 0.5]], mode: MODE.points },
		],
		'no-set': [{ corners: quad(0, 0, 1, 1), set: 0 }],
	});

describe('assets uv-audit', () => {
	it('measures each mesh, the worst first, and writes the report', async () => {
		const path = await faults();
		const report = join(scratch, 'faults.json');
		const { code, out } = await audit(path, '--report', report);
		expect(code).toBe(0);
		const lines = out.split('\n');
		expect(lines[0]).toMatch(
			/faults\.glb: TEXCOORD_1 of 7 meshes, 19 triangles: 1 without area, 10 overlapping, 2 with a corner outside 0 to 1$/,
		);
		const summaries = lines
			.slice(1)
			.filter((line) => /^ {2}\S/.test(line) && !line.startsWith('  without '));
		expect(summaries.map((line) => line.trim().split(' ')[0])).toEqual([
			'offset',
			'outside',
			'stacked',
			'star',
			'flat',
			'clean',
			'strip',
		]);
		expect(out).toContain(
			'  clean (clean-node): 2 triangles, u 0.05 to 0.45, v 0.05 to 0.45; 0 without area (0.0%); 0 overlapping, 0.0% of corners inside another triangle; 0 outside 0 to 1; area 0.16 of the unit square',
		);
		expect(out).toContain('  without TEXCOORD_1: no-set');
		expect(out).toContain(`report written to ${report}`);
		const json = JSON.parse(readFileSync(report, 'utf8')) as UvSingleReport;
		const mesh = (name: string) => json.meshes.find((m) => m.name === name)!;
		expect(json.set).toBe(1);
		expect(json.pass).toBe(true);
		expect(json.totals).toEqual({ triangles: 19, outside: 2, collapsed: 1, overlapping: 10 });
		expect(mesh('flat')).toMatchObject({ triangles: 3, collapsed: 1, overlapping: 0 });
		expect(mesh('stacked')).toMatchObject({ overlapping: 4, cornersInside: 0 });
		// One corner of each quad lies inside the other quad, in both of its triangles.
		expect(mesh('offset')).toMatchObject({ overlapping: 4, cornersInside: 4, corners: 12 });
		expect(mesh('star')).toMatchObject({ overlapping: 2, cornersInside: 0 });
		expect(mesh('outside')).toMatchObject({
			outside: 2,
			bounds: {
				min: [Math.fround(0.9), Math.fround(0.8)],
				max: [Math.fround(1.3), Math.fround(0.9)],
			},
		});
		expect(mesh('strip')).toMatchObject({ triangles: 2, overlapping: 0, collapsed: 0 });
		expect(mesh('clean').nodes).toEqual(['clean-node']);
		expect(json.missing).toEqual(['no-set']);
	});

	it('exits with 1 under --strict when a triangle has no area, overlaps or lies outside 0 to 1', async () => {
		const path = await faults();
		const { code, out } = await audit(path, '--strict');
		expect(code).toBe(1);
		expect(out).toContain(
			'strict: fails, 1 triangle without area, 10 overlapping, 2 with a corner outside 0 to 1',
		);
	});

	it('lets set 0 repeat a texture past 0 to 1 under --strict, and fails set 1 for it', async () => {
		const path = await model('tiled', {
			floor: [
				{ corners: quad(0, 0, 4, 4), set: 0 },
				{ corners: quad(0.1, 0.1, 0.9, 0.9), set: 1 },
			],
		});
		const zero = await audit(path, '--set', '0', '--strict');
		expect(zero.code).toBe(0);
		expect(zero.out).toContain('TEXCOORD_0 of 1 mesh, 2 triangles');
		expect(zero.out).toContain('strict: passes');
		log.mockClear();
		const path1 = await model('tiled-light', { floor: [{ corners: quad(0, 0, 4, 4), set: 1 }] });
		expect((await audit(path1, '--strict')).code).toBe(1);
	});

	it("counts the triangles without area as the engine's parser counts them", async () => {
		// Two quads that one strip draws, stitched by joins that name a vertex twice; a fan; and
		// points and lines whose corners lie on one line.
		const path = await model('engine', {
			flat: [
				{ corners: [...quad(0.1, 0.1, 0.3, 0.3).slice(0, 3), [0.5, 0.1], [0.6, 0.1], [0.7, 0.1]] },
			],
			stitched: [
				{
					corners: [
						[0.1, 0.5],
						[0.2, 0.5],
						[0.1, 0.6],
						[0.2, 0.6],
						[0.4, 0.5],
						[0.5, 0.5],
						[0.4, 0.6],
						[0.5, 0.6],
					],
					indices: [0, 1, 2, 3, 3, 4, 4, 5, 6, 7],
					mode: MODE.strip,
				},
			],
			fan: [
				{
					corners: [
						[0.8, 0.8],
						[0.9, 0.8],
						[0.9, 0.9],
						[0.8, 0.9],
						[0.7, 0.9],
					],
					mode: MODE.fan,
				},
			],
			lines: [
				{
					corners: [
						[0.1, 0.9],
						[0.2, 0.9],
						[0.3, 0.9],
						[0.4, 0.9],
					],
					mode: MODE.lines,
				},
				{ corners: [[0.6, 0.9]], mode: MODE.points },
			],
		});
		const report = join(scratch, 'engine.json');
		expect((await audit(path, '--report', report)).code).toBe(0);
		const json = JSON.parse(readFileSync(report, 'utf8')) as UvSingleReport;
		expect(json.totals).toMatchObject({ triangles: 9, collapsed: 1 });
		expect(json.meshes.find((m) => m.name === 'stitched')).toMatchObject({
			triangles: 4,
			collapsed: 0,
			overlapping: 0,
		});
		const url = 'https://example.com/engine.glb';
		const data = parseGltf(
			readContainer(readFileSync(path), url),
			new Map(),
			url,
			{},
			[],
			undefined,
			true,
		);
		const collapsed = data.meshes
			.flatMap((mesh) => mesh.primitives)
			.reduce((sum, primitive) => sum + (primitive.collapsedUv1 ?? 0), 0);
		expect(collapsed).toBe(json.totals.collapsed);
	});

	it('reads a 16-bit set as the file stores it, so a triangle on the edge of the test counts as the engine counts it', async () => {
		const doc = new Document();
		const buffer = doc.createBuffer();
		const prim = doc
			.createPrimitive()
			.setAttribute(
				'POSITION',
				doc
					.createAccessor()
					.setType('VEC3')
					.setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]))
					.setBuffer(buffer),
			)
			.setAttribute(
				'TEXCOORD_1',
				doc
					.createAccessor()
					.setType('VEC2')
					// The cross product is exactly the share of the longest edge squared.
					.setArray(new Uint16Array([0, 0, 30000, 10000, 2, 1]))
					.setNormalized(true)
					.setBuffer(buffer),
			);
		doc
			.createScene()
			.addChild(doc.createNode('edge').setMesh(doc.createMesh('edge').addPrimitive(prim)));
		const path = join(scratch, 'edge.glb');
		await new NodeIO().write(path, doc);
		const report = join(scratch, 'edge.json');
		expect((await audit(path, '--report', report)).code).toBe(0);
		const json = JSON.parse(readFileSync(report, 'utf8')) as UvSingleReport;
		expect(json.totals).toMatchObject({ triangles: 1, collapsed: 1 });
		const url = 'https://example.com/edge.glb';
		const data = parseGltf(
			readContainer(readFileSync(path), url),
			new Map(),
			url,
			{},
			[],
			undefined,
			true,
		);
		expect(data.meshes[0]?.primitives[0]?.collapsedUv1).toBe(1);
	});

	it('finds no overlap in a grid whose triangles share corners, read through shuffled indices', async () => {
		const side = 8;
		const corners: number[][] = [];
		for (let y = 0; y <= side; y++)
			for (let x = 0; x <= side; x++)
				corners.push([0.05 + (0.9 * x) / side, 0.05 + (0.9 * y) / side]);
		const triangles: number[][] = [];
		for (let y = 0; y < side; y++)
			for (let x = 0; x < side; x++) {
				const a = y * (side + 1) + x;
				const b = a + side + 1;
				triangles.push([a, a + 1, b + 1], [a, b + 1, b]);
			}
		// The triangles in a shuffled order, each starting at a shuffled corner.
		const random = seeded(3);
		for (let k = triangles.length - 1; k > 0; k--) {
			const j = Math.floor(random() * (k + 1));
			[triangles[k], triangles[j]] = [triangles[j]!, triangles[k]!];
		}
		const indices = triangles.flatMap(
			([a, b, c]) =>
				[
					[a!, b!, c!],
					[b!, c!, a!],
					[c!, a!, b!],
				][Math.floor(random() * 3)]!,
		);
		const path = await model('grid', { grid: [{ corners, indices }] });
		const { code, out } = await audit(path, '--strict');
		expect(code).toBe(0);
		expect(out).toContain(
			'  grid (grid-node): 128 triangles, u 0.05 to 0.95, v 0.05 to 0.95; 0 without area (0.0%); 0 overlapping, 0.0% of corners inside another triangle; 0 outside 0 to 1; area 0.81 of the unit square',
		);
	});

	it(
		'audits a pile of triangles that share one corner without testing each corner against each triangle',
		async () => {
			// Each triangle has one corner at the middle of the square and two on a circle around it,
			// as a packer that leaves charts on one place makes them. Every corner lies on the edges
			// of the triangles around it, so a search that lists each triangle by the cells it
			// reaches tests each of them.
			const random = seeded(7);
			const corners: number[][] = [];
			const count = 100_000;
			for (let t = 0; t < count; t++) {
				const a = random() * 2 * Math.PI;
				const b = a + 0.2 + random();
				corners.push(
					[0.5, 0.5],
					[0.5 + 0.4 * Math.cos(a), 0.5 + 0.4 * Math.sin(a)],
					[0.5 + 0.4 * Math.cos(b), 0.5 + 0.4 * Math.sin(b)],
				);
			}
			const path = await model('pile', { pile: [{ corners }] });
			const report = join(scratch, 'pile.json');
			const start = performance.now();
			expect((await audit(path, '--report', report)).code).toBe(0);
			// About a second on an idle machine; a test of each corner against each triangle around
			// it takes tens of seconds.
			expect(performance.now() - start).toBeLessThan(scaledBudget(5_000));
			const json = JSON.parse(readFileSync(report, 'utf8')) as UvSingleReport;
			// Each middle lies inside a triangle around it, and no corner lies inside one.
			expect(json.meshes[0]).toMatchObject({
				triangles: count,
				collapsed: 0,
				overlapping: count,
				cornersInside: 0,
			});
		},
		scaledBudget(60_000),
	);

	it('finds two slivers that cross with no corner and no middle inside the other', async () => {
		// One sliver runs across the square to a short base at its right; the other runs up to a
		// short base at its top, and crosses the first near that base.
		const path = await model('crossing', {
			crossing: [
				{
					corners: [
						[0.1, 0.2],
						[0.9, 0.24],
						[0.9, 0.26],
						[0.85, 0.1],
						[0.86, 0.9],
						[0.84, 0.9],
					],
				},
			],
			beside: [{ corners: quad(0.1, 0.5, 0.4, 0.8) }],
		});
		const report = join(scratch, 'crossing.json');
		expect((await audit(path, '--report', report)).code).toBe(0);
		const json = JSON.parse(readFileSync(report, 'utf8')) as UvSingleReport;
		expect(json.meshes.find((m) => m.name === 'crossing')).toMatchObject({
			overlapping: 2,
			cornersInside: 0,
		});
		expect(json.meshes.find((m) => m.name === 'beside')).toMatchObject({ overlapping: 0 });
	});

	it('counts the triangle that holds a corner of another, as well as the one whose corner it is', async () => {
		// In each cell, the sharp corner of a small triangle pokes a few steps down into the flat top
		// of a large one. The small triangle shrinks back past the large one's top as it shrinks by a
		// step, so the two shrunk triangles do not meet, and only the corner shows the overlap.
		const step = 1 / 65535;
		const pokes: number[][] = [];
		const columns = 20;
		const rows = 10;
		for (let k = 0; k < columns * rows; k++) {
			const u = (k % columns) / columns;
			const v = Math.floor(k / columns) / rows;
			const top = v + 0.06;
			const depth = (1.5 + (k % 5) * 0.25) * step;
			pokes.push(
				[u + 0.005, top],
				[u + 0.045, top],
				[u + 0.025, v + 0.01],
				[u + 0.015, top - depth + 0.01 * Math.sqrt(3)],
				[u + 0.025, top - depth],
				[u + 0.035, top - depth + 0.01 * Math.sqrt(3)],
			);
		}
		const path = await model('pokes', {
			pokes: [{ corners: pokes }],
			// A sliver one step wide shrinks to nothing, inside a large triangle.
			sliver: [
				{
					corners: [
						[0.1, 0.1],
						[0.9, 0.1],
						[0.5, 0.9],
						[0.3, 0.3],
						[0.7, 0.3],
						[0.5, 0.3 + step],
					],
				},
			],
		});
		const report = join(scratch, 'pokes.json');
		expect((await audit(path, '--report', report)).code).toBe(0);
		const json = JSON.parse(readFileSync(report, 'utf8')) as UvSingleReport;
		expect(json.meshes.find((m) => m.name === 'pokes')).toMatchObject({
			triangles: 2 * columns * rows,
			overlapping: 2 * columns * rows,
			cornersInside: columns * rows,
		});
		expect(json.meshes.find((m) => m.name === 'sliver')).toMatchObject({
			overlapping: 2,
			cornersInside: 3,
		});
	});

	it(
		'audits slivers that lie side by side, and slivers that all cross at one place, within a few seconds',
		async () => {
			// A fan of slivers around one corner lies side by side; a star of slivers crosses at its
			// middle, where no corner and no middle lies.
			const fan: number[][] = [];
			const sides = 50_000;
			for (let k = 0; k < sides; k++) {
				const a = (2 * Math.PI * k) / sides;
				const b = (2 * Math.PI * (k + 1)) / sides;
				fan.push(
					[0.5, 0.5],
					[0.5 + 0.45 * Math.cos(a), 0.5 + 0.45 * Math.sin(a)],
					[0.5 + 0.45 * Math.cos(b), 0.5 + 0.45 * Math.sin(b)],
				);
			}
			const star: number[][] = [];
			const rays = 25_000;
			const half = 5e-5;
			for (let k = 0; k < rays; k++) {
				const dx = Math.cos((Math.PI * k) / rays);
				const dy = Math.sin((Math.PI * k) / rays);
				star.push(
					[0.5 - 0.45 * dx, 0.5 - 0.45 * dy],
					[0.5 + 0.45 * dx - half * dy, 0.5 + 0.45 * dy + half * dx],
					[0.5 + 0.45 * dx + half * dy, 0.5 + 0.45 * dy - half * dx],
				);
			}
			const path = await model('slivers', { fan: [{ corners: fan }], star: [{ corners: star }] });
			const report = join(scratch, 'slivers.json');
			const start = performance.now();
			expect((await audit(path, '--report', report)).code).toBe(0);
			// About a second on an idle machine; a test of each pair of slivers that a cell lists
			// takes minutes.
			expect(performance.now() - start).toBeLessThan(scaledBudget(5_000));
			const json = JSON.parse(readFileSync(report, 'utf8')) as UvSingleReport;
			expect(json.meshes.find((m) => m.name === 'fan')).toMatchObject({
				triangles: sides,
				overlapping: 0,
			});
			expect(json.meshes.find((m) => m.name === 'star')).toMatchObject({
				triangles: rays,
				overlapping: rays,
				cornersInside: 0,
			});
		},
		scaledBudget(60_000),
	);

	it('refuses wrong arguments', async () => {
		const path = await faults();
		expect((await audit()).err).toContain('it takes one model file, not 0 arguments');
		error.mockClear();
		expect((await audit(path, '--set', '2')).err).toContain('--set takes 0 or 1, not "2"');
		error.mockClear();
		expect((await audit(join(scratch, 'scene.obj'))).err).toContain(
			'it reads .glb and .gltf models, not "scene.obj"',
		);
		error.mockClear();
		expect((await audit(path, '--report', 'out.txt')).err).toContain(
			'--report must name a .json file',
		);
		error.mockClear();
		expect((await audit(path, '--out', join(scratch, 'unasked.glb'))).err).toContain(
			'--out needs --repair',
		);
		error.mockClear();
		const missing = join(scratch, 'missing-model.glb');
		const failed = await audit(path, missing);
		expect(failed.err).toContain('missing-model.glb');
		expect(failed.err).not.toContain('faults.glb');
	});

	it('reads a model that requires KHR_meshopt_compression as it reads its EXT copy', async () => {
		const io = await glTFIO();
		const doc = await io.read(await faults());
		doc.createExtension(EXTMeshoptCompression).setRequired(true);
		const { older, newer } = writeMeshoptCopies(
			await io.writeBinary(doc),
			join(scratch, 'faults-meshopt'),
		);
		/** The report of a model, without its path. */
		const reportOf = async (path: string) => {
			const report = `${path}.json`;
			expect((await audit(path, '--report', report)).code).toBe(0);
			return { ...(JSON.parse(readFileSync(report, 'utf8')) as UvSingleReport), model: '' };
		};
		const ext = await reportOf(older);
		expect(await reportOf(newer)).toEqual(ext);
		expect(ext.totals.triangles).toBe(19);
	});

	it('does not read positions for the per-model audit, and counts chart triangles without values', () => {
		let positionReads = 0;
		const uv = {
			getArray: () => new Float32Array([0, 0, 1, 0, 1, 1]),
			getNormalized: () => false,
		};
		const position = {
			getArray: () => {
				positionReads++;
				return new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0]);
			},
			getNormalized: () => false,
			getCount: () => 3,
		};
		const withChart = {
			getMode: () => MODE.triangles,
			getIndices: () => null,
			getAttribute: (name: string) =>
				name === 'TEXCOORD_1' ? uv : name === 'POSITION' ? position : null,
		};
		const withoutChart = {
			getMode: () => MODE.triangles,
			getIndices: () => null,
			getAttribute: (name: string) => (name === 'POSITION' ? position : null),
		};
		const asLine = {
			getMode: () => MODE.lines,
			getIndices: () => null,
			getAttribute: (name: string) => (name === 'TEXCOORD_1' ? uv : null),
		};
		const mesh = {
			getName: () => 'fake',
			listPrimitives: () => [withChart, withoutChart, asLine],
			listParents: () => [],
		};
		const doc = { getRoot: () => ({ listMeshes: () => [mesh] }) };
		auditUvs(doc as unknown as Parameters<typeof auditUvs>[0], 'fake.glb', 1, false);
		expect(positionReads).toBe(0);
		expect(chartTriangleCount(mesh as unknown as Parameters<typeof chartTriangleCount>[0], 1)).toBe(
			1,
		);
		meshTriangles(mesh as unknown as Parameters<typeof meshTriangles>[0], 1, { positions: true });
		expect(positionReads).toBe(1);
	});

	it("caps a crowded page's weld search, and reports the cap", async () => {
		const left = await model('weld-left', { chart: [{ corners: quad(0.1, 0.1, 0.5, 0.5) }] });
		const right = await model('weld-right', { chart: [{ corners: quad(0.1, 0.1, 0.5, 0.5) }] });
		const io = await glTFIO();
		const docs = [
			{ path: left, doc: await io.read(left) },
			{ path: right, doc: await io.read(right) },
		];
		const report = auditPage(docs, 1, {
			strict: false,
			page: false,
			pageSize: 2048,
			directionSize: 0,
			margin: 4,
			maxPairs: 50,
			weldTestLimit: 1,
		});
		expect(report.page.weldsCapped).toBe(true);
	});

	it('keeps the single-model and multi-model report shapes apart', async () => {
		const one = await model('shape-one', { chart: [{ corners: quad(0.05, 0.05, 0.4, 0.4) }] });
		const singleFile = join(scratch, 'shape-single.json');
		expect((await audit(one, '--report', singleFile)).code).toBe(0);
		const single = JSON.parse(readFileSync(singleFile, 'utf8')) as UvAuditReport;
		expect('meshes' in single).toBe(true);
		expect('models' in single).toBe(false);
		if ('meshes' in single) {
			expect(single.model).toBe(one);
			expect(single.totals.triangles).toBe(2);
			expect(single.meshes).toHaveLength(1);
		}
		const two = await model('shape-two', { chart: [{ corners: quad(0.6, 0.6, 0.95, 0.95) }] });
		const multiFile = join(scratch, 'shape-multi.json');
		expect((await audit(one, two, '--report', multiFile)).code).toBe(0);
		const multi = JSON.parse(readFileSync(multiFile, 'utf8')) as UvAuditReport;
		expect('models' in multi).toBe(true);
		expect('meshes' in multi).toBe(false);
		if ('models' in multi) {
			expect(multi.models).toHaveLength(2);
			expect(multi.models.map((entry) => entry.model)).toEqual([one, two]);
		}
	});
});

/** A model whose one mesh is drawn by `copies` nodes at the same place. */
async function stackedModel(name: string, corners: number[][], copies: number): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const primitive = doc
		.createPrimitive()
		.setAttribute(
			'POSITION',
			doc
				.createAccessor()
				.setType('VEC3')
				.setArray(new Float32Array(corners.flatMap(([u, v]) => [u ?? 0, v ?? 0, 0])))
				.setBuffer(buffer),
		)
		.setAttribute(
			'TEXCOORD_1',
			doc
				.createAccessor()
				.setType('VEC2')
				.setArray(new Float32Array(corners.flat()))
				.setBuffer(buffer),
		);
	const mesh = doc.createMesh('stacked').addPrimitive(primitive);
	const scene = doc.createScene();
	for (let k = 0; k < copies; k++) scene.addChild(doc.createNode(`copy-${k}`).setMesh(mesh));
	const path = join(scratch, `${name}.glb`);
	await new NodeIO().write(path, doc);
	return path;
}

/** A model whose one triangle set has the given UV corners and 3D positions. */
async function positionedModel(
	name: string,
	corners: number[][],
	positions: number[][],
): Promise<string> {
	const doc = new Document();
	const buffer = doc.createBuffer();
	const primitive = doc
		.createPrimitive()
		.setAttribute(
			'POSITION',
			doc
				.createAccessor()
				.setType('VEC3')
				.setArray(new Float32Array(positions.flat()))
				.setBuffer(buffer),
		)
		.setAttribute(
			'TEXCOORD_1',
			doc
				.createAccessor()
				.setType('VEC2')
				.setArray(new Float32Array(corners.flat()))
				.setBuffer(buffer),
		);
	doc
		.createScene()
		.addChild(doc.createNode(`${name}-node`).setMesh(doc.createMesh(name).addPrimitive(primitive)));
	const path = join(scratch, `${name}.glb`);
	await new NodeIO().write(path, doc);
	return path;
}

describe('the page', () => {
	it('localises overlap pairs, collapsed triangles and triangles outside 0 to 1', async () => {
		const path = await faults();
		const file = join(scratch, 'localised.json');
		expect((await audit(path, '--report', file)).code).toBe(0);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		const mesh = (name: string) => json.meshes.find((entry: any) => entry.name === name);
		expect(mesh('offset').overlapPairsTotal).toBeGreaterThan(0);
		const firstPair = mesh('offset').overlapPairs[0];
		expect(typeof firstPair.a).toBe('number');
		expect(typeof firstPair.b).toBe('number');
		expect(firstPair.area).toBeGreaterThan(0);
		expect(firstPair.bounds).toHaveLength(4);
		expect(mesh('flat').collapsedTriangles).toEqual([2]);
		expect(mesh('outside').outsideTriangles).toEqual([0, 1]);
	});

	it('checks a shared page across models, and fails --strict for a cross-model overlap', async () => {
		const left = await model('page-left', { chart: [{ corners: quad(0, 0, 0.5, 0.5) }] });
		const right = await model('page-right', { chart: [{ corners: quad(0.25, 0.25, 0.75, 0.75) }] });
		const file = join(scratch, 'cross.json');
		const { code } = await audit(left, right, '--strict', '--report', file);
		expect(code).toBe(1);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		expect(json.page.crossPairsTotal).toBeGreaterThan(0);
		expect(json.page.crossPairs[0].a.model).toBe(left);
		expect(json.page.crossPairs[0].b.model).toBe(right);
	});

	it("checks one model's meshes as a page under --page", async () => {
		const path = await model('shared-page', {
			a: [{ corners: quad(0, 0, 0.5, 0.5) }],
			b: [{ corners: quad(0.25, 0.25, 0.75, 0.75) }],
		});
		const alone = join(scratch, 'alone.json');
		expect((await audit(path, '--report', alone)).code).toBe(0);
		expect((JSON.parse(readFileSync(alone, 'utf8')) as any).page.crossPairsTotal).toBe(0);
		const shared = join(scratch, 'shared.json');
		expect((await audit(path, '--page', '--strict', '--report', shared)).code).toBe(1);
		expect((JSON.parse(readFileSync(shared, 'utf8')) as any).page.crossPairsTotal).toBeGreaterThan(
			0,
		);
	});

	it('names a mesh that two nodes draw at one place', async () => {
		const path = await stackedModel('stacked-page', quad(0.1, 0.1, 0.5, 0.5), 2);
		const file = join(scratch, 'stacked.json');
		const { code, out } = await audit(path, '--strict', '--report', file);
		expect(code).toBe(1);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		expect(json.page.stacked).toHaveLength(1);
		expect(json.page.stacked[0]).toMatchObject({ copies: 2, mesh: 'stacked' });
		// The default single-model run still prints the page section with the stacked copy.
		expect(out).toContain('stacked:');
	});

	it('records one pair, with its full bounds, for two triangles with the same corners', async () => {
		const triangle = [
			[0.2, 0.2],
			[0.8, 0.2],
			[0.8, 0.8],
		];
		const path = await model('duplicate-triangles', {
			chart: [{ corners: [...triangle, ...triangle] }],
		});
		const file = join(scratch, 'duplicate-triangles.json');
		expect((await audit(path, '--report', file)).code).toBe(0);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		const mesh = json.meshes.find((entry: any) => entry.name === 'chart');
		expect(mesh.overlapPairsTotal).toBe(1);
		expect(mesh.overlapPairs).toHaveLength(1);
		const bounds = mesh.overlapPairs[0].bounds;
		expect(bounds[0]).toBeCloseTo(0.2, 6);
		expect(bounds[1]).toBeCloseTo(0.2, 6);
		expect(bounds[2]).toBeCloseTo(0.8, 6);
		expect(bounds[3]).toBeCloseTo(0.8, 6);
	});

	it('records one cross pair, with full texel bounds, for a triangle shared by two models', async () => {
		const triangle = [
			[0.2, 0.2],
			[0.8, 0.2],
			[0.8, 0.8],
		];
		const left = await model('same-triangle-left', { chart: [{ corners: triangle }] });
		const right = await model('same-triangle-right', { chart: [{ corners: triangle }] });
		const file = join(scratch, 'same-triangle.json');
		expect((await audit(left, right, '--report', file)).code).toBe(0);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		expect(json.page.crossPairsTotal).toBe(1);
		expect(json.page.crossPairs).toHaveLength(1);
		expect(json.page.crossPairs[0].texelBounds).toEqual([409, 409, 1639, 1639]);
	});

	it('records no pair for two identical collinear triangles', async () => {
		const line = [
			[0.2, 0.2],
			[0.5, 0.5],
			[0.8, 0.8],
		];
		const path = await model('collinear-duplicate', {
			chart: [{ corners: [...line, ...line] }],
		});
		const file = join(scratch, 'collinear-duplicate.json');
		expect((await audit(path, '--report', file)).code).toBe(0);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		const mesh = json.meshes.find((entry: any) => entry.name === 'chart');
		expect(mesh.collapsed).toBe(2);
		expect(mesh.overlapPairsTotal).toBe(0);
	});

	it('stops filling the margin grid on a page-covering chart and reports the cap', async () => {
		const covered = quad(0, 0, 1, 1);
		const corners = Array.from({ length: 400 }, () => covered).flat();
		const path = await model('page-covering', { chart: [{ corners }] });
		const file = join(scratch, 'page-covering.json');
		const { code, out } = await audit(path, '--page', '--report', file);
		expect(code).toBe(0);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		expect(json.page.marginCapped).toBe(true);
		expect(out).toContain('some pairs untested');
	});

	it('treats a UV corner shared at one 3D place by two meshes as a neighbour', async () => {
		const path = await model('two-mesh-neighbour', {
			a: [
				{
					corners: [
						[0.2, 0.2],
						[0.4, 0.2],
						[0.3, 0.4],
					],
				},
			],
			b: [
				{
					corners: [
						[0.2, 0.2],
						[0.1, 0.2],
						[0.2, 0.1],
					],
				},
			],
		});
		const file = join(scratch, 'two-mesh-neighbour.json');
		expect((await audit(path, '--page', '--strict', '--report', file)).code).toBe(0);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		expect(json.page.weldsTotal).toBe(0);
	});

	it('measures the least gap between charts in texels at the shipped size', async () => {
		const left = await model('margin-left', { chart: [{ corners: quad(0, 0, 0.4, 0.4) }] });
		const right = await model('margin-right', {
			chart: [{ corners: quad(0.4005, 0, 0.8, 0.4) }],
		});
		const tight = join(scratch, 'tight.json');
		// A gap of 0.0005 of the unit square is 1.024 texels at 2048, below two.
		expect((await audit(left, right, '--strict', '--margin', '2', '--report', tight)).code).toBe(1);
		const tightJson = JSON.parse(readFileSync(tight, 'utf8')) as any;
		expect(tightJson.page.marginViolations).toBeGreaterThan(0);
		expect(tightJson.page.worstMargin).toBeLessThan(2);
		const open = join(scratch, 'open.json');
		expect((await audit(left, right, '--strict', '--margin', '0.5', '--report', open)).code).toBe(
			0,
		);
		// The same gap is 0.512 texels on a 1024 direction page, so the coarser size catches it.
		const coarse = join(scratch, 'coarse.json');
		expect(
			(
				await audit(
					left,
					right,
					'--strict',
					'--margin',
					'2',
					'--direction-size',
					'1024',
					'--report',
					coarse,
				)
			).code,
		).toBe(1);
		const coarseJson = JSON.parse(readFileSync(coarse, 'utf8')) as any;
		expect(coarseJson.page.marginSize).toBe(1024);
		expect(coarseJson.page.marginViolations).toBeGreaterThan(0);
	});

	it('counts two touching charts that share no corner as a zero gap', async () => {
		// The upper triangle's bottom edge and the lower triangle's top edge lie on one line, with
		// no shared UV corner and no shared area.
		const upper = await model('touch-upper', {
			chart: [
				{
					corners: [
						[0.2, 0.2],
						[0.4, 0.2],
						[0.3, 0.4],
					],
				},
			],
		});
		const lower = await model('touch-lower', {
			chart: [
				{
					corners: [
						[0.25, 0.2],
						[0.35, 0.2],
						[0.3, 0.1],
					],
				},
			],
		});
		const file = join(scratch, 'touch.json');
		expect((await audit(upper, lower, '--strict', '--report', file)).code).toBe(1);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		// The pair is a gap, not an overlap or a weld either.
		expect(json.page.crossPairsTotal).toBe(0);
		expect(json.page.weldsTotal).toBe(0);
		expect(json.page.worstMargin).toBe(0);
		expect(json.page.marginViolations).toBeGreaterThan(0);
	});

	it('reports a UV corner shared at different 3D places as a weld', async () => {
		const weld = await positionedModel(
			'weld',
			[
				[0.2, 0.2],
				[0.4, 0.2],
				[0.3, 0.4],
				[0.2, 0.2],
				[0.1, 0.2],
				[0.2, 0.1],
			],
			[
				[0, 0, 0],
				[1, 0, 0],
				[0, 1, 0],
				[10, 0, 0],
				[11, 0, 0],
				[10, 1, 0],
			],
		);
		const file = join(scratch, 'weld.json');
		expect((await audit(weld, '--page', '--strict', '--report', file)).code).toBe(1);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		expect(json.page.weldsTotal).toBeGreaterThan(0);
		// The zero-area UV touch is a weld, not an overlap.
		expect(json.meshes[0].overlapping).toBe(0);
		// The same UV corner at one 3D place is a legitimate neighbour, not a weld.
		const neighbour = await positionedModel(
			'neighbour',
			[
				[0.2, 0.2],
				[0.4, 0.2],
				[0.3, 0.4],
				[0.2, 0.2],
				[0.1, 0.2],
				[0.2, 0.1],
			],
			[
				[0, 0, 0],
				[1, 0, 0],
				[0, 1, 0],
				[0, 0, 0],
				[-1, 0, 0],
				[0, -1, 0],
			],
		);
		const ok = join(scratch, 'neighbour.json');
		expect((await audit(neighbour, '--page', '--strict', '--report', ok)).code).toBe(0);
		const okJson = JSON.parse(readFileSync(ok, 'utf8')) as any;
		expect(okJson.page.weldsTotal).toBe(0);
	});

	it('treats two triangles that share a 3D edge with no shared area as neighbours', async () => {
		// The first two corners are the same UVs at the same 3D places; the third corners are on
		// opposite sides of the shared edge, so the triangles share no area.
		const path = await positionedModel(
			'shared-edge',
			[
				[0.2, 0.2],
				[0.4, 0.2],
				[0.3, 0.4],
				[0.2, 0.2],
				[0.4, 0.2],
				[0.3, 0.0],
			],
			[
				[0, 0, 0],
				[1, 0, 0],
				[0, 1, 0],
				[0, 0, 0],
				[1, 0, 0],
				[0, -1, 0],
			],
		);
		const file = join(scratch, 'shared-edge.json');
		expect((await audit(path, '--page', '--strict', '--report', file)).code).toBe(0);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		expect(json.meshes[0].overlapping).toBe(0);
		expect(json.page.weldsTotal).toBe(0);
		expect(json.page.marginViolations).toBe(0);
	});

	it('does not excuse an overlap that shares one 3D vertex', async () => {
		// The second triangle shares the first corner's UV and 3D place, and lies inside the first:
		// the shared vertex must not make the pair a legitimate neighbour.
		const path = await positionedModel(
			'shared-vertex-overlap',
			[
				[0.2, 0.2],
				[0.8, 0.2],
				[0.5, 0.8],
				[0.2, 0.2],
				[0.35, 0.25],
				[0.3, 0.35],
			],
			[
				[0, 0, 0],
				[1, 0, 0],
				[0, 1, 0],
				[0, 0, 0],
				[2, 0, 0],
				[0, 2, 0],
			],
		);
		const file = join(scratch, 'shared-vertex-overlap.json');
		expect((await audit(path, '--strict', '--page', '--report', file)).code).toBe(1);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		expect(json.meshes[0].overlapping).toBeGreaterThan(0);
		expect(json.meshes[0].overlapPairsTotal).toBeGreaterThan(0);
		// The pair is an overlap, not a weld, even though it shares one UV corner.
		expect(json.page.weldsTotal).toBe(0);
	});

	it('repairs a free overlapping triangle, and reports what it moved', async () => {
		const path = await model('repair', {
			chart: [
				{
					corners: [
						[0.2, 0.2],
						[0.4, 0.2],
						[0.3, 0.4],
						[0.25, 0.25],
						[0.45, 0.25],
						[0.35, 0.45],
					],
				},
			],
		});
		const out = join(scratch, 'repaired.glb');
		const file = join(scratch, 'repair.json');
		expect((await audit(path, '--repair', '--out', out, '--report', file)).code).toBe(0);
		const json = JSON.parse(readFileSync(file, 'utf8')) as any;
		expect(json.repair.moved).toHaveLength(1);
		expect(json.moved).toBeUndefined();
		expect(json.repair.remaining.overlapping).toBe(0);
	});
});
