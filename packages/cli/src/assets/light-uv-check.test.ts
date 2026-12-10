import { afterAll, afterEach, describe, expect, it, setDefaultTimeout, spyOn } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Accessor, Document, type Mesh, NodeIO } from '@gltf-transform/core';
import { scaledBudget } from '../../../../tests/lib/run-budget.ts';
import { run as assets } from '../assets.js';
import { quantizeMeshes } from './geometry.js';
import {
	LIGHT_UV_TOLERANCE,
	lightUvFailure,
	lightUvLines,
	markLightUvs,
	measureLightUvs,
} from './light-uv-check.js';
import { MSFTLod } from './lod-extension.js';
import { collapsedTriangle, decodedValues, drawnCorners } from './mesh-reader.js';
import { glTFIO } from './pipeline.js';
import type { UvSingleReport } from './uv-page.js';

// Each optimize run starts worker threads, which takes seconds on a busy machine or a CI runner.
setDefaultTimeout(scaledBudget(60_000));

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
});

const scratch = mkdtempSync(join(tmpdir(), 'null3d-light-uvs-'));
afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
	log.mockRestore();
	error.mockRestore();
});

/** The side of the light map that the fixtures' charts are laid out for. */
const MAP = 4096;

/**
 * A tube of `sides` x `rings` quads, 3 m long, whose light map chart (TEXCOORD_1) starts at
 * (u0, v0) and is `width` wide: a cable 2 cm across, at 16 texels a metre, takes one texel, and
 * its columns are then narrower than a 16-bit step. Its TEXCOORD_0 spans 0 to 1.
 */
function tube(
	doc: Document,
	name: string,
	{
		width = 1 / MAP,
		u0 = 0.0791,
		v0 = 0.0005,
		sides = 24,
		rings = 60,
		radius = 0.01,
	}: {
		width?: number;
		u0?: number;
		v0?: number;
		sides?: number;
		rings?: number;
		radius?: number;
	} = {},
): Mesh {
	const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
	const positions: number[] = [];
	const normals: number[] = [];
	const uv0: number[] = [];
	const uv1: number[] = [];
	const indices: number[] = [];
	const height = (3 * 16) / MAP;
	for (let r = 0; r <= rings; r++)
		for (let s = 0; s <= sides; s++) {
			const a = (2 * Math.PI * s) / sides;
			positions.push(radius * Math.cos(a), (3 * r) / rings, radius * Math.sin(a));
			normals.push(Math.cos(a), 0, Math.sin(a));
			uv0.push(s / sides, r / rings);
			uv1.push(u0 + (width * s) / sides, v0 + (height * r) / rings);
		}
	for (let r = 0; r < rings; r++)
		for (let s = 0; s < sides; s++) {
			const a = r * (sides + 1) + s;
			const b = a + sides + 1;
			indices.push(a, a + 1, b + 1, a, b + 1, b);
		}
	const accessor = (type: 'VEC2' | 'VEC3', values: number[]) =>
		doc.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(buffer);
	return doc.createMesh(name).addPrimitive(
		doc
			.createPrimitive()
			.setAttribute('POSITION', accessor('VEC3', positions))
			.setAttribute('NORMAL', accessor('VEC3', normals))
			.setAttribute('TEXCOORD_0', accessor('VEC2', uv0))
			.setAttribute('TEXCOORD_1', accessor('VEC2', uv1))
			.setIndices(
				doc.createAccessor().setType('SCALAR').setArray(new Uint32Array(indices)).setBuffer(buffer),
			),
	);
}

/** The triangles of a mesh whose TEXCOORD_1 has no area, by the engine's test. */
function collapsed(mesh: Mesh, round?: (v: number) => number) {
	let count = 0;
	for (const prim of mesh.listPrimitives()) {
		const uv = decodedValues(prim.getAttribute('TEXCOORD_1')!).map(round ?? ((v) => v));
		const corners = drawnCorners(prim);
		for (let t = 0; t < corners.length; t += 3) {
			const [a, b, c] = [corners[t]!, corners[t + 1]!, corners[t + 2]!];
			if (
				collapsedTriangle(
					uv[a * 2]!,
					uv[a * 2 + 1]!,
					uv[b * 2]!,
					uv[b * 2 + 1]!,
					uv[c * 2]!,
					uv[c * 2 + 1]!,
				)
			)
				count++;
		}
	}
	return count;
}

/** A value rounded to the 16-bit step that quantized texture coordinates take. */
const sixteenBits = (v: number) => Math.round(v * 65535) / 65535;

/** A scene of a thin cable and a wide wall chart, written as a binary glTF file. */
async function venue(name: string) {
	const doc = new Document();
	doc.createBuffer();
	const scene = doc.createScene();
	scene.addChild(doc.createNode('cable').setMesh(tube(doc, 'cable')));
	scene.addChild(
		doc
			.createNode('wall')
			.setMesh(tube(doc, 'wall', { width: 0.05, u0: 0.2, radius: 2, sides: 8, rings: 4 }))
			.setTranslation([5, 0, 0]),
	);
	const path = join(scratch, `${name}.glb`);
	await new NodeIO().write(path, doc);
	return path;
}

describe('quantizeMeshes and light map charts', () => {
	it('keeps the floats of a set that 16 bits would collapse, and quantizes the others', () => {
		const doc = new Document();
		doc.createBuffer();
		const scene = doc.createScene();
		const cable = tube(doc, 'cable');
		const wall = tube(doc, 'wall', { width: 0.05, u0: 0.2, radius: 2, sides: 8, rings: 4 });
		scene.addChild(doc.createNode('cable').setMesh(cable));
		scene.addChild(doc.createNode('wall').setMesh(wall).setTranslation([5, 0, 0]));
		const prim = cable.listPrimitives()[0]!;
		const before = (prim.getAttribute('TEXCOORD_1')!.getArray() as Float32Array).slice();
		const wallBefore = (
			wall.listPrimitives()[0]!.getAttribute('TEXCOORD_1')!.getArray() as Float32Array
		).slice();
		// The chart lies inside 0 to 1, so no value asks for floats, and its columns are narrower
		// than a 16-bit step. No triangle is collapsed in the input; rounded to 16 bits, a third of
		// them lose their area.
		expect(before.every((v) => v >= 0 && v <= 1)).toBe(true);
		expect(before[2]! - before[0]!).toBeLessThan(1 / 65535);
		expect(collapsed(cable)).toBe(0);
		expect(collapsed(cable, sixteenBits)).toBe(960);
		expect(collapsed(wall, sixteenBits)).toBe(0);
		quantizeMeshes(doc);

		const light = prim.getAttribute('TEXCOORD_1')!;
		expect(light.getArray()).toBeInstanceOf(Float32Array);
		expect(light.getArray()).toEqual(before);
		expect(collapsed(cable)).toBe(0);
		expect(prim.getAttribute('TEXCOORD_0')!.getArray()).toBeInstanceOf(Uint16Array);
		const wide = wall.listPrimitives()[0]!.getAttribute('TEXCOORD_1')!;
		expect(wide.getArray()).toBeInstanceOf(Uint16Array);
		expect(wide.getNormalized()).toBe(true);
		// The step rounds as the control above does.
		expect(Array.from(decodedValues(wide))).toEqual(
			Array.from(wallBefore, (v) => Math.fround(sixteenBits(v))),
		);
	});

	it('keeps one form of a set across a mesh and its levels of detail, whichever holds the narrow chart', () => {
		const doc = new Document();
		doc.createBuffer();
		const scene = doc.createScene();
		const lod = doc.createExtension(MSFTLod);
		/**
		 * A node of a tube with a level: by default the base's chart in six sides, which 16 bits
		 * alone would not collapse.
		 */
		const withLevel = (
			name: string,
			chart: Parameters<typeof tube>[2],
			levelChart: Parameters<typeof tube>[2] = { ...chart, sides: 6, rings: 6 },
		) => {
			const level = doc.createNode(`${name}_lod1`).setMesh(tube(doc, `${name}_lod1`, levelChart));
			const base = doc
				.createNode(name)
				.setMesh(tube(doc, name, chart))
				.setExtension('MSFT_lod', lod.createLod().addLevel(level));
			scene.addChild(base).addChild(level);
			return [base.getMesh()!, level.getMesh()!] as const;
		};
		const [cable, cableLevel] = withLevel('cable', {});
		const [wall, wallLevel] = withLevel('wall', { width: 0.05, u0: 0.2, radius: 2 });
		// A wide chart in the base, and a cable's narrow chart in its level.
		const [post, postLevel] = withLevel(
			'post',
			{ width: 0.05, u0: 0.5, radius: 2, sides: 8, rings: 4 },
			{ u0: 0.6 },
		);
		expect(collapsed(cable, sixteenBits)).toBeGreaterThan(0);
		expect(collapsed(cableLevel, sixteenBits)).toBe(0);
		expect(collapsed(post, sixteenBits)).toBe(0);
		expect(collapsed(postLevel, sixteenBits)).toBeGreaterThan(0);
		quantizeMeshes(doc);

		const light = (mesh: Mesh) => mesh.listPrimitives()[0]!.getAttribute('TEXCOORD_1')!.getArray();
		expect(light(cable)).toBeInstanceOf(Float32Array);
		expect(light(cableLevel)).toBeInstanceOf(Float32Array);
		expect(light(post)).toBeInstanceOf(Float32Array);
		expect(light(postLevel)).toBeInstanceOf(Float32Array);
		expect(light(wall)).toBeInstanceOf(Uint16Array);
		expect(light(wallLevel)).toBeInstanceOf(Uint16Array);
	});

	it('quantizes a set whose only flat triangles were flat before rounding', () => {
		const doc = new Document();
		doc.createBuffer();
		const mesh = tube(doc, 'wall', { width: 0.05, u0: 0.2, radius: 2, sides: 8, rings: 4 });
		doc.createScene().addChild(doc.createNode('wall').setMesh(mesh));
		const prim = mesh.listPrimitives()[0]!;
		const indices = prim.getIndices()!;
		// The first three vertices of the tube's first ring lie on one line of its chart.
		indices.setArray(new Uint32Array([...(indices.getArray() as Uint32Array), 0, 1, 2]));
		expect(collapsed(mesh)).toBe(1);
		quantizeMeshes(doc);
		expect(prim.getAttribute('TEXCOORD_1')!.getArray()).toBeInstanceOf(Uint16Array);
	});

	it('quantizes a set whose only flat triangles name one vertex twice, which draw nothing', () => {
		const doc = new Document();
		doc.createBuffer();
		const mesh = tube(doc, 'wall', { width: 0.05, u0: 0.2, radius: 2, sides: 8, rings: 4 });
		doc.createScene().addChild(doc.createNode('wall').setMesh(mesh));
		const prim = mesh.listPrimitives()[0]!;
		const indices = prim.getIndices()!;
		indices.setArray(new Uint32Array([...(indices.getArray() as Uint32Array), 0, 0, 1]));
		quantizeMeshes(doc);
		expect(prim.getAttribute('TEXCOORD_1')!.getArray()).toBeInstanceOf(Uint16Array);
	});
});

describe('the light UV check', () => {
	/** A scene of a cable and a wall, with each mesh's TEXCOORD_1 marked. */
	function marked() {
		const doc = new Document();
		doc.createBuffer();
		const scene = doc.createScene();
		const cable = tube(doc, 'cable');
		const wall = tube(doc, 'wall', { width: 0.05, u0: 0.2, radius: 2, sides: 8, rings: 4 });
		scene.addChild(doc.createNode('cable').setMesh(cable));
		scene.addChild(doc.createNode('wall').setMesh(wall));
		const accessors = doc.getRoot().listAccessors().length;
		return { doc, cable, wall, accessors, marks: markLightUvs(doc, 1) };
	}

	it('reports a set that a step moved and collapsed, and leaves no trace in the model', () => {
		const { doc, cable, accessors, marks } = marked();
		// A step that rounds the cable's set to 8 bits moves its corners and collapses it.
		const light = cable.listPrimitives()[0]!.getAttribute('TEXCOORD_1') as Accessor;
		const values = light.getArray() as Float32Array;
		light
			.setArray(new Uint8Array(Array.from(values, (v) => Math.round(v * 255))))
			.setNormalized(true);
		const report = measureLightUvs(marks, 'warn', 0);

		expect(report.pass).toBe(false);
		expect(report.result).toBe('changed');
		const [first, second] = report.meshes;
		expect(first).toMatchObject({
			name: 'cable',
			triangles: 2880,
			collapsed: 0,
			outputTriangles: 2880,
			outputCollapsed: 2880,
			corners: 8640,
			storage: '8-bit',
			result: 'changed',
			pass: false,
		});
		expect(first!.moved).toBeGreaterThan(0);
		expect(first!.largestMove).toBeGreaterThan(LIGHT_UV_TOLERANCE);
		expect(second).toMatchObject({
			name: 'wall',
			result: 'identical',
			storage: 'float',
			pass: true,
		});
		const lines = lightUvLines(report);
		expect(lines[0]).toBe(
			'  light UVs (TEXCOORD_1) of 2 base meshes, 2,944 triangles: moved past one 16-bit step (1/65,535) from the input, stored as 8-bit in 1, float in 1; collapsed triangles 0 in the input, 2,880 in the output',
		);
		expect(lines[1]).toMatch(
			/^ {4}warning: cable: 2,880 collapsed triangles of 2,880, against 0 of 2,880 in the input; \d+ corners of 8,640 moved, by up to 0\.\d+$/,
		);
		expect(lightUvFailure(report)).toMatch(
			/^the light UV check \(TEXCOORD_1\) fails for 1 mesh: cable: 2,880 collapsed triangles/,
		);
		expect(lightUvLines({ ...report, mode: 'error' })[1]).toStartWith('    fails: cable:');
		// The check takes its copies away.
		for (const prim of doc
			.getRoot()
			.listMeshes()
			.flatMap((m) => m.listPrimitives()))
			expect(
				prim.listSemantics().filter((s) => !/^(POSITION|NORMAL|TEXCOORD_[01])$/.test(s)),
			).toEqual([]);
		expect(doc.getRoot().listAccessors().length).toBe(accessors);
	});

	it('follows each vertex when a step renumbers them, and counts what a later step collapses', () => {
		const { cable, marks } = marked();
		const prim = cable.listPrimitives()[0]!;
		// Reverse the order of the vertices, as a reorder may, in every stream the primitive reads.
		const count = prim.getAttribute('POSITION')!.getCount();
		for (const accessor of prim.listAttributes()) {
			const size = accessor.getElementSize();
			const array = accessor.getArray()!;
			const out = array.slice();
			for (let v = 0; v < count; v++)
				for (let k = 0; k < size; k++) out[(count - 1 - v) * size + k] = array[v * size + k]!;
			accessor.setArray(out);
		}
		const indices = prim.getIndices()!;
		const reversed = Array.from(indices.getArray()!, (v) => count - 1 - v).reverse();
		indices.setArray(new Uint32Array(reversed));
		const moved = measureLightUvs(marks, 'error', 0);
		expect(moved.meshes.find((m) => m.name === 'cable')).toMatchObject({
			result: 'identical',
			moved: 0,
			outputCollapsed: 0,
			pass: true,
		});

		// A step that joins three corners of one ring of the chart draws a triangle without area.
		const again = marked();
		const ring = again.cable.listPrimitives()[0]!.getIndices()!;
		ring.setArray(new Uint32Array([0, 1, 2, ...Array.from(ring.getArray()!).slice(3)]));
		const report = measureLightUvs(again.marks, 'error', 0);
		expect(report.meshes[0]).toMatchObject({
			name: 'cable',
			outputCollapsed: 1,
			moved: 0,
			pass: false,
		});
	});

	it('counts the stored values of a 16-bit set, so a triangle on the edge of the test counts as the engine counts it', () => {
		const doc = new Document();
		const buffer = doc.createBuffer();
		const uv = doc
			.createAccessor()
			.setType('VEC2')
			// The cross product is exactly the share of the longest edge squared.
			.setArray(new Uint16Array([0, 0, 30000, 10000, 2, 1]))
			.setNormalized(true)
			.setBuffer(buffer);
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
			.setAttribute('TEXCOORD_1', uv);
		doc
			.createScene()
			.addChild(doc.createNode('edge').setMesh(doc.createMesh('edge').addPrimitive(prim)));
		const marks = markLightUvs(doc, 1);
		expect(marks.meshes[0]).toMatchObject({ triangles: 1, collapsed: 1 });
		const report = measureLightUvs(marks, 'error', 0);
		expect(report.meshes[0]).toMatchObject({
			outputTriangles: 1,
			outputCollapsed: 1,
			result: 'identical',
			pass: true,
		});
	});

	it('names the meshes without the set, and leaves out the levels that a file holds', () => {
		const doc = new Document();
		doc.createBuffer();
		const scene = doc.createScene();
		const base = doc.createNode('rock').setMesh(tube(doc, 'rock'));
		const level = doc
			.createNode('rock_lod1')
			.setMesh(tube(doc, 'rock_lod1', { sides: 6, rings: 6 }));
		base.setExtension('MSFT_lod', doc.createExtension(MSFTLod).createLod().addLevel(level));
		const bare = tube(doc, 'bare');
		bare.listPrimitives()[0]!.setAttribute('TEXCOORD_1', null);
		scene.addChild(base).addChild(level).addChild(doc.createNode('bare').setMesh(bare));
		const marks = markLightUvs(doc, 1);
		expect(marks.meshes.map((m) => m.name)).toEqual(['rock']);
		expect(marks.missing).toEqual(['bare']);
		const report = measureLightUvs(marks, 'error', 1);
		expect(report).toMatchObject({ pass: true, result: 'identical', missing: ['bare'], levels: 1 });
		expect(lightUvLines(report).slice(1)).toEqual([
			'    without TEXCOORD_1: bare',
			'    not checked: the lower levels of 1 mesh with levels of detail, whose simplified triangles may collapse light UVs',
		]);
	});
});

describe('assets optimize --check-light-uvs', () => {
	/** Runs `assets optimize` with the arguments, and returns its exit code and what it printed. */
	async function optimize(...args: string[]) {
		const code = await assets(['optimize', ...args]);
		return {
			code,
			out: log.mock.calls.map((call) => String(call[0])).join('\n'),
			err: error.mock.calls.map((call) => String(call[0])).join('\n'),
		};
	}

	it("keeps the cable's light UVs bit for bit, reports it, and writes what it writes without the check", async () => {
		const input = await venue('venue');
		const checked = await optimize(input, join(scratch, 'checked'), '--check-light-uvs=error');
		expect(checked.code).toBe(0);
		expect(checked.out).toContain(
			'  light UVs (TEXCOORD_1) of 2 base meshes, 2,944 triangles: within one 16-bit step (1/65,535) of the input, stored as float in 1, 16-bit in 1; collapsed triangles 0 in the input, 0 in the output',
		);
		log.mockClear();
		expect((await optimize(input, join(scratch, 'plain'))).code).toBe(0);
		const bytes = (folder: string) => readFileSync(join(scratch, folder, 'venue.glb'));
		expect(bytes('checked').equals(bytes('plain'))).toBe(true);

		// Read back, the cable holds the input's values, and the audit finds no fault.
		const doc = await (await glTFIO()).read(join(scratch, 'checked', 'venue.glb'));
		const cable = doc
			.getRoot()
			.listMeshes()
			.find((m) => m.getName() === 'cable')!;
		const light = cable.listPrimitives()[0]!.getAttribute('TEXCOORD_1')!;
		expect(light.getArray()).toBeInstanceOf(Float32Array);
		const pairs = (values: ArrayLike<number>) => {
			const out: string[] = [];
			for (let i = 0; i < values.length; i += 2) out.push(`${values[i]},${values[i + 1]}`);
			return out.sort();
		};
		const source = await new NodeIO().read(input);
		const sourceCable = source.getRoot().listMeshes()[0]!.listPrimitives()[0]!;
		expect(pairs(light.getArray()!)).toEqual(
			pairs(sourceCable.getAttribute('TEXCOORD_1')!.getArray()!),
		);
		const wall = doc
			.getRoot()
			.listMeshes()
			.find((m) => m.getName() === 'wall')!;
		const wide = wall.listPrimitives()[0]!.getAttribute('TEXCOORD_1')!;
		expect(wide.getArray()).toBeInstanceOf(Uint16Array);
		expect(wide.getNormalized()).toBe(true);
		const json = JSON.parse(
			new TextDecoder().decode(
				bytes('checked').subarray(20, 20 + bytes('checked').readUInt32LE(12)),
			),
		);
		expect(json.extensionsUsed).toEqual(
			expect.arrayContaining(['EXT_meshopt_compression', 'KHR_mesh_quantization']),
		);

		// The audit reads the compressed file and its 16-bit values as fractions: each mesh keeps
		// the input's bounds, within one 16-bit step, and its counts.
		const audits = async (path: string) => {
			const report = join(scratch, `${path.split('/').at(-2)}-audit.json`);
			log.mockClear();
			expect(await assets(['uv-audit', path, '--strict', '--report', report])).toBe(0);
			return JSON.parse(readFileSync(report, 'utf8')) as UvSingleReport;
		};
		const output = await audits(join(scratch, 'checked', 'venue.glb'));
		const audited = await audits(input);
		expect(output.totals).toEqual(audited.totals);
		for (const mesh of audited.meshes) {
			const out = output.meshes.find((m) => m.name === mesh.name)!;
			for (const [k, value] of [...mesh.bounds.min, ...mesh.bounds.max].entries())
				expect(Math.abs([...out.bounds.min, ...out.bounds.max][k]! - value)).toBeLessThanOrEqual(
					LIGHT_UV_TOLERANCE,
				);
		}
	});

	it('takes the bare option before the input file as warn, and measures after simplification', async () => {
		const input = await venue('venue-bare');
		const bare = await optimize('--check-light-uvs', input, join(scratch, 'bare'));
		expect(bare.code).toBe(0);
		expect(bare.out).toContain('  light UVs (TEXCOORD_1) of 2 base meshes, 2,944 triangles');
		log.mockClear();
		const simplified = await optimize(
			input,
			join(scratch, 'simplified'),
			'--simplify',
			'0.5',
			'--check-light-uvs=error',
		);
		expect(simplified.code).toBe(0);
		expect(simplified.out).toMatch(
			/ {2}light UVs \(TEXCOORD_1\) of 2 base meshes, 2,944 triangles in the input, [\d,]+ in the output: within one 16-bit step \(1\/65,535\) of the input, stored as float in 1, 16-bit in 1; collapsed triangles 0 in the input, 0 in the output/,
		);
	});

	it('says which levels it leaves out', async () => {
		const input = await venue('venue-lod');
		const { code, out } = await optimize(
			input,
			join(scratch, 'lod'),
			'--lod',
			'--check-light-uvs=warn',
			'--light-uv-set',
			'0',
		);
		expect(code).toBe(0);
		expect(out).toContain('  light UVs (TEXCOORD_0) of 2 base meshes');
		expect(out).toMatch(/ {4}not checked: the lower levels of \d+ meshes? with levels of detail/);
	});

	it('refuses a wrong mode or set, and a set without the check', async () => {
		const input = await venue('venue-args');
		const out = join(scratch, 'args');
		expect((await optimize(input, out, '--check-light-uvs=strict')).err).toContain(
			'--check-light-uvs takes warn or error after an equals sign, not "strict"',
		);
		error.mockClear();
		expect((await optimize(input, out, '--check-light-uvs', 'error')).err).toContain(
			'write --check-light-uvs=error, with an equals sign: a bare --check-light-uvs means --check-light-uvs=warn, and the argument after it is not its value',
		);
		error.mockClear();
		expect((await optimize(input, out, '--check-light-uvs', '--light-uv-set', '2')).err).toContain(
			'--light-uv-set takes 0 or 1, not "2"',
		);
		error.mockClear();
		expect((await optimize(input, out, '--light-uv-set', '0')).err).toContain(
			'--light-uv-set names the set that --check-light-uvs measures, so it needs --check-light-uvs',
		);
	});
});
