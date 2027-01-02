// The proxy that is the only way out for TestMu's tunnel program: it must refuse this computer and
// the local network under every name and spelling. No test here reaches the internet.

import { afterEach, describe, expect, test } from 'bun:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';
import { isPublic, startGate } from './testmu-gate.ts';

const at = (address: string) => ({ address, family: address.includes(':') ? 6 : 4 });

describe('isPublic', () => {
	test('refuses addresses of this computer, of a local network and of no host', () => {
		const closed = [
			'0.0.0.0',
			'10.0.0.1',
			'100.64.0.1',
			'127.0.0.1',
			'169.254.1.1',
			'172.16.0.1',
			'172.31.255.1',
			'192.168.10.254',
			'198.18.0.1',
			'224.0.0.1',
			'255.255.255.255',
			'::',
			'::1',
			'::ffff:192.168.1.1',
			'64:ff9b::c0a8:101',
			'fe80::1',
			'fd00::1',
			'ff02::1',
			'2001::1',
			'2002:c0a8:101::1',
		];
		expect(closed.filter((address) => isPublic(at(address)))).toEqual([]);
	});
	test('lets public hosts through', () => {
		const open = ['1.1.1.1', '23.106.54.77', '172.15.0.1', '172.32.0.1', '2606:4700::1111'];
		expect(open.filter((address) => !isPublic(at(address)))).toEqual([]);
	});
});

describe('startGate', () => {
	let gate: Server | undefined;
	afterEach(() => gate?.close());

	/** Sends one request line to a new proxy and reads the first line of its answer. */
	async function ask(line: string, addresses: string[], allowed?: string[]) {
		const lines: string[] = [];
		const server: Server = startGate(
			0,
			(...t: string[]) => lines.push(t.join(' ')),
			allowed,
			async () => addresses.map(at),
		);
		gate = server;
		await new Promise((done) => server.once('listening', done));
		const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
		socket.write(`${line} HTTP/1.1\r\nhost: x\r\n\r\n`);
		const answer = await new Promise<string>((done) =>
			socket.once('data', (data) => done(String(data))),
		);
		socket.destroy();
		return { status: answer.split(' ')[1], lines };
	}

	test.each([
		['the router by its address', 'CONNECT 192.168.1.1:443', []],
		['the router as an IPv6-mapped address', 'CONNECT [::ffff:192.168.1.1]:443', []],
		['a name that leads to the router', 'CONNECT router.example:443', ['192.168.1.1']],
		[
			'a name with one private address beside a public one',
			'CONNECT mixed.example:443',
			['1.1.1.1', '10.0.0.1'],
		],
		['another port', 'CONNECT public.example:22', ['1.1.1.1']],
		['a name without an address', 'CONNECT nowhere.example:443', []],
		['a target without a port', 'CONNECT public.example', ['1.1.1.1']],
	])('refuses %s', async (_, line, addresses) => {
		const { status, lines } = await ask(line, addresses);
		expect(status).toBe('403');
		expect(lines).toHaveLength(1);
		expect(lines[0]).toStartWith('refused:');
	});
	test('refuses a name that is not on the list, and one that only ends like it', async () => {
		expect((await ask('CONNECT other.example:443', ['1.1.1.1'], ['testmu.example'])).status).toBe(
			'403',
		);
		gate?.close();
		expect(
			(await ask('CONNECT nottestmu.example:443', ['1.1.1.1'], ['testmu.example'])).status,
		).toBe('403');
	});
	test('refuses a plain request', async () => {
		expect((await ask('GET http://192.168.1.1/', [])).status).toBe('405');
	});
});
