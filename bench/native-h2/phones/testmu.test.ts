// The TestMu connection against a fake service: what it sends, how it reads the answers, and that
// the account stays out of every address, body and error. No test here reaches the real service.

import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { readTestMuCredentials, testMuPhone } from '../runner/lib/testmu.mjs';
import { testMu } from './services.mjs';

const ACCOUNT = { user: 'a-fake-user', key: 'a-fake-key' };
const PHONE = { key: 'moto', device: 'Motorola Moto G54 5G', osVersion: '15.0' };
const APP = { record: { path: 'out/live-debug.apk', sha256: 'abcdef0123456789' }, bytes: 'app' };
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

/** A zip archive with one compressed file, with the header fields that a reader needs. */
function zipOf(text: string) {
	const name = Buffer.from('device.log');
	const data = deflateRawSync(text);
	const local = Buffer.alloc(30);
	local.write('PK\x03\x04', 'latin1');
	local.writeUInt16LE(name.length, 26);
	const entry = Buffer.alloc(46);
	entry.write('PK\x01\x02', 'latin1');
	entry.writeUInt16LE(8, 10);
	entry.writeUInt32LE(data.length, 20);
	entry.writeUInt16LE(name.length, 28);
	const end = Buffer.alloc(22);
	end.write('PK\x05\x06', 'latin1');
	end.writeUInt32LE(local.length + name.length + data.length, 16);
	return Buffer.concat([local, name, data, entry, name, end]);
}

/** A service that answers like the real one, with some answers changed. */
function fakeService(changes: Answers = {}) {
	const sent: Sent[] = [];
	const waits: number[] = [];
	const answers: Answers = {
		'GET /org/concurrency': () => ({
			body: { data: { max_concurrency: 1, running: 0, queued: 0 } },
		}),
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
	const service = testMu({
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
		await service.check();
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
		expect(waits.length).toBe(2);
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
		expect(await errorOf(() => fakeService(limit(0, 0)).service.check())).toContain(
			'allows no app session',
		);
		expect(await errorOf(() => fakeService(limit(1, 1)).service.check())).toContain('in use');
	});
	test('a refused account is not tried again', async () => {
		const { service, count } = fakeService({
			'GET /org/concurrency': () => ({ status: 401, body: 'no' }),
		});
		expect(await errorOf(() => service.check())).toContain('refused the credentials');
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

test('a phone that no region lists opens in the region that the service takes', async () => {
	const { service, sent } = fakeService();
	await service.open('lt://APP1', { ...PHONE, osVersion: '14' }, NAMES);
	const body = JSON.stringify(sent.find((one) => one.route === 'POST /session')?.body);
	expect(body).toContain('"platformVersion":"14"');
	expect(body).not.toContain('region');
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
