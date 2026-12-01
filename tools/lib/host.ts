// The name by which another device on the local network reaches this machine's dev server.
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';

/**
 * The name by which a phone or tablet on the local network reaches this machine: the value that
 * NULL3D_LAN_HOST names when it names one, else the system's local host name. The mDNS suffix is
 * added only when the system gave a short name, so a Linux machine without mDNS keeps its plain
 * name rather than one that no device resolves.
 */
export function lanHostName(): string {
	const named = process.env.NULL3D_LAN_HOST;
	if (named) return named;
	try {
		const name = execFileSync('scutil', ['--get', 'LocalHostName'], { encoding: 'utf8' }).trim();
		if (name) return `${name}.local`;
	} catch {
		// Not a system that reports a local host name, such as Linux.
	}
	return hostname().replace(/\.local$/, '');
}
