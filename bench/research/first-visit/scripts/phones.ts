// Times first and repeat visits of the first-visit page on BrowserStack Automate's phones. Each
// session is a new browser on a clean phone, so its first load is a cold visit, and each later load
// of the session a repeat one. `serve.ts` and a tunnel named as `TUNNEL` below must run. From the repository root:
//   bun bench/research/first-visit/scripts/phones.ts --device iphone13 --build base --sessions 3
// Options: --repeats <n> repeat visits in each session (2), --query <switches> for every load,
// --page <file> another page of the build,
// such as `compile.html` of the build `compile`, --port <n> the server's (6480), --label <name> for the result files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	authHeaders,
	capabilities,
	certificateScript,
	HUB_URL,
	readCredentials,
	redactor,
} from '../../../../tests/lib/browserstack.ts';
import type { CloudDevice } from '../../../../tests/lib/browserstack-devices.ts';
import { webDriver } from '../../../../tests/lib/webdriver.ts';
import { summary, type Visit } from './summary.ts';

const ios = { os: 'ios', browser: 'safari' } as const;
const android = { os: 'android', browser: 'chrome' } as const;
const DEVICES: Record<string, Omit<CloudDevice, 'tier'>> = {
	iphone13: { ...ios, runner: 'iphone13', device: 'iPhone 13', osVersion: '18' },
	iphone17: { ...ios, runner: 'iphone17', device: 'iPhone 17 Pro Max', osVersion: '26' },
	pixel9: { ...android, runner: 'pixel9', device: 'Google Pixel 9', osVersion: '15.0' },
	s23: { ...android, runner: 's23', device: 'Samsung Galaxy S23', osVersion: '13.0' },
};
/** How long a page may take to load before the certificate warning is taken to hold it. */
const PAGE_LOAD_MS = 20_000;
/** How many failed loads of a session are made up for with another load. */
const TRIES = 4;
const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
	const at = args.indexOf(`--${name}`);
	return at < 0 ? fallback : (args[at + 1] as string);
};
const name = option('device', 'iphone13');
/** The builds that each session visits, one after another: a second one stands for a new release. */
const builds = option('build', 'base').split(',');
const query = option('query', '');
const page = option('page', 'scene.html');
const label = option('label', `${name}-${builds.join('-')}`);
const phone = DEVICES[name];
if (!phone) throw new Error(`--device: use ${Object.keys(DEVICES).join(', ')}`);
const out = join(import.meta.dirname, '../results');
mkdirSync(out, { recursive: true });

/** How long one answer of the device cloud may take before the load counts as failed. */
const ANSWER_MS = 60_000;
/** The answer of `call`, or an error when a weak link loses it. */
const answer = <T>(call: Promise<T>): Promise<T> =>
	Promise.race([
		call,
		Bun.sleep(ANSWER_MS).then(() => {
			throw new Error('the device cloud did not answer');
		}),
	]);

const credentials = readCredentials();
const driver = webDriver(HUB_URL, authHeaders(credentials), redactor(credentials));
/**
 * The tunnel's name, given to BrowserStackLocal as `--local-identifier`. Without one, a session may
 * go through another tunnel of the account.
 */
const TUNNEL = 'null3d-first-visit';
/** True on one of the server's own pages. */
const LOADED = "return document.title === 'ready' || !!window.__firstVisit;";
/** What the browser shows, for a visit that gave no result. */
const STATE = `const p = window.__firstVisit;
return JSON.stringify({ page: location.href, title: document.title, text: document.body?.innerText.slice(0, 200), errors: p?.errors, marks: p?.marks.slice(-8), programs: p?.programs.length, slow: p?.slow.slice(-3) });`;
const READ = `const p = window.__firstVisit;
if (!p || !p.result) return null;
const files = performance.getEntriesByType('resource').map((r) => ({ name: r.name.split('/').pop().split('?')[0], from: r.startTime, to: r.responseEnd, bytes: r.encodedBodySize }));
const lists = Object.entries(localStorage).filter(([key]) => key.startsWith('null3d.pipelines:'));
return JSON.stringify({ ...p, files, lists });`;

for (let s = 1; s <= Number(option('sessions', '1')); s++) {
	const names = {
		build: `first-visit ${label}`,
		session: `${label} ${s}`,
		localIdentifier: TUNNEL,
	};
	const session = await driver.newSession({
		...capabilities(phone as CloudDevice, names),
		timeouts: { pageLoad: PAGE_LOAD_MS },
	});
	// The account runs one session at a time, so a run that is stopped gives its phone back.
	const release = () => void driver.deleteSession(session).finally(() => process.exit(1));
	process.once('SIGTERM', release);
	const visits: Visit[] = [];
	try {
		const base = `https://bs-local.com:${option('port', '6480')}`;
		// Loads a page and passes the certificate warning that Safari shows in its place, which it can
		// report as a failed load. The first page of the session is an empty one, so the first scene
		// load is still a cold visit.
		const open = async (path: string) => {
			const failed = await answer(driver.navigate(session, `${base}/${path}`)).then(
				() => undefined,
				(error: Error) => error,
			);
			if (await answer(driver.execute(session, LOADED)).catch(() => false)) return;
			const pass = certificateScript(phone as CloudDevice);
			if (!pass) throw failed ?? new Error(`${path} did not load`);
			console.log(`passing the certificate warning at ${path}`);
			await answer(driver.execute(session, pass));
		};
		await open('blank.html');
		// A file that the tunnel loses fails the start before any shader compiles. So a failed load is
		// kept and loaded again, and the first whole load after it still meets a cold compiler.
		const planned = (Number(option('repeats', '2')) + 1) * builds.length;
		let whole = 0;
		for (let load = 0; whole < planned && load < planned + TRIES; load++) {
			const build = builds[Math.floor((whole * builds.length) / planned)] as string;
			await open(`${build}/${page}?${query}`).catch((error: Error) => console.log(error.message));
			let text: unknown = null;
			for (const until = Date.now() + 150_000; text === null && Date.now() < until; ) {
				await Bun.sleep(1000);
				text = await answer(driver.execute(session, READ)).catch(() => null);
			}
			const state =
				text ?? (await answer(driver.execute(session, STATE)).catch((e: Error) => e.message));
			const visit = (
				text ? JSON.parse(text as string) : { result: { error: `no result in 150 s: ${state}` } }
			) as Visit;
			visits.push(visit);
			const failed = !visit.marks || visit.result?.error !== undefined;
			const kind = failed ? 'failed load' : whole === 0 ? 'cold' : `repeat ${whole}`;
			const after = whole === 0 && load > 0 && !failed ? ` after ${load} failed` : '';
			if (!failed) whole++;
			console.log(
				`${label} session ${s} ${builds.length > 1 ? `${build} ` : ''}${kind}${after}: ${visit.marks ? summary(visit) : JSON.stringify(visit.result)}`,
			);
		}
	} finally {
		process.off('SIGTERM', release);
		await answer(driver.deleteSession(session)).catch(() => {});
		writeFileSync(join(out, `${label}-${s}.json`), JSON.stringify(visits));
	}
}
