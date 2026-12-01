// Writes the fuzz harness's seed files that the engine's and the tools' own writers make, or that
// small code here makes, into the fixtures folder. The other seeds are copies of the test pages'
// sample files. Every seed must read as it is, which each run checks first, so after a format
// changes, `bun run fuzz --write-seeds` writes these again from the new writers.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, gunzipSync } from 'node:zlib';
import { bandFile, stageFile } from '../../../packages/cli/src/assets/levels.js';
import { encodePng } from '../../../packages/cli/src/png.js';
import { entryHead } from '../../../packages/engine/src/scene/derived-cache.ts';
import { EVENT_KEY_DOWN, EVENT_POINTER_MOVE } from '../../../packages/engine/src/shared/control.ts';
import { Recorder } from '../../../packages/engine/src/shared/recording.ts';
import { chunkSplats } from '../../../packages/splats/src/chunks.ts';
import { encodeSpz } from '../../../packages/splats/src/spz-write.ts';
import { STREAM_FORMAT } from '../../../packages/splats/src/stream.ts';
import { splatCloud } from '../../../tests/lib/splat-cloud.ts';
import { armBuilder, morphBuilder } from '../../../tests/pages/lib/gltf-files.ts';
import {
	avifHeader,
	jpegHeader,
	pngHeader,
	webpHeader,
} from '../../../tests/pages/lib/image-headers.ts';
import { FIXTURES } from './targets.ts';

const encoder = new TextEncoder();

/** A Radiance file of `width` x `height` texels, with run-length rows when `runs` is set. */
function radiance(width: number, height: number, runs: boolean): Uint8Array {
	const head = encoder.encode(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`);
	const rows: number[] = [];
	for (let y = 0; y < height; y++) {
		const texel = (x: number) => [64 + ((x * 16) % 128), 96, 160 - y, 128 + (x % 3)];
		if (!runs) {
			for (let x = 0; x < width; x++) rows.push(...texel(x));
			continue;
		}
		// A new-style row: 2, 2, the width, then each channel's runs and literal stretches.
		rows.push(2, 2, width >> 8, width & 0xff);
		for (let channel = 0; channel < 4; channel++) {
			const values = Array.from({ length: width }, (_, x) => texel(x)[channel] as number);
			const half = width >> 1;
			rows.push(128 + half, values[0] as number);
			rows.push(width - half, ...values.slice(half));
		}
	}
	const out = new Uint8Array(head.length + rows.length);
	out.set(head);
	out.set(rows, head.length);
	return out;
}

/** An environment map file of `size`-texel faces and `levels` levels, as `assets env` writes one. */
function environmentMap(size: number, levels: number, format: 97 | 123): Uint8Array {
	const texel = format === 97 ? 8 : 4;
	const sh = Array.from({ length: 27 }, (_, k) => (k % 3 === 0 ? 0.5 : 0.25) / (1 + k));
	const value = encoder.encode(`${JSON.stringify({ sh })}\0`);
	const key = encoder.encode('null3d.environment\0');
	const entry = key.length + value.length;
	const kvd = 4 + entry + ((4 - (entry % 4)) % 4);
	const index = 80 + 24 * levels;
	const sizes = Array.from({ length: levels }, (_, level) => 6 * (size >> level) ** 2 * texel);
	const total = index + kvd + sizes.reduce((sum, bytes) => sum + bytes, 0);
	const out = new Uint8Array(total);
	const view = new DataView(out.buffer);
	out.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]);
	view.setUint32(12, format, true);
	view.setUint32(16, format === 97 ? 2 : 4, true);
	view.setUint32(20, size, true);
	view.setUint32(24, size, true);
	view.setUint32(36, 6, true);
	view.setUint32(40, levels, true);
	view.setUint32(56, index, true);
	view.setUint32(60, kvd, true);
	view.setUint32(index, entry, true);
	out.set(key, index + 4);
	out.set(value, index + 4 + key.length);
	let at = index + kvd;
	for (let level = 0; level < levels; level++) {
		const bytes = sizes[level] as number;
		view.setBigUint64(80 + 24 * level, BigInt(at), true);
		view.setBigUint64(88 + 24 * level, BigInt(bytes), true);
		view.setBigUint64(96 + 24 * level, BigInt(bytes), true);
		for (let k = 0; k < bytes; k++) out[at + k] = (k * 7 + level) & 0xff;
		at += bytes;
	}
	return out;
}

/** A Truevision TGA file of 4 x 3 pixels, of `type` and `bits`, with a color map for type 1 and 9. */
function tga(type: 1 | 2 | 3 | 9 | 10 | 11, bits: 8 | 16 | 24 | 32): Uint8Array {
	const [width, height] = [4, 3];
	const mapped = type === 1 || type === 9;
	const runs = type >= 9;
	const pixel = bits / 8;
	const map = mapped ? Array.from({ length: 4 * 3 }, (_, k) => (k * 50) & 0xff) : [];
	const values = (x: number, y: number) =>
		mapped
			? [(x + y) % 4]
			: Array.from({ length: pixel }, (_, c) => (x * 60 + y * 40 + c * 20) & 0xff);
	const body: number[] = [];
	for (let y = 0; y < height; y++) {
		if (!runs) {
			for (let x = 0; x < width; x++) body.push(...values(x, y));
			continue;
		}
		// One run of the first pixel twice, then a raw packet of the other two.
		body.push(0x81, ...values(0, y), 0x01, ...values(2, y), ...values(3, y));
	}
	const header = [0, mapped ? 1 : 0, type, 0, 0, mapped ? 4 : 0, 0, mapped ? 24 : 0];
	header.push(0, 0, 0, 0, width, 0, height, 0, mapped ? 8 : bits, 0x20);
	return new Uint8Array([...header, ...map, ...body]);
}

/** A PLY file of a quad as two triangles, in `format`. */
function ply(
	format: 'ascii' | 'binary_little_endian' | 'binary_big_endian',
	faces = true,
): Uint8Array {
	const corners = [
		[0, 0, 0, 255, 0, 0],
		[1, 0, 0, 0, 255, 0],
		[1, 1, 0, 0, 0, 255],
		[0, 1, 0, 255, 255, 255],
	];
	const head = [
		'ply',
		`format ${format} 1.0`,
		'element vertex 4',
		'property float x',
		'property float y',
		'property float z',
		'property uchar red',
		'property uchar green',
		'property uchar blue',
		...(faces ? ['element face 2', 'property list uchar int vertex_indices'] : []),
		'end_header',
		'',
	].join('\n');
	const triangles = faces
		? [
				[0, 1, 2],
				[0, 2, 3],
			]
		: [];
	if (format === 'ascii') {
		const lines = [
			...corners.map((corner) => corner.join(' ')),
			...triangles.map((triangle) => `3 ${triangle.join(' ')}`),
		];
		return encoder.encode(`${head}${lines.join('\n')}\n`);
	}
	const little = format === 'binary_little_endian';
	const body = new DataView(new ArrayBuffer(corners.length * 15 + triangles.length * 13));
	let at = 0;
	for (const corner of corners) {
		for (let k = 0; k < 3; k++, at += 4) body.setFloat32(at, corner[k] as number, little);
		for (let k = 3; k < 6; k++) body.setUint8(at++, corner[k] as number);
	}
	for (const triangle of triangles) {
		body.setUint8(at++, 3);
		for (const index of triangle) {
			body.setInt32(at, index, little);
			at += 4;
		}
	}
	const head8 = encoder.encode(head);
	const out = new Uint8Array(head8.length + body.byteLength);
	out.set(head8);
	out.set(new Uint8Array(body.buffer), head8.length);
	return out;
}

/** A binary STL file of a tetrahedron, with the VisCAM colors of its faces when `colors` is set. */
function stlBinary(colors: boolean): Uint8Array {
	const points = [
		[0, 0, 0],
		[1, 0, 0],
		[0, 1, 0],
		[0, 0, 1],
	];
	const faces = [
		[0, 2, 1],
		[0, 1, 3],
		[0, 3, 2],
		[1, 2, 3],
	];
	const view = new DataView(new ArrayBuffer(84 + faces.length * 50));
	view.setUint32(80, faces.length, true);
	faces.forEach((face, f) => {
		const at = 84 + f * 50;
		face.forEach((corner, c) => {
			for (let k = 0; k < 3; k++)
				view.setFloat32(at + 12 + c * 12 + k * 4, (points[corner] as number[])[k] as number, true);
		});
		view.setUint16(at + 48, colors ? 0x8000 | (f * 7) | ((31 - f) << 10) : 0, true);
	});
	return new Uint8Array(view.buffer);
}

/** A text STL file of one triangle in a named solid. */
const STL_TEXT = `solid seed
  facet normal 0 0 1
    outer loop
      vertex 0 0 0
      vertex 1 0 0
      vertex 0 1 0
    endloop
  endfacet
endsolid seed
`;

/** A small OBJ file of a quad with texture coordinates and normals. */
const OBJ = `# seed
o quad
v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
vt 0 0
vt 1 0
vt 1 1
vt 0 1
vn 0 0 1
f 1/1/1 2/2/1 3/3/1
f 1/1/1 3/3/1 4/4/1
`;

/** A `.cube` table of 2 texels a side, with a title and a domain. */
const CUBE = `TITLE "seed"
LUT_3D_SIZE 2
DOMAIN_MIN 0 0 0
DOMAIN_MAX 1 1 1
0 0 0
1 0 0
0 1 0
1 1 0
0 0 1
1 0 1
0 1 1
1 1 1
`;

/** A `.3dl` table of 2 texels a side, with its input grid and its output depth. */
const THREE_DL = `0 1023
0 0 0
0 0 4095
0 4095 0
0 4095 4095
4095 0 0
4095 0 4095
4095 4095 0
4095 4095 4095
`;

/** An impostor atlas file as `assets impostor` writes one. */
const IMPOSTOR = {
	format: 'null3d-impostor',
	version: 1,
	atlas: { columns: 8, rows: 8, hemisphere: true },
	texels: 64,
	color: 'tree-color.png',
	surface: 'tree-surface.png',
	size: [2, 3],
	room: 1.1,
	depth: 2,
	min: [-1, 0, -1],
	max: [1, 3, 1],
};

/** A recording of a few frames with keys and a pointer, as a replay saves one. */
function recording(): Uint8Array {
	const recorder = new Recorder(7, ['KeyW', 'Space']);
	recorder.beginFrame(0);
	recorder.event(EVENT_KEY_DOWN, 1, 0, 0, 0, 0, 0);
	recorder.beginFrame(1 / 60);
	recorder.event(EVENT_POINTER_MOVE, 0, 1, 3, 0, 120.5, 63.25);
	recorder.beginFrame(2 / 60);
	return recorder.encode({ fixedRate: 60, sketch: '/sketch.ts', data: '{"level":2}' });
}

/** A version 4 SPZ file, whose arrays are zstd streams, from a version 3 file's arrays. */
function spzZstd(legacy: Uint8Array): Uint8Array {
	const raw = new Uint8Array(gunzipSync(legacy));
	const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
	const count = view.getUint32(8, true);
	const sizes = [count * 9, count, count * 3, count * 3, count * 4];
	const streams: Uint8Array[] = [];
	let at = 16;
	for (const size of sizes) {
		streams.push(Bun.zstdCompressSync(raw.subarray(at, at + size)));
		at += size;
	}
	const toc = 32;
	const total = toc + streams.length * 16 + streams.reduce((sum, stream) => sum + stream.length, 0);
	const out = new Uint8Array(total);
	const head = new DataView(out.buffer);
	out.set(raw.subarray(0, 16));
	head.setUint32(4, 4, true);
	out[15] = streams.length;
	head.setUint32(16, toc, true);
	let data = toc + streams.length * 16;
	streams.forEach((stream, k) => {
		head.setBigUint64(toc + k * 16, BigInt(stream.length), true);
		head.setBigUint64(toc + k * 16 + 8, BigInt(sizes[k] as number), true);
		out.set(stream, data);
		data += stream.length;
	});
	return out;
}

/** A splat stream index of a small cloud. */
async function streamIndex(): Promise<Uint8Array> {
	const { chunks } = await chunkSplats(splatCloud(96), { splatsPerChunk: 32 });
	const files = await Promise.all(chunks.map((chunk) => encodeSpz(chunk)));
	const index = {
		format: STREAM_FORMAT,
		version: 1,
		count: 96,
		chunks: chunks.map((chunk, i) => ({
			url: `chunk-${i}.spz`,
			count: chunk.count,
			center: chunk.center,
			radius: chunk.radius,
			bytes: (files[i] as Uint8Array).byteLength,
		})),
	};
	return encoder.encode(JSON.stringify(index, null, 1));
}

/** An entry of the cache of derived data, under the key that the target reads. */
function cacheEntry(): Uint8Array {
	const bytes = encoder.encode('the texels that a transcode made, kept for a later visit');
	const head = entryHead('fuzz/entry', bytes, 4321);
	const out = new Uint8Array(head.length + bytes.length);
	out.set(head);
	out.set(bytes, head.length);
	return out;
}

/** A PNG file of 16-bit gray heights, `width` x `height`, that rise along the rows. */
function grayPng16(width: number, height: number): Uint8Array {
	const rows = new Uint8Array(height * (1 + width * 2));
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const value = (y * width + x) * 4000;
			rows[y * (1 + width * 2) + 1 + x * 2] = value >> 8;
			rows[y * (1 + width * 2) + 2 + x * 2] = value & 0xff;
		}
	const chunk = (type: string, data: Uint8Array) => {
		const out = new Uint8Array(12 + data.length);
		const view = new DataView(out.buffer);
		view.setUint32(0, data.length);
		out.set(encoder.encode(type), 4);
		out.set(data, 8);
		view.setUint32(8 + data.length, Bun.hash.crc32(out.subarray(4, 8 + data.length)));
		return out;
	};
	const header = new Uint8Array(13);
	new DataView(header.buffer).setUint32(0, width);
	new DataView(header.buffer).setUint32(4, height);
	header.set([16, 0, 0, 0, 0], 8);
	const parts = [
		new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', new Uint8Array(deflateSync(rows))),
		chunk('IEND', new Uint8Array(0)),
	];
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

/** Writes every made seed file, and returns their paths. */
export async function writeSeeds(): Promise<string[]> {
	const legacy = await encodeSpz(splatCloud(24));
	const pixels = new Uint8Array(4 * 4 * 4).map((_, k) => (k * 37) & 0xff);
	const seeds: Record<string, Uint8Array | string> = {
		'gltf/arm.glb': armBuilder().glb(),
		'gltf/morph.glb': morphBuilder().glb(),
		'gltf/morph.gltf': morphBuilder().gltf(),
		'gltf-stages/levels.bin': stageFile([
			new Uint32Array([0, 1, 2, 2, 1, 3]),
			new Uint32Array([0, 70000, 2]),
		]),
		'gltf-stages/band.bin': bandFile(
			new Float32Array([0, 0, 0, 1, 1, 0, 0, 1]),
			new Uint32Array([0, 3, 0, 0, 3, 3, 1, 0]),
			new Uint32Array([0, 1, 2, 2, 1, 3]),
		),
		'environment-map/half-float.ktx2': environmentMap(8, 4, 97),
		'environment-map/shared-exponent.ktx2': environmentMap(16, 1, 123),
		'panorama/flat.hdr': radiance(6, 3, false),
		'panorama/runs.hdr': radiance(12, 4, true),
		'environment-source/flat.hdr': radiance(6, 3, false),
		'environment-source/runs.hdr': radiance(12, 4, true),
		'image-headers/header.png': pngHeader(640, 480),
		'image-headers/header.jpg': jpegHeader(320, 200),
		'image-headers/header.webp': webpHeader(128, 64),
		'image-headers/header.avif': avifHeader(256, 128),
		'lut/table.cube': CUBE,
		'lut/table.3dl': THREE_DL,
		'cache-entries/entry.bin': cacheEntry(),
		'recordings/session.bin': recording(),
		'impostor-atlas/atlas.json': JSON.stringify(IMPOSTOR, null, '\t'),
		'spz/legacy.spz': legacy,
		'spz/zstd.spz': spzZstd(legacy),
		'splat-stream-index/index.json': await streamIndex(),
		'ply/ascii.ply': ply('ascii'),
		'ply/little.ply': ply('binary_little_endian'),
		'ply/big-points.ply': ply('binary_big_endian', false),
		'stl/text.stl': STL_TEXT,
		'stl/colors.stl': stlBinary(true),
		'tga/mapped.tga': tga(1, 8),
		'tga/rgb.tga': tga(2, 24),
		'tga/gray.tga': tga(3, 8),
		'tga/mapped-runs.tga': tga(9, 8),
		'tga/rgba-runs.tga': tga(10, 32),
		'tga/rgb16-runs.tga': tga(10, 16),
		'tga/gray-runs.tga': tga(11, 8),
		'height-maps/rgba.png': encodePng({ width: 4, height: 4, data: pixels }),
		'height-maps/gray16.png': grayPng16(4, 4),
		'fbx-obj/quad.obj': OBJ,
	};
	const written: string[] = [];
	for (const [path, content] of Object.entries(seeds)) {
		const file = join(FIXTURES, path);
		mkdirSync(join(file, '..'), { recursive: true });
		writeFileSync(file, typeof content === 'string' ? encoder.encode(content) : content);
		written.push(file);
	}
	return written;
}
