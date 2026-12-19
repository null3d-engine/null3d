// Replays a pinned record, whole or without one draw, for the checks that need a wrong picture.
//
// A GPU can draw one record in a few slightly different ways, and the timing of the machine decides
// which of them a replay shows. One replay is therefore no proof. A picture counts only when most
// of a fixed number of replays give it byte for byte, and the replays run one after another, because
// a busy GPU varies more. When too few agree there is no picture, and the check fails.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { readRecord, writeChanged } from './broken.mjs';
import { compare, judge } from './compare.mjs';
import { repo } from './page.mjs';

const target = resolve(repo, 'target/native-h2/creek-frame');

/** The rule of a check: the number of replays, and how many must be byte-identical. */
export const RULE = { replays: 7, identical: 4 };

/** The levels that a pixel must change by before the change counts as visible. */
const VISIBLE = 16;

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Calls `replay` for RGBA bytes until every replay of the rule is done, or with `stopEarly` until
 * enough agree. Gives the agreed bytes, or null, and every picture seen with its count.
 */
export async function agree(replay, { replays, identical, stopEarly = false } = RULE) {
	const seen = new Map();
	let agreed = null;
	for (let i = 0; i < replays && !(stopEarly && agreed); i++) {
		const rgba = await replay();
		const hash = sha256(rgba);
		const entry = seen.get(hash) ?? { rgbaSha256: hash, count: 0, rgba };
		seen.set(hash, entry);
		if (++entry.count >= identical) agreed ??= entry.rgba;
	}
	return { agreed, seen: [...seen.values()].sort((a, b) => b.count - a.count) };
}

/** Replays a record folder once on this computer's player. */
function replayOnce(folder) {
	rmSync(resolve(folder, 'native.rgba'), { force: true });
	const run = spawnSync(resolve(target, 'creek-frame'), [folder, folder], { encoding: 'utf8' });
	const text = run.stdout + run.stderr;
	const line = (pattern) =>
		text
			.split('\n')
			.find((each) => pattern.test(each))
			?.slice(0, 200) ?? null;
	const stopped = line(/^FAILED/);
	if (stopped) throw new Error(`the replay of ${folder} stopped: ${stopped}`);
	const errors = /^validation errors: (\d+)/.exec(line(/^validation errors:/) ?? '');
	return {
		rgba: readFileSync(resolve(folder, 'native.rgba')),
		validationErrors: errors ? Number(errors[1]) : null,
		counts: line(/^calls:/),
	};
}

/** How far a picture is from the reference: pixels that change, visible pixels, and the verdict. */
export function figures(reference, rgba) {
	const { width, height } = reference;
	const picture = { width, height, rgb: rgba.filter((_, i) => i % 4 !== 3) };
	const { worst, max } = compare(reference, picture);
	const past = (limit) => worst.reduce((count, value) => count + (value > limit ? 1 : 0), 0);
	const { passed, text } = judge(reference, picture);
	return { changed: past(0), clear: past(VISIBLE), max, passed, verdict: text };
}

/**
 * Opens a pinned record for replays. The function that it gives replays the record by `rule`,
 * without the draw at a trace line, or whole when there is no line.
 */
export function openRecord(record, reference, work) {
	const parts = readRecord(record);
	const folder = resolve(target, work);
	const replay = async (line, rule = RULE) => {
		writeChanged(record, folder, { ops: parts.ops.filter((_, i) => i !== line - 1) });
		const runs = [];
		const { agreed, seen } = await agree(() => {
			const run = replayOnce(folder);
			runs.push(run);
			return run.rgba;
		}, rule);
		rmSync(folder, { recursive: true, force: true });
		const distinct = (name) => [...new Set(runs.map((run) => run[name]))];
		return {
			agreed: agreed && { rgbaSha256: sha256(agreed), ...figures(reference, agreed) },
			replays: runs.length,
			validationErrors: distinct('validationErrors'),
			counts: distinct('counts'),
			seen: seen.map(({ rgba, ...entry }) => ({ ...entry, ...figures(reference, rgba) })),
		};
	};
	return { ops: parts.ops, replay };
}

/**
 * The smallest missing draw that the check refuses: the fewest changed pixels among the refused
 * draws that change at least one pixel visibly. `smaller` holds the visible draws below it, all of
 * which pass.
 */
export function smallestRefused(draws) {
	const visible = draws.filter((draw) => draw.clear > 0).sort((a, b) => a.changed - b.changed);
	const at = visible.findIndex((draw) => !draw.passed);
	return { smallest: visible[at], smaller: visible.slice(0, at), visible };
}
