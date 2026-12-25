// Reorders a record so that a replay may submit each render pass by itself and read its targets.
//
//   node bench/native-h2/creek-frame/web/passes.mjs --record <folder>   writes trace-passes.jsonl
//
// The queue carries out an upload before the commands of the next submit, even when the page
// recorded some of those commands first. A replay that submits each pass early would draw without
// those uploads. So the calls that make objects and upload bytes move ahead of the encoder calls
// of the same submit. That changes no result.

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { option } from './page.mjs';

const AHEAD =
	/^(device|configure|create(?!CommandEncoder|RenderBundleEncoder)|getBindGroupLayout|canvasTexture|write|mapWrite)/;

export function orderForPasses(trace) {
	const ahead = [];
	const behind = [];
	const out = [];
	for (const line of trace.split('\n')) {
		if (!line) continue;
		const name = line.slice(2, line.indexOf('"', 2));
		(AHEAD.test(name) ? ahead : behind).push(line);
		if (name === 'submit') out.push(...ahead.splice(0), ...behind.splice(0));
	}
	out.push(...ahead, ...behind);
	return `${out.join('\n')}\n`;
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
	const record = resolve(option('--record'));
	const trace = readFileSync(resolve(record, 'trace.jsonl'), 'utf8');
	writeFileSync(resolve(record, 'trace-passes.jsonl'), orderForPasses(trace));
}
