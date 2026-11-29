import { afterAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerLine, requestLog } from './request-log.ts';

const dir = mkdtempSync(join(tmpdir(), 'request-log-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Step = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

/** Serves `answer` behind the log's step, as Vite's middleware stack would, and returns the log. */
async function logOf(answer: Step, request: (port: number) => Promise<void>): Promise<string[]> {
	const file = join(dir, `${Math.random().toString(36).slice(2)}.log`);
	const steps: Step[] = [];
	const server = createServer((req, res) => {
		const [log] = steps;
		log?.(req, res, () => answer(req, res, () => {}));
	});
	const plugin = requestLog(file);
	(plugin.configureServer as (server: unknown) => void)({
		middlewares: { use: (step: Step) => steps.push(step) },
		httpServer: server,
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as { port: number }).port;
	await request(port);
	await new Promise((resolve) => setTimeout(resolve, 100));
	await new Promise<void>((resolve) => server.close(() => resolve()));
	await new Promise((resolve) => setTimeout(resolve, 50));
	return readFileSync(file, 'utf8').trim().split('\n');
}

describe('the request log', () => {
	it('writes one line per answer: its status, its bytes and whether it went out whole', async () => {
		const lines = await logOf(
			(req, res) => {
				if (req.url === '/not-modified') {
					res.statusCode = 304;
					return res.end();
				}
				res.setHeader('Content-Type', 'text/javascript');
				res.write('export const a = 1;\n');
				res.end(Buffer.from('export class RefreshMeter {}\n'));
			},
			async (port) => {
				await (
					await fetch(`http://127.0.0.1:${port}/refresh.ts`, {
						headers: { 'sec-fetch-dest': 'script', referer: `http://127.0.0.1:${port}/loop.ts` },
					})
				).text();
				await fetch(`http://127.0.0.1:${port}/not-modified`, {
					headers: { 'if-none-match': 'W/"1"' },
				});
			},
		);
		expect(lines).toHaveLength(2);
		expect(lines[0]).toMatch(/^\S+Z \d+ms 200 49B whole new script \/refresh\.ts from \/loop\.ts$/);
		expect(lines[1]).toMatch(/ 304 0B whole revalidate - \/not-modified from -$/);
	});

	it('marks an answer that the connection lost before it ended', async () => {
		const lines = await logOf(
			(_req, res) => {
				res.writeHead(200, { 'Content-Length': 1000 });
				res.write('x'.repeat(10));
				setTimeout(() => res.destroy(), 20);
			},
			async (port) => {
				await fetch(`http://127.0.0.1:${port}/cut.ts`)
					.then(
						(response) => response.text(),
						() => '',
					)
					.catch(() => '');
			},
		);
		expect(lines[0]).toMatch(/ 200 10B CUT new - \/cut\.ts from -$/);
	});

	it('formats a line with the address and its asker last', () => {
		expect(
			answerLine({
				at: new Date('2026-11-29T10:57:53.000Z'),
				ms: 2,
				status: 200,
				bytes: 5015,
				whole: true,
				revalidates: false,
				dest: 'script',
				url: '/packages/engine/src/render/refresh.ts',
				from: '/packages/engine/src/render/loop.ts',
			}),
		).toBe(
			'2026-11-29T10:57:53.000Z 2ms 200 5015B whole new script /packages/engine/src/render/refresh.ts from /packages/engine/src/render/loop.ts\n',
		);
	});
});
