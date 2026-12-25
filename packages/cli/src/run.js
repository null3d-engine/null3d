// null3d run: builds a project for one native platform, installs it and shows its log.
import { runSubcommand } from './subcommands.js';

/** @import { Subcommands } from './subcommands.js' */

/** @type {Subcommands} */
const COMMANDS = {
	android: {
		summary: 'Builds and installs the Android app, shows its log and rebuilds when files change',
		load: () => import('./android/run.js'),
	},
};

/**
 * Runs the run command that `args` names.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export function run(args) {
	return runSubcommand('run', COMMANDS, args);
}
