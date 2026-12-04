// Hard rule 45: every command-line tool that the engine ships is a command or subcommand of
// `null3d`. A package manifest is the one place a tool can enter a user's path, through its
// `bin` field or through a `directories.bin` folder, whose every file npm installs as a command.
// The test reads each manifest and refuses any command but the null3d command.
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PACKAGES = join(import.meta.dirname, '../..');

interface Manifest {
	name: string;
	bin?: string | Record<string, string>;
	directories?: { bin?: string };
}

/** The commands that a manifest declares; a folder of commands counts as its path. */
function commandsOf(manifest: Manifest): string[] {
	const { bin, directories } = manifest;
	// A bare string declares one command named after the package.
	const named =
		bin === undefined
			? []
			: typeof bin === 'string'
				? [manifest.name.replace(/^@[^/]+\//, '')]
				: Object.keys(bin);
	return directories?.bin === undefined ? named : [...named, `directories.bin: ${directories.bin}`];
}

/** Each workspace package's name and the commands its manifest declares. */
function packageCommands(): { name: string; commands: string[] }[] {
	return readdirSync(PACKAGES, { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.flatMap((entry) => {
			let text: string;
			try {
				text = readFileSync(join(PACKAGES, entry.name, 'package.json'), 'utf8');
			} catch {
				return [];
			}
			const manifest = JSON.parse(text) as Manifest;
			return [{ name: manifest.name, commands: commandsOf(manifest) }];
		});
}

describe('the null3d command', () => {
	it('is the only command-line tool that any package declares', () => {
		const declared = packageCommands().filter(({ commands }) => commands.length > 0);
		expect(declared).toEqual([{ name: '@null3d/cli', commands: ['null3d'] }]);
	});

	it('counts a folder of commands as well as named commands', () => {
		expect(commandsOf({ name: '@null3d/engine', directories: { bin: 'bin' } })).toEqual([
			'directories.bin: bin',
		]);
		expect(commandsOf({ name: '@null3d/water', bin: 'water.js' })).toEqual(['water']);
		expect(commandsOf({ name: '@null3d/cli', bin: { null3d: 'bin/null3d.js' } })).toEqual([
			'null3d',
		]);
	});
});
