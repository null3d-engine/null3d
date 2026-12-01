// A command of the null3d tool that has subcommands, such as `assets` and `shaders`. Each command
// names its subcommands in one table, and each subcommand's module loads only when it runs. The
// help lists the subcommands, and a mistake in a subcommand's options points at that
// subcommand's help.
import { UsageError } from './args.js';

/** @typedef {{ run(args: readonly string[]): Promise<number> }} Subcommand */

/**
 * The subcommands of a command, each with its summary and its module.
 *
 * @typedef {Record<string, { summary: string, load: () => Promise<Subcommand> }>} Subcommands
 */

/**
 * The help of the command `name`: its usage and its subcommands with their summaries.
 *
 * @param {string} name The command, such as `assets`.
 * @param {Subcommands} commands
 */
export function subcommandHelp(name, commands) {
	const width = Math.max(...Object.keys(commands).map((command) => command.length)) + 2;
	return `Usage: bunx @null3d/cli ${name} <command> [options]

Commands:
${Object.entries(commands)
	.map(([command, { summary }]) => `  ${command.padEnd(width)}${summary}`)
	.join('\n')}

Run bunx @null3d/cli ${name} <command> --help for a command's options.`;
}

/**
 * Runs the subcommand of the command `name` that `args` names, and returns its exit code. With no
 * subcommand, or with `--help`, it prints the command's help. A subcommand that `commands` lacks
 * is a UsageError. A UsageError of the subcommand prints with a pointer to its help, and returns 1.
 *
 * @param {string} name The command, such as `assets`.
 * @param {Subcommands} commands
 * @param {readonly string[]} args The arguments after the command's name.
 * @returns {Promise<number>}
 */
export async function runSubcommand(name, commands, args) {
	const [command, ...rest] = args;
	if (command === undefined || command === '--help' || command === '-h') {
		console.log(subcommandHelp(name, commands));
		return 0;
	}
	const found = Object.hasOwn(commands, command) ? commands[command] : undefined;
	if (!found)
		throw new UsageError(
			`it has no "${command}" command. Its commands: ${Object.keys(commands).join(', ')}`,
		);
	try {
		return await (await found.load()).run(rest);
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		console.error(
			`null3d ${name} ${command}: ${error.message}. Run bunx @null3d/cli ${name} ${command} --help for its options.`,
		);
		return 1;
	}
}
