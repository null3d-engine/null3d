// Makes a local HTTPS certificate for the dev server, signed by a certificate authority that lives
// in this repository's build folder. The computer's own trust store is left alone. To test on an
// iPad or iPhone, install the printed rootCA.pem on the device and trust it. The certificate also
// names the address by which TestMu's devices reach this computer through its tunnel.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { TUNNEL_HOST } from '../tests/lib/cloud-devices.ts';
import { lanHostName } from './lib/host.ts';

const root = process.cwd();
const caDir = join(root, 'target/dev-ca');
const certDir = join(root, 'target/dev-cert');

/** How to install mkcert on the platform that this command runs on. */
function mkcertHint(): string {
	if (process.platform === 'darwin') return 'On macOS: brew install mkcert';
	if (process.platform === 'linux')
		return 'On Linux: install the mkcert package, or see https://github.com/FiloSottile/mkcert#installation';
	return 'See https://github.com/FiloSottile/mkcert#installation';
}

try {
	execFileSync('mkcert', ['-help'], { stdio: 'ignore' });
} catch {
	console.error(`mkcert is not installed. ${mkcertHint()}`);
	console.error('To serve plain HTTP on the loopback instead: NULL3D_HTTPS=0 bun run dev');
	process.exit(1);
}

mkdirSync(caDir, { recursive: true });
mkdirSync(certDir, { recursive: true });
const host = lanHostName();
execFileSync(
	'mkcert',
	[
		'-cert-file',
		join(certDir, 'cert.pem'),
		'-key-file',
		join(certDir, 'key.pem'),
		'localhost',
		'127.0.0.1',
		'::1',
		host,
		TUNNEL_HOST,
	],
	{ stdio: 'inherit', env: { ...process.env, CAROOT: caDir } },
);
console.log(`\nThe certificate covers localhost, ${host}, and ${TUNNEL_HOST} for TestMu's tunnel.`);
console.log(
	`To test on an iPad or iPhone, AirDrop ${join(caDir, 'rootCA.pem')} to the device, install it,`,
);
console.log('then turn on full trust in Settings > General > About > Certificate Trust Settings.');
