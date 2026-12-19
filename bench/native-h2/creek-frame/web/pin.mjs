// Makes a copy of a record in which the order of the visible instances is fixed.
//
//   node bench/native-h2/creek-frame/web/pin.mjs [--record <folder>]
//
// The culling shader appends each visible instance to a list with an atomic counter. The GPU picks
// the order of the appends, so two runs of one record hold the same instances in another order.
// Where two surfaces lie at the same depth, the later one shows, and the two pictures differ by a
// little. The copy, in <folder>-pinned, writes one Chrome run's lists over the shader's lists. Most
// correct replays of it draw the same picture, and what is left is the work of the driver and the
// GPU. The copy keeps the picture that most Chrome replays agree on, by the rule of missing-draw.mjs.
//
// The copy makes a few calls more than the record: a buffer and an upload for each list before the
// culling pass, and a copy for each list after it. It tells the GPU's choice of order from a fault.
// It replaces what the GPU's culling wrote, so it cannot show a fault of the culling, and the
// copy is marked as a diagnostic. No run is accepted by it.

import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadRecord, replayInChrome, sha256 } from './chrome-replay.mjs';
import { countCalls } from './counts.mjs';
import { agree } from './missing-draw.mjs';
import { needsOf } from './needs.mjs';
import { option, repo, savePng } from './page.mjs';

const VERTEX_AND_STORAGE = 0x20 | 0x80;
const COPY_SRC = 4;
const COPY_DST = 8;

const record = resolve(option('--record', resolve(repo, 'target/native-h2/creek-frame/low')));
const out = `${record}-pinned`;
const { trace, blobs, meta } = loadRecord(record);
const ops = trace
	.trim()
	.split('\n')
	.map((line) => JSON.parse(line));

// The lists are the buffers that a shader writes and the draws read as vertices.
const uploaded = new Set(
	ops.flatMap((op) => (op[0] === 'writeBuffer' || op[0] === 'mapWrite' ? [op[1]] : [])),
);
const lists = ops.filter(
	(op) =>
		op[0] === 'createBuffer' &&
		(op[2].usage & VERTEX_AND_STORAGE) === VERTEX_AND_STORAGE &&
		!uploaded.has(op[1]),
);
const run = await replayInChrome({
	trace,
	blobs,
	places: meta.blobs,
	buffers: lists.map((op) => op[1]),
});

let nextId = Math.max(...ops.map((op) => (typeof op[1] === 'number' ? op[1] : 0))) + 1;
const places = [...meta.blobs];
const parts = [blobs];
let end = blobs.length;
const uploads = [];
const copies = [];
lists.forEach((list, i) => {
	const content = run.contents[i];
	const id = nextId++;
	const descriptor = { label: 'pinned order', size: content.length, usage: COPY_SRC | COPY_DST };
	uploads.push(['createBuffer', id, descriptor, list[3]], ['writeBuffer', id, 0, places.length]);
	copies.push([{ $: id }, 0, { $: list[1] }, 0, content.length]);
	places.push([end, content.length]);
	parts.push(content);
	end += content.length;
	list[2].usage |= COPY_DST;
});

const computePasses = new Map(
	ops.flatMap((op) => (op[0] === 'beginComputePass' ? [[op[1], op[2]]] : [])),
);
const pinned = ops.flatMap((op) => {
	if (op[0] === 'beginComputePass') return [...uploads, op];
	const encoder = op[0] === 'end' ? computePasses.get(op[1]) : undefined;
	return encoder ? [op, ...copies.map((copy) => ['copyBufferToBuffer', encoder, ...copy])] : [op];
});
// The last frame starts after the present before the final one, or at the start for one frame.
// The added calls can sit inside that frame, so the boundary and counts come from the pinned trace.
const presents = pinned.flatMap((op, index) => (op[0] === 'present' ? [index] : []));
const frameStart = presents.length > 1 ? presents.at(-2) + 1 : 0;

const pinnedTrace = `${pinned.map((op) => JSON.stringify(op)).join('\n')}\n`;
const pinnedBlobs = Buffer.concat(parts);
let picture;
const drawInChrome = async () => {
	const drawn = await replayInChrome({ trace: pinnedTrace, blobs: pinnedBlobs, places });
	if (drawn.errors.length) throw new Error(drawn.errors.join('\n'));
	picture = drawn.picture;
	return picture.bytes;
};
const [{ agreed, seen }] = await agree([drawInChrome]);
if (!agreed) throw new Error(`${seen.length} different pictures, and too few replays agree on one`);
picture = { ...picture, bytes: agreed };
mkdirSync(out, { recursive: true });
writeFileSync(resolve(out, 'trace.jsonl'), pinnedTrace);
writeFileSync(resolve(out, 'blobs.bin'), pinnedBlobs);
savePng(resolve(out, 'web.png'), picture.width, picture.height, picture.bytes);
writeFileSync(
	resolve(out, 'meta.json'),
	JSON.stringify({
		...meta,
		blobs: places,
		diagnostic: true,
		frameStart,
		counts: { all: countCalls(pinned), frame: countCalls(pinned.slice(frameStart)) },
		needs: needsOf(pinned),
		sha256: {
			trace: sha256(pinnedTrace),
			blobs: sha256(pinnedBlobs),
			picture: sha256(picture.bytes),
		},
	}),
);
console.log(`${lists.length} lists pinned, picture ${sha256(picture.bytes)}, in ${out}`);
