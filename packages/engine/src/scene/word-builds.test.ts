import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import type { ShaderVariants } from '../generated/shaders';
import { wordLoader } from './word-builds';

const SERVER = 'http://localhost:5173/app/@null3d/words';
const builds = (name: string) => ({ [name]: {} }) as unknown as ShaderVariants;

describe('the requests for the dev server’s builds of custom materials', () => {
	/** The address and the asks of each request, and what the server answers with. */
	let requests: [string, { id: string; target: string; word: number }[]][];
	let answer: () => Response | Promise<Response>;
	let fetching: ReturnType<typeof spyOn>;
	beforeEach(() => {
		requests = [];
		fetching = spyOn(globalThis, 'fetch').mockImplementation((async (
			address: string,
			init: RequestInit,
		) => {
			expect(init.method).toBe('POST');
			requests.push([address, JSON.parse(String(init.body))]);
			return answer();
		}) as unknown as typeof fetch);
	});
	afterEach(() => fetching.mockRestore());

	test('send the asks of one frame together, and give each its own answer', async () => {
		answer = () =>
			Response.json([{ builds: builds('one') }, { error: 'no such text' }, { fault: 'a fault' }]);
		const first = wordLoader(`${SERVER}#a`)('wgsl', 2 ** 31);
		const second = wordLoader(`${SERVER}#b`)('glsl', 4);
		const refused = second.catch((error: Error) => error.message);
		const faulty = wordLoader(`${SERVER}#c`)('wgsl', 8);
		expect(await first).toEqual(builds('one'));
		expect(await refused).toBe('no such text');
		expect(await faulty).toEqual({ fault: 'a fault' });
		expect(requests).toEqual([
			[
				SERVER,
				[
					{ id: 'a', target: 'wgsl', word: 2 ** 31 },
					{ id: 'b', target: 'glsl', word: 4 },
					{ id: 'c', target: 'wgsl', word: 8 },
				],
			],
		]);
	});

	test('send an ask that comes later in a request of its own', async () => {
		answer = () => Response.json([{ builds: builds('one') }]);
		const load = wordLoader(`${SERVER}#a`);
		await load('wgsl', 1);
		await load('wgsl', 2);
		expect(requests.map(([, asks]) => asks.map(({ word }) => word))).toEqual([[1], [2]]);
	});

	test('send a bit that JavaScript reads as a sign as a whole number', async () => {
		answer = () => Response.json([{ builds: builds('one') }]);
		await wordLoader(`${SERVER}#a`)('wgsl', 1 << 31);
		expect(requests[0]?.[1][0]?.word).toBe(2 ** 31);
	});

	test.each([
		['a refusal', () => Response.json([], { status: 400 }), 'status 400'],
		['a short answer', () => Response.json([]), 'no answer'],
		['a fault of the server', () => Response.json([], { status: 500 }), 'status 500'],
		['a lost server', () => Promise.reject(new TypeError('Failed to fetch')), 'Failed to fetch'],
	])('fail each ask of a request after %s', async (_, from, message) => {
		answer = from;
		const load = wordLoader(`${SERVER}#a`);
		const asks = await Promise.allSettled([load('wgsl', 1), load('wgsl', 2)]);
		for (const ask of asks)
			expect(String((ask as PromiseRejectedResult).reason)).toContain(message);
	});
});
