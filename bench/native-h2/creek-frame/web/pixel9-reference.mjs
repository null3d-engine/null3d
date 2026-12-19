// Captures a demo's reference picture from Chrome on a cloud phone, through the tunnel of its
// service (BrowserStack Local, or TestMu AI's tunnel), with the same limited GPU profile, page
// address and engine build as the desktop reference. Before it loads the demo page it opens a
// one-page preflight that asks the phone's Chrome for a WebGPU adapter and checks the features and
// limits the record needs; a phone that fails the check stops the run before the page loads.
//
//   node bench/native-h2/creek-frame/web/pixel9-reference.mjs --base https://bs-local.com:5173 \
//     --demo terrain --out target/native-h2/creek-frame/pixel9/reference-terrain.png
//   node bench/native-h2/creek-frame/web/pixel9-reference.mjs --dry-run --demo terrain
//   node bench/native-h2/creek-frame/web/pixel9-reference.mjs --demo creek \
//     --device "Samsung Galaxy S25" --os-version 17.0 \
//     --out bench/native-h2/creek-frame/results/reference-chrome-galaxys25-creek.png
//
// Options:
//   --demo <name>      the demo that the page draws; default creek
//   --service <name>   browserstack or testmu; default browserstack. TestMu's phones reach this
//                      computer as https://localhost.lambdatest.com, and need --local-id
//   --device <name>    the phone; default "Google Pixel 9"
//   --base <url>       the HTTPS dev server address the phone opens through the tunnel
//   --out <file>       where the reference picture goes; default
//                      target/native-h2/creek-frame/pixel9/reference-<demo>.png, or
//                      target/native-h2/creek-frame/pixel9/reference.png for creek
//   --record <folder>  the record whose engine build and needs it must match; default
//                      target/native-h2/creek-frame/<demo>, or target/native-h2/creek-frame/low
//                      for creek
//   --hold <seconds>   the time that the page holds; default 1
//   --gpu <path>       the GPU path that the page draws on, webgpu or compat; default webgpu
//   --os-version <v>   the phone's Android version; default 17.0
//   --local-id <id>    the name of the tunnel, when it has one
//   --wait <seconds>   how long to wait for the preflight and the held frame; default 900
//   --dry-run          check the account, plan, device list and engine build, and start no session
//   --preflight-only   start a session, run only the preflight check, and end the session

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { openSessions } from '../../phones/services.mjs';
import { fetchBrowsers, HUB_URL } from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import {
	readTestMuCredentials,
	HUB_URL as TESTMU_HUB,
	testMuApi,
	testMuCapabilities,
} from '../../runner/lib/testmu.mjs';
import { buildStamp, sha256, sleep, writeJson } from '../../runner/lib/util.mjs';
import {
	canvasReadBackClass,
	compare,
	describe as describeCompare,
	judge,
	readBackDelta,
	SCREEN_CLASS_GAP,
} from './compare.mjs';
import { engineBuild, loadPng, option, repo } from './page.mjs';

const AUTOMATE_API = 'https://api.browserstack.com/automate';
const PAGE = '/bench/native-h2/creek-frame/web/reference-phone.html';

const optionValue = (name, fallback) => option(name, fallback);
const base = optionValue('--base')?.replace(/\/+$/, '');
const demo = optionValue('--demo', 'creek');
if (!/^[a-z0-9-]+$/i.test(demo)) throw new Error(`--demo takes a demo name, not '${demo}'`);
const recordDefault =
	demo === 'creek'
		? resolve(repo, 'target/native-h2/creek-frame/low')
		: resolve(repo, `target/native-h2/creek-frame/${demo}`);
const outDefault =
	demo === 'creek'
		? resolve(repo, 'target/native-h2/creek-frame/pixel9/reference.png')
		: resolve(repo, `target/native-h2/creek-frame/pixel9/reference-${demo}.png`);
const record = resolve(optionValue('--record', recordDefault));
const out = resolve(optionValue('--out', outDefault));
const hold = Number(optionValue('--hold', '1'));
const gpu = optionValue('--gpu', 'webgpu');
if (!['webgpu', 'compat'].includes(gpu)) throw new Error('--gpu takes webgpu or compat');
const QUERY = `demo=${demo}&ui=off&preset=low&hold=${hold}&gpu=${gpu}&threads=off&render=main&stats=off&bench&display-check=off&preset-check=off`;
const osVersion = optionValue('--os-version', '17.0');
const device = optionValue('--device', 'Google Pixel 9');
const deviceTag =
	device === 'Google Pixel 9' ? 'pixel9' : device.toLowerCase().replace(/[^a-z0-9]+/g, '');
const localIdentifier = optionValue('--local-id');
const waitSeconds = Number(optionValue('--wait', '900'));
const dryRun = process.argv.includes('--dry-run');
const preflightOnly = process.argv.includes('--preflight-only');

const serviceName = optionValue('--service', 'browserstack');
if (!['browserstack', 'testmu'].includes(serviceName))
	throw new Error('--service takes browserstack or testmu');
if (serviceName === 'testmu' && !localIdentifier)
	throw new Error('--service testmu needs --local-id, the name of the tunnel');

if (!Number.isFinite(hold) || hold <= 0) throw new Error('--hold takes a positive time in seconds');
if (!Number.isFinite(waitSeconds) || waitSeconds <= 0) throw new Error('--wait takes seconds');
if (!dryRun && !base)
	throw new Error(
		'--base names the HTTPS address of the dev server, such as https://bs-local.com:5173',
	);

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

const credentials = serviceName === 'testmu' ? readTestMuCredentials() : readCredentials();
const redact = makeRedactor(credentials);
const log = (line) => console.log(redact(line));

/** An error response for an Automate REST call, with its text redacted. */
async function apiCall(path) {
	let response;
	let text;
	try {
		response = await fetch(`${AUTOMATE_API}${path}`, {
			headers: authHeaders(credentials),
			signal: AbortSignal.timeout(60_000),
		});
		text = await response.text();
	} catch (error) {
		throw new Error(redact(`BrowserStack's API did not answer ${path}: ${error.message}`));
	}
	if (response.status === 401) throw new Error(`BrowserStack refused the credentials for ${path}`);
	if (!response.ok)
		throw new Error(
			redact(`BrowserStack's API answered ${path} with ${response.status}: ${text.slice(0, 300)}`),
		);
	return JSON.parse(text);
}

/** Checks the BrowserStack plan and phone, and returns how to open Chrome there. */
async function browserStackChrome() {
	const plan = await apiCall('/plan.json');
	const browsers = await fetchBrowsers(credentials, { redact });
	const listed = (browsers ?? []).some(
		(entry) =>
			String(entry?.os).toLowerCase() === 'android' &&
			entry?.device === device &&
			String(entry?.os_version) === osVersion &&
			entry?.real_mobile === true,
	);
	const running = Number(plan.parallel_sessions_running);
	const allowed = Number(plan.parallel_sessions_max_allowed);
	const sessionFree = Number.isFinite(running) && Number.isFinite(allowed) && running < allowed;
	log(
		`plan: ${plan.automate_plan}, ${plan.parallel_sessions_running} of ${plan.parallel_sessions_max_allowed} parallel sessions in use (${sessionFree ? 'a session is free' : 'no session is free'})`,
	);
	log(
		`device: ${device}, Android ${osVersion}: ${listed ? 'listed for real mobile' : 'NOT listed'}`,
	);
	if (!listed) throw new Error(`Automate lists no real ${device} on Android ${osVersion}`);
	const planOk = /automate/i.test(String(plan.automate_plan ?? ''));
	if (!planOk) throw new Error(`the account's plan '${plan.automate_plan}' does not name Automate`);
	if (!sessionFree) throw new Error('no BrowserStack parallel session is free');
	return {
		hub: HUB_URL,
		capabilities: {
			browserName: 'chrome',
			acceptInsecureCerts: true,
			'bstack:options': {
				userName: credentials.user,
				accessKey: credentials.key,
				deviceName: device,
				osVersion,
				realMobile: 'true',
				acceptInsecureCerts: 'true',
				local: 'true',
				...(localIdentifier && { localIdentifier }),
				projectName: `null3D ${demo} trial`,
				buildName: `${demo}-${deviceTag}-reference`,
				sessionName,
				idleTimeout: 300,
				video: 'false',
				consoleLogs: 'info',
			},
		},
	};
}

/** Checks the TestMu plan, and returns how to open Chrome there. Its phone list is not complete. */
async function testMuChrome() {
	const api = testMuApi(credentials, { redact });
	await api.check();
	const phone = { device, osVersion };
	const region = await api.regionOf(phone);
	log(
		`device: ${device}, Android ${osVersion}: ${region ? `listed in ${region}` : 'not listed now'}`,
	);
	const names = {
		build: `${demo}-${deviceTag}-reference`,
		session: sessionName,
		tunnel: localIdentifier,
	};
	return { hub: TESTMU_HUB, capabilities: testMuCapabilities(phone, undefined, names, region) };
}

log(`demo: ${demo}; record: ${relative(repo, record)}`);
const sessionName = `${demo} ${deviceTag} preflight ${buildStamp()}`;
const { hub, capabilities } = await (serviceName === 'testmu'
	? testMuChrome()
	: browserStackChrome());
if (dryRun) {
	log('dry run: no session was started');
	process.exit(0);
}

const client = appiumClient(hub, authHeaders(credentials), { redact });
const sessions = openSessions(client);

/** Closes the phone, also one that is still opening, and says when it may still be open. */
async function closePhone() {
	for (const fault of await sessions.closeAll()) log(`ending the session failed: ${fault}`);
}

for (const [signal, code] of [
	['SIGINT', 130],
	['SIGTERM', 143],
])
	process.once(signal, async () => {
		log('closing the phone; stop again to leave it open');
		await closePhone();
		process.exit(code);
	});

/** Reads the phone's page through a script, with the account's secrets removed from errors. */
async function execute(session, script, args = []) {
	try {
		return await client.execute(session, script, args);
	} catch (error) {
		throw new Error(redact(error.message));
	}
}

const ALLOW_TEXT =
	/wants to access other apps and services|access devices on your local network|local network/i;
const ELEMENT_KEY = 'element-6066-11e4-a52e-4f735466cecf';

/** Taps Allow on the device's local network permission prompt, when one is up. */
async function answerPrompt(session) {
	let previous;
	try {
		previous = await client.context(session);
	} catch {
		return false;
	}
	if (!previous) return false;
	try {
		if (previous !== 'NATIVE_APP') await client.setContext(session, 'NATIVE_APP');
		const source = await client.source(session);
		if (!ALLOW_TEXT.test(source)) return false;
		const found = await client.findElements(session, 'xpath', '//*[@text="Allow"]');
		for (const element of found) {
			const id =
				typeof element === 'string' ? element : (element?.ELEMENT ?? element?.[ELEMENT_KEY]);
			if (!id) continue;
			await client.clickElement(session, id);
			log('tapped Allow on the local network prompt');
			return true;
		}
		return false;
	} catch {
		return false;
	} finally {
		if (previous && previous !== 'NATIVE_APP') {
			try {
				await client.setContext(session, previous);
			} catch {}
		}
	}
}

/** Waits for a page global, and returns what it holds. */
async function waitFor(session, read, done, { label, timeoutMs, prompt = false }) {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = await execute(session, read);
		if (done(value)) return value;
		if (prompt) await answerPrompt(session);
		if (Date.now() >= deadline)
			throw new Error(`${label} timed out: ${JSON.stringify(value).slice(0, 400)}`);
		await sleep(1000);
	}
}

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
		await client.navigate(session, url);
		await answerPrompt(session);
		const held = await waitFor(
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
			(value) =>
				typeof value === 'string' &&
				value.startsWith('{') &&
				(JSON.parse(value).ready || JSON.parse(value).error),
			{ label: `the held frame of load ${load}`, timeoutMs: waitSeconds * 1000, prompt: true },
		);
		const state = JSON.parse(held);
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
		await execute(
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
	await execute(
		session,
		`(() => {
			globalThis.__creekCapture = null;
			(async () => {
				try {
					const canvas = document.querySelector('canvas');
					if (!canvas) throw new Error('the page has no canvas');
					const blob = await new Promise((resolve, reject) =>
						canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('the canvas gave no image'))), 'image/png'),
					);
					const reader = new FileReader();
					reader.onload = () => { globalThis.__creekCapture = { width: canvas.width, height: canvas.height, data: reader.result }; };
					reader.onerror = () => { globalThis.__creekCapture = { error: 'the image could not be read' }; };
					reader.readAsDataURL(blob);
				} catch (error) {
					globalThis.__creekCapture = { error: String(error?.message ?? error) };
				}
			})();
			return true;
		})();`,
	);
	const captured = await waitFor(
		session,
		'return globalThis.__creekCapture ? JSON.stringify(globalThis.__creekCapture) : "";',
		(value) => typeof value === 'string' && value.startsWith('{'),
		{ label: `the canvas picture of load ${load}`, timeoutMs: 120_000, prompt: true },
	);
	const picture = JSON.parse(captured);
	if (picture.error) throw new Error(`the canvas picture failed: ${picture.error}`);
	if (picture.width !== 960 || picture.height !== 540)
		throw new Error(`the canvas picture is ${picture.width} by ${picture.height}, not 960 by 540`);
	if (typeof picture.data !== 'string' || !picture.data.startsWith('data:image/png;base64,'))
		throw new Error('the canvas answered no PNG data');
	const png = Buffer.from(picture.data.slice('data:image/png;base64,'.length), 'base64');
	let readBackPng;
	if (load === 1) {
		await execute(
			session,
			`(() => {
				globalThis.__creekReadBack = null;
				(async () => {
					try {
						const hold = globalThis.__null3dHold;
						if (!hold?.pixels) throw new Error('the page holds no read-back picture');
						const pixels = Uint8ClampedArray.from(hold.pixels);
						if (pixels.length !== 960 * 540 * 4)
							throw new Error('the read-back picture has ' + pixels.length + ' bytes');
						for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
						const board = document.createElement('canvas');
						board.width = 960;
						board.height = 540;
						const context = board.getContext('2d');
						if (!context) throw new Error('the page has no 2D context');
						context.putImageData(new ImageData(pixels, 960, 540), 0, 0);
						const blob = await new Promise((resolve, reject) =>
							board.toBlob((value) => (value ? resolve(value) : reject(new Error('the read-back canvas gave no image'))), 'image/png'),
						);
						const reader = new FileReader();
						reader.onload = () => { globalThis.__creekReadBack = { width: board.width, height: board.height, data: reader.result }; };
						reader.onerror = () => { globalThis.__creekReadBack = { error: 'the read-back image could not be read' }; };
						reader.readAsDataURL(blob);
					} catch (error) {
						globalThis.__creekReadBack = { error: String(error?.message ?? error) };
					}
				})();
				return true;
			})();`,
		);
		const readBack = JSON.parse(
			await waitFor(
				session,
				'return globalThis.__creekReadBack ? JSON.stringify(globalThis.__creekReadBack) : "";',
				(value) => typeof value === 'string' && value.startsWith('{'),
				{ label: 'the read-back picture of load 1', timeoutMs: 120_000, prompt: true },
			),
		);
		if (readBack.error) throw new Error(`the read-back picture failed: ${readBack.error}`);
		if (readBack.width !== 960 || readBack.height !== 540)
			throw new Error(
				`the read-back picture is ${readBack.width} by ${readBack.height}, not 960 by 540`,
			);
		if (typeof readBack.data !== 'string' || !readBack.data.startsWith('data:image/png;base64,'))
			throw new Error('the read-back picture answered no PNG data');
		readBackPng = Buffer.from(readBack.data.slice('data:image/png;base64,'.length), 'base64');
	}
	return { png, facts, readBackPng, held: state };
}

/** The Chrome version named in a user agent string. */
function chromeVersion(userAgent) {
	return /Chrome\/([0-9.]+)/.exec(String(userAgent ?? ''))?.[1] ?? null;
}

/** The width and height of a PNG file. */
function pngSize(bytes) {
	if (bytes.length < 24 || bytes.toString('latin1', 1, 4) !== 'PNG') return {};
	return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/**
 * Chrome on TestMu's phones stops at this computer's development certificate, whatever the session's
 * options say. This goes on from Chrome's warning to the page, and the choice holds for the session.
 */
const PASS_WARNING = `const link = location.protocol === 'chrome-error:' && document.getElementById('proceed-link');
if (link) link.click();
return Boolean(link);`;

let session;
let preflight;
try {
	session = await sessions.open(capabilities);
	log(`session: ${session}`);
	const preflightUrl = `${base}${PAGE}?preflight`;
	await client.navigate(session, preflightUrl);
	if (await client.execute(session, PASS_WARNING)) log('went on past the certificate warning');
	preflight = await waitFor(
		session,
		'return globalThis.__preflight ? JSON.stringify(globalThis.__preflight) : "";',
		(value) => typeof value === 'string' && value.startsWith('{'),
		{
			label: 'the WebGPU preflight',
			timeoutMs: Math.min(waitSeconds, 180) * 1000,
			prompt: true,
		},
	);
	preflight = JSON.parse(preflight);
	log(`preflight: ${JSON.stringify(preflight)}`);
	const full = preflight.features?.includes('core-features-and-limits') ?? false;
	const lacks = preflight.adapter ? gpu === 'webgpu' && !full : preflight.secure;
	if (lacks && !preflight.error) {
		// The answer is a result of its own: this phone needs another phone's picture.
		writeJson(`${out}.json`, {
			demo,
			webgpu: false,
			offered: preflight.adapter ? 'only the compatibility mode' : 'no WebGPU',
			service: serviceName,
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
		let deviceScreenshot = null;
		try {
			const shot = await client.screenshot(session);
			if (shot) {
				const bytes = Buffer.from(shot, 'base64');
				deviceScreenshot = { bytes, ...pngSize(bytes) };
			}
		} catch (error) {
			log(`the device screenshot failed: ${redact(error.message)}`);
		}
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
			service: serviceName,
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
			deviceScreenshot: deviceScreenshot
				? {
						width: deviceScreenshot.width ?? null,
						height: deviceScreenshot.height ?? null,
						bytes: deviceScreenshot.bytes.length,
					}
				: null,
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
	log(`FAILED: ${redact(error.message)}`);
	process.exitCode = 1;
} finally {
	await closePhone();
}
