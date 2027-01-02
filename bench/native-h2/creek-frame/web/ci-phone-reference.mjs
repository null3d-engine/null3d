// Captures the small CI sketch reference picture from Chrome on a cloud phone, through
// the tunnel of its service, with the same narrowed profile, address and engine build as the
// desktop reference. A preflight asks the phone's Chrome for a WebGPU adapter first; two fresh
// loads of the reference page must agree, and the canvas is captured with no recorder.
//
//   node bench/native-h2/creek-frame/web/ci-phone-reference.mjs --base https://localhost.lambdatest.com:7431 \
//     --tunnel creek-ci --out bench/native-h2/creek-frame/results/reference-chrome-pixel9-ci.png
//   node bench/native-h2/creek-frame/web/ci-phone-reference.mjs --dry-run

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { phoneService } from '../../runner/lib/phone-service.mjs';
import { buildStamp, writeJson } from '../../runner/lib/util.mjs';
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
import {
	checkPhone,
	chromeVersion,
	pagePicture,
	phoneChrome,
	phoneOptions,
	preflightOf,
	screenOf,
} from './phone-chrome.mjs';

const out = resolve(
	option('--out', resolve(repo, 'target/native-h2/creek-frame/ci/reference-pixel9.png')),
);
const hold = Number(option('--hold', String(CI_HOLD)));
const omit = option('--omit');
const waitSeconds = Number(option('--wait', '900'));
const buildName = option('--build', 'creek-ci-reference');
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
const size = { width: CI_WIDTH, height: CI_HEIGHT };

const query = ciQuery({ hold, omit });
const build = engineBuild();
const service = phoneService();
const { client } = service;
const logLines = [];
const log = (line) => {
	const clean = service.redact(String(line));
	logLines.push(clean);
	console.log(clean);
};

await checkPhone({ check: service.check, log }, phone);
log(`engine: commit ${build.commit}, core sha256 ${build.coreSha256}`);
if (dryRun) {
	log('dry run: no session was started');
	process.exit(0);
}

const chrome = phoneChrome({ client, log });
service.closeOnStop();

/** Loads the reference page once and returns its exact canvas PNG, facts and, on load 1, read-back PNG. */
async function loadAndCapture(session, load) {
	const url = `${base}${CI_PAGE}?${query}`;
	log(`opening ${url} (load ${load})`);
	if (load > 1) await client.navigate(session, 'about:blank');
	await chrome.openUrl(session, url);
	const state = await chrome.waitForJson(
		session,
		`const value = globalThis.__ciReference;
		return value ? JSON.stringify({
			ready: value.ready === true,
			error: value.error ?? null,
			facts: value.facts ?? null,
		}) : "";`,
		{
			label: `the reference page of load ${load}`,
			timeoutMs: waitSeconds * 1000,
			done: ({ ready, error }) => ready || error,
		},
	);
	if (state.error) throw new Error(`the page did not hold its frame: ${state.error}`);
	const facts = state.facts;
	const checked = checkReferenceFacts(facts, hold);
	const png = await pagePicture({ client, chrome }, session, { size });
	const readBackPng =
		load === 1
			? await pagePicture({ client, chrome }, session, { size, readBack: true })
			: undefined;
	return { png, checked, facts, readBackPng };
}

try {
	const { id: session } = await service.open(undefined, phone, {
		build: buildName,
		session: `ci reference ${device} ${buildStamp()}`,
		tunnel,
	});
	log(`session: ${session}`);
	const url = `${base}${CI_PAGE}?preflight`;
	const preflight = await preflightOf(chrome, session, url, waitSeconds);
	log(`preflight: ${JSON.stringify(preflight)}`);
	const problems = preflightProblems(preflight);
	if (problems.length > 0)
		throw new Error(`the phone's Chrome cannot draw the sketch:\n  ${problems.join('\n  ')}`);
	if (preflightOnly) {
		log('preflight passed; no reference was captured');
	} else {
		const first = await loadAndCapture(session, 1);
		const second = await loadAndCapture(session, 2);
		const deviceScreenshot = await screenOf({ client, log }, session);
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
			service: service.name,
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
			deviceScreenshot: deviceScreenshot?.facts ?? null,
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
	log(`FAILED: ${error.message}`);
	process.exitCode = 1;
} finally {
	for (const fault of await service.closeAll()) log(`WARNING  ${fault}`);
	try {
		mkdirSync(dirname(out), { recursive: true });
		writeFileSync(`${out.replace(/\.png$/, '')}-log.txt`, `${logLines.join('\n')}\n`);
	} catch {}
}
