// null3d add android: writes the project's android/ folder once.
import { readOptions } from '../args.js';
import { shownPath } from '../text.js';
import { addAndroid, projectRoot } from './project.js';

const OPTIONS = /** @type {const} */ ({
	help: { type: 'boolean', short: 'h', default: false },
});

export const HELP = `Usage: bunx @null3d/cli add android [options]

Writes the project's android/ folder: a Gradle Android app with one scene activity, the null3D
Android library dependency, and native UI for the project's score when it has one. The command
writes the folder once. After that the folder is yours, and null3d build android and null3d run
android use it without replacing your files.

The command adds a score text view when src/sketch.ts or src/page.ts posts the message named
"score" with a literal string, or handles "score" as a message. A sketch that sends another name
keeps the plain activity; edit MainActivity.java to read its own message.

Build commands stage the sketch and its assets into android/app/src/main/assets and overwrite that
folder. Keep your own app files outside it.

Options:
  --help, -h   Show this help.`;

/**
 * @param {readonly string[]} args
 * @returns {Promise<number>}
 */
export async function run(args) {
	const { help } = readOptions(args, OPTIONS);
	if (help) {
		console.log(HELP);
		return 0;
	}
	const root = projectRoot();
	const written = addAndroid({ root });
	console.log(
		[
			`Wrote ${shownPath(written.android)} for ${written.name} (${written.appId}).`,
			'It holds the app id, name, permissions and native UI. Edit it freely.',
			'',
			`  bunx @null3d/cli build android`,
			`  bunx @null3d/cli run android`,
		].join('\n'),
	);
	return 0;
}
