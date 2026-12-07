import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { parseGltf, readContainer } from '../../../engine/src/scene/gltf-parse.ts';
import { run as assets } from '../assets.js';
import { MODE } from './mesh-reader.js';
import type { UvAuditReport } from './uv-audit.js';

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
		expect(lines.slice(1, 8).map((line) => line.trim().split(' ')[0])).toEqual([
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
		const json = JSON.parse(readFileSync(report, 'utf8')) as UvAuditReport;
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

	it("counts the triangles without area as the engine's light map check does", async () => {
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
		const json = JSON.parse(readFileSync(report, 'utf8')) as UvAuditReport;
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
		expect(data.lightMapUv?.total).toBe(json.totals.collapsed);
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
			const json = JSON.parse(readFileSync(report, 'utf8')) as UvAuditReport;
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

	it('refuses wrong arguments, and a file that requires KHR_meshopt_compression', async () => {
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
		const meshopt = join(scratch, 'meshopt.gltf');
		writeFileSync(
			meshopt,
			JSON.stringify({
				asset: { version: '2.0' },
				extensionsUsed: ['KHR_meshopt_compression'],
				extensionsRequired: ['KHR_meshopt_compression'],
			}),
		);
		const refused = await audit(meshopt);
		expect(refused.code).toBe(1);
		expect(refused.err).toContain(
			'meshopt.gltf requires KHR_meshopt_compression, which the tool cannot decode. Save it with EXT_meshopt_compression or without mesh compression',
		);
	});
});
