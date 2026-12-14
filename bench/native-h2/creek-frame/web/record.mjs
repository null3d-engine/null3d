// Records the Creek showcase in Chrome, from the request for the GPU device to the last frame of
// a held page, and packs the record for a replay in native code. recorder.js keeps the calls.
//
//   node bench/native-h2/creek-frame/web/record.mjs [options]
//
// Options:
//   --out <folder>      Where the record goes. Default target/native-h2/creek-frame/<label>.
//   --label <text>      The record's name. Default "low".
//   --query <text>      The page's address switches. The default is in `defaultQuery` below.
//   --width, --height   The canvas in pixels. Default 960 by 540.
//
// It needs this checkout's dev server over plain HTTP:
//   bun tools/build-wasm.ts --pages-only && bun tools/shaders.ts
//   NULL3D_HTTPS=0 NULL3D_PORT=5193 bun run dev
//
// The record is a folder:
//   trace.jsonl   one call to a line, a JSON array with the call's name first
//   blobs.bin     the upload bytes, end to end
//   meta.json     the place of each blob, the frame's first line, the counts and the page's state
//   web.png       the canvas after the last frame, as the GPU held it

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { countCalls } from './counts.mjs';
import { needsOf } from './needs.mjs';
import { adapterProfile, launch, option, readBytes, repo, savePng } from './page.mjs';

const base = process.env.NULL3D_BASE_URL ?? 'http://localhost:5193';
const defaultQuery =
	'demo=creek&ui=off&preset=low&hold=1&gpu=webgpu&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off';
const label = option('--label', 'low');
const query = option('--query', defaultQuery);
const out = resolve(option('--out', resolve(repo, 'target/native-h2/creek-frame', label)));
const width = Number(option('--width', '960'));
const height = Number(option('--height', '540'));

const { browser, page, logs } = await launch(width, height);
try {
	await page.addInitScript(`globalThis.__recorderProfile = ${JSON.stringify(adapterProfile)};`);
	await page.addInitScript({ path: new URL('recorder.js', import.meta.url).pathname });
	const url = `${base}/examples/index.html?${query}`;
	await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });

	// A held page stops drawing once its frame is whole, so the record ends when no frame comes.
	const QUIET_MS = 6000;
	const deadline = Date.now() + 300_000;
	let status;
	do {
		await page.waitForTimeout(1000);
		status = await page.evaluate(() => globalThis.__recorder?.status());
		console.log(JSON.stringify(status));
		if (Date.now() > deadline) throw new Error(`the page did not settle: ${logs.join('\n')}`);
	} while (!status?.presents || status.idleMs < QUIET_MS);

	const taken = await page.evaluate(() => globalThis.__recorder.take());
	if (taken.problems.length)
		throw new Error(`the record is not whole:\n${taken.problems.join('\n')}`);
	const text = await page.evaluate(() => globalThis.__recorderParts.ops);
	const all = text.split('\n').map((line) => JSON.parse(line));
	const blobs = await readBytes(page, '__recorderParts.blobs', taken.blobBytes);
	const [picture] = await readBytes(page, '[__recorderParts.picture]', [width * height * 4]);
	const engine = await page.evaluate(() => {
		const { mode, capabilities } = globalThis.__null3dEngine ?? {};
		return JSON.parse(JSON.stringify({ mode, capabilities }));
	});

	const packed = pack(all, blobs);
	mkdirSync(out, { recursive: true });
	const trace = `${packed.ops.map((op) => JSON.stringify(op)).join('\n')}\n`;
	writeFileSync(resolve(out, 'trace.jsonl'), trace);
	writeFileSync(resolve(out, 'blobs.bin'), packed.bytes);
	const rgba = taken.format === 'bgra8unorm' ? swapRedBlue(picture) : picture;
	savePng(resolve(out, 'web.png'), taken.width, taken.height, rgba);
	const meta = {
		url,
		browser: browser.version(),
		canvas: { width: taken.width, height: taken.height, format: taken.format },
		frames: packed.ops.filter((op) => op[0] === 'present').length,
		frameStart: packed.frameStart,
		blobs: packed.places,
		counts: {
			all: countCalls(packed.ops),
			frame: countCalls(packed.ops.slice(packed.frameStart)),
		},
		sha256: {
			trace: sha256(trace),
			blobs: sha256(packed.bytes),
			picture: sha256(rgba),
		},
		needs: needsOf(packed.ops),
		engine,
	};
	writeFileSync(resolve(out, 'meta.json'), JSON.stringify(meta));
	const { blobs: _, engine: __, ...shown } = meta;
	console.log(JSON.stringify(shown, null, '\t'));
	console.log(`trace ${trace.length} bytes, blobs ${packed.bytes.length} bytes, in ${out}`);
} finally {
	await browser.close();
}

function sha256(data) {
	return createHash('sha256').update(data).digest('hex');
}

function swapRedBlue(pixels) {
	const swapped = Uint8Array.from(pixels);
	for (let i = 0; i < swapped.length; i += 4) {
		swapped[i] = pixels[i + 2];
		swapped[i + 2] = pixels[i];
	}
	return swapped;
}

/**
 * Keeps the calls on the canvas's own device, cuts each mapped write to the bytes that a copy
 * reads, and stores equal blobs once.
 */
function pack(all, blobs) {
	const canvasDevice = all.find((op) => op[0] === 'configure')[1].device.$;
	const lastDevice = all.filter((op) => op[0] === 'configure').at(-1)[1].device.$;
	if (canvasDevice !== lastDevice) throw new Error('the canvas moved to another device');

	// An object belongs to the device that made it, or to its parent's.
	const owner = new Map();
	const DEVICE_AT = { createBuffer: 3, getBindGroupLayout: 2, createView: 2 };
	const PARENT_AT = { beginRenderPass: 2, beginComputePass: 2, finish: 2 };
	const deviceOf = (op) => {
		const [name, first] = op;
		if (name === 'device') return first;
		if (name === 'configure' || name === 'canvasTexture' || name === 'present') return canvasDevice;
		if (name === 'writeTexture') return owner.get(first.texture.$);
		if (name === 'submit') return owner.get(first[0]) ?? canvasDevice;
		const at = DEVICE_AT[name] ?? PARENT_AT[name];
		if (at) return owner.get(op[at]);
		return name.startsWith('create') ? op[3] : owner.get(first);
	};
	const ops = [];
	for (const op of all) {
		const device = deviceOf(op);
		const makes =
			/^(create|begin(Render|Compute)Pass$|getBindGroupLayout|finish|device|canvasTexture)/;
		if (makes.test(op[0])) owner.set(op[1], device);
		if (device === undefined) throw new Error(`no device for ${JSON.stringify(op).slice(0, 200)}`);
		if (device === canvasDevice) ops.push(op);
	}

	trimMappedWrites(ops, blobs);

	const parts = [];
	const places = [];
	const known = new Map();
	let end = 0;
	const store = (bytes) => {
		const hash = sha256(bytes);
		let index = known.get(hash);
		if (index === undefined) {
			index = places.length;
			known.set(hash, index);
			places.push([end, bytes.byteLength]);
			parts.push(bytes);
			// Each blob starts on a word, which the native copies need.
			const pad = (4 - (bytes.byteLength % 4)) % 4;
			if (pad) parts.push(new Uint8Array(pad));
			end += bytes.byteLength + pad;
		}
		return index;
	};
	for (const op of ops) {
		if (op[0] === 'writeBuffer') op[3] = store(blobs[op[3]]);
		if (op[0] === 'writeTexture') op[2] = store(blobs[op[2]]);
		if (op[0] === 'mapWrite') op[2] = op[2].map(([offset, bytes]) => [offset, store(bytes)]);
	}

	const presents = ops.flatMap((op, i) => (op[0] === 'present' ? [i] : []));
	const frameStart = presents.length > 1 ? presents.at(-2) + 1 : 0;
	// Calls after the last frame change nothing in it.
	ops.length = presents.at(-1) + 1;
	return { ops, places, frameStart, bytes: Buffer.concat(parts) };
}

/** Replaces each mapped write's blob indices with the bytes that copies out of the buffer read. */
function trimMappedWrites(ops, blobs) {
	const open = new Map();
	for (const op of ops) {
		if (op[0] === 'mapWrite') {
			open.set(op[1], op);
			op.ranges = [];
		}
		if (op[0] === 'copyBufferToBuffer') {
			const write = open.get(op[2].$);
			// The call has two forms: with both offsets, or with neither.
			const whole = typeof op[3] === 'object';
			if (write && whole) throw new Error('a copy of a whole mapped buffer');
			if (write) write.ranges.push([op[3], op[3] + op[6]]);
		}
		if (op[0] === 'copyBufferToTexture' && open.has(op[2].buffer.$))
			open.get(op[2].buffer.$).whole = true;
	}
	for (const op of ops) {
		if (op[0] !== 'mapWrite') continue;
		const copied = op.ranges.sort((a, b) => a[0] - b[0]);
		const merged = [];
		for (const [from, to] of copied) {
			const last = merged.at(-1);
			if (last && from <= last[1]) last[1] = Math.max(last[1], to);
			else merged.push([from, to]);
		}
		op[2] = op[2].flatMap(([offset, blob]) => {
			const bytes = blobs[blob];
			if (op.whole) return [[offset, bytes]];
			return merged
				.map(([from, to]) => [Math.max(from, offset), Math.min(to, offset + bytes.byteLength)])
				.filter(([from, to]) => from < to)
				.map(([from, to]) => [from, bytes.subarray(from - offset, to - offset)]);
		});
	}
}
