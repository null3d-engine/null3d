// Replays a record in Chrome and compares its picture with the recorded one.
//
//   node bench/native-h2/creek-frame/web/replay.mjs [--record <folder>] [--passes]
//
// With --passes it writes what each render pass stored, as passes-web.bin and passes-web.json
// beside the record.

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadRecord, replayInChrome, sha256 } from './chrome-replay.mjs';
import { compare, describe } from './compare.mjs';
import { loadPng, option, repo, savePng } from './page.mjs';
import { orderForPasses } from './passes.mjs';

const record = resolve(option('--record', resolve(repo, 'target/native-h2/creek-frame/low')));
const passes = process.argv.includes('--passes');
const { trace, blobs, meta } = loadRecord(record);
const result = await replayInChrome({
	trace: passes ? orderForPasses(trace) : trace,
	blobs,
	places: meta.blobs,
	passes,
});
const { width, height, bytes } = result.picture;
console.log(`validation errors: ${result.errors.length}`);
for (const error of result.errors.slice(0, 5)) console.log(error);
const hash = sha256(bytes);
console.log(`picture ${hash}${hash === meta.sha256.picture ? ', the recorded bytes' : ''}`);
savePng(resolve(record, 'web-replay.png'), width, height, bytes);
const reference = loadPng(resolve(record, 'web.png')).rgb;
console.log(describe(compare(reference, loadPng(resolve(record, 'web-replay.png')).rgb)));
if (passes) {
	const list = result.written.map(({ bytes: _, ...target }) => target);
	writeFileSync(
		resolve(record, 'passes-web.bin'),
		Buffer.concat(result.written.map((target) => target.bytes)),
	);
	writeFileSync(resolve(record, 'passes-web.json'), JSON.stringify(list));
}
if (result.errors.length) process.exitCode = 1;
