// Writes the table over all phones from their rows, and counts what the phones that pass stand for.
//
//   bun bench/native-h2/phones/table.mjs                 prints the table
//   bun bench/native-h2/phones/table.mjs look --phone <key>
//       lists the pictures that need a look, each with its file and the accepted picture beside it;
//       --logs <folder> is the folder that phone.mjs had
//   bun bench/native-h2/phones/table.mjs look --phone <key> --by <who> --verdict <same|different>
//       --saw <name,name,...> --text <what they show>    records the look, which names each picture
//   bun bench/native-h2/phones/table.mjs set-aside --phone <key> --run <run> --by <who> --text <why>
//       sets aside the last failed try of a run, when a mistake of the runner caused it

import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { listOption, parseOptions } from '../runner/lib/cli.mjs';
import { readJson, writeJson } from '../runner/lib/util.mjs';
import { LOGS, phonesOf, pictureFile } from './phone.mjs';
import { kindOf, LINES, RUNS, rulesHash } from './rules.mjs';

const ROWS = resolve(import.meta.dirname, 'results');
const WEB_RESULTS = resolve(import.meta.dirname, '../creek-frame/results');
const CLASSES = resolve(import.meta.dirname, 'classes.json');

/**
 * The most tries of one run and commit that may be excused. A try that found no free phone or whose
 * app file the service refused does not count to them, because it says nothing about the app.
 */
const EXCUSED_MOST = 2;
/** The hash of the rules of this tree, which every run of a row must have been judged with. */
const RULES = rulesHash();
/** The tries that found no free phone after which the stand-in of a phone takes its place. */
const CLOSED_TRIES = 3;
/** The least time between two such tries, because a phone that is in use is soon free again. */
const CLOSED_GAP_MS = 3_600_000;

/**
 * The share that the set must exceed, in percent, on each of its two counts: the brands, and the
 * Android versions among those that the engine supports.
 */
const GOAL = 90;

/** Whether a try counts: a fault of the service does not, nor one that someone set aside. */
const counts = (one) => !one.fault && !one.setAside;
/** Whether other rules judged a try than those of this tree. A phone that never opened has no verdict. */
const otherRules = (one) => !one.closed && one.rules !== RULES;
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
				closed: one.closed,
				why: one.setAside ? `set aside by ${one.setAside.by}: ${one.setAside.text}` : one.fault,
				said: one.setAside && Object.values(one.lines).find((line) => !line.passed)?.text,
			})),
	);
}

/**
 * Whether the service never had a phone free, in as many tries as its stand-in waits for. A try
 * counts only some time after the one before. An app that the service refused, or that did not
 * install or start, says nothing about the phone, so it never closes one.
 */
export function neverOpened(row) {
	const tries = Object.values(row?.runs ?? {}).flatMap(triesOf);
	if (tries.some((one) => one.closed !== 'phone')) return false;
	let last = Number.NEGATIVE_INFINITY;
	const apart = tries
		.map((one) => Date.parse(one.at))
		.sort((a, b) => a - b)
		.filter((at) => {
			if (!(at - last >= CLOSED_GAP_MS)) return false;
			last = at;
			return true;
		});
	return apart.length >= CLOSED_TRIES;
}

/**
 * Whether the list marks a phone as one that the service does not give now, and no run has reached it.
 * A phone that ran counts all the same, so the mark cannot hide a failure.
 */
const notOffered = (phone, row) =>
	phone.listed === 'not-now' && (rowState(row) === 'not run' || neverOpened(row));

/** What a row says when its last try of some run did not open a session. */
const CLOSED_STATES = {
	app: 'app does not install or start',
	upload: 'app refused by the service',
	phone: 'not opened by the service',
	unknown: 'not opened by the service',
};

/**
 * Whether a phone's row passes the whole list, and if not, why. Every try of the row's commit
 * counts, so a run cannot be repeated until it passes. A look holds for the pictures it saw. A pass
 * of other rules than those of this tree is no pass, and a failure of other rules stays one.
 */
export function rowState(row) {
	const runs = Object.values(row?.runs ?? {});
	if (runs.length === 0) return 'not run';
	const seen = unseenIn(row).length === 0;
	if (row.look?.passed === false && seen) return 'fail';
	const tries = runs.flatMap((run) => triesOf(run).filter((one) => one.commit === run.commit));
	const bad = tries.filter((one) => counts(one) && !passed(one));
	if (bad.length > 0) return bad.every((one) => one.closed) ? CLOSED_STATES.app : 'fail';
	const excused = excusedIn(row).filter(({ closed }) => !['phone', 'upload'].includes(closed));
	const tooMany = Object.entries(row.runs).some(
		([name, { commit }]) =>
			excused.filter((one) => one.run === name && one.commit === commit).length > EXCUSED_MOST,
	);
	if (tooMany) return 'too many excused tries';
	for (const [kind, state] of Object.entries(CLOSED_STATES))
		if (runs.some((run) => run.closed === kind)) return state;
	if (runs.some(otherRules)) return 'judged with other rules';
	if (RUNS.some((run) => !row.runs[run] || !passed(row.runs[run]))) return 'not complete';
	if (new Set(runs.map((run) => run.commit)).size !== 1) return 'apps of two commits';
	return row.look && seen ? 'pass' : 'look open';
}

/**
 * The result of one line in a row: true, false, 'excused', 'other' for a pass of other rules, or
 * undefined when a run for it is missing.
 */
function lineResult(row, { id, run }) {
	const results = RUNS.filter((one) => kindOf(one) === run).map((one) => {
		const last = row?.runs?.[one];
		if (!last) return undefined;
		if (!counts(last)) return 'excused';
		const good = last.lines[id]?.passed;
		return good && otherRules(last) ? 'other' : good;
	});
	if (results.includes(false)) return false;
	if (results.includes('excused')) return 'excused';
	if (results.includes('other')) return 'other';
	return results.includes(undefined) ? undefined : true;
}

const sum = (shares, names) =>
	Number(names.reduce((total, name) => total + shares[name], 0).toFixed(2));

/**
 * The phones that are too old for a release on a day, because their first sale lies more years back
 * than the rule allows. A first sale of which only the month is known counts from its first day. A
 * phone with an `ageException`, the reason why the owner takes it all the same, is not one of them.
 */
export function tooOld(table, day) {
	const oldest = new Date(day);
	oldest.setUTCFullYear(oldest.getUTCFullYear() - table.age.mostYears);
	return phonesOf(table).filter(
		(phone) => !phone.ageException && Date.parse(phone.firstSold) < oldest.getTime(),
	);
}

/**
 * What the phones that pass stand for. Every phone of the round stays in the count, also one that
 * the service never opened or whose app it refused. A phone that the list keeps for a later round
 * stays out until it has a run, and `later` names it. A stand-in takes the place of its phone once
 * that never opened.
 *
 * A brand or an Android version counts only when every phone of it passes, because one good phone
 * says nothing for a cheaper one of the same brand. A share is null until every phone passes, so no
 * figure can hide a class that fails. Two kinds of phone do not hold the share back, and their brand
 * counts for nothing: one whose stand-in never opened either, and one that the service does not give. No source gives brand and version together, so
 * `jointAtLeast` is only the least that both can share. The list of versions holds only those that the
 * engine supports, so `supportedVersionShare` is the share among the devices that have one of them.
 */
export function coverage(table, rows) {
	const good = (phone) => rowState(rows[phone.key]) === 'pass';
	const waits = (phone) => phone.later && rowState(rows[phone.key]) === 'not run';
	const listed = phonesOf(table);
	const gone = (phone) => notOffered(phone, rows[phone.key]);
	const closed = (phone) => gone(phone) || neverOpened(rows[phone.key]);
	const standIn = (phone) => listed.find((one) => one.standsInFor === phone.key);
	const phones = listed
		.filter((phone) => !phone.standsInFor && !waits(phone))
		.map((phone) => (closed(phone) && standIn(phone)) || phone);
	const left = (phone) => gone(phone) || (phone.standsInFor && closed(phone));
	const needed = phones.filter((phone) => !left(phone));
	const lost = new Set(phones.filter(left).map((phone) => phone.brand));
	const whole = (of) =>
		[...new Set(needed.map(of))].filter((name) =>
			needed.filter((phone) => of(phone) === name).every(good),
		);
	const complete = needed.every(good);
	const share = (shares, names) => (complete ? sum(shares, names) : null);
	const brands = whole((phone) => phone.brand).filter((name) => !lost.has(name));
	const versions = whole((phone) => phone.osVersion.split('.')[0]);
	const ofBrands = share(table.brands.shares, brands);
	const supported = table.versions.shares;
	const ofVersions = share(supported, versions);
	return {
		passing: phones.filter(good).length,
		phones: phones.length,
		later: listed.filter(waits).map((phone) => phone.device),
		spares: listed
			.filter((phone) => phone.standsInFor && !phones.includes(phone))
			.map((phone) => `${phone.device}, Android ${phone.osVersion}`),
		closed: listed
			.filter((phone) => closed(phone) && !gone(phone))
			.map((phone) => `${phone.device}, Android ${phone.osVersion}`),
		gone: listed.filter(gone).map((phone) => `${phone.device}, Android ${phone.osVersion}`),
		brandShareAtMost: sum(table.brands.shares, [
			...new Set(
				listed
					.filter((phone) => !phone.standsInFor && !lost.has(phone.brand))
					.map((phone) => phone.brand),
			),
		]),
		openClasses: table.classes
			.filter(({ id }) => {
				const own = phones.filter((phone) => phone.class === id);
				return own.some((phone) => needed.includes(phone) && !good(phone)) || !own.some(good);
			})
			.map((group) => group.name),
		brands,
		versions,
		brandShare: ofBrands,
		versionShare: ofVersions,
		supportedVersionShare: complete
			? Number(((100 * ofVersions) / sum(supported, Object.keys(supported))).toFixed(1))
			: null,
		jointAtLeast: complete ? Number(Math.max(0, ofBrands + ofVersions - 100).toFixed(2)) : null,
	};
}

const MARKS = {
	true: 'pass',
	false: 'FAIL',
	excused: 'not judged',
	other: 'other rules',
	undefined: '-',
};

/** What the rows add up to, in words. */
function summaryOf(table, rows) {
	const all = coverage(table, rows);
	const list = (names) => (names.length > 0 ? names.join(', ') : 'none');
	const lines = [`${all.passing} of ${all.phones} phones pass the whole list.`];
	const old = tooOld(table, new Date().toISOString().slice(0, 10));
	if (old.length > 0)
		lines.push(
			`Too old for a release today, but still in any shares below: ${list(old.map((phone) => phone.device))}.`,
		);
	if (all.later.length > 0)
		lines.push(
			`Not run, because they wait for a later round: ${list(all.later)}.`,
			'So this round alone does not reach the goal.',
		);
	if (all.spares.length > 0) lines.push(`Stand-ins that are not in use: ${all.spares.join('; ')}.`);
	if (all.closed.length > 0) lines.push(`Never opened by the service: ${all.closed.join('; ')}.`);
	if (all.gone.length > 0) lines.push(`Not given by the service now: ${all.gone.join('; ')}.`);
	if (all.brandShareAtMost <= GOAL)
		lines.push(
			'Also when every other phone of the list passes, later phones included, the brands stay under the goal.',
		);
	if (all.openClasses.length > 0)
		lines.push(`Classes with a phone that does not pass: ${all.openClasses.join('; ')}.`);
	if (all.brandShare === null)
		return [
			...lines,
			`Brands whose phones all pass: ${list(all.brands)}.`,
			`Android versions whose phones all pass: ${list(all.versions)}.`,
			'No share is given before every phone passes.',
		].join('\n');
	return [
		...lines,
		`Their brands hold ${all.brandShare}% of the devices that AppBrain counts. Their Android versions`,
		`hold ${all.supportedVersionShare}% of the devices with a version that the engine supports, by Google`,
		`Play's count, and ${all.versionShare}% of all its devices. Brand and version together hold for at`,
		`least ${all.jointAtLeast}% of all devices.`,
		Math.min(all.brandShare, all.supportedVersionShare) > GOAL
			? `The first two shares are over ${GOAL}%, as a release needs.`
			: `Each of the first two shares must be over ${GOAL}%, so a release does not pass.`,
		...(old.length > 0 ? ['A phone of the list is too old, so a release does not pass.'] : []),
		'The shares also count phones that are too old, so they are no proof for the supported phones alone.',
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
			notOffered(phone, row) ? 'not given by the service now' : rowState(row),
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
function sheetOf(row, key, logs) {
	const beside = { picture: 'pixel9-ci.png', scene: 'pixel9-native-creek.png' };
	return Object.entries(picturesOf(row)).map(
		([name, hash]) =>
			`${name}: ${pictureFile(key, name, hash, logs)}\n  beside ${resolve(WEB_RESULTS, beside[name] ?? beside.scene)}`,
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
			values: ['--phone', '--by', '--verdict', '--text', '--run', '--saw', '--logs'],
		});
		const path = resolve(ROWS, `${options.phone}.json`);
		const row = readJson(path);
		if (!row) throw new Error(`no row for ${options.phone}`);
		if (mode === 'look' && !options.verdict) {
			console.log(sheetOf(row, options.phone, resolve(options.logs ?? LOGS)).join('\n'));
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
