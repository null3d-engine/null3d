// null3d build: builds a project for one native platform.
import { runSubcommand } from './subcommands.js';

/** @import { Subcommands } from './subcommands.js' */

/** @type {Subcommands} */
const COMMANDS = {
	android: {
		summary: 'Builds the Android app: a debug APK, or a release AAB for the store',
		load: () => import('./android/build.js'),
	},
};

/**
 * Runs the build command that `args` names.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export function run(args) {
	return runSubcommand('build', COMMANDS, args);
}
