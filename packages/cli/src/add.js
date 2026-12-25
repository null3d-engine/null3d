// null3d add: the project parts that a null3D project can add once, such as its Android app.
import { runSubcommand } from './subcommands.js';

/** @import { Subcommands } from './subcommands.js' */

/** @type {Subcommands} */
const COMMANDS = {
	android: {
		summary: 'Writes the android/ app folder once; you own it after that',
		load: () => import('./android/add.js'),
	},
};

/**
 * Runs the add command that `args` names.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export function run(args) {
	return runSubcommand('add', COMMANDS, args);
}
