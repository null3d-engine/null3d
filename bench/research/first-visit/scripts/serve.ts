// Serves builds of the first-visit page over HTTPS as the measured site's host does: every file with
// Brotli, hashed files for a year, and Document-Isolation-Policy, which Chrome follows and Safari
// does not. So Safari runs the engine on one thread, as on that site. Each folder under
// `target/first-visit-builds` is a build, served under its own name.
//   bun bench/research/first-visit/scripts/serve.ts [port]

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';

const root = join(import.meta.dirname, '../../../..');
const builds = join(root, 'target/first-visit-builds');
const packed = join(root, 'target/first-visit-brotli');
const port = Number(process.argv[2] ?? 6480);
mkdirSync(packed, { recursive: true });
mkdirSync(builds, { recursive: true });
writeFileSync(join(builds, 'blank.html'), '<!doctype html><title>ready</title>');

const TYPES: Record<string, string> = {
	'.html': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.json': 'application/json',
	'.wasm': 'application/wasm',
};

/** A file's Brotli bytes at the best quality, kept by the file's own hash. */
function brotli(raw: Buffer): Uint8Array<ArrayBuffer> {
	const kept = join(packed, `${createHash('sha1').update(raw).digest('hex')}.br`);
	if (!existsSync(kept))
		writeFileSync(
			kept,
			brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }),
		);
	return new Uint8Array(readFileSync(kept));
}

const answer = {
	port,
	// A slow tunnel leaves connections unused while the core downloads. Closing one then fails the
	// next file that the phone asks for on it.
	idleTimeout: 255,
	tls: {
		cert: Bun.file(join(root, 'target/dev-cert/cert.pem')),
		key: Bun.file(join(root, 'target/dev-cert/key.pem')),
	},
	fetch(request: Request) {
		const path = normalize(decodeURIComponent(new URL(request.url).pathname));
		const file = join(builds, path);
		console.log(new Date().toISOString().slice(11, 23), path);
		if (!file.startsWith(builds) || !existsSync(file) || !statSync(file).isFile())
			return new Response('not found', { status: 404 });
		const type = TYPES[extname(file)];
		const headers: Record<string, string> = {
			'content-type': type ?? 'application/octet-stream',
			'document-isolation-policy': 'isolate-and-credentialless',
			'cache-control': path.includes('/assets/')
				? 'public, max-age=31536000, immutable'
				: 'no-cache',
		};
		const raw = readFileSync(file);
		if (!type || !request.headers.get('accept-encoding')?.includes('br'))
			return new Response(new Uint8Array(raw), { headers });
		return new Response(brotli(raw), {
			headers: { ...headers, 'content-encoding': 'br', vary: 'accept-encoding' },
		});
	},
};
// The tunnel may come by either loopback address. No other machine can reach these.
for (const hostname of ['127.0.0.1', '::1']) Bun.serve({ ...answer, hostname });
console.log(`serving ${builds} on https://localhost:${port}`);
