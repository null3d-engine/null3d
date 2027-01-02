// Captures a demo's reference picture from Chrome on a cloud phone, through the tunnel of its
// service, with the same limited GPU profile, page address and engine build as the desktop reference. Before it loads the demo page it opens a
// one-page preflight that asks the phone's Chrome for a WebGPU adapter and checks the features and
// limits the record needs; a phone that fails the check stops the run before the page loads.
//
//   node bench/native-h2/creek-frame/web/pixel9-reference.mjs --base https://localhost.lambdatest.com:5173 \
//     --tunnel own-tunnel --demo terrain --out target/native-h2/creek-frame/pixel9/reference-terrain.png
//   node bench/native-h2/creek-frame/web/pixel9-reference.mjs --dry-run --demo terrain
//   node bench/native-h2/creek-frame/web/pixel9-reference.mjs --demo creek \
//     --device "Samsung Galaxy S25" --os-version 15 \
//     --out bench/native-h2/creek-frame/results/reference-chrome-galaxys25-creek.png
//
// Options:
//   --demo <name>      the demo that the page draws; default creek
//   --device <name>    the phone; default "Google Pixel 9"
//   --base <url>       the HTTPS dev server address the phone opens through the tunnel. TestMu's
//                      phones reach this computer as https://localhost.lambdatest.com
//   --tunnel <name>    the name of the tunnel; default the TUNNEL_NAME of the environment
//   --out <file>       where the reference picture goes; default
//                      target/native-h2/creek-frame/pixel9/reference-<demo>.png, or
//                      target/native-h2/creek-frame/pixel9/reference.png for creek
//   --record <folder>  the record whose engine build and needs it must match; default
//                      target/native-h2/creek-frame/<demo>, or target/native-h2/creek-frame/low
//                      for creek
//   --hold <seconds>   the time that the page holds; default 1
//   --gpu <path>       the GPU path that the page draws on, webgpu or compat; default webgpu
//   --os-version <v>   the phone's Android version; default 16
//   --region <name>    the data center that must give the phone
//   --wait <seconds>   how long to wait for the preflight and the held frame; default 900
//   --dry-run          check the account, the phone and the engine build, and start no session
//   --preflight-only   start a session, run only the preflight check, and end the session

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { phoneService } from '../../runner/lib/phone-service.mjs';
import { phoneTag } from '../../runner/lib/testmu.mjs';
import { buildStamp, sha256, writeJson } from '../../runner/lib/util.mjs';
import {
	canvasReadBackClass,
	compare,
	describe as describeCompare,
	judge,
	readBackDelta,
	SCREEN_CLASS_GAP,
} from './compare.mjs';
import { engineBuild, loadPng, option, repo } from './page.mjs';
import {
	checkPhone,
	chromeVersion,
	pagePicture,
	phoneChrome,
	phoneOptions,
	preflightOf,
	screenOf,
} from './phone-chrome.mjs';

const PAGE = '/bench/native-h2/creek-frame/web/reference-phone.html';

const demo = option('--demo', 'creek');
if (!/^[a-z0-9-]+$/i.test(demo)) throw new Error(`--demo takes a demo name, not '${demo}'`);
const recordDefault =
	demo === 'creek'
		? resolve(repo, 'target/native-h2/creek-frame/low')
		: resolve(repo, `target/native-h2/creek-frame/${demo}`);
const outDefault =
	demo === 'creek'
		? resolve(repo, 'target/native-h2/creek-frame/pixel9/reference.png')
		: resolve(repo, `target/native-h2/creek-frame/pixel9/reference-${demo}.png`);
const record = resolve(option('--record', recordDefault));
const out = resolve(option('--out', outDefault));
const hold = Number(option('--hold', '1'));
const gpu = option('--gpu', 'webgpu');
if (!['webgpu', 'compat'].includes(gpu)) throw new Error('--gpu takes webgpu or compat');
const QUERY = `demo=${demo}&ui=off&preset=low&hold=${hold}&gpu=${gpu}&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off`;
const waitSeconds = Number(option('--wait', '900'));
const dryRun = process.argv.includes('--dry-run');
const preflightOnly = process.argv.includes('--preflight-only');

if (!Number.isFinite(hold) || hold <= 0) throw new Error('--hold takes a positive time in seconds');
if (!Number.isFinite(waitSeconds) || waitSeconds <= 0) throw new Error('--wait takes seconds');
const { phone, base, tunnel } = phoneOptions({
	device: option('--device'),
	osVersion: option('--os-version'),
	region: option('--region'),
	base: option('--base'),
	tunnel: option('--tunnel'),
	needsPage: !dryRun,
});
const { device, osVersion } = phone;
const deviceTag = phoneTag(device);
const size = { width: 960, height: 540 };

const meta = JSON.parse(readFileSync(resolve(record, 'meta.json'), 'utf8'));
const needs = meta.needs;
if (!needs?.features || !needs?.limits) throw new Error(`${record}/meta.json holds no needs`);
const build = engineBuild();
if (!meta.engine?.coreSha256)
	throw new Error(
		`${record}/meta.json holds no engine.coreSha256; it must name the core build the record was made with`,
	);
if (meta.engine.coreSha256 !== build.coreSha256)
	throw new Error(
		`this checkout's engine core ${build.coreSha256} is not the record's ${meta.engine.coreSha256}; build the record's engine first`,
	);

const service = phoneService();
const { client, log } = service;
const chrome = phoneChrome(service);
log(`demo: ${demo}; record: ${relative(repo, record)}`);
await checkPhone(service, phone);
if (dryRun) {
	log('dry run: no session was started');
	process.exit(0);
}
service.closeOnStop();

/** The features and limit caps that the narrowed reference page exposes. */
const NARROW_FEATURES = new Set([
	'core-features-and-limits',
	'rg11b10ufloat-renderable',
	'texture-compression-etc2',
	'texture-compression-astc',
]);
const NARROW_LIMIT_CAPS = {
	maxStorageBufferBindingSize: 134217728,
	maxBufferSize: 268435456,
};

/** What the preflight says the phone's Chrome lacks, as one line for each item. */
function preflightProblems(result) {
	const problems = [];
	if (!result?.secure) problems.push('the page is not a secure context');
	if (!result?.gpu) problems.push('navigator.gpu is absent');
	if (!result?.adapter) problems.push('Chrome offered no WebGPU adapter');
	if (result?.error) problems.push(result.error);
	if (!result?.adapter) return problems;
	const features = new Set(result.features ?? []);
	for (const feature of needs.features) {
		if (!NARROW_FEATURES.has(feature))
			problems.push(`the narrowed profile does not offer feature ${feature}`);
		else if (!features.has(feature)) problems.push(`the adapter lacks feature ${feature}`);
	}
	for (const [name, value] of Object.entries(needs.limits)) {
		const raw = result.limits?.[name];
		const cap = NARROW_LIMIT_CAPS[name];
		const offered = typeof raw === 'number' && cap !== undefined ? Math.min(raw, cap) : raw;
		if (typeof offered !== 'number' || offered < value)
			problems.push(
				`the narrowed adapter's ${name} is ${offered ?? 'missing'}, and the record needs ${value}`,
			);
	}
	return problems;
}

const PAGE_TRIES = 3;
/** The page's error when one of its files did not arrive, which a tunnel can cause among hundreds of files. */
const LOST_FILE = /Failed to fetch/;

/** Opens the demo page and returns what it says of its held frame. A page that lost a file is opened again. */
async function openHeldPage(session, load) {
	const url = `${base}${PAGE}?${QUERY}`;
	for (let attempt = 1; ; attempt++) {
		log(`opening ${url} (load ${load}, try ${attempt})`);
		if (load > 1 || attempt > 1) await client.navigate(session, 'about:blank');
		await chrome.openUrl(session, url);
		const state = await chrome.waitForJson(
			session,
			`const value = globalThis.__null3dHold;
			return value ? JSON.stringify({
				ok: value.ok !== false,
				ready: Boolean(value.pixels),
				error: value.error ?? null,
				time: value.time ?? null,
				frame: value.frame ?? null,
				tier: value.tier ?? null,
				directDraws: value.directDraws ?? null,
				width: value.width ?? null,
				height: value.height ?? null,
			}) : "";`,
			{
				label: `the held frame of load ${load}`,
				timeoutMs: waitSeconds * 1000,
				done: ({ ready, error }) => ready || error,
			},
		);
		if (attempt === PAGE_TRIES || !LOST_FILE.test(state.error ?? '')) return state;
		log(`a file of the page did not arrive: ${state.error.slice(0, 200)}`);
	}
}

/** Loads the demo page once and returns its exact 960 x 540 canvas PNG and page facts, with the page's read-back PNG on the first load. */
async function loadAndCapture(session, load) {
	const state = await openHeldPage(session, load);
	if (!state.ready || state.error)
		throw new Error(`the page did not hold its frame: ${state.error ?? 'no pixels'}`);
	if (state.tier !== 'webgpu')
		throw new Error(`the held frame drew on ${state.tier}, not the WebGPU tier`);
	if (state.directDraws !== false)
		throw new Error(
			`the held frame did not use the indirect draw path: directDraws=${String(state.directDraws)}`,
		);
	if (state.width !== 960 || state.height !== 540)
		throw new Error(`the held frame is ${state.width} by ${state.height}, not 960 by 540`);
	if (typeof state.time !== 'number' || Math.abs(state.time - hold) > 1e-9)
		throw new Error(`the held frame time is ${String(state.time)}, not the requested hold ${hold}`);
	const facts = JSON.parse(
		await client.execute(
			session,
			`const canvas = document.querySelector('canvas');
			if (!canvas) throw new Error('the page has no canvas');
			const rect = canvas.getBoundingClientRect();
			return JSON.stringify({
				width: canvas.width,
				height: canvas.height,
				rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
				innerWidth: globalThis.innerWidth,
				innerHeight: globalThis.innerHeight,
				devicePixelRatio: globalThis.devicePixelRatio,
				profile: globalThis.__adapterProfile ?? null,
				visualScale: globalThis.visualViewport?.scale ?? null,
			});`,
		),
	);
	if (facts.width !== 960 || facts.height !== 540)
		throw new Error(
			`the canvas backing store is ${facts.width} by ${facts.height}, not 960 by 540`,
		);
	if (facts.rect.width !== 960 || facts.rect.height !== 540)
		throw new Error(
			`the canvas is displayed at ${facts.rect.width} by ${facts.rect.height}, not 960 by 540`,
		);
	if (facts.devicePixelRatio !== 1)
		throw new Error(`the page sees a pixel ratio of ${facts.devicePixelRatio}, not 1`);
	const png = await pagePicture({ client, chrome }, session, { size });
	const readBackPng =
		load === 1
			? await pagePicture({ client, chrome }, session, { size, readBack: true })
			: undefined;
	return { png, facts, readBackPng, held: state };
}

try {
	const { id: session } = await service.open(undefined, phone, {
		build: `${demo}-${deviceTag}-reference`,
		session: `${demo} ${deviceTag} reference ${buildStamp()}`,
		tunnel,
	});
	log(`session: ${session}`);
	const preflight = await preflightOf(chrome, session, `${base}${PAGE}?preflight`, waitSeconds);
	log(`preflight: ${JSON.stringify(preflight)}`);
	const full = preflight.features?.includes('core-features-and-limits') ?? false;
	const lacks = preflight.adapter ? gpu === 'webgpu' && !full : preflight.secure;
	if (lacks && !preflight.error) {
		// The answer is a result of its own: this phone needs another phone's picture.
		writeJson(`${out}.json`, {
			demo,
			webgpu: false,
			offered: preflight.adapter ? 'only the compatibility mode' : 'no WebGPU',
			service: service.name,
			device,
			osVersion,
			userAgent: preflight.userAgent ?? null,
			chromeVersion: chromeVersion(preflight.userAgent),
			preflight,
		});
		throw new Error(`this phone's Chrome cannot draw the page; wrote ${relative(repo, out)}.json`);
	}
	const problems = preflightProblems(preflight);
	if (problems.length > 0)
		throw new Error(`the phone's Chrome cannot draw the record:\n  ${problems.join('\n  ')}`);
	if (preflightOnly) {
		log('preflight passed; no reference was captured');
		process.exitCode = 0;
	} else {
		const first = await loadAndCapture(session, 1);
		const second = await loadAndCapture(session, 2);
		const deviceScreenshot = await screenOf(service, session);
		mkdirSync(dirname(out), { recursive: true });
		const firstPath = `${out}.load-1.png`;
		const secondPath = `${out}.load-2.png`;
		const readBackPath = `${out}.load-1-read-back.png`;
		writeFileSync(firstPath, first.png);
		writeFileSync(secondPath, second.png);
		writeFileSync(readBackPath, first.readBackPng);
		if (deviceScreenshot) writeFileSync(`${out}.device.png`, deviceScreenshot.bytes);
		const firstPicture = loadPng(firstPath);
		const difference = compare(firstPicture, loadPng(secondPath));
		const verdict = judge(firstPicture, loadPng(secondPath));
		const sameSession = canvasReadBackClass(firstPicture, loadPng(readBackPath));
		const figures = sameSession.canvasVsReadBack;
		const exactZero = Boolean(
			figures && figures.differPercent === 0 && figures.mean === 0 && figures.max === 0,
		);
		let savedEvidence = null;
		let classPassed = sameSession.passed;
		let classification = sameSession.classification;
		let classBasis = 'same-session';
		if (!sameSession.passed && exactZero) {
			const entries = [
				['screen', 'reference.png'],
				['readBack', 'read-back.png'],
			];
			const pair = {};
			const problems = [];
			const pairPictures = {};
			for (const [name, file] of entries) {
				const path = resolve(record, file);
				const jsonPath = `${path}.json`;
				const entry = { path: relative(repo, path) };
				if (!existsSync(path)) {
					problems.push(`${name} pair picture is missing at ${entry.path}`);
					pair[name] = entry;
					continue;
				}
				entry.sha256 = sha256(readFileSync(path));
				if (!existsSync(jsonPath)) {
					problems.push(`${name} pair record is missing at ${relative(repo, jsonPath)}`);
					pair[name] = entry;
					continue;
				}
				try {
					const pairRecord = JSON.parse(readFileSync(jsonPath, 'utf8'));
					entry.coreSha256 = pairRecord.coreSha256 ?? null;
					if (pairRecord.coreSha256 !== build.coreSha256)
						problems.push(
							`${name} pair core ${String(pairRecord.coreSha256)} is not ${build.coreSha256}`,
						);
				} catch (error) {
					problems.push(`${name} pair record is not JSON: ${error.message}`);
				}
				pair[name] = entry;
				if (problems.length === 0) pairPictures[name] = loadPng(path);
			}
			if (problems.length === 0) {
				const screenPicture = pairPictures.screen;
				const readBackPicture = pairPictures.readBack;
				if (
					screenPicture.width !== readBackPicture.width ||
					screenPicture.height !== readBackPicture.height
				)
					problems.push(
						`the pair pictures have different sizes: ${screenPicture.width}x${screenPicture.height} and ${readBackPicture.width}x${readBackPicture.height}`,
					);
				else {
					const pairDifference = compare(screenPicture, readBackPicture);
					const screenVsReadBack = {
						differPercent: pairDifference.differ,
						mean: pairDifference.mean,
						max: pairDifference.max,
					};
					const pairSeparates =
						pairDifference.differ >= SCREEN_CLASS_GAP.differPercent &&
						pairDifference.mean >= SCREEN_CLASS_GAP.mean;
					if (pairSeparates) {
						const delta = readBackDelta(firstPicture, screenPicture, readBackPicture);
						savedEvidence = {
							method: 'saved evidence: cross-GPU read-back delta check on the record pair',
							pair,
							screenVsReadBack,
							...delta,
							passed: delta.passed === true && delta.matched === false,
						};
						if (savedEvidence.passed) {
							classPassed = true;
							classBasis = 'saved evidence';
							classification =
								'screen (identical canvas and read-back; saved evidence not read-back)';
						}
					} else {
						savedEvidence = {
							method: 'saved evidence: cross-GPU read-back delta check on the record pair',
							applicable: false,
							reason:
								"the reference engine's screen and read-back agree; the saved pair cannot distinguish the read-back class",
							pair,
							screenVsReadBack,
						};
						classPassed = true;
						classBasis = 'classes agree';
						classification =
							'screen and read-back agree (identical on the phone; the reference pair does not separate a read-back class)';
					}
				}
			}
			if (problems.length > 0) {
				savedEvidence = {
					method: 'saved evidence: cross-GPU read-back delta check on the record pair',
					pair,
					passed: false,
					error: problems.join('; '),
				};
			}
		}
		const classCheck = {
			method: 'same-session canvas vs __null3dHold read-back',
			...sameSession,
			classification,
			basis: classBasis,
			passed: classPassed,
			...(savedEvidence && { savedEvidence }),
		};
		const metadata = {
			demo,
			query: QUERY,
			hold,
			method: 'WebGPU canvas.toBlob after the held frame, two loads',
			held: first.held,
			service: service.name,
			device,
			osVersion,
			userAgent: preflight.userAgent ?? null,
			chromeVersion: chromeVersion(preflight.userAgent),
			adapter: preflight.info ?? null,
			features: preflight.features ?? [],
			limits: preflight.limits ?? {},
			preferredCanvasFormat: preflight.preferredCanvasFormat ?? null,
			...build,
			preflight,
			deviceScreenshot: deviceScreenshot?.facts ?? null,
			loads: [first.facts, second.facts],
			classCheck,
			variation: {
				description: describeCompare(difference),
				differPercent: difference.differ,
				mean: difference.mean,
				max: difference.max,
				verdict: verdict.text,
				passed: verdict.passed,
			},
		};
		writeJson(`${out}.json`, metadata);
		if (!verdict.passed)
			throw new Error(
				`the two loads do not agree: ${verdict.text} (${describeCompare(difference)})`,
			);
		if (!classCheck.passed) {
			const detail = figures
				? `mean ${figures.mean.toFixed(4)}, max ${figures.max}, pixels that differ ${figures.differPercent.toFixed(3)}%`
				: classCheck.classification;
			const saved = classCheck.savedEvidence;
			const extra = saved
				? `; saved evidence: ${saved.error ?? `matched=${String(saved.matched)}, correlation=${String(saved.correlation)}`}`
				: '';
			throw new Error(`the canvas picture is the read-back class: ${detail}${extra}`);
		}
		renameSync(firstPath, out);
		renameSync(secondPath, out.replace(/\.png$/, '-second.png'));
		log(
			`wrote ${relative(repo, out)} (${first.png.length} bytes) and the second load; ${describeCompare(difference)}; class check ${classCheck.classification} (basis: ${classCheck.basis})`,
		);
	}
} catch (error) {
	log(`FAILED: ${error.message}`);
	process.exitCode = 1;
} finally {
	for (const fault of await service.closeAll()) log(`WARNING  ${fault}`);
}
