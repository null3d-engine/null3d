// Takes one phone through the pass list (.dev/native-port.md, "Phones for a release") and writes its
// row of the table.
//
//   bun bench/native-h2/phones/phone.mjs --phone <key> --apps <file.json> [options]
//
// Options:
//   --phone <key>       a phone of classes.json
//   --apps <file.json>  the app files by scene: { "picture": ..., "creek": ..., "sound": ... }, each
//                       with its build record beside it; all from one clean commit
//   --runs <list>       the runs to take, of picture,play,sound,long; default all of them
//   --reference <file>  the run record of the reference picture; default the Pixel 9's
//   --limits <file>     the limits of the picture; default those of the two reference GPUs
//   --logs <folder>     where the whole device logs go; default target/phones
//   --dry-run           check the files and the service, and open no phone
//
// Each run has a session of its own, so a run that fails can be taken again alone. A new result
// replaces the old one in the row, which keeps the old verdict under `earlier`.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { ciMarkersFromLog, readApk, verifyCaptureFile } from '../creek-frame/web/ci-shared.mjs';
import { loadPng, repo } from '../creek-frame/web/page.mjs';
import { listOption, parseOptions } from '../runner/lib/cli.mjs';
import { buildStamp, readJson, sha256, writeJson, writeText } from '../runner/lib/util.mjs';
import { appLines, judgeRun, RUNS } from './rules.mjs';
import { appOf, takeRun } from './runs.mjs';
import { SERVICES } from './services.mjs';

const HERE = import.meta.dirname;
const WEB_RESULTS = resolve(HERE, '../creek-frame/results');
const ROWS = resolve(HERE, 'results');

/** The phones of the table of classes, each with the facts of its class. */
export function phonesOf(table) {
	return table.classes.flatMap(({ phones, ...group }) =>
		phones.map((phone) => ({
			tier: group.tier,
			targetFps: group.targetFps,
			...phone,
			class: group.id,
		})),
	);
}

/**
 * Takes a phone through some runs and returns the row with their results. `evidenceOf` turns what
 * the phone gave into what the rules read, and keeps the files of the run.
 */
export async function takePhone({ service, phone, apps, runs, row, evidenceOf, log, clock }) {
	const uploaded = new Map();
	const next = { ...row, phone, service: service.name, runs: { ...row?.runs } };
	for (const run of runs) {
		const app = apps[appOf(run)];
		if (!uploaded.has(app)) uploaded.set(app, await service.upload(app));
		const names = { build: `phones-${buildStamp()}`, session: `${phone.key} ${run}` };
		const startedAt = Date.now();
		const session = await service.open(uploaded.get(app), phone, names);
		let given = { log: '' };
		let fault;
		try {
			given = await takeRun(run, session, clock);
		} catch (error) {
			fault = service.redact(error.message);
		}
		const judged = () => judgeRun(run, evidenceOf(run, given), phone);
		let lines;
		try {
			lines = judged();
		} catch (error) {
			const text = service.redact(error.message);
			lines = Object.fromEntries(
				Object.keys(judgeRun(run, { log: '' }, phone)).map((id) => [
					id,
					{ passed: false, text, figures: {} },
				]),
			);
		}
		// A run that a fault of the service or the phone ended proves nothing, so no line passes.
		if (fault)
			for (const line of Object.values(lines)) {
				line.passed = false;
				line.text = `the run broke off: ${fault}; ${line.text}`;
			}
		const passed = Object.values(lines).every((line) => line.passed);
		const whole = await service.close(session, phone, passed);
		evidenceOf.keep?.(run, given, whole);
		const { earlier = [], ...old } = row?.runs?.[run] ?? {};
		next.runs[run] = {
			at: new Date(startedAt).toISOString(),
			minutes: Number(((Date.now() - startedAt) / 60_000).toFixed(1)),
			session: session.id,
			commit: app.record.commit,
			app: app.record.sha256,
			lines,
			...((old.lines || earlier.length > 0) && {
				earlier: [...earlier, ...(old.lines ? [old] : [])],
			}),
		};
		for (const [id, line] of Object.entries(lines))
			log(`${line.passed ? 'pass' : 'FAIL'}  ${id}: ${line.text}`);
	}
	return next;
}

/** Reads the three app files and requires that they come from one commit. */
export function readApps(list, folder, coreSha256) {
	const apps = Object.fromEntries(
		Object.entries(list).map(([name, path]) => [name, readApk(resolve(folder, path), coreSha256)]),
	);
	const commits = new Set(Object.values(apps).map((app) => app.record.commit));
	if (commits.size !== 1) throw new Error(`the apps come from ${commits.size} commits, not one`);
	return apps;
}

async function main() {
	const { options } = parseOptions(process.argv.slice(2), {
		values: ['--phone', '--apps', '--runs', '--reference', '--limits', '--logs'],
		flags: ['--dry-run'],
	});
	const phones = phonesOf(readJson(resolve(HERE, 'classes.json')));
	const phone = phones.find((one) => one.key === options.phone);
	if (!phone) throw new Error(`--phone takes one of ${phones.map((one) => one.key).join(', ')}`);
	if (!SERVICES[phone.service])
		throw new Error(`no service in this runner has ${phone.device}: it is on ${phone.service}`);
	if (!options.apps) throw new Error('--apps names the file that lists the app files');
	const runs = listOption(options.runs ?? RUNS.join(','));
	const unknown = runs.filter((run) => !RUNS.includes(run));
	if (unknown.length > 0) throw new Error(`no such run: ${unknown.join(', ')}`);

	const referenceRun = readJson(
		resolve(options.reference ?? resolve(WEB_RESULTS, 'pixel9-ci-run.json')),
	);
	const referencePath = resolve(repo, referenceRun.native.picture);
	if (sha256(readFileSync(referencePath)) !== referenceRun.native.pngSha256)
		throw new Error('the reference picture is not the one that its record names');
	const reference = loadPng(referencePath);
	const limits = readJson(
		resolve(options.limits ?? resolve(WEB_RESULTS, 'limits-galaxy-s20-ci.json')),
	);
	const list = resolve(options.apps);
	const apps = readApps(readJson(list), dirname(list), referenceRun.coreSha256);
	const service = SERVICES[phone.service]();
	const log = (line) => console.log(service.redact(String(line)));
	await service.check(phone);
	log(`${phone.device}, Android ${phone.osVersion}, on ${service.name}; runs: ${runs.join(', ')}`);
	if (options.dryRun) return;

	const folder = resolve(ROWS, phone.key);
	const logs = resolve(options.logs ?? resolve(repo, 'target/phones'), phone.key);
	mkdirSync(folder, { recursive: true });
	const evidenceOf = (run, given) => {
		if (run !== 'picture' || !given.pictureBytes) return given;
		const path = resolve(folder, 'picture.png');
		writeFileSync(path, given.pictureBytes);
		verifyCaptureFile(path, ciMarkersFromLog(given.log).capture);
		return { ...given, picture: loadPng(path), reference, limits };
	};
	evidenceOf.keep = (run, given, whole) => {
		const text = [given.log, given.invalidLog].filter(Boolean).join('\n');
		writeText(resolve(folder, `${run}-log.txt`), service.redact(appLines(text)));
		writeText(resolve(logs, `${run}-${buildStamp()}.txt`), service.redact(`${text}\n${whole}`));
	};
	const rowPath = resolve(ROWS, `${phone.key}.json`);
	let row = existsSync(rowPath) ? readJson(rowPath) : {};
	// The row is written after each run, so that a later fault loses no result.
	for (const run of runs) {
		row = await takePhone({ service, phone, apps, runs: [run], row, evidenceOf, log });
		writeJson(rowPath, row);
	}
	log(`wrote ${relative(repo, rowPath)}`);
}

if (import.meta.main) await main();
