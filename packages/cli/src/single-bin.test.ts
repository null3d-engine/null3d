// Hard rule 45: every command-line tool that the engine ships is a command or subcommand of
// `null3d`. The packages' manifests are the one place a tool can enter a user's path, so the
// test reads each one and refuses a `bin` anywhere but the null3d command.
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGES = join(import.meta.dirname, '../..');

/** Each workspace package's name and the commands its manifest declares. */
function packageBins(): { name: string; bins: string[] }[] {
	return readdirSync(PACKAGES, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.flatMap((entry) => {
			let text: string;
			try {
				text = readFileSync(join(PACKAGES, entry.name, 'package.json'), 'utf8');
			} catch {
				return [];
			}
			const manifest = JSON.parse(text) as { name: string; bin?: string | Record<string, string> };
			const { bin } = manifest;
			// A bare string declares one command named after the package.
			const bins =
				bin === undefined
					? []
					: typeof bin === 'string'
						? [manifest.name.replace(/^@[^/]+\//, '')]
						: Object.keys(bin);
			return [{ name: manifest.name, bins }];
		});
}

describe('the null3d command', () => {
	it('is the only command-line tool that any package declares', () => {
		const declared = packageBins().filter(({ bins }) => bins.length > 0);
		expect(declared).toEqual([{ name: '@null3d/cli', bins: ['null3d'] }]);
	});
});
