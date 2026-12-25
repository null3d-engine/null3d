// Captures the small CI sketch reference picture from Chrome on a BrowserStack Automate phone,
// through BrowserStack Local, with the same narrowed profile, address and engine build as the
// desktop reference. A preflight asks the phone's Chrome for a WebGPU adapter first; two fresh
// loads of the reference page must agree, and the canvas is captured with no recorder.
//
//   node bench/native-h2/creek-frame/web/ci-phone-reference.mjs --base https://bs-local.com:7431 \
//     --local-id creek-ci --out bench/native-h2/creek-frame/results/reference-chrome-pixel9-ci.png
//   node bench/native-h2/creek-frame/web/ci-phone-reference.mjs --dry-run

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fetchBrowsers, HUB_URL } from '../../runner/lib/api.mjs';
import { appiumClient } from '../../runner/lib/appium.mjs';
import { authHeaders, makeRedactor, readCredentials } from '../../runner/lib/credentials.mjs';
import { buildStamp, sleep, writeJson } from '../../runner/lib/util.mjs';
import {
	CI_HEIGHT,
	CI_HOLD,
	CI_PAGE,
	CI_PRESET,
	CI_WIDTH,
	checkReferenceFacts,
	ciQuery,
	preflightProblems,
} from './ci-shared.mjs';
import { canvasReadBackClass, compare, describe as describeCompare, judge } from './compare.mjs';
import { engineBuild, loadPng, option, repo } from './page.mjs';

const AUTOMATE_API = 'https://api.browserstack.com/automate';
const base = option('--base', '')?.replace(/\/+$/, '') ?? '';
const out = resolve(
	option('--out', resolve(repo, 'target/native-h2/creek-frame/ci/reference-pixel9.png')),
);
const device = option('--device', 'Google Pixel 9');
const osVersion = option('--os-version', '17.0');
const hold = Number(option('--hold', String(CI_HOLD)));
const omit = option('--omit');
const localIdentifier = option('--local-id');
const waitSeconds = Number(option('--wait', '900'));
const buildName = option('--build', 'creek-ci-reference');
const dryRun = process.argv.includes('--dry-run');
const preflightOnly = process.argv.includes('--preflight-only');
if (!Number.isFinite(hold) || hold <= 0) throw new Error('--hold takes a positive time in seconds');
if (!Number.isFinite(waitSeconds) || waitSeconds <= 0) throw new Error('--wait takes seconds');
if (!dryRun && !base)
	throw new Error(
		'--base names the HTTPS address of the dev server, such as https://bs-local.com:7431',
	);

const query = ciQuery({ hold, omit });
const build = engineBuild();
const credentials = readCredentials();
const redact = makeRedactor(credentials);
const logLines = [];
const log = (line) => {
	const clean = redact(String(line));
	logLines.push(clean);
	console.log(clean);
};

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
log(`device: ${device}, Android ${osVersion}: ${listed ? 'listed for real mobile' : 'NOT listed'}`);
if (!listed) throw new Error(`Automate lists no real ${device} on Android ${osVersion}`);
if (!/automate/i.test(String(plan.automate_plan ?? '')))
	throw new Error(`the account's plan '${plan.automate_plan}' does not name Automate`);
if (!sessionFree) throw new Error('no BrowserStack parallel session is free');
log(`engine: commit ${build.commit}, core sha256 ${build.coreSha256}`);
if (dryRun) {
	log('dry run: no session was started');
	process.exit(0);
}

const client = appiumClient(HUB_URL, authHeaders(credentials), { redact });
const sessionName = `ci reference ${device} ${buildStamp()}`;
const capabilities = {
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
		projectName: 'null3D CI sketch trial',
		buildName,
		sessionName,
		idleTimeout: 300,
		video: 'false',
		consoleLogs: 'info',
	},
};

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

/** Loads the reference page once and returns its exact canvas PNG, facts and, on load 1, read-back PNG. */
async function loadAndCapture(session, load) {
	const url = `${base}${CI_PAGE}?${query}`;
	log(`opening ${url} (load ${load})`);
	if (load > 1) await client.navigate(session, 'about:blank');
	await client.navigate(session, url);
	await answerPrompt(session);
	const raw = await waitFor(
		session,
		`const value = globalThis.__ciReference;
		return value ? JSON.stringify({
			ready: value.ready === true,
			error: value.error ?? null,
			facts: value.facts ?? null,
		}) : "";`,
		(value) =>
			typeof value === 'string' &&
			value.startsWith('{') &&
			(JSON.parse(value).ready || JSON.parse(value).error),
		{ label: `the reference page of load ${load}`, timeoutMs: waitSeconds * 1000, prompt: true },
	);
	const state = JSON.parse(raw);
	if (state.error) throw new Error(`the page did not hold its frame: ${state.error}`);
	const facts = state.facts;
	const checked = checkReferenceFacts(facts, hold);
	await execute(
		session,
		`(() => {
			globalThis.__ciCapture = null;
			(async () => {
				try {
					const canvas = document.querySelector('canvas');
					if (!canvas) throw new Error('the page has no canvas');
					const blob = await new Promise((resolve, reject) =>
						canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('the canvas gave no image'))), 'image/png'),
					);
					const reader = new FileReader();
					reader.onload = () => { globalThis.__ciCapture = { width: canvas.width, height: canvas.height, data: reader.result }; };
					reader.onerror = () => { globalThis.__ciCapture = { error: 'the image could not be read' }; };
					reader.readAsDataURL(blob);
				} catch (error) {
					globalThis.__ciCapture = { error: String(error?.message ?? error) };
				}
			})();
			return true;
		})();`,
	);
	const captured = await waitFor(
		session,
		'return globalThis.__ciCapture ? JSON.stringify(globalThis.__ciCapture) : "";',
		(value) => typeof value === 'string' && value.startsWith('{'),
		{ label: `the canvas picture of load ${load}`, timeoutMs: 120_000, prompt: true },
	);
	const picture = JSON.parse(captured);
	if (picture.error) throw new Error(`the canvas picture failed: ${picture.error}`);
	if (picture.width !== CI_WIDTH || picture.height !== CI_HEIGHT)
		throw new Error(
			`the canvas picture is ${picture.width} by ${picture.height}, not ${CI_WIDTH} by ${CI_HEIGHT}`,
		);
	if (typeof picture.data !== 'string' || !picture.data.startsWith('data:image/png;base64,'))
		throw new Error('the canvas answered no PNG data');
	const png = Buffer.from(picture.data.slice('data:image/png;base64,'.length), 'base64');
	let readBackPng;
	if (load === 1) {
		await execute(
			session,
			`(() => {
				globalThis.__ciReadBack = null;
				(async () => {
					try {
						const held = globalThis.__null3dHold;
						if (!held?.pixels) throw new Error('the page holds no read-back picture');
						const pixels = Uint8ClampedArray.from(held.pixels);
						if (pixels.length !== ${CI_WIDTH * CI_HEIGHT * 4})
							throw new Error('the read-back picture has ' + pixels.length + ' bytes');
						for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
						const board = document.createElement('canvas');
						board.width = ${CI_WIDTH};
						board.height = ${CI_HEIGHT};
						const context = board.getContext('2d');
						if (!context) throw new Error('the page has no 2D context');
						context.putImageData(new ImageData(pixels, ${CI_WIDTH}, ${CI_HEIGHT}), 0, 0);
						const blob = await new Promise((resolve, reject) =>
							board.toBlob((value) => (value ? resolve(value) : reject(new Error('the read-back canvas gave no image'))), 'image/png'),
						);
						const reader = new FileReader();
						reader.onload = () => { globalThis.__ciReadBack = { width: board.width, height: board.height, data: reader.result }; };
						reader.onerror = () => { globalThis.__ciReadBack = { error: 'the read-back image could not be read' }; };
						reader.readAsDataURL(blob);
					} catch (error) {
						globalThis.__ciReadBack = { error: String(error?.message ?? error) };
					}
				})();
				return true;
			})();`,
		);
		const readBack = JSON.parse(
			await waitFor(
				session,
				'return globalThis.__ciReadBack ? JSON.stringify(globalThis.__ciReadBack) : "";',
				(value) => typeof value === 'string' && value.startsWith('{'),
				{ label: 'the read-back picture of load 1', timeoutMs: 120_000, prompt: true },
			),
		);
		if (readBack.error) throw new Error(`the read-back picture failed: ${readBack.error}`);
		if (readBack.width !== CI_WIDTH || readBack.height !== CI_HEIGHT)
			throw new Error(
				`the read-back picture is ${readBack.width} by ${readBack.height}, not ${CI_WIDTH} by ${CI_HEIGHT}`,
			);
		if (typeof readBack.data !== 'string' || !readBack.data.startsWith('data:image/png;base64,'))
			throw new Error('the read-back picture answered no PNG data');
		readBackPng = Buffer.from(readBack.data.slice('data:image/png;base64,'.length), 'base64');
	}
	return { png, checked, facts, readBackPng };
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

let session;
let preflight;
try {
	session = await client.newSession(capabilities);
	log(`session: ${session}`);
	await client.navigate(session, `${base}${CI_PAGE}?preflight`);
	preflight = await waitFor(
		session,
		'return globalThis.__preflight ? JSON.stringify(globalThis.__preflight) : "";',
		(value) => typeof value === 'string' && value.startsWith('{'),
		{ label: 'the WebGPU preflight', timeoutMs: Math.min(waitSeconds, 180) * 1000, prompt: true },
	);
	preflight = JSON.parse(preflight);
	log(`preflight: ${JSON.stringify(preflight)}`);
	const problems = preflightProblems(preflight);
	if (problems.length > 0)
		throw new Error(`the phone's Chrome cannot draw the sketch:\n  ${problems.join('\n  ')}`);
	if (preflightOnly) {
		log('preflight passed; no reference was captured');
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
		const classPassed = sameSession.passed || exactZero;
		const classCheck = {
			method: 'same-session canvas vs __null3dHold read-back',
			...sameSession,
			classification: sameSession.passed
				? sameSession.classification
				: exactZero
					? 'screen and read-back agree (identical on the phone)'
					: sameSession.classification,
			basis: sameSession.passed ? 'same-session' : exactZero ? 'classes agree' : 'same-session',
			passed: classPassed,
		};
		const metadata = {
			kind: 'ci-phone-reference',
			page: CI_PAGE,
			query,
			hold,
			omit: omit ?? null,
			preset: CI_PRESET,
			width: CI_WIDTH,
			height: CI_HEIGHT,
			device,
			osVersion,
			userAgent: preflight.userAgent ?? null,
			chromeVersion: chromeVersion(preflight.userAgent),
			adapter: preflight.info ?? null,
			features: preflight.features ?? [],
			limits: preflight.limits ?? {},
			preferredCanvasFormat: preflight.preferredCanvasFormat ?? null,
			method: 'WebGPU canvas.toBlob after the held frame, two fresh loads, no recorder',
			held: first.checked,
			sessionId: session,
			...build,
			preflight,
			deviceScreenshot: deviceScreenshot
				? {
						width: deviceScreenshot.width ?? null,
						height: deviceScreenshot.height ?? null,
						bytes: deviceScreenshot.bytes.length,
					}
				: null,
			loads: [
				{ facts: first.checked, factsRaw: first.facts },
				{ facts: second.checked, factsRaw: second.facts },
			],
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
		if (!classPassed)
			throw new Error(`the canvas picture is the read-back class: ${classCheck.classification}`);
		renameSync(firstPath, out);
		renameSync(secondPath, out.replace(/\.png$/, '-second.png'));
		renameSync(readBackPath, out.replace(/\.png$/, '.load-1-read-back.png'));
		log(
			`wrote ${relative(repo, out)} (${first.png.length} bytes) and the second load; ${describeCompare(difference)}; class check ${classCheck.classification} (basis: ${classCheck.basis})`,
		);
	}
} catch (error) {
	log(`FAILED: ${redact(error.message)}`);
	process.exitCode = 1;
} finally {
	if (session) {
		try {
			await client.deleteSession(session);
		} catch (error) {
			if (!/invalid session|no such session|session.*not found/i.test(error.message))
				log(`ending the session failed: ${redact(error.message)}`);
		}
	}
	try {
		mkdirSync(dirname(out), { recursive: true });
		writeFileSync(`${out.replace(/\.png$/, '')}-log.txt`, `${logLines.join('\n')}\n`);
	} catch {}
}
