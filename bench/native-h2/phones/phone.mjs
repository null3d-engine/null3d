// Takes one phone through the pass list (.dev/native-port.md, "Phones for a release") and writes its
// row of the table.
//
//   bun bench/native-h2/phones/phone.mjs --phone <key> --apps <file.json> [options]
//
// Options:
//   --phone <key>       a phone of classes.json
//   --apps <file.json>  the app files by scene: { "picture": ..., "creek": ..., "sound": ... }, each
//                       with its build record beside it; all from one clean commit
//   --runs <list>       the runs to take, of picture,scene,play,sound,long,long-again;
//                       default all of them
//   --reference <file>  the run record of the small sketch's reference; default the Pixel 9's
//   --limits <file>     the limits of that picture; default those of the reference GPUs
//   --scene-reference, --scene-limits   the same two for the game picture
//   --browser <file>    the record of the game picture from this phone's own Chrome, which
//                       pixel9-reference.mjs writes; default results/<key>/chrome-creek.png.json.
//                       chrome-creek-later.png.json beside it holds the later frame, when it exists
//   --region <name>     the data center that must give the phone, of ap, eu and us; default the
//                       first one that lists it
//   --logs <folder>     where the whole device logs go; default target/phones
//   --dry-run           check the files and the service, and open no phone
//
// Each run has a session of its own, so a run that fails can be taken again alone. A new result
// replaces the old one in the row, which keeps the old verdict under `earlier`.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, relative, resolve } from 'node:path';
import { ciMarkersFromLog, readApk, verifyCaptureFile } from '../creek-frame/web/ci-shared.mjs';
import { loadPng, repo } from '../creek-frame/web/page.mjs';
import { appLines, failureIn, hasAppLines } from '../runner/lib/app-log.mjs';
import { listOption, parseOptions } from '../runner/lib/cli.mjs';
import { parseMarkerFromLog } from '../runner/lib/marker.mjs';
import { phoneService } from '../runner/lib/phone-service.mjs';
import { regionOption } from '../runner/lib/testmu.mjs';
import { buildStamp, readJson, sha256, writeJson, writeText } from '../runner/lib/util.mjs';
import {
	closedBy,
	engineGpuFallback,
	HELD_FILES,
	judgeRun,
	RUNS,
	reachesEnd,
	rulesHash,
	wrongPhone,
} from './rules.mjs';
import { appOf, lostAsk, takeRun, withWholeLog } from './runs.mjs';

const HERE = import.meta.dirname;
const ROWS = resolve(HERE, 'results');
/** The folder of the whole logs and of the pictures that the repository does not keep. */
export const LOGS = resolve(repo, 'target/phones');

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
 * The pictures of a run that someone must look at, by name. The held game picture that repeats the
 * first one to the byte needs no look of its own.
 *
 * @param {string} run
 * @param {{ pictureBytes?: Buffer | null, holds?: { pictureBytes: Buffer | null }[], screenBytes?: Buffer[] }} given
 */
export function picturesIn(run, { pictureBytes, holds, screenBytes = [] }) {
	const all = {
		[run]: pictureBytes,
		...(holds && { [`${run}-later`]: holds[2]?.pictureBytes }),
		...Object.fromEntries(screenBytes.map((bytes, i) => [`${run}-screen-${i + 1}`, bytes])),
	};
	return Object.fromEntries(Object.entries(all).filter(([, bytes]) => bytes));
}

const hashesOf = (pictures) =>
	Object.fromEntries(Object.entries(pictures).map(([name, bytes]) => [name, sha256(bytes)]));

/**
 * Where a picture of a row lies. The compared ones are small and go into the repository, and the
 * others stay in the folder of the whole logs, named by their hash too, so that a repeated run
 * replaces none.
 */
export const pictureFile = (key, name, hash, logs = LOGS) =>
	['picture', 'scene'].includes(name)
		? resolve(ROWS, key, `${name}.png`)
		: resolve(logs, key, `${name}-${hash.slice(0, 8)}.png`);

/** The lines of a run that gave no evidence: each one fails, and says why. */
const noLines = (run, phone, text) =>
	Object.fromEntries(
		Object.keys(judgeRun(run, { log: '' }, phone)).map((id) => [
			id,
			{ passed: false, text, figures: {} },
		]),
	);

/** The model that the runs of a row had, or undefined. */
const modelOf = (runs) => Object.values(runs).find((run) => run.facts?.model)?.facts.model;

/**
 * Takes an open phone through one run and judges it. Nothing passes when the service broke the run
 * off, when the phone is another one, or when the whole log names a fault that came later than the
 * lines that the run waited for.
 */
async function judgedRun({ service, session, phone, run, model, evidenceOf, clock }) {
	let given = { log: '' };
	let facts;
	let broke;
	try {
		facts = await session.facts();
		given = await takeRun(run, session, clock);
	} catch (error) {
		broke = service.redact(error.message);
	}
	const live = [given.log, given.invalidLog].filter(Boolean).join('\n');
	const pictured = given.holds?.length > 0 && given.holds.every((hold) => hold.pictureBytes);
	const ended = reachesEnd(run, live) || pictured;
	const isWhole = ended ? (text) => reachesEnd(run, text) : hasAppLines;
	const { log: whole, mark, notClosed } = await service.close(session, isWhole);
	if (reachesEnd(run, whole)) given = withWholeLog(given, whole);
	const lost = lostAsk(run, live, whole);
	let lines;
	try {
		lines = judgeRun(run, evidenceOf(run, given), phone);
	} catch (error) {
		lines = noLines(run, phone, service.redact(error.message));
	}
	const problems = [];
	if (broke) problems.push(`the run broke off: ${broke}`);
	const marker = run === 'picture' ? ciMarkersFromLog(given.log).gpu : undefined;
	const gpu = marker?.device;
	// An app that stops before it names its GPU says nothing about which phone this is.
	const silent = run === 'picture' && !gpu;
	if (silent) problems.push('the app named no GPU');
	const fallback =
		marker !== undefined &&
		engineGpuFallback({
			gpu: marker.device,
			vendor: marker.vendor,
			architecture: marker.architecture,
		});
	const good = !silent && Object.values(lines).every((line) => line.passed);
	const other = facts ? wrongPhone(phone, facts, { model, gpu, fallback }) : [];
	problems.push(...other);
	const late = failureIn(whole);
	const cut = ended && !reachesEnd(run, whole);
	const none = !hasAppLines(whole);
	const logged = !none && !cut;
	if (late) problems.push(`the whole log names a fault: ${late}`);
	else if (!logged)
		problems.push(
			none
				? 'not judged: the service gave no whole log, so a later crash would not show'
				: "not judged: the service's log lacks the end of the run",
		);
	if (lost && !good) problems.push(`the live log of the service lost a line of the app: ${lost}`);
	if (problems.length > 0)
		for (const line of Object.values(lines)) {
			line.passed = false;
			line.text = [...problems, line.text].filter(Boolean).join('; ');
		}
	await mark(Object.values(lines).every((line) => line.passed));
	// A try counts against the app unless the service gave no run, no log, another phone, or a live
	// log without a line on which the runner acts. A fault of the app can end a session too, so a log
	// that shows one always counts.
	const excused =
		!failureIn(given.log) &&
		!late &&
		(broke !== undefined || other.length > 0 || (lost && !good) || (!logged && good));
	const fault = excused ? problems.join('; ') : undefined;
	return { given, whole, lines, facts, fault, notClosed };
}

/**
 * Takes a phone through some runs and returns the row with their results. `evidenceOf` turns what
 * the phone gave into what the rules read, and keeps the files of the run. `uploaded` holds the app
 * files that the service already has. A try whose session never opened is recorded too, with what
 * stopped it: the upload, the phone or the app. An app that does not install or start fails the run.
 * `rules` is the hash of the rules that judge the runs.
 */
export async function takePhone({
	service,
	phone,
	apps,
	runs,
	row,
	rules,
	evidenceOf,
	log,
	clock,
	uploaded = new Map(),
}) {
	const next = { ...row, phone, service: service.name, runs: { ...row?.runs } };
	for (const run of runs) {
		const app = apps[appOf(run)];
		const startedAt = Date.now();
		const names = { build: `phones-${buildStamp()}`, session: `${phone.key} ${run}` };
		const { [run]: old, ...others } = next.runs;
		let session;
		let result;
		try {
			if (!uploaded.has(app)) uploaded.set(app, await service.upload(app));
		} catch (error) {
			const text = `the service did not take the app file: ${service.redact(error.message)}`;
			result = { lines: noLines(run, phone, text), closed: 'upload', fault: text };
		}
		try {
			if (!result) session = await service.open(uploaded.get(app), phone, names);
		} catch (error) {
			const closed = closedBy(error.message);
			const what = closed === 'app' ? 'the app does not install or start' : 'no session opened';
			const text = `${what}: ${service.redact(error.message)}`;
			result = {
				lines: noLines(run, phone, text),
				closed,
				...(closed !== 'app' && { fault: text }),
			};
		}
		if (session) {
			const model = modelOf(others);
			result = await judgedRun({ service, session, phone, run, model, evidenceOf, clock });
			evidenceOf.keep?.(run, result.given, result.whole);
		}
		const { earlier = [], ...last } = old ?? {};
		next.runs[run] = {
			at: new Date(startedAt).toISOString(),
			minutes: Number(((Date.now() - startedAt) / 60_000).toFixed(1)),
			session: session?.id ?? null,
			commit: app.record.commit,
			app: app.record.sha256,
			rules,
			facts: result.facts && {
				manufacturer: result.facts.manufacturer,
				model: result.facts.model,
				platformVersion: result.facts.platformVersion,
				...(result.facts.gpu && { gpu: result.facts.gpu }),
			},
			...(result.given && { pictures: hashesOf(picturesIn(run, result.given)) }),
			...(result.closed && { closed: result.closed }),
			...(result.fault && { fault: result.fault }),
			...(result.notClosed && { notClosed: result.notClosed }),
			lines: result.lines,
			...(last.lines && { earlier: [...earlier, last] }),
		};
		for (const [id, line] of Object.entries(result.lines))
			log(`${line.passed ? 'pass' : 'FAIL'}  ${id}: ${line.text}`);
		if (result.notClosed) log(`WARNING  ${result.notClosed}`);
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

/** A reference picture with its limits and the engine core that drew it. */
function heldPicture(recordPath, limitsPath) {
	const { native, coreSha256 } = readJson(recordPath);
	const path = resolve(repo, native.picture);
	if (sha256(readFileSync(path)) !== native.pngSha256)
		throw new Error(`the reference ${path} is not the picture that its record names`);
	return { reference: loadPng(path), limits: readJson(limitsPath), coreSha256 };
}

/**
 * The record of a phone's own browser with its picture, or undefined when there is none. The picture
 * must come from the engine core of the apps. A browser without the GPU path has a record and no picture.
 */
export function browserRecord(path, coreSha256) {
	if (!existsSync(path)) return undefined;
	const record = readJson(path);
	if (record.webgpu === false) return record;
	if (record.coreSha256 !== coreSha256)
		throw new Error(`${path} comes from another build of the engine core`);
	if (!record.variation?.passed || !record.classCheck?.passed)
		throw new Error(`${path} says that its own checks failed`);
	return { ...record, picture: loadPng(path.replace(/\.json$/, '')) };
}

/** Keeps a second runner off a phone's row, and returns what gives the row free again. */
export function lockPhone(path) {
	mkdirSync(dirname(path), { recursive: true });
	try {
		writeFileSync(path, String(process.pid), { flag: 'wx' });
	} catch (error) {
		if (error.code !== 'EEXIST') throw error;
		throw new Error(
			`process ${readFileSync(path, 'utf8')} already takes this phone; delete ${path} if it has ended`,
		);
	}
	return () => rmSync(path, { force: true });
}

async function main() {
	const { options } = parseOptions(process.argv.slice(2), {
		values: [
			'--phone',
			'--apps',
			'--runs',
			'--reference',
			'--limits',
			'--scene-reference',
			'--scene-limits',
			'--browser',
			'--region',
			'--logs',
		],
		flags: ['--dry-run'],
	});
	const phones = phonesOf(readJson(resolve(HERE, 'classes.json')));
	const phone = phones.find((one) => one.key === options.phone);
	if (!phone) throw new Error(`--phone takes one of ${phones.map((one) => one.key).join(', ')}`);
	if (phone.service !== 'testmu')
		throw new Error(`this runner cannot open ${phone.device}: it is on ${phone.service}`);
	const region = regionOption(options.region);
	if (!options.apps) throw new Error('--apps names the file that lists the app files');
	const runs = listOption(options.runs ?? RUNS.join(','));
	const unknown = runs.filter((run) => !RUNS.includes(run));
	if (unknown.length > 0) throw new Error(`no such run: ${unknown.join(', ')}`);

	const files = Object.fromEntries(
		Object.entries(HELD_FILES).map(([name, path]) => [name, resolve(options[name] ?? path)]),
	);
	const rules = rulesHash(files);
	const held = {
		picture: heldPicture(files.reference, files.limits),
		scene: heldPicture(files.sceneReference, files.sceneLimits),
	};
	if (held.picture.coreSha256 !== held.scene.coreSha256)
		throw new Error('the two reference pictures come from two builds of the engine core');
	const browserPath = resolve(options.browser ?? resolve(ROWS, phone.key, 'chrome-creek.png.json'));
	const { coreSha256 } = held.scene;
	const browser = browserRecord(browserPath, coreSha256);
	const later = browserRecord(browserPath.replace(/\.png\.json$/, '-later.png.json'), coreSha256);
	held.scene.browser = browser && { ...browser, later };
	const list = resolve(options.apps);
	const apps = readApps(readJson(list), dirname(list), held.picture.coreSha256);
	const service = phoneService();
	const { log } = service;
	const listedIn = await service.check(phone);
	log(`${phone.device}, Android ${phone.osVersion}, on ${service.name}; runs: ${runs.join(', ')}`);
	log(listedIn ? `listed in ${listedIn}` : 'no data center lists it now, so it may be busy');
	if (options.dryRun) return;

	const folder = resolve(ROWS, phone.key);
	const logsRoot = resolve(options.logs ?? LOGS);
	const logs = resolve(logsRoot, phone.key);
	mkdirSync(folder, { recursive: true });
	const evidenceOf = (run, given) => {
		if (given.screenBytes)
			return { ...given, screens: given.screenBytes.map((bytes, i) => screen(run, bytes, i)) };
		if (given.holds)
			return { ...given, ...held[run], holds: given.holds.map((hold, i) => heldFrame(hold, i)) };
		if (!given.pictureBytes) return given;
		const path = resolve(folder, `${run}.png`);
		writeFileSync(path, given.pictureBytes);
		verifyCaptureFile(path, ciMarkersFromLog(given.log).capture);
		return { ...given, picture: loadPng(path), ...held[run] };
	};
	/** A held game picture. The row keeps the first one, and the logs folder keeps the others. */
	const heldFrame = ({ log: text, pictureBytes }, i) => {
		if (!pictureBytes) return { log: text };
		const name = ['scene', 'scene-again', 'scene-later'][i];
		const path = pictureFile(phone.key, name, sha256(pictureBytes), logsRoot);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, pictureBytes);
		const named = parseMarkerFromLog(text, 'NULL3D_CREEK_CAPTURE_PICTURE')?.pngSha256;
		if (named !== sha256(pictureBytes))
			throw new Error('the copied game picture is not the one that the app wrote');
		return { log: text, picture: loadPng(path) };
	};
	const screen = (run, bytes, i) => {
		const path = pictureFile(phone.key, `${run}-screen-${i + 1}`, sha256(bytes), logsRoot);
		mkdirSync(logs, { recursive: true });
		writeFileSync(path, bytes);
		return loadPng(path);
	};
	evidenceOf.keep = (run, given, whole) => {
		const text = [given.log, given.invalidLog].filter(Boolean).join('\n');
		writeText(resolve(folder, `${run}-log.txt`), service.redact(appLines(text)));
		writeText(resolve(logs, `${run}-${buildStamp()}.txt`), service.redact(`${text}\n${whole}`));
	};
	const rowPath = resolve(ROWS, `${phone.key}.json`);
	const unlock = lockPhone(resolve(tmpdir(), `null3d-phone-${phone.key}.lock`));
	service.closeOnStop(unlock);
	try {
		let row = existsSync(rowPath) ? readJson(rowPath) : {};
		const uploaded = new Map();
		// The row is written after each run, so that a later fault loses no result.
		for (const run of runs) {
			row = await takePhone({
				service,
				phone: { ...phone, region },
				apps,
				runs: [run],
				row,
				rules,
				evidenceOf,
				log,
				uploaded,
			});
			writeJson(rowPath, row);
			// The other runs would only wait for the same phone, so one command is one try.
			if (row.runs[run].closed === 'phone') {
				log('the service has no free phone of this kind, so the other runs wait for another time');
				break;
			}
		}
	} finally {
		unlock();
	}
	log(`wrote ${relative(repo, rowPath)}`);
}

if (import.meta.main) await main();
