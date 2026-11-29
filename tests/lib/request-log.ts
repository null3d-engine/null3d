// A log of every answer that the dev server sends, one line each, for the real-browser runner: when
// the request came, how long the answer took, its status, the bytes of its body, whether the server
// wrote all of it, whether the browser asked if its own copy was still current, what the browser
// loads it as, and the file that asked for it. A page that reads a module without an export, or a
// worker whose files do not load, can then be held against what the server sent at that moment.
// "whole" says only that the server handed every byte to the connection. A small answer fits in
// the socket's buffer at once, so a connection that the browser's side cut still logs as whole.
// "CUT" catches a server that ended an answer early.
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Plugin } from 'vite';

/** One answer's line in the log. */
export interface AnswerLine {
	at: Date;
	ms: number;
	status: number;
	bytes: number;
	/** The server handed every byte of the answer to the connection; not proof that it arrived. */
	whole: boolean;
	revalidates: boolean;
	dest: string;
	url: string;
	from: string;
}

/** The log's line for an answer: fields split by spaces, the address and its asker last. */
export function answerLine(a: AnswerLine): string {
	return `${a.at.toISOString()} ${a.ms}ms ${a.status} ${a.bytes}B ${a.whole ? 'whole' : 'CUT'} ${a.revalidates ? 'revalidate' : 'new'} ${a.dest} ${a.url} from ${a.from}\n`;
}

/** The bytes of a chunk that an answer writes. */
function chunkBytes(chunk: unknown, encoding?: unknown): number {
	if (chunk === undefined || chunk === null || typeof chunk === 'function') return 0;
	if (typeof chunk === 'string')
		return Buffer.byteLength(
			chunk,
			typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8',
		);
	return (chunk as Uint8Array).byteLength ?? 0;
}

/** The address part of a Referer header, so a line names the module that asked. */
function referrerPath(referer: string | undefined): string {
	if (!referer) return '-';
	try {
		const url = new URL(referer);
		return `${url.pathname}${url.search}`;
	} catch {
		return referer;
	}
}

/**
 * Writes a line to `file` for each answer of the server, ahead of every other step, so it counts
 * the bytes that go out after them all. Put it first among the plugins.
 */
export function requestLog(file: string): Plugin {
	return {
		name: 'null3d-request-log',
		configureServer(server) {
			mkdirSync(dirname(file), { recursive: true });
			const log = createWriteStream(file, { flags: 'a' });
			server.httpServer?.once('close', () => log.end());
			server.middlewares.use((req, res, next) => {
				const at = new Date();
				let bytes = 0;
				const { write, end } = res;
				res.write = function (this: typeof res, chunk: unknown, ...rest: unknown[]) {
					bytes += chunkBytes(chunk, rest[0]);
					return (write as (...args: unknown[]) => boolean).call(this, chunk, ...rest);
				} as typeof res.write;
				res.end = function (this: typeof res, ...args: unknown[]) {
					bytes += chunkBytes(args[0], args[1]);
					return (end as (...args: unknown[]) => typeof res).apply(this, args);
				} as typeof res.end;
				res.once('close', () => {
					log.write(
						answerLine({
							at,
							ms: Date.now() - at.getTime(),
							status: res.statusCode,
							bytes,
							whole: res.writableFinished,
							revalidates: req.headers['if-none-match'] !== undefined,
							dest: String(req.headers['sec-fetch-dest'] ?? '-'),
							url: req.url ?? '-',
							from: referrerPath(req.headers.referer),
						}),
					);
				});
				next();
			});
		},
	};
}
