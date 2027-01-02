#!/usr/bin/env node
// Uploads one app to the device cloud and saves its lt:// URL in the local app record. It prints
// the app URL and the file's hash, never the account's username or access key.
//
//   node bench/native-h2/runner/upload.mjs <app.ipa|app.apk> [--out <file>]
//   node bench/native-h2/runner/upload.mjs --file <app> --dry-run

import { join } from 'node:path';
import { readApp, uploadApp } from './lib/apps.mjs';
import { parseOptions } from './lib/cli.mjs';
import { phoneService } from './lib/phone-service.mjs';

const USAGE = `usage: node bench/native-h2/runner/upload.mjs <app.ipa|app.apk> [options]

Options:
  --file <path>        the app file, when it is not the positional argument
  --platform <name>    ios or android; by default from the file extension
  --out <file>         the app record to update; by default ./apps.json
  --dry-run            read the credentials and the file, and upload nothing
  --help               print this text`;

async function main() {
	const { options, rest } = parseOptions(process.argv.slice(2), {
		values: ['--file', '--platform', '--out'],
		flags: ['--dry-run', '--help'],
	});
	if (options.help) {
		console.log(USAGE);
		return;
	}
	const file = options.file ?? rest[0];
	if (!file) throw new Error(`name an app file\n${USAGE}`);
	const given = readApp(file, options.platform);
	const service = phoneService();
	service.log(`app: ${given.text}, for ${given.app.platform}`);
	if (options.dryRun) {
		service.log('dry run: the app was not uploaded');
		return;
	}
	const out = options.out ?? join(import.meta.dirname, 'apps.json');
	await uploadApp(service, given, out);
	service.log(`saved: ${out}`);
}

main().catch((error) => {
	console.error(error.message);
	process.exitCode = 1;
});
