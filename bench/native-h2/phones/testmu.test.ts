// The TestMu connection against a fake service: what it sends, how it reads the answers, and that
// the account stays out of every address, body and error. No test here reaches the real service.

import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { searchTerms, thisComputer } from '../../../tools/lib/private-data.ts';
import { deathIn, failureIn } from '../runner/lib/app-log.mjs';
import { AppiumError } from '../runner/lib/appium.mjs';
import { OPEN_TRIES, openSessions, phoneService } from '../runner/lib/phone-service.mjs';
import { readTestMuCredentials, testMuCapabilities, testMuPhone } from '../runner/lib/testmu.mjs';
import { takePhone } from './phone.mjs';
import { wrongPhone } from './rules.mjs';
import { lostAsk, takeRun, withWholeLog } from './runs.mjs';
import { zipOf } from './zip-of.ts';

const ACCOUNT = { user: 'a-fake-user', key: 'a-fake-key' };
const PHONE = { key: 'moto', device: 'Motorola Moto G54 5G', osVersion: '15.0' };
const APP = {
	record: { path: 'out/live-debug.apk', sha256: 'abcdef0123456789' },
	bytes: Buffer.from('app'),
};
const NAMES = { build: 'phones-now', session: 'moto picture' };
const ID = 'session-1';
const DEVICE = { manufacturer: 'motorola', model: 'moto g54 5G', platformVersion: '15' };
const APP_LINE = '12-19 15:27:08.821  4242  4243 I null3d  : NULL3D_CI_FRAME_OK ms=1';

interface Sent {
	readonly route: string;
	readonly url: string;
	readonly body: unknown;
	readonly sign: string | null;
}
interface Answer {
	readonly status?: number;
	readonly body: unknown;
}
type Answers = Record<string, (sent: Sent, times: number) => Answer>;

const value = (body: unknown): Answer => ({ body: { value: body } });

/** A service that answers like the real one, with some answers changed. */
function fakeService(changes: Answers = {}) {
	const sent: Sent[] = [];
	const waits: number[] = [];
	const answers: Answers = {
		'GET /org/concurrency': () => ({
			body: { data: { max_concurrency: 1, running: 0, queued: 0 } },
		}),
		'GET /automation/api/v1/sessions': () => ({ body: { data: null } }),
		'GET /list': ({ url }) => ({
			body: [
				{ deviceName: 'Pixel 9', platformVersion: '16', platformName: 'android' },
				...(url.includes('region=eu')
					? [{ deviceName: 'Moto G54 5G', platformVersion: '15', platformName: 'android' }]
					: []),
			],
		}),
		'POST /app/upload/realDevice': () => ({ body: { app_url: 'lt://APP1' } }),
		'POST /session': () => value({ sessionId: ID, capabilities: {} }),
		[`POST /session/${ID}/log`]: () =>
			value([{ message: '12-19 15:27:08.820  99  99 I Other: x' }, { message: APP_LINE }]),
		[`GET /session/${ID}/screenshot`]: () => value(Buffer.from('a picture').toString('base64')),
		[`POST /session/${ID}/execute/sync`]: ({ body }) => {
			const { script, args } = body as { script: string; args: { text: string }[] };
			if (script === 'mobile: deviceInfo') return value(DEVICE);
			if (script !== 'lambda-adb') return value(Buffer.from('a file').toString('base64'));
			return args[0]?.text === 'dumpsys SurfaceFlinger'
				? value(
						'Build\nGLES: Imagination Technologies, PowerVR B-Series BXM-8-256, OpenGL ES 3.2 build 1.18\nRegion',
					)
				: { status: 500, body: 'no such command' };
		},
		[`DELETE /session/${ID}`]: () => value(null),
		[`PATCH /sessions/${ID}`]: () => ({ body: { status: 'success' } }),
		[`GET /sessions/${ID}/log/devicelogzip`]: (_sent, times) =>
			times < 3 ? { body: '' } : { body: zipOf('the whole log') },
		...changes,
	};
	const counts = new Map<string, number>();
	const fetchFn = async (url: string, request: RequestInit = {}) => {
		const path = new URL(url).pathname.replace(/^\/(wd\/hub|mobile-automation\/api\/v1)/, '');
		const route = `${request.method ?? 'GET'} ${path}`;
		const form =
			request.body instanceof FormData ? Object.fromEntries(request.body.entries()) : undefined;
		const one: Sent = {
			route,
			url,
			body: form ?? (request.body ? JSON.parse(String(request.body)) : undefined),
			sign: new Headers(request.headers).get('authorization'),
		};
		sent.push(one);
		counts.set(route, (counts.get(route) ?? 0) + 1);
		const answer = answers[route]?.(one, counts.get(route) ?? 0) ?? { status: 404, body: route };
		const plain = typeof answer.body === 'string' || answer.body instanceof Uint8Array;
		const body = plain ? (answer.body as string) : JSON.stringify(answer.body);
		return new Response(body, { status: answer.status ?? 200 });
	};
	const sleep = async (ms: number) => void waits.push(ms);
	const service = phoneService({
		credentials: ACCOUNT,
		fetchFn: fetchFn as typeof fetch,
		sleep,
	});
	return { service, sent, waits, count: (route: string) => counts.get(route) ?? 0 };
}
const errorOf = (run: () => Promise<unknown>) =>
	run().then(
		() => 'no error',
		(error: Error) => error.message,
	);

describe('a whole run on the fake service', () => {
	test('upload, open, log, picture, file and close', async () => {
		const { service, sent, waits } = fakeService();
		await service.check(PHONE);
		const app = await service.upload(APP);
		expect(app).toBe('lt://APP1');
		const session = await service.open(app, PHONE, NAMES);
		expect(await session.facts()).toEqual({
			...DEVICE,
			gpu: {
				vendor: 'Imagination Technologies',
				renderer: 'PowerVR B-Series BXM-8-256',
				driver: 'OpenGL ES 3.2 build 1.18',
			},
		});
		expect(await session.readLog()).toBe(APP_LINE);
		expect((await session.screenshot()).toString()).toBe('a picture');
		expect((await session.pull(['/sdcard/a.png'])).toString()).toBe('a file');
		const { log, mark } = await service.close(session);
		expect(log).toBe('the whole log');
		expect(waits.length).toBe(3);
		await mark(true);

		const body = (route: string) => sent.find((one) => one.route === route)?.body;
		expect(body('POST /app/upload/realDevice')).toMatchObject({
			name: 'live-debug.apk',
			custom_id: 'phones-abcdef01',
		});
		const options = (
			body('POST /session') as {
				capabilities: { alwaysMatch: Record<string, Record<string, unknown>> };
			}
		).capabilities.alwaysMatch['LT:Options'];
		expect(options).toMatchObject({
			app: 'lt://APP1',
			deviceName: 'Moto G54 5G',
			platformVersion: '15',
			region: 'EU',
			isRealMobile: true,
			autoLaunch: false,
		});
		expect(body(`PATCH /sessions/${ID}`)).toEqual({ status_ind: 'passed' });
		const order = sent.map((one) => one.route);
		expect(order.indexOf(`DELETE /session/${ID}`)).toBeLessThan(
			order.indexOf(`GET /sessions/${ID}/log/devicelogzip`),
		);
	});
	test('an app that holds a mail address of the git settings goes to no service', async () => {
		// Two invented addresses come after those of the computer, as git lists its settings.
		const mails = ['work@feather-mill.test', 'home@feather-mill.test'];
		const settings: Record<string, string> = { GIT_CONFIG_COUNT: String(mails.length) };
		mails.forEach((mail, i) => {
			settings[`GIT_CONFIG_KEY_${i}`] = 'user.email';
			settings[`GIT_CONFIG_VALUE_${i}`] = mail;
		});
		const before = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
		const refused = 'live-debug.apk holds private data of this computer';
		Object.assign(process.env, settings);
		try {
			expect(thisComputer().mails).toEqual(expect.arrayContaining(mails));
			for (const mail of mails) {
				const bytes = Buffer.from(`write to ${mail}`);
				const { service, sent } = fakeService();
				await expect(service.upload({ ...APP, bytes })).rejects.toThrow(refused);
				expect(sent).toEqual([]);
			}
		} finally {
			for (const [key, value] of Object.entries(before))
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
		}
	});
	test('an app that holds private data of this computer goes to no service', async () => {
		const held = searchTerms(thisComputer()).terms[0]?.text ?? '';
		const bytes = Buffer.from(`built in /${held}/app`);
		const refused = 'live-debug.apk holds private data of this computer';
		const { service, sent } = fakeService();
		await expect(service.upload({ ...APP, bytes })).rejects.toThrow(refused);
		expect(sent).toEqual([]);
		expect(await service.upload(APP)).toBe('lt://APP1');
	});
	test('the account travels in the sign-in header alone', async () => {
		const { service, sent } = fakeService();
		const session = await service.open(await service.upload(APP), PHONE, NAMES);
		await (await service.close(session)).mark(false);
		const header = `Basic ${Buffer.from(`${ACCOUNT.user}:${ACCOUNT.key}`).toString('base64')}`;
		for (const { url, body, sign } of sent) {
			expect(sign).toBe(header);
			const text = `${url} ${JSON.stringify(body ?? '')}`;
			for (const secret of Object.values(ACCOUNT)) expect(text).not.toContain(secret);
		}
	});
	test('a phone that hides its GPU keeps its other facts', async () => {
		const { service } = fakeService({
			[`POST /session/${ID}/execute/sync`]: ({ body }) =>
				JSON.stringify(body).includes('dumpsys')
					? { status: 500, body: { value: { error: 'unknown error', message: 'not allowed' } } }
					: value(DEVICE),
		});
		const session = await service.open('lt://APP1', PHONE, NAMES);
		expect(await session.facts()).toEqual({ ...DEVICE, gpu: null });
	});
});

describe('what stops a run before it opens a phone', () => {
	const limit = (most: number, running: number): Answers => ({
		'GET /org/concurrency': () => ({
			body: { data: { max_concurrency: most, running, queued: 0 } },
		}),
	});
	test('a plan without app sessions, and a plan in use', async () => {
		expect(await errorOf(() => fakeService(limit(0, 0)).service.check(PHONE))).toContain(
			'allows no app session',
		);
		expect(await errorOf(() => fakeService(limit(1, 1)).service.check(PHONE))).toContain('in use');
	});
	test('a browser on a phone takes the place of an app, and one on a desktop does not', async () => {
		const running = (...platforms: string[]) =>
			fakeService({
				'GET /automation/api/v1/sessions': () => ({
					body: { data: platforms.map((platform) => ({ platform })) },
				}),
			}).service.check(PHONE);
		expect(await errorOf(() => running('win10', 'ios-26.0'))).toContain('0 app and 1 browser');
		expect(await errorOf(() => running('android-16.0'))).toContain('in use');
		expect(await errorOf(() => running('win10', 'macOS Tahoe'))).toBe('no error');
	});
	test('the check names the data center that lists the phone', async () => {
		const { service } = fakeService();
		expect(await service.check(PHONE)).toBe('eu');
		expect(await service.check({ ...PHONE, osVersion: '14' })).toBeUndefined();
	});
	test('an answer without figures', async () => {
		const { service } = fakeService({ 'GET /org/concurrency': () => ({ body: { data: {} } }) });
		expect(await errorOf(() => service.check(PHONE))).toContain('without figures');
	});
	test('each session waits for a free place, and opens none when the place stays taken', async () => {
		const route = 'GET /org/concurrency';
		const busy = { body: { data: { max_concurrency: 1, running: 1, queued: 0 } } };
		const free = { body: { data: { max_concurrency: 1, running: 0, queued: 0 } } };
		const soon = fakeService({ [route]: (_sent, times) => (times < 3 ? busy : free) });
		await soon.service.open('lt://APP1', PHONE, NAMES);
		expect(soon.waits).toEqual([5000, 5000]);
		const never = fakeService({ [route]: () => busy });
		expect(await errorOf(() => never.service.open('lt://APP1', PHONE, NAMES))).toContain('in use');
		expect(never.count('POST /session')).toBe(0);
	});
	test('a refused account is not tried again', async () => {
		const { service, count } = fakeService({
			'GET /org/concurrency': () => ({ status: 401, body: 'no' }),
		});
		expect(await errorOf(() => service.check(PHONE))).toContain('refused the credentials');
		expect(count('GET /org/concurrency')).toBe(1);
	});
	test('a file that the web firewall refuses is not sent again, and the error says so', async () => {
		const refused = () => ({ status: 403, body: '<html>Attention Required! | Cloudflare</html>' });
		const { service, count } = fakeService({ 'POST /app/upload/realDevice': refused });
		expect(await errorOf(() => service.upload(APP))).toContain('web firewall');
		expect(count('POST /app/upload/realDevice')).toBe(1);
	});

	test('a server fault is tried again, and its text hides the account', async () => {
		const route = 'POST /app/upload/realDevice';
		const busy = { status: 503, body: `busy ${ACCOUNT.user} ${ACCOUNT.key}` };
		const once = fakeService({
			[route]: (_sent, times) => (times === 1 ? busy : { body: { app_url: 'lt://APP2' } }),
		});
		expect(await once.service.upload(APP)).toBe('lt://APP2');
		const always = fakeService({ [route]: () => busy });
		expect(await errorOf(() => always.service.upload(APP))).toContain('503: busy *** ***');
		expect(always.count(route)).toBe(3);
	});
});

/** The log of a small run, up to some line. */
const logLine = (text: string, pid = 4242) =>
	`12-19 15:27:08.821  ${pid}  ${pid} I null3d  : ${text}`;
const END_LINE = logLine('NULL3D_CI_CONTROL_OK control=invalid-gpu-call');

describe('the log of a session that ended', () => {
	const archive = `GET /sessions/${ID}/log/devicelogzip`;
	const atEnd = (text: string) => text.includes('CONTROL_OK');
	test('an archive that came too early is asked for again until the run is whole', async () => {
		const { service, waits } = fakeService({
			[archive]: (_sent, times) => ({
				body: times < 4 ? zipOf(APP_LINE) : zipOf(`${APP_LINE}\n${END_LINE}`),
			}),
		});
		const session = await service.open('lt://APP1', PHONE, NAMES);
		expect((await service.close(session, atEnd)).log).toContain('CONTROL_OK');
		expect(waits.length).toBe(4);
	});
	test('a crash line that the service adds after the end of the run is still read', async () => {
		const crash = '12-19 15:28:00.000  4242  4242 F libc    : Fatal signal 11 (SIGSEGV)';
		const { service } = fakeService({
			// The second answer is a fault, which does not show that the log stopped growing.
			[archive]: (_sent, times) =>
				times === 2
					? { status: 404, body: 'not now' }
					: { body: zipOf(times < 2 ? END_LINE : `${END_LINE}\n${crash}`) },
		});
		const session = await service.open('lt://APP1', PHONE, NAMES);
		expect((await service.close(session, atEnd)).log).toContain('Fatal signal 11');
	});
	test('after three minutes the last text comes back, and it stays incomplete', async () => {
		const { service, waits } = fakeService({ [archive]: () => ({ body: zipOf(APP_LINE) }) });
		const session = await service.open('lt://APP1', PHONE, NAMES);
		expect((await service.close(session, atEnd)).log).toBe(APP_LINE);
		expect(waits.reduce((sum, ms) => sum + ms, 0)).toBe(175_000);
	});
	test('a crash in the second file of the archive counts', async () => {
		const crash = '12-19 15:28:00.000  4242  4242 F libc    : Fatal signal 11 (SIGSEGV)';
		const { service } = fakeService({
			[archive]: () => ({ body: zipOf(`${APP_LINE}\n${END_LINE}`, crash) }),
		});
		const session = await service.open('lt://APP1', PHONE, NAMES);
		const { log } = await service.close(session, atEnd);
		expect(failureIn(log)).toContain('Fatal signal 11');
	});
});

describe('a session that does not close', () => {
	const close = `DELETE /session/${ID}`;
	const fault = { status: 500, body: { value: { error: 'unknown error', message: 'busy' } } };
	test('is closed again, and only a lasting fault is named', async () => {
		const once = fakeService({ [close]: (_s, times) => (times === 1 ? fault : value(null)) });
		const session = await once.service.open('lt://APP1', PHONE, NAMES);
		expect((await once.service.close(session)).notClosed).toBeUndefined();
		expect(once.count(close)).toBe(2);

		const always = fakeService({ [close]: () => fault });
		const open = await always.service.open('lt://APP1', PHONE, NAMES);
		const { notClosed } = await always.service.close(open);
		expect(notClosed).toContain(`the session ${ID} may still be open`);
		expect(notClosed).toContain('busy');
		expect(always.count(close)).toBe(3);
	});
	// The second answer is the one that TestMu gave for a session that had ended.
	test.each([
		['invalid session id', 'x'],
		['session-not-found', 'Unable to find the session info for particular sessionId'],
	])('counts as closed when the service answers %s', async (error, message) => {
		const gone = { status: 404, body: { value: { error, message } } };
		const { service, count } = fakeService({ [close]: () => gone });
		const session = await service.open('lt://APP1', PHONE, NAMES);
		expect((await service.close(session)).notClosed).toBeUndefined();
		expect(count(close)).toBe(1);
	});
	test('a stopped run closes what is open, and nothing that closed before', async () => {
		const { service, count } = fakeService();
		await service.close(await service.open('lt://APP1', PHONE, NAMES));
		expect(await service.closeAll()).toEqual([]);
		expect(count(close)).toBe(1);
		await service.open('lt://APP1', PHONE, NAMES);
		expect(await service.closeAll()).toEqual([]);
		expect(count(close)).toBe(2);
	});
});

test('a run that is stopped while the phone opens closes it as soon as it is open', async () => {
	const closed: string[] = [];
	let opened = (_id: string) => {};
	const sessions = openSessions({
		newSession: () =>
			new Promise<string>((resolve) => {
				opened = resolve;
			}),
		deleteSession: async (id: string) => void closed.push(id),
	});
	const opening = sessions.open({});
	const closing = sessions.closeAll();
	opened(ID);
	expect(await opening).toBe(ID);
	expect(await closing).toEqual([]);
	expect(closed).toEqual([ID]);
});

describe('a request for a session that gets no answer', () => {
	const cut = () => new AppiumError('no answer', 'the connection ended');
	const sessionsOf = (newSession: () => Promise<string>, lines: string[] = []) =>
		openSessions(
			{ newSession, deleteSession: async () => {} },
			{ log: (line: string) => void lines.push(line) },
		);
	test('is sent again until the phone opens, and each cut is named', async () => {
		const lines: string[] = [];
		let asked = 0;
		const sessions = sessionsOf(async () => {
			if (++asked < 3) throw cut();
			return ID;
		}, lines);
		expect(await sessions.open({})).toBe(ID);
		expect(lines.length).toBe(2);
		expect(lines[1]).toContain(`2 of ${OPEN_TRIES}`);
	});
	test('is not sent without end, and not after a stop', async () => {
		let asked = 0;
		const never = sessionsOf(async () => {
			asked++;
			throw cut();
		});
		expect(await errorOf(() => never.open({}))).toContain('the connection ended');
		expect(asked).toBe(OPEN_TRIES);
		asked = 0;
		const stopped = sessionsOf(async () => {
			asked++;
			void stopped.closeAll();
			throw cut();
		});
		expect(await errorOf(() => stopped.open({}))).toContain('the connection ended');
		expect(asked).toBe(1);
	});
	test('is not sent again after a refusal', async () => {
		const route = 'POST /session';
		const refusal = { value: { error: 'session not created', message: 'no such phone' } };
		const { service, count } = fakeService({ [route]: () => ({ status: 500, body: refusal }) });
		expect(await errorOf(() => service.open('lt://APP1', PHONE, NAMES))).toContain('no such phone');
		expect(count(route)).toBe(1);
	});
});

describe('two runs in one round', () => {
	const runs = ['picture', 'long'];
	const bytes = Buffer.from('app');
	const apps = {
		picture: { record: { path: 'a/picture.apk', sha256: 'a'.repeat(64), commit: 'c' }, bytes },
		creek: { record: { path: 'a/creek.apk', sha256: 'b'.repeat(64), commit: 'c' }, bytes },
	};
	const take = (service: ReturnType<typeof phoneService>, list: string[], lines: string[] = []) => {
		let now = 0;
		const sleep = async (ms: number) => {
			now += ms;
		};
		return takePhone({
			service,
			phone: { ...PHONE, brand: 'Motorola', gpu: 'PowerVR BXM-8-256' },
			apps,
			runs: list,
			row: {},
			rules: 'r',
			evidenceOf: (_run: string, given: unknown) => given,
			log: (line: string) => void lines.push(line),
			clock: { sleep, now: () => now },
		});
	};
	test('a file that the firewall refuses is sent one time, with one reason for both', async () => {
		const route = 'POST /app/upload/realDevice';
		const refused = () => ({ status: 403, body: '<html>Attention Required! | Cloudflare</html>' });
		const { service, count } = fakeService({ [route]: refused });
		const row = await take(service, ['long', 'long-again']);
		expect(count(route)).toBe(1);
		const faults = Object.values(row.runs).map((run) => (run as { fault: string }).fault);
		expect(faults[0]).toContain('web firewall');
		expect(faults[1]).toBe(faults[0] ?? '');
		expect(count('POST /session')).toBe(0);
	});
	test.each([
		['long', [logLine('NULL3D_CREEK_STEADY_PROBE_OK')]],
		// The small scene starts two times, and its end stands in the log of the second start.
		['picture', [logLine('NULL3D_CI_CAPTURE_FAIL x'), END_LINE]],
	])('the log of %s is asked for until it holds the end of the run', async (run, parts) => {
		const route = `GET /sessions/${ID}/log/devicelogzip`;
		const { service, count } = fakeService({
			[`POST /session/${ID}/log`]: (_sent, times) => value([{ message: parts[times - 1] ?? '' }]),
			[route]: (_sent, times) => ({ body: zipOf(times < 3 ? APP_LINE : parts.join('\n')) }),
		});
		const row = await take(service, [run]);
		expect(count(route)).toBe(4);
		expect(JSON.stringify(row.runs[run])).not.toContain('lacks the end');
	});
	test('a session that stays open is in the row and on the screen, and blocks the next run', async () => {
		let open = 0;
		const fault = { status: 500, body: { value: { error: 'unknown error', message: 'busy' } } };
		const crash = `E AndroidRuntime: Process: dev.null3d.nativehost.live, PID: 4242`;
		const { service, count } = fakeService({
			'GET /org/concurrency': () => ({
				body: { data: { max_concurrency: 1, running: open, queued: 0 } },
			}),
			'POST /session': () => {
				open = 1;
				return value({ sessionId: ID, capabilities: {} });
			},
			[`POST /session/${ID}/log`]: () =>
				value([{ message: `12-19 15:27:08.820 4242 4242 ${crash}` }]),
			[`DELETE /session/${ID}`]: () => fault,
		});
		const lines: string[] = [];
		const row = await take(service, runs, lines);
		expect(row.runs.picture.notClosed).toContain('may still be open');
		expect(lines.some((line) => line.startsWith('WARNING') && line.includes(ID))).toBe(true);
		expect(row.runs.long.fault).toContain('every phone of the TestMu plan is in use');
		expect(count('POST /session')).toBe(1);
	});
});

test('a crash before the first line of the app ends the wait at once', async () => {
	const start = '12-19 15:27:08.820  4242  4242 E AndroidRuntime:';
	const { service } = fakeService({
		[`POST /session/${ID}/log`]: () =>
			value([
				{ message: `${start} FATAL EXCEPTION: main` },
				{ message: `${start} Process: dev.null3d.nativehost.live, PID: 4242` },
			]),
	});
	const session = await service.open('lt://APP1', PHONE, NAMES);
	let now = 0;
	const sleep = async (ms: number) => {
		now += ms;
	};
	const { log } = await takeRun('long', session, { sleep, now: () => now });
	expect(now).toBe(0);
	expect(deathIn(log)).toContain('Process: dev.null3d.nativehost.live');
	expect(deathIn(`${start} Process: com.other.app, PID: 4242`)).toBeUndefined();
});

describe('a phone that floods its log', () => {
	/** What the service keeps between two readings, and what the phone writes in a second. */
	const KEPT = 10_000;
	const PER_SECOND = 5000;
	const NOISE = '12-19 15:27:08.000   911  2734 E StNfcHal: NFC-NCI HAL: Timeout';
	const PNG = Buffer.from('a picture IEND\xaeB`\x82', 'latin1');
	const SAVED = 'NULL3D_CREEK_CAPTURE_PICTURE: {}';

	/**
	 * A phone whose broken part fills the log, where each start of the app says after some seconds
	 * that it saved its picture. `readMs` is the time that one reading of the log takes.
	 */
	function floodedPhone({ savedAt = 20, readMs = 500, half = false } = {}) {
		let now = 0;
		let seen = 0;
		const starts: { at: number; pid: number }[] = [];
		const whole: string[] = [];
		const lines = () =>
			starts.map(({ at, pid }) => ({ at: at + savedAt * 1000, line: logLine(SAVED, pid) }));
		const picture = () => {
			const ready = now >= (starts.at(-1)?.at ?? 0) + savedAt * 1000;
			if (!ready) return { status: 404, body: { value: { error: 'x', message: 'no file' } } };
			return value((half ? PNG.subarray(0, 5) : PNG).toString('base64'));
		};
		const { service } = fakeService({
			[`POST /session/${ID}/appium/device/pull_file`]: picture,
			[`POST /session/${ID}/log`]: () => {
				now += readMs;
				const from = Math.max(seen, now - (KEPT / PER_SECOND) * 1000);
				const noise = Math.round(((now - from) / 1000) * PER_SECOND);
				const own = lines().filter(({ at }) => at > from && at <= now);
				seen = now;
				return value(
					[...Array<string>(noise).fill(NOISE), ...own.map(({ line }) => line)].map((message) => ({
						message,
					})),
				);
			},
			[`POST /session/${ID}/execute/sync`]: ({ body }) => {
				const { script } = body as { script: string };
				if (script === 'mobile: pullFile') return picture();
				if (script === 'mobile: startActivity') {
					starts.push({ at: now, pid: 5000 + starts.length });
					whole.push(NOISE, logLine('NULL3D_CREEK_START', 4999 + starts.length));
					whole.push(logLine(SAVED, 4999 + starts.length));
				}
				return value(null);
			},
		});
		const clock = {
			now: () => now,
			sleep: async (ms: number) => {
				now += ms;
			},
		};
		return { service, clock, whole };
	}
	interface Given {
		log: string;
		holds: { log: string; pictureBytes: Buffer | null }[];
	}

	test('is read without a pause, so that no line of the app is lost', async () => {
		const { service, clock } = floodedPhone({ readMs: 1500 });
		const session = await service.open('lt://APP1', PHONE, NAMES);
		const given = (await takeRun('scene', session, clock)) as Given;
		expect(given.holds.map((hold) => hold.log.includes(SAVED))).toEqual([true, true, true]);
	});
	test('gives its pictures without their lines, and the whole log then gives the lines', async () => {
		const { service, clock, whole } = floodedPhone({ savedAt: 21 });
		const session = await service.open('lt://APP1', PHONE, NAMES);
		const silent = { ...session, readLog: async () => '', logPause: undefined };
		const given = (await takeRun('scene', silent, clock)) as Given;
		expect(given.holds.map((hold) => hold.pictureBytes?.equals(PNG))).toEqual([true, true, true]);
		expect(given.log).not.toContain(SAVED);
		const full = withWholeLog(given, whole.join('\n')) as Given;
		expect(full.holds.map((hold) => hold.log.split(SAVED).length - 1)).toEqual([1, 1, 1]);
		expect(full.holds[2]?.log).toContain(' 5002 ');
		expect(full.log).not.toContain('StNfcHal');
	});
	test('gives no picture that the app still writes', async () => {
		const { service, clock } = floodedPhone({ half: true });
		const session = await service.open('lt://APP1', PHONE, NAMES);
		const silent = { ...session, readLog: async () => '', logPause: undefined };
		const given = (await takeRun('scene', silent, clock)) as Given;
		expect(given.holds.map((hold) => hold.pictureBytes)).toEqual([null]);
	});
	test('a whole log without every start of the app changes nothing', () => {
		const given = { log: 'live', invalidLog: 'live too' };
		expect(withWholeLog(given, logLine('one start'))).toBe(given);
	});
	test('a lost line on which the runner acts is no fault of the app', async () => {
		const ready = logLine('NULL3D_CREEK_PROBE_STAGE home-ready');
		expect(lostAsk('play', '', ready)).toContain('home-ready');
		expect(lostAsk('play', ready, ready)).toBeUndefined();
		expect(lostAsk('scene', '', ready)).toBeUndefined();
		const { service } = fakeService({
			[`GET /sessions/${ID}/log/devicelogzip`]: () => ({
				body: zipOf(`${ready}\n${logLine('NULL3D_CREEK_INTERACTION_FAIL {}')}`),
			}),
		});
		const app = { ...APP, record: { ...APP.record, commit: 'c' } };
		let now = 0;
		const row = await takePhone({
			service,
			phone: { ...PHONE, brand: 'Motorola', gpu: 'PowerVR BXM-8-256' },
			apps: { creek: app },
			runs: ['play'],
			row: {},
			rules: 'r',
			evidenceOf: (_run: string, given: unknown) => given,
			log: () => {},
			clock: {
				now: () => now,
				sleep: async (ms: number) => {
					now += ms;
				},
			},
		});
		expect(row.runs.play.lines.touch.passed).toBe(false);
		expect(JSON.stringify(row.runs.play)).toContain('the live log of the service lost a line');
	});
});

test.each([
	[
		'Samsung Electronics Co., Ltd., ANGLE (Samsung Xclipse 940) on Vulkan 1.3.231, OpenGL ES 3.2 ANGLE git hash: 131b',
		['Samsung Electronics Co., Ltd.', 'ANGLE (Samsung Xclipse 940) on Vulkan 1.3.231'],
		'Xclipse 940',
	],
	[
		'Qualcomm, Adreno (TM) 660, OpenGL ES 3.2 V@0530.0 (GIT@45aa, Iccd, 1631)',
		['Qualcomm', 'Adreno (TM) 660'],
		'Adreno 660',
	],
])('the GPU is read from the system line %#', async (line, [vendor, renderer], gpu) => {
	const { service } = fakeService({
		[`POST /session/${ID}/execute/sync`]: ({ body }) =>
			value((body as { script: string }).script === 'lambda-adb' ? `GLES: ${line}\n` : DEVICE),
	});
	const session = await service.open('lt://APP1', PHONE, NAMES);
	const facts = await session.facts();
	expect(facts.gpu).toMatchObject({ vendor, renderer });
	expect(wrongPhone({ ...PHONE, brand: 'Motorola', gpu }, facts)).toEqual([]);
});

test('the GPU that the phone names must fit the table and the engine in each run', () => {
	const phone = { ...PHONE, brand: 'Motorola', gpu: 'PowerVR BXM-8-256' };
	const facts = (renderer: string) => ({ ...DEVICE, gpu: { renderer } });
	expect(wrongPhone(phone, facts('PowerVR B-Series BXM-8-256'))).toEqual([]);
	expect(wrongPhone(phone, { ...DEVICE, gpu: null })).toEqual([]);
	expect(wrongPhone(phone, facts('Mali-G57 MC2')).join()).toContain('Mali-G57 MC2');
	const open = { ...phone, gpu: null };
	const two = (gpu: string) => wrongPhone(open, facts('Adreno (TM) 710'), { gpu }).join();
	expect(two('Adreno (TM) 710')).toBe('');
	expect(two('Mali-G57')).toContain("the phone's system names Adreno (TM) 710");
});

describe('a text that the runner cuts', () => {
	// The limit cuts the text inside the key, so a cut before the hiding would leave a part of it.
	const around = (limit: number) => `${'x'.repeat(limit - 5)}${ACCOUNT.key} more`;
	test('hides the account first, in the interface and in the phone commands', async () => {
		const own = fakeService({
			'GET /org/concurrency': () => ({ status: 400, body: around(300) }),
		});
		const hub = fakeService({ 'POST /session': () => ({ status: 500, body: around(400) }) });
		for (const text of [
			await errorOf(() => own.service.check(PHONE)),
			await errorOf(() => hub.service.open('lt://APP1', PHONE, NAMES)),
		]) {
			expect(text).toContain('xxx');
			expect(text).not.toContain(ACCOUNT.key.slice(0, 5));
		}
	});
});

test('a phone list that is down does not stop the open', async () => {
	const { service, sent } = fakeService({ 'GET /list': () => ({ status: 400, body: 'down' }) });
	await service.open('lt://APP1', PHONE, NAMES);
	const body = JSON.stringify(sent.find((one) => one.route === 'POST /session')?.body);
	expect(body).not.toContain('region');
});

test('a phone that no region lists opens in the region that the service takes', async () => {
	const { service, sent } = fakeService();
	await service.open('lt://APP1', { ...PHONE, osVersion: '14' }, NAMES);
	const body = JSON.stringify(sent.find((one) => one.route === 'POST /session')?.body);
	expect(body).toContain('"platformVersion":"14"');
	expect(body).not.toContain('region');
});

test('Chrome opens without an app, and reaches this computer through the named tunnel', () => {
	const options = testMuCapabilities(PHONE, undefined, { ...NAMES, tunnel: 'own-tunnel' });
	expect(options).toMatchObject({ browserName: 'chrome' });
	expect(options['LT:Options']).toMatchObject({ tunnel: true, tunnelName: 'own-tunnel' });
	expect(options['LT:Options']).not.toHaveProperty('app');
	expect(testMuCapabilities(PHONE, 'lt://APP1', NAMES)['LT:Options']).not.toHaveProperty('tunnel');
});

test('a phone opens in the data center that the run names', async () => {
	const { service, sent } = fakeService();
	await service.open('lt://APP1', { ...PHONE, region: 'us' }, NAMES);
	const body = JSON.stringify(sent.find((one) => one.route === 'POST /session')?.body);
	expect(body).toContain('"region":"US"');
});

test('an iPhone gets the iOS driver and Safari, and the app starts with its arguments', () => {
	const phone = { device: 'iPhone 17', osVersion: '26.0', platform: 'ios' };
	const launch = { processArguments: { args: ['-run'] } };
	const app = testMuCapabilities(phone, 'lt://APP1', NAMES, { launch });
	expect(app).toMatchObject({ platformName: 'ios' });
	expect(app['LT:Options']).toMatchObject({
		platformName: 'ios',
		deviceName: 'iPhone 17',
		platformVersion: '26',
		automationName: 'XCUITest',
		autoLaunch: true,
		...launch,
	});
	expect(testMuCapabilities(phone, undefined, NAMES)).toMatchObject({ browserName: 'safari' });
});

test('a phone name loses only the makers that the service leaves out', () => {
	const named = (device: string) => testMuPhone({ device, osVersion: '16.0' }).deviceName;
	expect(['Google Pixel 9', 'Samsung Galaxy S25', 'Motorola Moto G22'].map(named)).toEqual([
		'Pixel 9',
		'Galaxy S25',
		'Moto G22',
	]);
	expect(named('Redmi Note 13 Pro')).toBe('Redmi Note 13 Pro');
	expect(testMuPhone({ device: 'x', osVersion: '16.0' }).platformVersion).toBe('16');
});

test('the key files must be private to their owner', () => {
	const home = mkdtempSync(join(tmpdir(), 'testmu-'));
	try {
		expect(() => readTestMuCredentials(home)).toThrow('no TestMu username');
		writeFileSync(join(home, '.testmu-user'), `${ACCOUNT.user}\n`, { mode: 0o600 });
		writeFileSync(join(home, '.testmu'), `${ACCOUNT.key}\n`, { mode: 0o600 });
		expect(readTestMuCredentials(home)).toEqual(ACCOUNT);
		chmodSync(join(home, '.testmu'), 0o644);
		expect(() => readTestMuCredentials(home)).toThrow('chmod 600');
	} finally {
		rmSync(home, { recursive: true });
	}
});
