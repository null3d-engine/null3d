// Finds how small a missing draw the picture check can see. It replays a record without each of its
// draws in turn on this computer, and judges each picture that changes.
//
//   node bench/native-h2/creek-frame/web/smallest-draw.mjs [--record <folder>]
//
// The record must be a pinned copy from pin.mjs, whose replays give the same picture each time, so
// that each change comes from the missing draw. It writes draws.json beside the record: for each
// draw its line in the trace, its call, its pass, the pixels that change and the check's verdict.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { compare, judge } from './compare.mjs';
import { loadPng, option, repo } from './page.mjs';

const target = resolve(repo, 'target/native-h2/creek-frame');
const record = resolve(option('--record', resolve(target, 'low-pinned')));
const reference = loadPng(resolve(record, 'web.png'));
const { width, height } = reference;
const lines = readFileSync(resolve(record, 'trace.jsonl'), 'utf8').trim().split('\n');
const labels = new Map();
const passes = new Map();
for (const line of lines) {
	const [name, id, , descriptor] = JSON.parse(line);
	if (name === 'beginRenderPass') {
		passes.set(id, passes.size);
		labels.set(id, descriptor?.label ?? '');
	}
}

const work = resolve(target, 'without');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const run = spawn(resolve(target, 'creek-frame'), [record, work, '--without-each-draw'], {
	stdio: ['ignore', 'pipe', 'inherit'],
});
const draws = [];
for await (const text of createInterface({ input: run.stdout })) {
	const line = Number(/^line (\d+)/.exec(text)?.[1]);
	if (!line) continue;
	const [call, pass] = JSON.parse(lines[line - 1]);
	const draw = { line, call, pass: passes.get(pass), label: labels.get(pass), changed: 0 };
	if (text.endsWith('changes the picture')) {
		const file = resolve(work, `without-${line}.rgba`);
		const rgb = readFileSync(file).filter((_, i) => i % 4 !== 3);
		rmSync(file);
		const picture = { width, height, rgb };
		const { worst, max } = compare(reference, picture);
		const verdict = judge(reference, picture);
		draw.changed = worst.reduce((count, value) => count + (value > 0), 0);
		draw.clear = worst.reduce((count, value) => count + (value > 16), 0);
		draw.max = max;
		draw.passed = verdict.passed;
		draw.verdict = verdict.text;
	}
	draws.push(draw);
	writeFileSync(resolve(record, 'draws.json'), JSON.stringify(draws, null, '\t'));
}
rmSync(work, { recursive: true, force: true });

const visible = draws.filter((draw) => draw.changed > 0).sort((a, b) => a.clear - b.clear);
const refused = visible.filter((draw) => !draw.passed);
const accepted = visible.filter((draw) => draw.passed);
console.log(`${draws.length} draws, ${visible.length} change the picture`);
console.log(`the check refuses ${refused.length} of them and accepts ${accepted.length}`);
console.log('the smallest that it refuses:', refused[0]);
console.log('the largest that it accepts:', accepted.at(-1));
