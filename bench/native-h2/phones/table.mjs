// Writes the table over all phones from their rows, and counts what the phones that pass stand for.
//
//   bun bench/native-h2/phones/table.mjs                 prints the table
//   bun bench/native-h2/phones/table.mjs look --phone <key> --by <who> --verdict <same|different>
//       --text <what the two pictures show>              records the look at a phone's picture

import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseOptions } from '../runner/lib/cli.mjs';
import { readJson, writeJson } from '../runner/lib/util.mjs';
import { phonesOf } from './phone.mjs';
import { LINES, RUNS } from './rules.mjs';

const ROWS = resolve(import.meta.dirname, 'results');
const CLASSES = resolve(import.meta.dirname, 'classes.json');

/** Whether a phone's row passes the whole list, and if not, why. */
export function rowState(row) {
	const runs = Object.values(row?.runs ?? {});
	if (runs.length === 0) return 'not run';
	const lines = runs.flatMap((run) => Object.values(run.lines));
	if (row.look?.passed === false || lines.some((line) => !line.passed)) return 'fail';
	if (RUNS.some((run) => !row.runs[run])) return 'not complete';
	if (new Set(runs.map((run) => run.commit)).size !== 1) return 'apps of two commits';
	return row.look ? 'pass' : 'look open';
}

const sum = (shares, names) =>
	Number(names.reduce((total, name) => total + shares[name], 0).toFixed(2));

/**
 * The share of the brands and of the Android versions that have a phone that passes, in per cent.
 * No source gives the two together, so `jointAtLeast` is only the least that both can share.
 */
export function coverage(table, rows) {
	const passing = phonesOf(table).filter((phone) => rowState(rows[phone.key]) === 'pass');
	const names = (of) => [...new Set(passing.map(of))];
	const brands = sum(
		table.brands.shares,
		names((phone) => phone.brand),
	);
	const versions = sum(
		table.versions.shares,
		names((phone) => phone.osVersion.split('.')[0]).filter(
			(version) => table.versions.shares[version] !== undefined,
		),
	);
	const jointAtLeast = Number(Math.max(0, brands + versions - 100).toFixed(2));
	return { brands, versions, jointAtLeast };
}

const MARKS = { true: 'pass', false: 'FAIL', undefined: '-' };

/** The table over all phones, as Markdown. */
export function tableOf(table, rows) {
	const head = ['Phone', 'Android', 'Class', ...LINES.map((line) => line.name), 'Whole list'];
	const body = phonesOf(table).map((phone) => {
		const row = rows[phone.key];
		return [
			phone.device,
			phone.osVersion,
			phone.class,
			...LINES.map(({ id, run }) => MARKS[row?.runs?.[run]?.lines[id]?.passed]),
			rowState(row),
		];
	});
	const cells = (values) => `| ${values.join(' | ')} |`;
	const { brands, versions, jointAtLeast } = coverage(table, rows);
	return [
		cells(head),
		cells(head.map(() => '---')),
		...body.map(cells),
		'',
		`The phones that pass stand for brands with ${brands}% and for Android versions with ${versions}%`,
		`of Android devices. Both together hold for at least ${jointAtLeast}%.`,
	].join('\n');
}

function main() {
	const [mode, ...rest] = process.argv.slice(2);
	const table = readJson(CLASSES);
	if (mode === 'look') {
		const { options } = parseOptions(rest, {
			values: ['--phone', '--by', '--verdict', '--text'],
		});
		const path = resolve(ROWS, `${options.phone}.json`);
		const row = readJson(path);
		if (!row) throw new Error(`no row for ${options.phone}`);
		if (!['same', 'different'].includes(options.verdict) || !options.by || !options.text)
			throw new Error('a look needs --by, --verdict same or different, and --text');
		const look = { by: options.by, passed: options.verdict === 'same', text: options.text };
		writeJson(path, { ...row, look: { at: new Date().toISOString(), ...look } });
		return;
	}
	const rows = Object.fromEntries(
		readdirSync(ROWS)
			.filter((name) => name.endsWith('.json'))
			.map((name) => [name.slice(0, -5), readJson(resolve(ROWS, name))]),
	);
	console.log(tableOf(table, rows));
}

if (import.meta.main) main();
