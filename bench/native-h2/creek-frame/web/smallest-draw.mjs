// Finds how small a missing draw the picture check can see. It replays a record without each of its
// draws in turn on this computer, and judges each picture that changes.
//
//   node bench/native-h2/creek-frame/web/smallest-draw.mjs [--record <folder>] [--keep-scan]
//
// The record must be a pinned copy from pin.mjs, so that the order of the instances is fixed. The
// first scan replays each draw's absence once. One replay can show one of the GPU's rarer pictures
// of the frame, so each draw with a visible change is then replayed until two pictures agree byte
// for byte, and the table takes its figures from that picture. --keep-scan takes the scan from the
// draws.json of an earlier run on the same record.
//
// It writes draws.json beside the record: for each draw its line in the trace, its call, its pass,
// the pixels that change and the check's verdict.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { CONFIRMED, figures, openRecord, smallestRefused } from './missing-draw.mjs';
import { loadPng, option, repo } from './page.mjs';

const target = resolve(repo, 'target/native-h2/creek-frame');
const record = resolve(option('--record', resolve(target, 'low-pinned')));
const table = resolve(record, 'draws.json');
const reference = loadPng(resolve(record, 'web.png'));
const { ops, replay } = openRecord(record, reference, 'smallest-draw');
const save = (draws) => writeFileSync(table, JSON.stringify(draws, null, '\t'));

/** Replays the record once without each draw, in one process. */
async function scan() {
	const labels = new Map();
	const passes = new Map();
	for (const [name, id, , descriptor] of ops) {
		if (name !== 'beginRenderPass') continue;
		passes.set(id, passes.size);
		labels.set(id, descriptor?.label ?? '');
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
		const [call, pass] = ops[line - 1];
		const draw = { line, call, pass: passes.get(pass), label: labels.get(pass), changed: 0 };
		if (text.endsWith('changes the picture')) {
			const file = resolve(work, `without-${line}.rgba`);
			Object.assign(draw, figures(reference, readFileSync(file)));
			rmSync(file);
		}
		draws.push(draw);
		save(draws);
	}
	rmSync(work, { recursive: true, force: true });
	return draws;
}

const [whole] = await replay([null]);
if (whole.agreed?.changed !== 0)
	throw new Error('most replays of the whole record do not give its web.png byte for byte');
const draws = process.argv.includes('--keep-scan')
	? JSON.parse(readFileSync(table, 'utf8'))
	: await scan();
let unsettled = 0;
for (const draw of draws.filter((each) => each.clear > 0)) {
	const [{ agreed, seen, replays }] = await replay([draw.line], {
		replays: 5,
		identical: CONFIRMED,
		stopEarly: true,
	});
	if (agreed) Object.assign(draw, agreed);
	else unsettled++;
	Object.assign(draw, { replays, identical: seen[0].count });
	if (seen.length > 1) draw.seen = seen;
	save(draws);
}

const { smallest, smaller, visible } = smallestRefused(draws);
console.log(`${draws.length} draws, ${visible.length} change the picture visibly`);
console.log(`the check refuses ${visible.filter((draw) => !draw.passed).length} of those`);
console.log('the smallest that it refuses:', smallest);
console.log(`${smaller.length} smaller visible draws pass, the smallest:`, smaller[0]);
if (unsettled) {
	console.log(`${unsettled} draws have no two replays that agree`);
	process.exitCode = 1;
}
