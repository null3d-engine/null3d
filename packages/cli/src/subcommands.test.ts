import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { UsageError } from './args.js';
import { run as assets } from './assets.js';
import { run as shaders } from './shaders.js';
import { runSubcommand, type Subcommands, subcommandHelp } from './subcommands.js';

const log = spyOn(console, 'log').mockImplementation(() => {});
const error = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => {
	log.mockClear();
	error.mockClear();
});

const COMMANDS: Subcommands = {
	go: { summary: 'Goes somewhere', load: async () => ({ run: async (args) => args.length }) },
	'stop-now': {
		summary: 'Stops',
		load: async () => ({
			run: async () => {
				throw new UsageError('--fast takes a number');
			},
		}),
	},
};

describe('runSubcommand', () => {
	it('lists the subcommands with their summaries in one column', () => {
		expect(subcommandHelp('trip', COMMANDS)).toBe(`Usage: bunx @null3d/cli trip <command> [options]

Commands:
  go        Goes somewhere
  stop-now  Stops

Run bunx @null3d/cli trip <command> --help for a command's options.`);
	});

	it('prints the help with no subcommand and with --help', async () => {
		expect(await runSubcommand('trip', COMMANDS, [])).toBe(0);
		expect(await runSubcommand('trip', COMMANDS, ['--help'])).toBe(0);
		expect(log).toHaveBeenLastCalledWith(subcommandHelp('trip', COMMANDS));
	});

	it('runs the subcommand with the arguments after its name', async () => {
		expect(await runSubcommand('trip', COMMANDS, ['go', 'a', 'b'])).toBe(2);
	});

	it('refuses a subcommand that the command lacks, and names its subcommands', async () => {
		await expect(runSubcommand('trip', COMMANDS, ['fly'])).rejects.toThrow(
			'it has no "fly" command. Its commands: go, stop-now',
		);
	});

	it("points a mistake in a subcommand's options at that subcommand's help", async () => {
		expect(await runSubcommand('trip', COMMANDS, ['stop-now'])).toBe(1);
		expect(error).toHaveBeenLastCalledWith(
			'null3d trip stop-now: --fast takes a number. Run bunx @null3d/cli trip stop-now --help for its options.',
		);
	});
});

describe('the commands with subcommands', () => {
	it('names record and verify as the subcommands of shaders', async () => {
		expect(await shaders(['--help'])).toBe(0);
		const help = `${log.mock.lastCall?.[0]}`;
		expect(help).toContain('Usage: bunx @null3d/cli shaders <command> [options]');
		expect(help).toContain('\n  record  Records the shader permutation words');
		expect(help).toContain('\n  verify  Checks a production build against its shader list');
		await expect(shaders(['capture'])).rejects.toThrow(
			'it has no "capture" command. Its commands: record, verify',
		);
	});

	it('keeps the column of the asset commands', async () => {
		expect(await assets([])).toBe(0);
		expect(`${log.mock.lastCall?.[0]}`).toContain(
			'\n  normal-from-bump  Makes a normal map from a height map, such as a bump map\n',
		);
	});
});
