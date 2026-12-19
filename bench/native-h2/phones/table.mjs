// Writes the table over all phones from their rows, and counts what the phones that pass stand for.
//
//   bun bench/native-h2/phones/table.mjs                 prints the table
//   bun bench/native-h2/phones/table.mjs look --phone <key> --by <who> --verdict <same|different>
//       --text <what the pictures show>                  records the look at a phone's two pictures
//   bun bench/native-h2/phones/table.mjs set-aside --phone <key> --run <run> --by <who> --text <why>
//       sets aside the last failed try of a run, when a mistake of the runner caused it

import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseOptions } from '../runner/lib/cli.mjs';
import { readJson, writeJson } from '../runner/lib/util.mjs';
import { phonesOf } from './phone.mjs';
import { kindOf, LINES, RUNS } from './rules.mjs';

const ROWS = resolve(import.meta.dirname, 'results');
const CLASSES = resolve(import.meta.dirname, 'classes.json');

/** Whether a try counts: a fault of the service does not, nor one that someone set aside. */
const counts = (one) => !one.fault && !one.setAside;
const passed = (one) => Object.values(one.lines).every((line) => line.passed);

/** The hashes of a row's pictures, which a look must name. */
const picturesOf = (row) =>
	Object.fromEntries(
		Object.entries(row.runs)
			.filter(([, run]) => run.pictureSha256)
			.map(([name, run]) => [name, run.pictureSha256]),
	);

/**
 * Whether a phone's row passes the whole list, and if not, why. Every try of the row's commit
 * counts, so a run cannot be repeated until it passes. A look holds for the pictures it saw.
 */
export function rowState(row) {
	const runs = Object.values(row?.runs ?? {});
	if (runs.length === 0) return 'not run';
	const seen = JSON.stringify(row.look?.pictures) === JSON.stringify(picturesOf(row));
	if (row.look?.passed === false && seen) return 'fail';
	const tries = runs.flatMap((run) => [
		run,
		...(run.earlier ?? []).filter((one) => one.commit === run.commit),
	]);
	if (tries.some((one) => counts(one) && !passed(one))) return 'fail';
	if (RUNS.some((run) => !row.runs[run] || !passed(row.runs[run]))) return 'not complete';
	if (new Set(runs.map((run) => run.commit)).size !== 1) return 'apps of two commits';
	return row.look && seen ? 'pass' : 'look open';
}

/** The result of one line in a row: true, false, or undefined when a run for it is missing. */
function lineResult(row, { id, run }) {
	const results = RUNS.filter((one) => kindOf(one) === run).map(
		(one) => row?.runs?.[one]?.lines[id]?.passed,
	);
	if (results.includes(false)) return false;
	return results.includes(undefined) ? undefined : true;
}

const sum = (shares, names) =>
	Number(names.reduce((total, name) => total + shares[name], 0).toFixed(2));

/**
 * What the phones that pass stand for. A phone that the list keeps for a later round stays out until
 * it has a run, and `later` names it, so the figures are those of this round. A brand or an Android version counts only when every phone of
 * it in the set passes, because one good phone says nothing for a cheaper one of the same brand. A
 * share is null until every phone of the set passes, so no figure can hide a class that fails. No
 * source gives brand and version together, so `jointAtLeast` is only the least that both can share.
 */
export function coverage(table, rows) {
	const good = (phone) => rowState(rows[phone.key]) === 'pass';
	const waits = (phone) => phone.later && rowState(rows[phone.key]) === 'not run';
	const listed = phonesOf(table);
	const phones = listed.filter((phone) => !waits(phone));
	const whole = (of) =>
		[...new Set(phones.map(of))].filter((name) =>
			phones.filter((phone) => of(phone) === name).every(good),
		);
	const complete = phones.every(good);
	const share = (shares, names) => (complete ? sum(shares, names) : null);
	const brands = whole((phone) => phone.brand);
	const versions = whole((phone) => phone.osVersion.split('.')[0]);
	const ofBrands = share(table.brands.shares, brands);
	const ofVersions = share(table.versions.shares, versions);
	return {
		passing: phones.filter(good).length,
		phones: phones.length,
		later: listed.filter(waits).map((phone) => phone.device),
		openClasses: table.classes
			.filter((group) => !group.phones.every((phone) => waits(phone) || good(phone)))
			.map((group) => group.name),
		brands,
		versions,
		brandShare: ofBrands,
		versionShare: ofVersions,
		jointAtLeast: complete ? Number(Math.max(0, ofBrands + ofVersions - 100).toFixed(2)) : null,
	};
}

const MARKS = { true: 'pass', false: 'FAIL', undefined: '-' };

/** What the rows add up to, in words. */
function summaryOf(table, rows) {
	const all = coverage(table, rows);
	const list = (names) => (names.length > 0 ? names.join(', ') : 'none');
	const lines = [`${all.passing} of ${all.phones} phones pass the whole list.`];
	if (all.later.length > 0)
		lines.push(
			`Not run, because they wait for a later round: ${list(all.later)}.`,
			'So this round alone does not reach the goal.',
		);
	if (all.brandShare === null)
		return [
			...lines,
			`Classes with a phone that does not pass yet: ${all.openClasses.join('; ')}.`,
			`Brands whose phones all pass: ${list(all.brands)}.`,
			`Android versions whose phones all pass: ${list(all.versions)}.`,
			'No share is given before every phone passes.',
		].join('\n');
	return [
		...lines,
		`Their brands hold ${all.brandShare}% of the devices that AppBrain counts, and their Android`,
		`versions ${all.versionShare}% of the devices that Google Play counts. Brand and version`,
		`together hold for at least ${all.jointAtLeast}%.`,
	].join('\n');
}

/** The table over all phones, as Markdown. */
export function tableOf(table, rows) {
	const head = ['Phone', 'Android', 'Class', ...LINES.map((line) => line.name), 'Whole list'];
	const body = phonesOf(table).map((phone) => {
		const row = rows[phone.key];
		return [
			phone.device,
			phone.osVersion,
			phone.class,
			...LINES.map((line) => MARKS[lineResult(row, line)]),
			rowState(row),
		];
	});
	const cells = (values) => `| ${values.join(' | ')} |`;
	return [
		cells(head),
		cells(head.map(() => '---')),
		...body.map(cells),
		'',
		summaryOf(table, rows),
	].join('\n');
}

/** A row with a look that names the pictures it saw. */
export const withLook = (row, { by, verdict, text }) => ({
	...row,
	look: { by, passed: verdict === 'same', text, pictures: picturesOf(row) },
});

/** A row whose last try of a run no longer counts, with who decided it and why. */
export function withSetAside(row, run, { by, text }) {
	const last = row.runs?.[run];
	if (!last) throw new Error(`the row has no ${run} run`);
	if (passed(last)) throw new Error(`the ${run} run passed, so there is nothing to set aside`);
	return { ...row, runs: { ...row.runs, [run]: { ...last, setAside: { by, text } } } };
}

function main() {
	const [mode, ...rest] = process.argv.slice(2);
	const table = readJson(CLASSES);
	if (mode === 'look' || mode === 'set-aside') {
		const { options } = parseOptions(rest, {
			values: ['--phone', '--by', '--verdict', '--text', '--run'],
		});
		const path = resolve(ROWS, `${options.phone}.json`);
		const row = readJson(path);
		if (!row) throw new Error(`no row for ${options.phone}`);
		if (!options.by || !options.text) throw new Error(`${mode} needs --by and --text`);
		if (mode === 'look' && !['same', 'different'].includes(options.verdict))
			throw new Error('a look needs --verdict same or different');
		writeJson(
			path,
			mode === 'look' ? withLook(row, options) : withSetAside(row, options.run, options),
		);
		return;
	}
	const rows = Object.fromEntries(
		(existsSync(ROWS) ? readdirSync(ROWS) : [])
			.filter((name) => name.endsWith('.json'))
			.map((name) => [name.slice(0, -5), readJson(resolve(ROWS, name))]),
	);
	console.log(tableOf(table, rows));
}

if (import.meta.main) main();
