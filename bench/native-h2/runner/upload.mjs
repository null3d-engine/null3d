#!/usr/bin/env node
// Uploads one app to BrowserStack App Automate and saves its bs:// URL in the local app record.
// It prints the app URL and the file's hash, never the account's username or access key.
//
//   node bench/native-h2/runner/upload.mjs <app.ipa|app.apk> [--custom-id <id>] [--out <file>]
//   node bench/native-h2/runner/upload.mjs --file <app> --dry-run

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { fetchPlan, uploadApp } from './lib/api.mjs';
import { platformOf, saveApp } from './lib/apps.mjs';
import { parseOptions } from './lib/cli.mjs';
import { makeRedactor, readCredentials } from './lib/credentials.mjs';
import { formatBytes, sha256, shortHash } from './lib/util.mjs';

const USAGE = `usage: node bench/native-h2/runner/upload.mjs <app.ipa|app.apk> [options]

Options:
  --file <path>        the app file, when it is not the positional argument
  --platform <name>    ios or android; by default from the file extension
  --custom-id <id>     a name for the app on the dashboard; by default from the hash
  --out <file>         the app record to update; by default ./apps.json
  --dry-run            check the credentials and the file, and upload nothing
  --help               print this text`;

async function main() {
	const { options, rest } = parseOptions(process.argv.slice(2), {
		values: ['--file', '--platform', '--custom-id', '--out'],
		flags: ['--dry-run', '--help'],
	});
	if (options.help) {
		console.log(USAGE);
		return 0;
	}
	const file = options.file ?? rest[0];
	if (!file) throw new Error(`name an app file\n${USAGE}`);
	if (!existsSync(file)) throw new Error(`no file at ${file}`);
	if (!statSync(file).isFile()) throw new Error(`${file} is not a file`);
	const platform = options.platform ?? platformOf(file);
	if (platform !== 'ios' && platform !== 'android')
		throw new Error(`cannot tell the platform of ${file}; pass --platform ios or android`);

	const credentials = readCredentials();
	const redact = makeRedactor(credentials);
	const buffer = readFileSync(file);
	const hash = sha256(buffer);
	const customId = options.customId ?? `h2-${platform}-${shortHash(hash)}`;
	const out = options.out ?? join(import.meta.dirname, 'apps.json');

	console.log(`app: ${basename(file)} (${formatBytes(buffer.length)})`);
	console.log(`platform: ${platform}`);
	console.log(`sha256: ${hash}`);
	console.log(`custom id: ${customId}`);

	if (options.dryRun) {
		const plan = await fetchPlan(credentials);
		console.log(`credentials: accepted (plan ${plan?.automate_plan ?? 'unknown'})`);
		console.log('dry run: the app was not uploaded');
		return 0;
	}

	const uploaded = await uploadApp(credentials, basename(file), buffer, { customId, redact });
	const record = {
		platform,
		appUrl: uploaded.appUrl,
		customId: uploaded.customId ?? customId,
		fileName: basename(file),
		sizeBytes: buffer.length,
		sha256: hash,
		uploadedAt: new Date().toISOString(),
	};
	saveApp(out, platform, record);
	console.log(`uploaded: ${uploaded.appUrl}`);
	console.log(`saved: ${out} (${platform})`);
	return 0;
}

main()
	.then((code) => {
		process.exitCode = code;
	})
	.catch((error) => {
		const credentials = (() => {
			try {
				return readCredentials();
			} catch {
				return undefined;
			}
		})();
		const clean = credentials ? makeRedactor(credentials) : String;
		console.error(clean(error?.message ?? String(error)));
		process.exitCode = 1;
	});
