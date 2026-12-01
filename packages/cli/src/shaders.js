// null3d shaders: the commands of the list of shader permutation words that narrows a production
// build's shader files. Each loads only when it runs.
import { runSubcommand } from './subcommands.js';

/** @import { Subcommands } from './subcommands.js' */

/** @type {Subcommands} */
const COMMANDS = {
	record: {
		summary: "Records the shader permutation words that the project's pages draw with, into a list",
		load: () => import('./shaders/record.js'),
	},
	verify: {
		summary: 'Checks a production build against its shader list, on both GPU paths',
		load: () => import('./shader-verify.js'),
	},
};

/**
 * Runs the shaders subcommand that `args` names, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export function run(args) {
	return runSubcommand('shaders', COMMANDS, args);
}
