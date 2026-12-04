// null3d bench: the commands that measure the engine on a project's page in a production build.
// Each loads only when it runs.
import { runSubcommand } from './subcommands.js';

/** @import { Subcommands } from './subcommands.js' */

/** @type {Subcommands} */
const COMMANDS = {
	frames: {
		summary: 'Measures frames of play: CPU time by thread, GPU time and frame rates',
		load: () => import('./bench/frames.js'),
	},
	start: {
		summary:
			"Times the page's start under named device and network profiles, from the engine's readiness marks",
		load: () => import('./bench/start.js'),
	},
};

/**
 * Runs the bench subcommand that `args` names, and returns its exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export function run(args) {
	return runSubcommand('bench', COMMANDS, args);
}
