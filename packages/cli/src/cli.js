// The null3d command: reads the name of the command to run, runs it, and turns a mistake in its
// options into a message that points at the command's help.
import { UsageError } from './args.js';
import { VERSION } from './version.js';

export { VERSION };

/** @typedef {{ run(args: readonly string[]): Promise<number> }} Command */

/**
 * The commands, each with its summary and its module, which loads only when the command runs.
 *
 * @type {Record<string, { summary: string, load: () => Promise<Command> }>}
 */
const COMMANDS = {
	add: {
		summary: 'Writes the Android app folder into a project, once',
		load: () => import('./add.js'),
	},
	assets: {
		summary: 'Optimizes glTF models and their textures for the engine',
		load: () => import('./assets.js'),
	},
	bench: {
		summary:
			"Measures the engine on the project's page in a production build: its frames and its start",
		load: () => import('./bench.js'),
	},
	build: {
		summary: 'Builds a project for Android: a debug APK, or a release AAB for the store',
		load: () => import('./build.js'),
	},
	'check-addon': {
		summary: "Runs the engine's gates on one add-on package, as a listing does",
		load: () => import('./check-addon.js'),
	},
	'lighting-report': {
		summary:
			"Reads the project page's lighting report in a headless browser, and fails for a fault that the scene's lighting check names",
		load: () => import('./lighting-report.js'),
	},
	create: {
		summary: 'Makes a new project from a template, with an AGENTS.md and an agent hook',
		load: () => import('./create.js'),
	},
	mcp: {
		summary: 'Runs a Model Context Protocol server for the running scene, for coding agents',
		load: () => import('./mcp.js'),
	},
	run: {
		summary: 'Installs the Android app on a device, shows its log and reloads a changed sketch',
		load: () => import('./run.js'),
	},
	shaders: {
		summary: "Records the shader permutation words of the project's pages, for a smaller build",
		load: () => import('./shaders.js'),
	},
	shot: {
		summary: "Draws one frame of the project's page headless, and saves it as a PNG file",
		load: () => import('./shot.js'),
	},
	test: {
		summary:
			'Type checks and lints the project, and compares its image tests with their references',
		load: () => import('./test.js'),
	},
	upgrade: {
		summary: 'Moves every null3D package in the project to one version, so exact pins never mix',
		load: () => import('./upgrade.js'),
	},
};

/** The width of the command column of the help, so every summary starts at one column. */
const NAME_WIDTH = Math.max(...Object.keys(COMMANDS).map((name) => name.length)) + 2;

const HELP = `null3D ${VERSION}: the command-line tool of the null3D engine

Usage: bunx @null3d/cli <command> [options]

Commands:
${Object.entries(COMMANDS)
	.map(([name, { summary }]) => `  ${name.padEnd(NAME_WIDTH)}${summary}`)
	.join('\n')}

Run bunx @null3d/cli <command> --help for a command's options.
Docs: https://github.com/null3d-engine/null3d/blob/main/docs/cli/null3d.md`;

/**
 * Runs the command that `args` names with the rest of `args`, and returns the exit code.
 *
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function main(args) {
	const [name, ...rest] = args;
	if (name === '--version' || name === '-v') {
		console.log(VERSION);
		return 0;
	}
	if (name === undefined || name === '--help' || name === '-h' || name === 'help') {
		console.log(HELP);
		return 0;
	}
	const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
	if (!command) {
		console.error(
			`null3d has no "${name}" command. Its commands: ${Object.keys(COMMANDS).join(', ')}. Run bunx @null3d/cli --help for more.`,
		);
		return 1;
	}
	try {
		return await (await command.load()).run(rest);
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		console.error(
			`null3d ${name}: ${error.message}. Run bunx @null3d/cli ${name} --help for its options.`,
		);
		return 1;
	}
}
