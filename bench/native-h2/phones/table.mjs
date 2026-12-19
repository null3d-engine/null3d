// Writes the table over all phones from their rows, and counts what the phones that pass stand for.
//
//   bun bench/native-h2/phones/table.mjs                 prints the table
//   bun bench/native-h2/phones/table.mjs look --phone <key>
//       lists the pictures that need a look, each with its file and the accepted picture beside it
//   bun bench/native-h2/phones/table.mjs look --phone <key> --by <who> --verdict <same|different>
//       --saw <name,name,...> --text <what they show>    records the look, which names each picture
//   bun bench/native-h2/phones/table.mjs set-aside --phone <key> --run <run> --by <who> --text <why>
//       sets aside the last failed try of a run, when a mistake of the runner caused it

import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { listOption, parseOptions } from '../runner/lib/cli.mjs';
import { readJson, writeJson } from '../runner/lib/util.mjs';
import { phonesOf, pictureFile } from './phone.mjs';
import { kindOf, LINES, RUNS } from './rules.mjs';

const ROWS = resolve(import.meta.dirname, 'results');
const WEB_RESULTS = resolve(import.meta.dirname, '../creek-frame/results');
const CLASSES = resolve(import.meta.dirname, 'classes.json');

/** The most tries of one run and commit that may be excused, once its session is open. */
const EXCUSED_MOST = 2;
/** The tries without a session after which the stand-in of a phone takes its place. */
const CLOSED_TRIES = 3;

/** Whether a try counts: a fault of the service does not, nor one that someone set aside. */
const counts = (one) => !one.fault && !one.setAside;
const passed = (one) => Object.values(one.lines).every((line) => line.passed);

/** The hashes of a row's pictures by name, which a look must cover. */
export const picturesOf = (row) =>
	Object.assign({}, ...RUNS.map((run) => row.runs[run]?.pictures ?? {}));

/** The pictures of a row that its look did not see, by name. */
const unseenIn = (row) =>
	Object.entries(picturesOf(row))
		.filter(([name, hash]) => row.look?.pictures[name] !== hash)
		.map(([name]) => name);

/** Every try of a run, the last one first. */
const triesOf = (run) => [run, ...(run.earlier ?? [])];

/** Each try of a row that does not count, with its run, its reason, and what the try itself said. */
export function excusedIn(row) {
	return Object.entries(row?.runs ?? {}).flatMap(([name, run]) =>
		triesOf(run)
			.filter((one) => !counts(one))
			.map((one) => ({
				run: name,
				commit: one.commit,
				opened: one.session !== null,
				why: one.setAside ? `set aside by ${one.setAside.by}: ${one.setAside.text}` : one.fault,
				said: one.setAside && Object.values(one.lines).find((line) => !line.passed)?.text,
			})),
	);
}

/** Whether a phone never opened, in as many tries as its stand-in waits for. */
export function neverOpened(row) {
	const tries = Object.values(row?.runs ?? {}).flatMap(triesOf);
	return tries.length >= CLOSED_TRIES && tries.every((one) => one.session === null);
}

/**
 * Whether a phone's row passes the whole list, and if not, why. Every try of the row's commit
 * counts, so a run cannot be repeated until it passes. A look holds for the pictures it saw.
 */
export function rowState(row) {
	const runs = Object.values(row?.runs ?? {});
	if (runs.length === 0) return 'not run';
	const seen = unseenIn(row).length === 0;
	if (row.look?.passed === false && seen) return 'fail';
	const tries = runs.flatMap((run) => triesOf(run).filter((one) => one.commit === run.commit));
	if (tries.some((one) => counts(one) && !passed(one))) return 'fail';
	const excused = excusedIn(row).filter((one) => one.opened);
	const tooMany = Object.entries(row.runs).some(
		([name, { commit }]) =>
			excused.filter((one) => one.run === name && one.commit === commit).length > EXCUSED_MOST,
	);
	if (tooMany) return 'too many excused tries';
	if (RUNS.some((run) => !row.runs[run] || !passed(row.runs[run]))) return 'not complete';
	if (new Set(runs.map((run) => run.commit)).size !== 1) return 'apps of two commits';
	return row.look && seen ? 'pass' : 'look open';
}

/** The result of one line in a row: true, false, 'excused', or undefined when a run for it is missing. */
function lineResult(row, { id, run }) {
	const results = RUNS.filter((one) => kindOf(one) === run).map((one) => {
		const last = row?.runs?.[one];
		return last && (counts(last) ? last.lines[id]?.passed : 'excused');
	});
	if (results.includes(false)) return false;
	if (results.includes('excused')) return 'excused';
	return results.includes(undefined) ? undefined : true;
}

const sum = (shares, names) =>
	Number(names.reduce((total, name) => total + shares[name], 0).toFixed(2));

/**
 * What the phones that pass stand for. A phone that the list keeps for a later round stays out until
 * it has a run, and `later` names it, so the figures are those of this round. A stand-in stays out
 * until its phone never opened, and then takes its place. A brand or an Android version counts only
 * when every phone of it in the set passes, because one good phone says nothing for a cheaper one of the same brand. A
 * share is null until every phone of the set passes, so no figure can hide a class that fails. No
 * source gives brand and version together, so `jointAtLeast` is only the least that both can share.
 */
export function coverage(table, rows) {
	const good = (phone) => rowState(rows[phone.key]) === 'pass';
	const waits = (phone) => phone.later && rowState(rows[phone.key]) === 'not run';
	const listed = phonesOf(table);
	const closed = (phone) => neverOpened(rows[phone.key]);
	const spare = (phone) =>
		phone.standsInFor !== undefined && !closed(listed.find((one) => one.key === phone.standsInFor));
	const phones = listed.filter((phone) => !waits(phone) && !spare(phone) && !closed(phone));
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
		later: listed.filter((phone) => waits(phone) && !spare(phone)).map((phone) => phone.device),
		spares: listed.filter(spare).map((phone) => `${phone.device}, Android ${phone.osVersion}`),
		closed: listed.filter(closed).map((phone) => `${phone.device}, Android ${phone.osVersion}`),
		openClasses: table.classes
			.filter(({ phones: own }) =>
				own.some(({ key }) => phones.some((phone) => phone.key === key && !good(phone))),
			)
			.map((group) => group.name),
		brands,
		versions,
		brandShare: ofBrands,
		versionShare: ofVersions,
		jointAtLeast: complete ? Number(Math.max(0, ofBrands + ofVersions - 100).toFixed(2)) : null,
	};
}

const MARKS = { true: 'pass', false: 'FAIL', excused: 'not judged', undefined: '-' };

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
	if (all.spares.length > 0) lines.push(`Stand-ins that are not in use: ${all.spares.join('; ')}.`);
	if (all.closed.length > 0)
		lines.push(`Never opened, so they count for nothing: ${all.closed.join('; ')}.`);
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

/** Each excused try of the rows with its reason, and each picture that still needs a look. */
function notesOf(table, rows) {
	const notes = phonesOf(table).flatMap((phone) => {
		const row = rows[phone.key];
		const name = `${phone.device}, Android ${phone.osVersion}`;
		const unseen = row ? unseenIn(row) : [];
		return [
			...excusedIn(row).map(
				({ run, why, said }) =>
					`- ${name}, ${run}, excused: ${why}${said ? `. The try itself said: ${said}` : ''}`,
			),
			...(unseen.length > 0 ? [`- ${name}, needs a look: ${unseen.join(', ')}`] : []),
		];
	});
	return notes.length > 0 ? [...notes, ''] : [];
}

/** The table over all phones, as Markdown. */
export function tableOf(table, rows) {
	const names = LINES.map((line) => line.name);
	const head = ['Phone', 'Android', 'Class', ...names, 'Whole list', 'Excused tries'];
	const body = phonesOf(table).map((phone) => {
		const row = rows[phone.key];
		return [
			phone.device,
			phone.osVersion,
			phone.class,
			...LINES.map((line) => MARKS[lineResult(row, line)]),
			rowState(row),
			excusedIn(row).length,
		];
	});
	const cells = (values) => `| ${values.join(' | ')} |`;
	return [
		cells(head),
		cells(head.map(() => '---')),
		...body.map(cells),
		'',
		...notesOf(table, rows),
		summaryOf(table, rows),
	].join('\n');
}

/** A row with a look that names each picture of the row. */
export function withLook(row, { by, verdict, text, saw }) {
	const pictures = picturesOf(row);
	const missed = Object.keys(pictures).filter((name) => !saw.includes(name));
	if (missed.length > 0) throw new Error(`the look does not name ${missed.join(', ')}`);
	return { ...row, look: { by, passed: verdict === 'same', text, pictures } };
}

/** The pictures of a row for a person, each with the file that it lies in and what to hold beside it. */
function sheetOf(row, key) {
	const beside = { picture: 'pixel9-ci.png', scene: 'pixel9-native-creek.png' };
	return Object.keys(picturesOf(row)).map(
		(name) =>
			`${name}: ${pictureFile(key, name)}\n  beside ${resolve(WEB_RESULTS, beside[name] ?? beside.scene)}`,
	);
}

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
			values: ['--phone', '--by', '--verdict', '--text', '--run', '--saw'],
		});
		const path = resolve(ROWS, `${options.phone}.json`);
		const row = readJson(path);
		if (!row) throw new Error(`no row for ${options.phone}`);
		if (mode === 'look' && !options.verdict) {
			console.log(sheetOf(row, options.phone).join('\n'));
			return;
		}
		if (!options.by || !options.text) throw new Error(`${mode} needs --by and --text`);
		if (mode === 'look' && !['same', 'different'].includes(options.verdict))
			throw new Error('a look needs --verdict same or different');
		writeJson(
			path,
			mode === 'look'
				? withLook(row, { ...options, saw: listOption(options.saw ?? '') })
				: withSetAside(row, options.run, options),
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
