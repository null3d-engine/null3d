// Installs the live app and runs the native network probe on one connected device or emulator.
// Run from the repository root after building the live APK:
//   bun tools/native/network-probe-android.ts --serial emulator-5584
//
// The runner starts local HTTP and HTTPS probe servers and a raw keep-alive server, forwards their
// ports with adb reverse, and starts NetworkProbeActivity with the forwarded ports. The probe
// exercises fetch, bodies, redirects, retries, cancellation, body limits, TLS failure, cleartext
// refusal, DNS failure, validation and concurrency, and logs NULL3D_NETWORK_PROBE_OK or
// NULL3D_NETWORK_PROBE_FAIL to logcat.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import { androidAdb, readAndroidApp, writeAndroidEvidence } from '../lib/android-device.ts';

const ROOT = join(import.meta.dir, '../..');
const DEFAULT_APK = join(ROOT, 'platforms/android/live/build/outputs/apk/debug/live-debug.apk');
const PACKAGE = 'dev.null3d.nativehost.live';
const ACTIVITY = `${PACKAGE}/.NetworkProbeActivity`;
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const BODY_LENGTH = 4096;
const FAILURE_MARKERS = ['NULL3D_NETWORK_PROBE_FAIL', 'FATAL EXCEPTION'];

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
	const at = args.indexOf(name);
	if (at === -1) return undefined;
	const value = args[at + 1];
	if (value === undefined) throw new Error(`${name} needs a value`);
	return value;
};
const evidenceOption = option('--evidence');
const serial = option('--serial') ?? process.env.ANDROID_SERIAL;
if (args.includes('--serial') && !serial) throw new Error('--serial needs a device serial');
const apk = option('--apk') ?? DEFAULT_APK;
if (!existsSync(apk)) {
	throw new Error(
		`missing ${apk}; stage the sketch and run bun tools/native/build-android-lib.ts --live`,
	);
}
const timeoutMs = Number(option('--timeout') ?? 180_000);
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('--timeout must be positive');
const app = readAndroidApp(apk);
const git = (...gitArgs: string[]) =>
	execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim();
const sourceCommit = git('rev-parse', 'HEAD');
const sourceDirty = git('status', '--porcelain', '--untracked-files=no').length > 0;

function pattern(start: number, length: number): Buffer {
	const bytes = Buffer.allocUnsafe(length);
	for (let index = 0; index < length; index++) {
		bytes[index] = ((start + index) * 7 + 13) & 255;
	}
	return bytes;
}

const FULL_BODY = pattern(0, BODY_LENGTH);
const GZIP_PLAIN = Buffer.from('gzip-plain-body');
const GZIP_BODY = gzipSync(GZIP_PLAIN);

const counters: Record<string, number> = {};
const methodTags: Record<string, string> = {};
const keepaliveState = {
	connections: 0,
	requests: 0,
	brokenBefore: 0,
	brokenAfter: 0,
};

function bump(name: string, amount = 1): void {
	counters[name] = (counters[name] ?? 0) + amount;
}

function echoBody(request: IncomingMessage, url: URL, body: Buffer): Buffer {
	const headers: Record<string, string> = {};
	for (const [name, value] of Object.entries(request.headers)) {
		if (value === undefined) continue;
		headers[name] = Array.isArray(value) ? value.join(', ') : value;
	}
	return Buffer.from(
		JSON.stringify({
			method: request.method ?? 'GET',
			path: url.pathname,
			url: request.url ?? '',
			headers,
			bodyLength: body.length,
			bodyText: body.toString('utf8'),
			bodyBase64: body.toString('base64'),
			bodyHex: body.toString('hex'),
		}),
	);
}

function headerText(value: string | string[] | undefined): string | undefined {
	if (value === undefined) return undefined;
	return Array.isArray(value) ? value.join(', ') : value;
}

function readBody(request: IncomingMessage): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		request.on('data', (chunk) => {
			chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		});
		request.on('end', () => resolve(Buffer.concat(chunks)));
		request.on('error', reject);
	});
}

function listen(server: NetServer, port = 0): Promise<number> {
	return new Promise((resolvePort, reject) => {
		const onError = (error: Error) => reject(error);
		server.once('error', onError);
		server.listen(port, '127.0.0.1', () => {
			server.off('error', onError);
			const address = server.address();
			if (address === null || typeof address === 'string') {
				reject(new Error('the probe server has no TCP address'));
				return;
			}
			resolvePort(address.port);
		});
	});
}

let secondaryOrigin = '';
let primaryPort = 0;

async function probeHandler(request: IncomingMessage, response: ServerResponse): Promise<void> {
	const url = new URL(request.url ?? '/', 'http://127.0.0.1');
	const path = url.pathname;
	const method = request.method ?? 'GET';

	if (path === '/counters') {
		const payload = Buffer.from(
			JSON.stringify({ counters, methods: methodTags, keepalive: keepaliveState }),
		);
		response.writeHead(200, {
			'Content-Type': 'application/json',
			'Content-Length': String(payload.length),
			Connection: 'close',
		});
		response.end(payload);
		return;
	}
	if (path === '/slow-upload') {
		// Leave the request body unread so the upload stalls until the client cancels.
		bump('slowUploadRequests');
		let closed = false;
		const onClose = (): void => {
			if (closed) return;
			closed = true;
			bump('slowUploadClosed');
		};
		request.on('aborted', onClose);
		request.on('close', onClose);
		request.on('error', onClose);
		response.on('close', onClose);
		response.on('error', onClose);
		request.socket.on('close', onClose);
		return;
	}
	if (path === '/slow-headers') {
		bump('slowHeadersRequests');
		let completed = false;
		const timer = setTimeout(() => {
			if (response.destroyed) return;
			completed = true;
			response.writeHead(200, {
				'Content-Type': 'text/plain',
				'Content-Length': '4',
				Connection: 'close',
			});
			response.end('late');
		}, 4000);
		response.on('close', () => {
			clearTimeout(timer);
			if (!completed) bump('slowHeadersClosed');
		});
		response.on('error', () => clearTimeout(timer));
		return;
	}
	if (path === '/slow-body') {
		bump('slowBodyRequests');
		response.writeHead(200, {
			'Content-Type': 'application/octet-stream',
			Connection: 'close',
		});
		response.write(FULL_BODY.subarray(0, 16));
		let completed = false;
		const timer = setTimeout(() => {
			if (response.writableEnded || response.destroyed) return;
			completed = true;
			response.end(FULL_BODY.subarray(16, 32));
		}, 4000);
		response.on('close', () => {
			clearTimeout(timer);
			if (!completed) bump('slowBodyClosed');
		});
		response.on('error', () => clearTimeout(timer));
		return;
	}
	if (path === '/oversize-header') {
		response.writeHead(200, {
			'Content-Type': 'application/octet-stream',
			'Content-Length': String(MAX_BODY_BYTES + 1),
		});
		response.end();
		return;
	}
	if (path === '/oversize-stream') {
		response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
		const chunk = Buffer.alloc(64 * 1024, 7);
		const target = MAX_BODY_BYTES + chunk.length;
		let sent = 0;
		let stopped = false;
		const stop = (): void => {
			stopped = true;
		};
		response.on('close', stop);
		response.on('error', stop);
		const pump = (): void => {
			while (!stopped && !response.destroyed && sent < target) {
				sent += chunk.length;
				if (!response.write(chunk)) {
					response.once('drain', pump);
					return;
				}
			}
			if (!stopped && !response.destroyed) response.end();
		};
		pump();
		return;
	}

	const body = await readBody(request);

	if (path === '/data.bin') {
		const headers = {
			'Content-Type': 'application/octet-stream',
			'Content-Length': String(FULL_BODY.length),
			ETag: '"probe"',
			'Cache-Control': 'no-store',
		};
		response.writeHead(200, headers);
		response.end(method === 'HEAD' ? undefined : FULL_BODY);
		return;
	}
	if (path === '/echo') {
		const payload = echoBody(request, url, body);
		response.writeHead(200, {
			'Content-Type': 'application/json',
			'Content-Length': String(payload.length),
			Connection: 'close',
		});
		response.end(payload);
		return;
	}
	if (path === '/echo-body') {
		response.writeHead(200, {
			'Content-Type': 'application/octet-stream',
			'Content-Length': String(body.length),
			Connection: 'close',
		});
		response.end(body);
		return;
	}
	if (path === '/delayed-upload') {
		await new Promise((resolve) => setTimeout(resolve, 500));
		response.writeHead(200, {
			'Content-Type': 'application/octet-stream',
			'Content-Length': String(body.length),
			Connection: 'close',
		});
		response.end(body);
		return;
	}
	if (path === '/record-method') {
		const tag = url.searchParams.get('tag') ?? '';
		methodTags[tag] = method;
		response.writeHead(200, { 'Content-Length': '0', Connection: 'close' });
		response.end();
		return;
	}
	if (path === '/gzip') {
		response.writeHead(200, {
			'Content-Type': 'text/plain',
			'Content-Encoding': 'gzip',
			'Content-Length': String(GZIP_BODY.length),
			Connection: 'close',
		});
		response.end(GZIP_BODY);
		return;
	}
	if (path === '/range') {
		const range = headerText(request.headers.range);
		const match = range === undefined ? null : /^bytes=(\d+)-(\d*)$/.exec(range);
		if (match === null) {
			response.writeHead(400, { 'Content-Length': '0' });
			response.end();
			return;
		}
		const start = Number(match[1]);
		const end = match[2] === '' ? FULL_BODY.length - 1 : Number(match[2]);
		if (start >= FULL_BODY.length || end < start) {
			response.writeHead(416, {
				'Content-Range': `bytes */${FULL_BODY.length}`,
				'Content-Length': '0',
			});
			response.end();
			return;
		}
		const boundedEnd = Math.min(end, FULL_BODY.length - 1);
		const slice = FULL_BODY.subarray(start, boundedEnd + 1);
		response.writeHead(206, {
			'Content-Type': 'application/octet-stream',
			'Content-Length': String(slice.length),
			'Content-Range': `bytes ${start}-${boundedEnd}/${FULL_BODY.length}`,
			'Accept-Ranges': 'bytes',
		});
		response.end(slice);
		return;
	}
	if (path === '/redirect-same') {
		response.writeHead(302, { Location: '/echo?same=1', 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/redirect-cross') {
		response.writeHead(302, {
			Location: `${secondaryOrigin}/echo?cross=1`,
			'Content-Length': '0',
		});
		response.end();
		return;
	}
	if (path === '/redirect-host') {
		response.writeHead(302, {
			Location: `http://localhost:${primaryPort}/echo?host=1`,
			'Content-Length': '0',
		});
		response.end();
		return;
	}
	if (path === '/redirect-range') {
		response.writeHead(302, { Location: '/range', 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/redirect-chain') {
		bump('chainRequests');
		const count = Number(url.searchParams.get('n') ?? '0');
		if (count > 0) {
			response.writeHead(302, {
				Location: `/redirect-chain?n=${count - 1}`,
				'Content-Length': '0',
			});
			response.end();
		} else {
			const done = Buffer.from('chain-done');
			response.writeHead(200, {
				'Content-Type': 'text/plain',
				'Content-Length': String(done.length),
			});
			response.end(done);
		}
		return;
	}
	if (path === '/loop-a') {
		bump('loopRequests');
		response.writeHead(302, { Location: '/loop-b', 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/loop-b') {
		bump('loopRequests');
		response.writeHead(302, { Location: '/loop-a', 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/redirect-status') {
		const code = Number(url.searchParams.get('code') ?? '302');
		const to = url.searchParams.get('to') ?? '/echo';
		response.writeHead(code, { Location: to, 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/redirect-slow') {
		response.writeHead(302, { Location: '/slow-headers', 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/redirect-error-target') {
		bump('redirectErrorCount');
		response.writeHead(302, { Location: '/echo?error=1', 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/redirect-bad-scheme') {
		response.writeHead(302, {
			Location: 'ftp://127.0.0.1/probe',
			'Content-Length': '0',
		});
		response.end();
		return;
	}
	if (path === '/redirect-no-location') {
		const ordinary = Buffer.from('ordinary');
		response.writeHead(302, {
			'Content-Type': 'text/plain',
			'Content-Length': String(ordinary.length),
		});
		response.end(ordinary);
		return;
	}
	if (path === '/self') {
		if (method === 'POST') {
			response.writeHead(303, { Location: '/self', 'Content-Length': '0' });
			response.end();
		} else {
			const result = Buffer.from('self-get');
			response.writeHead(200, {
				'Content-Type': 'text/plain',
				'Content-Length': String(result.length),
			});
			response.end(result);
		}
		return;
	}
	if (path === '/no-repeat-408') {
		bump('status408');
		const timeout = Buffer.from('timeout');
		response.writeHead(408, {
			'Content-Type': 'text/plain',
			'Content-Length': String(timeout.length),
		});
		response.end(timeout);
		return;
	}
	if (path === '/no-repeat-503') {
		bump('status503');
		const busy = Buffer.from('busy');
		response.writeHead(503, {
			'Retry-After': '0',
			'Content-Type': 'text/plain',
			'Content-Length': String(busy.length),
		});
		response.end(busy);
		return;
	}
	if (path === '/missing') {
		const missing = Buffer.from('missing');
		response.writeHead(404, {
			'Content-Type': 'text/plain',
			'Content-Length': String(missing.length),
		});
		response.end(missing);
		return;
	}
	if (path === '/secure') {
		const secure = Buffer.from('secure');
		response.writeHead(200, { 'Content-Length': String(secure.length) });
		response.end(secure);
		return;
	}
	response.writeHead(404, { 'Content-Length': '0' });
	response.end();
}

function makeTlsCredentials(): { key: Buffer; cert: Buffer; dir: string } {
	const dir = mkdtempSync(join(tmpdir(), 'null3d-net-probe-'));
	const keyPath = join(dir, 'key.pem');
	const certPath = join(dir, 'cert.pem');
	execFileSync(
		'openssl',
		[
			'req',
			'-x509',
			'-newkey',
			'rsa:2048',
			'-nodes',
			'-keyout',
			keyPath,
			'-out',
			certPath,
			'-days',
			'1',
			'-subj',
			'/CN=127.0.0.1',
			'-addext',
			'subjectAltName=IP:127.0.0.1',
		],
		{ stdio: 'ignore' },
	);
	return { key: readFileSync(keyPath), cert: readFileSync(certPath), dir };
}

const keepaliveServer = createNetServer((socket) => {
	keepaliveState.connections++;
	let buffer = Buffer.alloc(0);
	let requestsOnSocket = 0;
	let closed = false;
	socket.on('error', () => {});
	const finish = (): void => {
		if (closed) return;
		closed = true;
		socket.destroy();
	};
	socket.on('close', () => {
		closed = true;
	});
	socket.on('data', (chunk) => {
		buffer = Buffer.concat([buffer, typeof chunk === 'string' ? Buffer.from(chunk) : chunk]);
		for (;;) {
			const headEnd = buffer.indexOf('\r\n\r\n');
			if (headEnd < 0) return;
			const lines = buffer.subarray(0, headEnd).toString('utf8').split('\r\n');
			const requestLine = (lines[0] ?? '').split(' ');
			const target = requestLine[1] ?? '';
			const headers: Record<string, string> = {};
			for (const line of lines.slice(1)) {
				const colon = line.indexOf(':');
				if (colon > 0) {
					headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
				}
			}
			const length = Number(headers['content-length'] ?? '0');
			requestsOnSocket++;
			if (requestsOnSocket === 1) {
				const end = headEnd + 4 + length;
				if (buffer.length < end) return;
				buffer = buffer.subarray(end);
				keepaliveState.requests++;
				socket.write('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n');
				continue;
			}
			if (target.startsWith('/broken-before')) {
				keepaliveState.requests++;
				keepaliveState.brokenBefore++;
				finish();
				return;
			}
			const end = headEnd + 4 + length;
			if (buffer.length < end) return;
			buffer = buffer.subarray(end);
			keepaliveState.requests++;
			keepaliveState.brokenAfter++;
			finish();
			return;
		}
	});
});

const device = androidAdb(serial);
console.log(`device: ${device.adb(['get-state']).trim()}`);
const apiLevel = Number(device.shell('getprop ro.build.version.sdk').trim());
const pageSize = Number(device.shell('getconf PAGESIZE').trim());
console.log(`android: ${apiLevel}`);
console.log(`page size: ${pageSize} bytes`);
const model = device.shell('getprop ro.product.model').trim();
if (!(apiLevel >= 29)) throw new Error(`the device API level ${apiLevel} is older than 29`);

const servers: NetServer[] = [];
const reversedPorts: number[] = [];
const activeSockets = new Set<Socket>();
const trackSockets = (server: NetServer): void => {
	server.on('connection', (socket) => {
		activeSockets.add(socket);
		socket.on('close', () => {
			activeSockets.delete(socket);
		});
	});
};
let tlsDir: string | undefined;
try {
	const secondary = createServer((request, response) => {
		void probeHandler(request, response).catch(() => {
			if (!response.headersSent) response.writeHead(500);
			response.end();
		});
	});
	trackSockets(secondary);
	servers.push(secondary);
	const secondaryPort = await listen(secondary);
	secondaryOrigin = `http://127.0.0.1:${secondaryPort}`;
	const primary = createServer((request, response) => {
		void probeHandler(request, response).catch(() => {
			if (!response.headersSent) response.writeHead(500);
			response.end();
		});
	});
	trackSockets(primary);
	servers.push(primary);
	primaryPort = await listen(primary);
	trackSockets(keepaliveServer);
	const keepalivePort = await listen(keepaliveServer);
	servers.push(keepaliveServer);
	const tlsCredentials = makeTlsCredentials();
	tlsDir = tlsCredentials.dir;
	const secure = createSecureServer(
		{ key: tlsCredentials.key, cert: tlsCredentials.cert },
		(request, response) => {
			void probeHandler(request, response).catch(() => {
				if (!response.headersSent) response.writeHead(500);
				response.end();
			});
		},
	);
	secure.on('tlsClientError', () => {});
	trackSockets(secure);
	servers.push(secure);
	const tlsPort = await listen(secure);
	console.log(`servers: ${primaryPort}, ${secondaryPort}, ${tlsPort}, ${keepalivePort}`);
	for (const port of [primaryPort, secondaryPort, tlsPort, keepalivePort]) {
		device.adb(['reverse', `tcp:${port}`, `tcp:${port}`]);
		reversedPorts.push(port);
	}

	device.shell(`am force-stop ${PACKAGE}`, true);
	console.log(device.adb(['install', '-r', apk]).trim());
	await Bun.sleep(1500);
	device.adb(['logcat', '-c']);
	const start = device.shell(
		`am start -W -n ${ACTIVITY} --ei primary_port ${primaryPort}` +
			` --ei secondary_port ${secondaryPort} --ei tls_port ${tlsPort}` +
			` --ei keepalive_port ${keepalivePort}`,
	);
	if (!start.includes('Status: ok')) throw new Error(`the activity did not start:\n${start}`);

	const deadline = Date.now() + timeoutMs;
	let logs = '';
	for (;;) {
		await Bun.sleep(500);
		logs = device.adb([
			'logcat',
			'-d',
			'-s',
			'Null3DNetworkProbe:V',
			'null3d:V',
			'AndroidRuntime:E',
		]);
		const failure = FAILURE_MARKERS.find((marker) => logs.includes(marker));
		if (failure !== undefined) {
			console.error(logs);
			throw new Error(`the Android network probe failed: ${failure}`);
		}
		const ok = logs.split('\n').find((line) => line.includes('NULL3D_NETWORK_PROBE_OK'));
		if (ok !== undefined) {
			const result = ok.trim();
			console.log(result);
			console.log(
				`server counters ${JSON.stringify({ counters, methods: methodTags, keepalive: keepaliveState })}`,
			);
			writeAndroidEvidence(ROOT, evidenceOption, {
				commit: sourceCommit,
				dirty: sourceDirty,
				apk: relative(ROOT, apk),
				...app,
				serial: device.serial ?? null,
				model,
				apiLevel,
				pageSize,
				result,
				log: logs.trimEnd(),
			});
			break;
		}
		if (Date.now() >= deadline) {
			console.error(logs);
			throw new Error(
				`the Android network probe wrote no result within ${timeoutMs / 1000} seconds`,
			);
		}
	}
} finally {
	console.log(
		`server counters ${JSON.stringify({ counters, methods: methodTags, keepalive: keepaliveState })}`,
	);
	for (const port of reversedPorts) {
		device.adb(['reverse', '--remove', `tcp:${port}`], true);
	}
	for (const socket of activeSockets) socket.destroy();
	activeSockets.clear();
	for (const server of servers) {
		server.close();
	}
	if (tlsDir !== undefined) rmSync(tlsDir, { recursive: true, force: true });
}
