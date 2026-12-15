// Installs the live app and runs the native network probe on one connected device or emulator.
// Run from the repository root after building the live APK:
//   bun tools/native/network-probe-android.ts --serial emulator-5584
//
// The runner starts local HTTP and HTTPS probe servers, forwards their ports with adb reverse, and
// starts NetworkProbeActivity with the forwarded ports. The probe exercises fetch, range reads,
// redirects, cancellation, body limits, TLS failure, cleartext refusal, validation and concurrency,
// and logs NULL3D_NETWORK_PROBE_OK or NULL3D_NETWORK_PROBE_FAIL to logcat.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import type { Server as NetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { androidAdb, writeAndroidEvidence } from '../lib/android-device.ts';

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
const apkBytes = readFileSync(apk);
const apkSha256 = createHash('sha256').update(apkBytes).digest('hex');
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

function echoBody(request: IncomingMessage, url: URL): Buffer {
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
		}),
	);
}

function headerText(value: string | string[] | undefined): string | undefined {
	if (value === undefined) return undefined;
	return Array.isArray(value) ? value.join(', ') : value;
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

function probeHandler(request: IncomingMessage, response: ServerResponse): void {
	const url = new URL(request.url ?? '/', 'http://127.0.0.1');
	const path = url.pathname;
	const method = request.method ?? 'GET';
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
		const body = echoBody(request, url);
		response.writeHead(200, {
			'Content-Type': 'application/json',
			'Content-Length': String(body.length),
			Connection: 'close',
		});
		response.end(body);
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
		const body = FULL_BODY.subarray(start, boundedEnd + 1);
		response.writeHead(206, {
			'Content-Type': 'application/octet-stream',
			'Content-Length': String(body.length),
			'Content-Range': `bytes ${start}-${boundedEnd}/${FULL_BODY.length}`,
			'Accept-Ranges': 'bytes',
		});
		response.end(body);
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
	if (path === '/redirect-range') {
		response.writeHead(302, { Location: '/range', 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/redirect-chain') {
		const count = Number(url.searchParams.get('n') ?? '0');
		if (count > 0) {
			response.writeHead(302, {
				Location: `/redirect-chain?n=${count - 1}`,
				'Content-Length': '0',
			});
			response.end();
		} else {
			const body = Buffer.from('chain-done');
			response.writeHead(200, {
				'Content-Type': 'text/plain',
				'Content-Length': String(body.length),
			});
			response.end(body);
		}
		return;
	}
	if (path === '/loop-a') {
		response.writeHead(302, { Location: '/loop-b', 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/loop-b') {
		response.writeHead(302, { Location: '/loop-a', 'Content-Length': '0' });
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
		response.writeHead(302, { 'Content-Length': '0' });
		response.end();
		return;
	}
	if (path === '/missing') {
		const body = Buffer.from('missing');
		response.writeHead(404, {
			'Content-Type': 'text/plain',
			'Content-Length': String(body.length),
		});
		response.end(body);
		return;
	}
	if (path === '/slow-headers') {
		const timer = setTimeout(() => {
			if (response.destroyed) return;
			response.writeHead(200, {
				'Content-Type': 'text/plain',
				'Content-Length': '4',
				Connection: 'close',
			});
			response.end('late');
		}, 4000);
		response.on('close', () => clearTimeout(timer));
		response.on('error', () => clearTimeout(timer));
		return;
	}
	if (path === '/slow-body') {
		response.writeHead(200, {
			'Content-Type': 'application/octet-stream',
			Connection: 'close',
		});
		response.write(FULL_BODY.subarray(0, 16));
		const timer = setTimeout(() => {
			if (response.writableEnded || response.destroyed) return;
			response.end(FULL_BODY.subarray(16, 32));
		}, 4000);
		response.on('close', () => clearTimeout(timer));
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
		const stop = () => {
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
	if (path === '/secure') {
		const body = Buffer.from('secure');
		response.writeHead(200, { 'Content-Length': String(body.length) });
		response.end(body);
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
let tlsDir: string | undefined;
try {
	const secondary = createServer(probeHandler);
	servers.push(secondary);
	const secondaryPort = await listen(secondary);
	secondaryOrigin = `http://127.0.0.1:${secondaryPort}`;
	const primary = createServer(probeHandler);
	servers.push(primary);
	const primaryPort = await listen(primary);
	const tlsCredentials = makeTlsCredentials();
	tlsDir = tlsCredentials.dir;
	const secure = createSecureServer(
		{ key: tlsCredentials.key, cert: tlsCredentials.cert },
		probeHandler,
	);
	secure.on('tlsClientError', () => {});
	servers.push(secure);
	const tlsPort = await listen(secure);
	console.log(`servers: ${primaryPort}, ${secondaryPort}, ${tlsPort}`);
	for (const port of [primaryPort, secondaryPort, tlsPort]) {
		device.adb(['reverse', `tcp:${port}`, `tcp:${port}`]);
		reversedPorts.push(port);
	}

	device.shell(`am force-stop ${PACKAGE}`, true);
	console.log(device.adb(['install', '-r', apk]).trim());
	await Bun.sleep(1500);
	device.adb(['logcat', '-c']);
	const start = device.shell(
		`am start -W -n ${ACTIVITY} --ei primary_port ${primaryPort}` +
			` --ei secondary_port ${secondaryPort} --ei tls_port ${tlsPort}`,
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
			writeAndroidEvidence(ROOT, evidenceOption, {
				commit: sourceCommit,
				dirty: sourceDirty,
				apk: relative(ROOT, apk),
				apkBytes: apkBytes.length,
				apkSha256,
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
	for (const port of reversedPorts) {
		device.adb(['reverse', '--remove', `tcp:${port}`], true);
	}
	for (const server of servers) {
		server.close();
	}
	if (tlsDir !== undefined) rmSync(tlsDir, { recursive: true, force: true });
}
