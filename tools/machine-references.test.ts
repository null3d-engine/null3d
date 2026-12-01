import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { machineReferences } from './lib/machine-references';

const ROOT = join(import.meta.dir, '..');

/** Files that git keeps whose bytes are not text. */
const BINARY =
	/\.(?:png|webp|jpe?g|gif|ico|glb|bin|exr|hdr|ktx2|wasm|woff2?|ttf|otf|mp3|ogg|wav|zip|gz|br)$/i;

/** The paths of every text file that git keeps. */
function trackedTextFiles(): string[] {
	const listed = Bun.spawnSync(['git', 'ls-files'], { cwd: ROOT });
	return listed.stdout
		.toString()
		.split('\n')
		.filter((path) => path !== '' && !BINARY.test(path));
}

/** The paths that git keeps whose bytes hold a home-folder path. */
function trackedHomePathFiles(): string[] {
	const listed = Bun.spawnSync(['git', 'grep', '-a', '-l', '--fixed-strings', '/Users/'], {
		cwd: ROOT,
	});
	return listed.stdout
		.toString()
		.split('\n')
		.filter((path) => path !== '');
}

/**
 * Joins words with spaces. The cases below are built this way, so this file holds none of the
 * phrases that it checks as written, and a plain search of the repository finds none either.
 */
const words = (...parts: string[]) => parts.join(' ');
const MAC = 'Mac';
const HOME = ['', 'Users'].join('/');

/** The words of each finding in `text`. */
const found = (text: string) => machineReferences(text).map((reference) => reference.text);

describe("text that names a maintainer's own computer", () => {
	it('is in no file that git keeps', () => {
		const problems: string[] = [];
		for (const path of trackedTextFiles()) {
			const full = join(ROOT, path);
			if (!existsSync(full)) continue;
			const bytes = readFileSync(full);
			// A binary file of another extension.
			if (bytes.includes(0)) continue;
			for (const reference of machineReferences(bytes.toString('utf8')))
				problems.push(`${path}:${reference.line}: "${reference.text}". ${reference.fix}`);
		}
		// A binary file can hold a path too. Read every file that git finds a home folder in, and
		// report the user names that are not placeholders.
		for (const path of trackedHomePathFiles()) {
			const full = join(ROOT, path);
			if (!existsSync(full)) continue;
			const bytes = readFileSync(full);
			if (!bytes.includes(0)) continue;
			for (const reference of machineReferences(bytes.toString('latin1')))
				if (reference.text.startsWith(`${HOME}/`))
					problems.push(`${path}:${reference.line}: "${reference.text}". ${reference.fix}`);
		}
		expect(problems).toEqual([]);
	});

	it('is found as one known Mac, by any article that points at it', () => {
		expect(found(words('Measured on', 'the', MAC, 'at High.'))).toEqual([words('the', MAC)]);
		expect(found(words('drawn on', 'this', `${MAC}'s`, 'SwiftShader'))).toEqual([
			words('this', MAC),
		]);
		expect(found(words('The', `${MAC}Book Pro`, 'built 31 pipelines'))).toEqual([
			words('The', `${MAC}Book Pro`),
		]);
		expect(found(words('on', 'the', "owner's", `${MAC}Book Pro`, '(Apple M5 Max)'))).toEqual([
			words('the', "owner's", `${MAC}Book Pro`),
		]);
	});

	it('is found with a typographic apostrophe, a capital and another possessive', () => {
		expect(found(words('on the', 'maintainer’s', MAC))).toEqual([
			words('the', 'maintainer’s', MAC),
		]);
		expect(found(words("Owner's", `${MAC}Book Pro`, 'took 0.6 ms'))).toEqual([
			words("Owner's", `${MAC}Book Pro`),
		]);
	});

	it('is found by its other names', () => {
		expect(found(words('on the', "owner's", 'iMac'))).toEqual([words('the', "owner's", 'iMac')]);
		expect(found(words('on the development', MAC))).toEqual([words('the development', MAC)]);
	});

	it('is found where a comment wraps between the article and the name', () => {
		const wrapped = `// drawn alike on ${'the'}\n// ${MAC}'s GPU`;
		expect(machineReferences(wrapped)).toMatchObject([{ line: 1, text: `the // ${MAC}` }]);
	});

	it('finds both known-computer forms, built from pieces', () => {
		expect(found(words('on', 'the', "owner's", 'machine'))).toEqual([words("owner's", 'machine')]);
		expect(found(words('within ten seconds on', 'the', 'development', 'machine'))).toEqual([
			words('the', 'development', 'machine'),
		]);
	});

	it('is found in a home folder of macOS, on the line that holds it', () => {
		const text = `Plans: lod-cost.\nresults: ${HOME}/alex/dev/null3d/target/runs/20261025-lod`;
		expect(machineReferences(text)).toMatchObject([{ line: 2, text: `${HOME}/alex` }]);
	});

	it("lets a computer's kind, a device's model, the platform and a placeholder through", () => {
		const generic = [
			'Measured on a Mac with an Apple GPU, at High.',
			'In Chrome on a MacBook Pro M5 Max, the pass took 0.6 ms.',
			'Safari on macOS draws the frame, and a MacBook Pro has 18 cores.',
			'Quit and reopen Safari on this computer, then run again.',
			'A `Mac-References:` trailer says why the real-GPU reference still holds.',
			'results: target/runs/20261025-lod',
			`${HOME}/someone/.rustup/toolchains and ${HOME}/Shared/cache, and /home/runner/.cargo`,
			`${HOME}/runner/target/runs/1 and ${HOME}/username/x and ${HOME}/YOU/x`,
			`${HOME}/\${user}/.cargo`,
		];
		for (const text of generic) expect(found(text)).toEqual([]);
	});
});
