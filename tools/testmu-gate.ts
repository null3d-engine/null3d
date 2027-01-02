// The only way out for TestMu's tunnel program: a proxy on 127.0.0.1 that answers CONNECT to port 443 of public addresses.
// bun testmu-gate.ts <port> <log file> [allowed name endings, separated by commas; lambdatest.com without them]
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { appendFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { BlockList, connect, isIP } from 'node:net';

/** Every IPv4 range that is not a public host: private, shared, local, link, test, multicast and reserved. */
const closed = new BlockList();
for (const [range, bits] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4],
] as const)
	closed.addSubnet(range, bits, 'ipv4');
/** IPv6 ranges inside the public block that lead to another address or to none. */
for (const [range, bits] of [
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
	['3fff::', 20],
] as const)
	closed.addSubnet(range, bits, 'ipv6');
const open6 = new BlockList();
open6.addSubnet('2000::', 3, 'ipv6');
/** True for an address that only a public host can have. */
export const isPublic = ({ address, family }: Pick<LookupAddress, 'address' | 'family'>) =>
	family === 4
		? !closed.check(address, 'ipv4')
		: open6.check(address, 'ipv6') && !closed.check(address, 'ipv6');

/**
 * Starts the proxy on 127.0.0.1.
 *
 * @param port The port to listen on, or 0 for any free one.
 * @param note Takes one line for each request: what came and what became of it.
 * @param allowed Name endings that a request may ask for, or every public name without it.
 * @param find Looks up every address of a name.
 * @returns The proxy's server.
 */
export function startGate(
	port: number,
	note: (...words: string[]) => void,
	allowed?: readonly string[],
	find: (name: string) => Promise<LookupAddress[]> = (name) => lookup(name, { all: true }),
): Server {
	const server = createServer((request, response) => {
		note('refused: not CONNECT', request.method ?? '');
		response.writeHead(405).end();
	});
	server.on('connect', async (request, client, head) => {
		client.on('error', () => client.destroy());
		const target = request.url ?? '';
		const refuse = (why: string) => {
			note('refused:', target, why);
			client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
		};
		const parts = /^(?:\[([0-9a-fA-F:.]+)\]|([^:[\]]+)):(\d+)$/.exec(target);
		if (!parts) return refuse('no host and port');
		const name = (parts[1] ?? parts[2]) as string;
		if (parts[3] !== '443') return refuse('not port 443');
		if (allowed && !allowed.some((end) => name === end || name.endsWith(`.${end}`)))
			return refuse('a name that is not on the list');
		// Every address of the name must be public, and the connection goes to the address that was checked.
		const found = isIP(name)
			? [{ address: name, family: isIP(name) }]
			: await find(name).catch(() => []);
		if (!found.length) return refuse('no address');
		const inside = found.find((a) => !isPublic(a));
		if (inside) return refuse(`it leads to ${inside.address}, which is not public`);
		const to = found.find((a) => a.family === 4) ?? found[0]!;
		const far = connect({ host: to.address, port: 443 });
		far.once('connect', () => {
			note('open:', target, 'at', to.address);
			client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
			if (head.length) far.write(head);
			far.pipe(client);
			client.pipe(far);
		});
		far.on('error', (error) => {
			note('failed:', target, error.message);
			client.destroy();
		});
		far.on('close', () => client.destroy());
		client.on('close', () => far.destroy());
	});
	return server.listen(port, '127.0.0.1');
}

if (import.meta.main) {
	const [port, logFile = '', endings] = process.argv.slice(2);
	const note = (...t: string[]) =>
		appendFileSync(logFile, `${new Date().toTimeString().slice(0, 8)} ${t.join(' ')}\n`);
	startGate(Number(port), note, (endings ?? 'lambdatest.com').split(',')).on('listening', () =>
		note('listens on 127.0.0.1 port', String(port)),
	);
}
