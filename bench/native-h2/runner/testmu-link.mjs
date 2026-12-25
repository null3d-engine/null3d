// Gives TestMu one app file at a long random address for a few minutes, through their documented
// `url` setting, then closes the address and shows that it is dead.
// An app that holds private data of this computer gets no address.
// node testmu-link.mjs <app file> <name> <custom id> <log file> [--local]
// --local opens no tunnel and asks nobody outside: a fetch from this computer takes TestMu's place.

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import {
	createReadStream,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { refusePrivateData } from '../../../tools/lib/private-data.ts';
import { authHeaders, makeRedactor } from './lib/credentials.mjs';
import { readTestMuCredentials, UPLOAD_URL } from './lib/testmu.mjs';

const [file, name, customId, logFile] = process.argv.slice(2);
const local = process.argv.includes('--local');
console.log(refusePrivateData(basename(file), readFileSync(file)));
const OPEN_AT_MOST_MS = 10 * 60_000;
const ANSWER_AT_MOST_MS = 6 * 60_000;
const credentials = local ? { user: 'none', key: 'none' } : readTestMuCredentials();
const redact = local ? String : makeRedactor(credentials);
const size = statSync(file).size;
const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
const secret = randomBytes(32).toString('hex');
const path = `/${secret}/app.apk`;
const log = [];
const say = (event, more = {}) => {
	const line = redact(JSON.stringify({ at: new Date().toISOString(), event, ...more })).replaceAll(
		secret,
		'<secret>',
	);
	log.push(line);
	console.log(line);
	writeFileSync(logFile, `${log.join('\n')}\n`);
};
let whole = 0;
const server = createServer((request, response) => {
	const from = request.headers['cf-connecting-ip'] ?? 'this computer';
	const agent = request.headers['user-agent'];
	const right = request.url === path && ['GET', 'HEAD'].includes(request.method);
	if (!right) {
		say('refused', { from, agent, method: request.method });
		response.writeHead(404).end();
		return;
	}
	const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
	const start = range ? Number(range[1]) : 0;
	const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
	if (start > end) {
		response.writeHead(416, { 'content-range': `bytes */${size}` }).end();
		return;
	}
	response.writeHead(range ? 206 : 200, {
		'content-type': 'application/vnd.android.package-archive',
		'content-length': end - start + 1,
		'accept-ranges': 'bytes',
		'cache-control': 'private, no-store',
		...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
	});
	say('request', {
		from,
		agent,
		country: request.headers['cf-ipcountry'],
		method: request.method,
		range: request.headers.range,
	});
	if (request.method === 'HEAD') return void response.end();
	const t = Date.now();
	const stream = createReadStream(file, { start, end });
	stream.pipe(response);
	response.on('close', () => {
		stream.destroy();
		const all = response.writableFinished;
		if (all && !range) whole++;
		say('sent', { from, all, bytes: stream.bytesRead, seconds: (Date.now() - t) / 1000 });
	});
});
let tunnel;
const folder = mkdtempSync(join(tmpdir(), 'ws4-link-'));
let address;
let closed = false;
async function close(why) {
	if (closed) return;
	closed = true;
	if (tunnel && tunnel.exitCode === null) {
		const ended = new Promise((done) => tunnel.once('exit', done));
		tunnel.kill('SIGTERM');
		const force = setTimeout(() => tunnel.kill('SIGKILL'), 5000);
		await ended;
		clearTimeout(force);
	}
	server.closeAllConnections();
	await new Promise((done) => server.close(done));
	rmSync(folder, { recursive: true, force: true });
	say('closed', { why, wholeFetches: whole });
	if (!address) return;
	for (let i = 0; i < 6; i++) {
		const state = await fetch(address, { method: 'GET', signal: AbortSignal.timeout(15_000) }).then(
			async (r) => {
				await r.body?.cancel();
				return `${r.status}, ${r.headers.get('content-type')}, ${r.headers.get('content-length')} bytes`;
			},
			(e) => `no answer: ${e.cause?.code ?? e.name}`,
		);
		say('look at the closed address', { state });
		if (!state.startsWith('200')) break;
		await new Promise((done) => setTimeout(done, 5000));
	}
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
	process.once(signal, () => close(signal).then(() => process.exit(2)));
process.once('exit', () => tunnel?.kill('SIGKILL'));
const limit = setTimeout(
	() => close('the time limit').then(() => process.exit(3)),
	OPEN_AT_MOST_MS,
);
let code = 1;
try {
	await new Promise((done) => server.listen(0, '127.0.0.1', done));
	const { port } = server.address();
	say('server', {
		file,
		size,
		sha,
		listens: execFileSync(
			'lsof',
			['-nP', '-a', '-p', String(process.pid), '-iTCP', '-sTCP:LISTEN', '-Fn'],
			{ encoding: 'utf8' },
		).match(/^n.*/gm),
	});
	if (local) address = `http://127.0.0.1:${port}${path}`;
	else {
		const config = join(folder, 'empty.yml');
		writeFileSync(config, '');
		tunnel = spawn(
			'cloudflared',
			[
				'tunnel',
				'--config',
				config,
				'--no-autoupdate',
				'--metrics',
				'127.0.0.1:0',
				'--url',
				`http://127.0.0.1:${port}`,
			],
			{ stdio: ['ignore', 'ignore', 'pipe'] },
		);
		const host = await new Promise((done, fail) => {
			let text = '';
			let found;
			tunnel.stderr.on('data', (data) => {
				text += data;
				found ??= /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(text)?.[0];
				if (found && text.includes('Registered tunnel connection')) done(found);
			});
			tunnel.once('exit', (exit) =>
				fail(new Error(`the tunnel ended with ${exit}: ${text.slice(-400)}`)),
			);
			setTimeout(() => fail(new Error(`no tunnel in 60 s: ${text.slice(-400)}`)), 60_000).unref();
		});
		address = `${host}${path}`;
		say('tunnel open', { host });
	}
	// A lookup before the new name exists would make this computer remember for a minute that it does
	// not, so a public name server is asked first.
	if (!local) {
		const resolver = new Resolver({ timeout: 2000, tries: 1 });
		resolver.setServers(['1.1.1.1']);
		for (let i = 0; i < 30; i++) {
			if (await resolver.resolve4(new URL(address).hostname).catch(() => undefined)) break;
			await new Promise((done) => setTimeout(done, 2000));
		}
	}
	let ready;
	for (let i = 0; i < 20 && !ready; i++) {
		await new Promise((done) => setTimeout(done, i ? 3000 : 0));
		ready = await fetch(address, {
			method: 'HEAD',
			headers: { 'user-agent': 'own-check' },
			signal: AbortSignal.timeout(10_000),
		}).then(
			(r) => r.status === 200 && Number(r.headers.get('content-length')) === size,
			() => false,
		);
	}
	const folderList = await fetch(new URL('/', address), {
		headers: { 'user-agent': 'own-check' },
	}).then((r) => r.status);
	say('own check', { ready: Boolean(ready), rootAnswers: folderList });
	if (!ready || folderList !== 404)
		throw new Error('the address is not ready, so TestMu gets no request');
	const t = Date.now();
	if (local) {
		const body = Buffer.from(await (await fetch(address)).arrayBuffer());
		say('answer', { same: createHash('sha256').update(body).digest('hex') === sha });
		code = 0;
	} else {
		const form = new FormData();
		for (const [key, value] of Object.entries({
			url: address,
			name,
			custom_id: customId,
			storage: 'file',
			visibility: 'individual',
		}))
			form.set(key, value);
		say('request to TestMu', {
			fields: ['url', 'name', 'custom_id', 'storage=file', 'visibility=individual'],
		});
		const answer = await fetch(UPLOAD_URL, {
			method: 'POST',
			headers: authHeaders(credentials),
			body: form,
			signal: AbortSignal.timeout(ANSWER_AT_MOST_MS),
		});
		const text = await answer.text();
		say('answer', {
			status: answer.status,
			ray: answer.headers.get('cf-ray'),
			requestId: answer.headers.get('x-request-id'),
			seconds: (Date.now() - t) / 1000,
			text: text
				.replace(/<[^>]*>/g, ' ')
				.replace(/\s+/g, ' ')
				.slice(0, 900),
		});
		code = answer.ok ? 0 : 1;
	}
} catch (error) {
	say('failed', { message: String(error.message) });
} finally {
	clearTimeout(limit);
	await close('done');
}
process.exit(code);
