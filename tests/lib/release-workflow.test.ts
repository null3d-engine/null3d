import { describe, expect, it } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '../..');
const WORKFLOWS = join(ROOT, '.github/workflows');
const RELEASE = join(WORKFLOWS, 'release.yml');
const GUIDE = '.dev/releases.md';

const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

// The owner chose one release workflow with no pull request (.dev/releases.md, "Making a release").
// Main's rule refuses the default token's push, so the release GitHub App lands the version commit
// ("One-time setup"). Publishing to npm through trusted publishing also fixes the workflow's file
// name, which the guide names.
describe('the Release workflow', () => {
	it('is one workflow, which opens no pull request', () => {
		expect(existsSync(join(WORKFLOWS, 'release-publish.yml'))).toBe(false);
		expect(readFileSync(RELEASE, 'utf8')).not.toMatch(/^\s{2}pull_request:/m);
	});

	it('lands the version commit and pushes the tag with the release App, whose key only main may read', () => {
		const text = readFileSync(RELEASE, 'utf8');
		expect(text).toContain('environment: release');
		expect(text).toContain('uses: actions/create-github-app-token@');
		expect(text).toContain('secrets.RELEASE_APP_PRIVATE_KEY');
		// The tag's commit keeps the released commit's workflow files, which may differ from main's.
		expect(text).toContain('permission-workflows: write');
		// The App's token replaces the checkout's header, so no push sends the default token.
		expect(text).toContain('git config --local --unset-all http.https://github.com/.extraheader');
		expect(text).toContain('x-access-token:%s\' "$APP_TOKEN"');
		expect(text).toContain('git push origin HEAD:main');
		expect(text).toMatch(/git push origin "refs\/tags\/\$\{VERSION\}"/);
		// A token lasts an hour, so it is made after the shader set, just before the pushes.
		const steps = [
			"Write the release's shader set",
			"Get the release App's token",
			"Push with the release App's token",
			'Land the version on main',
			'Tag the release',
		];
		const at = steps.map((name) => text.indexOf(`- name: ${name}`));
		expect(at.every((index) => index !== -1)).toBe(true);
		expect(at).toEqual([...at].sort((a, b) => a - b));
	});

	it('lands nothing when main already holds the version from an earlier run', () => {
		const text = readFileSync(RELEASE, 'utf8');
		const land = text.slice(
			text.indexOf('- name: Land the version on main'),
			text.indexOf('- name: Tag the release'),
		);
		const moved = land.slice(land.indexOf('git checkout -q -B release-version origin/main'));
		expect(moved.indexOf('git diff --cached --quiet')).toBeGreaterThan(-1);
		expect(moved.indexOf('git diff --cached --quiet')).toBeLessThan(moved.indexOf('git commit'));
	});

	it('publishes through the workflow file that the guide names as the trusted publisher', () => {
		const named = [...read(GUIDE).matchAll(/`([\w-]+\.ya?ml)`/g)].map(([, file]) => file!);
		expect(named).toContain('release.yml');
		for (const file of new Set(named))
			expect(existsSync(join(WORKFLOWS, file)), `${GUIDE} names ${file}`).toBe(true);
		// npm trusted publishing needs the OIDC token that only the publishing job asks for.
		expect(readFileSync(RELEASE, 'utf8')).toContain('id-token: write');
	});

	it('releases a commit that a full CI run passed, and writes the generated files', () => {
		const text = readFileSync(RELEASE, 'utf8');
		for (const step of [
			// the full CI run of the released commit, or the run that tested its tree
			'git archive "$GITHUB_SHA" tools/lib',
			'tools/lib/tested-tree.ts" --release "$(git rev-parse HEAD)"',
			'bun run release --release-type', // the version and the changelog section
			'bun tools/generate.ts --stage', // the files that the tag holds and main does not
		])
			expect(text, step).toContain(step);
		// The check runs on Bun, and before anything that a refused release would waste.
		const at = (part: string) => text.indexOf(part);
		expect(at('oven-sh/setup-bun@')).toBeLessThan(at('--release "$(git'));
		expect(at('--release "$(git')).toBeLessThan(at('- run: bun install'));
		expect(text).toMatch(/^\s{2}actions: read\b/m);
	});

	it("builds the shaders from CI's caches and reuses a set that an earlier release packed", () => {
		const parsed = Bun.YAML.parse(readFileSync(RELEASE, 'utf8')) as {
			env?: Record<string, unknown>;
			jobs: {
				release: {
					env?: Record<string, unknown>;
					steps: { name?: string; uses?: string; run?: string; with?: Record<string, string> }[];
				};
			};
		};
		const { steps, env } = parsed.jobs.release;
		const build = steps.find((step) => step.uses === './.github/actions/shaders');
		expect(build?.with?.run).toBe('bun run shaders');
		expect(steps.some((step) => step.run?.trim() === 'bun run shaders')).toBe(false);
		// The release only reads the shader caches: it never saves a module set or entries of its own.
		expect(parsed.env?.SAVE_CACHES).toBeUndefined();
		expect(env?.SAVE_CACHES).toBeUndefined();

		const restore = steps.find((step) => step.name === 'Restore the packed shader set');
		const save = steps.find((step) => step.name === 'Save the packed shader set');
		expect(restore?.uses).toStartWith('actions/cache/restore@');
		expect(save?.uses).toStartWith('actions/cache/save@');
		// The key names the module set and the code that picks and packs its files, never the version.
		expect(restore?.with?.key).toContain('steps.shader-set.outputs.name');
		expect(restore?.with?.key).toContain('tools/lib/shader-artifact.ts');
		expect(restore?.with?.key).toContain('tools/lib/shader-modules.ts');
		expect(restore?.with?.key).not.toContain('version');
		const order = [
			build,
			restore,
			steps.find((step) => step.name === "Write the release's shader set"),
			save,
			steps.find((step) => step.name === 'Land the version on main'),
		].map((step) => steps.indexOf(step!));
		expect(order.every((index) => index !== -1)).toBe(true);
		expect(order).toEqual([...order].sort((a, b) => a - b));
	});
	it('publishes an existing tag without a release, and takes its shaders from the release archive', () => {
		const parsed = Bun.YAML.parse(readFileSync(RELEASE, 'utf8')) as {
			on: { workflow_dispatch: { inputs: Record<string, unknown> } };
			jobs: Record<
				string,
				{
					if?: string;
					env?: Record<string, string>;
					steps?: { uses?: string; run?: string; with?: Record<string, string> }[];
				}
			>;
		};
		expect(parsed.on.workflow_dispatch.inputs['publish-tag']).toBeDefined();
		const { release, 'publish-npm': npm, 'notify-website': website } = parsed.jobs;
		expect(release?.if).toContain("inputs.publish-tag == ''");
		expect(npm?.if).toContain("needs.release.result == 'skipped' && inputs.publish-tag != ''");
		expect(npm?.env?.VERSION).toContain('inputs.publish-tag');
		expect(website?.if).toContain("needs.publish-npm.result == 'success'");
		// The release job built the set and published it, so the npm job compiles no shader and reads
		// no shader cache: it unpacks the archive whose hash the release job wrote.
		const steps = npm?.steps ?? [];
		expect(steps.some((step) => step.uses === './.github/actions/shaders')).toBe(false);
		const take = steps.findIndex((step) =>
			step.run?.includes('bun tools/shaders.ts --from-archive'),
		);
		const taken = steps[take]?.run ?? '';
		expect(taken).toContain('gh release download');
		expect(taken).toContain('$SHA256');
		expect(taken).toContain('bun tools/shader-artifact.ts write');
		const build = steps.findIndex(
			(step) => step.run?.trim() === 'bun tools/build-wasm.ts --pages-only',
		);
		expect(take).toBeGreaterThan(-1);
		expect(build).toBeGreaterThan(take);
	});

	// npm scans each new version before it serves it, so the website's sync, which installs the
	// packages, starts only once npm serves every one. An App token lasts an hour, as long as the
	// wait may take, so the token is made after it.
	it('tells the website only once npm serves every package of the release', () => {
		type Step = {
			id?: string;
			name?: string;
			uses?: string;
			run?: string;
			env?: Record<string, unknown>;
		};
		const parsed = Bun.YAML.parse(readFileSync(RELEASE, 'utf8')) as {
			jobs: Record<
				string,
				{ 'timeout-minutes'?: number; outputs?: Record<string, string>; steps: Step[] }
			>;
		};
		const { 'publish-npm': npm, 'notify-website': website } = parsed.jobs;

		const publish = npm?.steps.find((step) => step.id === 'publish');
		expect(publish?.run).toContain('npm publish');
		expect(publish?.run).toContain('specs=');
		expect(publish?.run).toContain('$GITHUB_OUTPUT');
		expect(npm?.outputs?.specs).toContain('steps.publish.outputs.specs');

		const steps = website?.steps ?? [];
		const wait = steps.find((step) => step.name === 'Wait until npm serves every package');
		const token = steps.find((step) => step.uses?.startsWith('actions/create-github-app-token@'));
		const dispatch = steps.find((step) => step.run?.includes('/website/dispatches'));
		expect(wait?.env?.SPECS).toContain('needs.publish-npm.outputs.specs');
		expect(wait?.run).toContain('npm view');
		expect(wait?.run).toContain('dist.tarball');
		expect(wait?.run).toContain('curl');
		const order = [wait, token, dispatch].map((step) => steps.indexOf(step!));
		expect(order.every((index) => index !== -1)).toBe(true);
		expect(order).toEqual([...order].sort((a, b) => a - b));

		// The job's limit leaves room for the token and the event after the longest wait.
		const minutes = Number(wait?.env?.WAIT_MINUTES);
		expect(minutes).toBeGreaterThan(0);
		expect(website?.['timeout-minutes']).toBeGreaterThan(minutes);
	});

	// The wait's own script runs here with a stand-in for npm. The stand-in serves each version
	// only after a set number of questions, so a wait that stops early, skips a package or never
	// gives up fails these tests.
	describe('the wait for npm', () => {
		const script = () => {
			const parsed = Bun.YAML.parse(readFileSync(RELEASE, 'utf8')) as {
				jobs: Record<string, { steps: { name?: string; run?: string }[] }>;
			};
			const step = parsed.jobs['notify-website']?.steps.find(
				(entry) => entry.name === 'Wait until npm serves every package',
			);
			return step!.run!;
		};

		// Each entry is a version and the question at which npm first lists it. A version with no
		// entry is never listed. The tarball map works the same way over downloads of the file
		// that the listing names, and a version listed for longer than its file exists is served
		// by the same download question.
		const wait = (
			specs: string[],
			servedAt: Record<string, number>,
			minutes = 1,
			tarballAt: Record<string, number> = servedAt,
		) => {
			const dir = mkdtempSync(join(tmpdir(), 'npm-wait-'));
			const table = (entries: Record<string, number>) =>
				Object.entries(entries)
					.map(([spec, at]) => `${spec} ${at}\n`)
					.join('');
			try {
				writeFileSync(join(dir, 'served'), table(servedAt));
				writeFileSync(join(dir, 'tarball'), table(tarballAt));
				writeFileSync(
					join(dir, 'npm'),
					[
						'#!/usr/bin/env bash',
						'spec="$2"',
						'echo "$spec" >> "$NPM_DIR/asked"',
						'asked="$(grep -cxF "$spec" "$NPM_DIR/asked")"',
						'at="$(awk -v s="$spec" \'$1 == s { print $2 }\' "$NPM_DIR/served")"',
						'if [ -n "$at" ] && [ "$asked" -ge "$at" ]; then echo "https://packages.test/${spec}"; exit 0; fi',
						'echo "npm error code E404" >&2',
						'exit 1',
					].join('\n'),
					{ mode: 0o755 },
				);
				writeFileSync(
					join(dir, 'curl'),
					[
						'#!/usr/bin/env bash',
						'spec="${@: -1}"',
						'spec="${spec#https://packages.test/}"',
						'echo "$spec" >> "$NPM_DIR/fetched"',
						'fetched="$(grep -cxF "$spec" "$NPM_DIR/fetched")"',
						'at="$(awk -v s="$spec" \'$1 == s { print $2 }\' "$NPM_DIR/tarball")"',
						'if [ -n "$at" ] && [ "$fetched" -ge "$at" ]; then exit 0; fi',
						'echo "curl: (22) The requested URL returned error: 404" >&2',
						'exit 22',
					].join('\n'),
					{ mode: 0o755 },
				);
				const run = Bun.spawnSync(['bash', '-c', script()], {
					env: {
						PATH: `${dir}:${process.env.PATH}`,
						NPM_DIR: dir,
						SPECS: specs.join(' '),
						WAIT_MINUTES: String(minutes),
						POLL_SECONDS: '0',
					},
					// A wait that never gives up is stopped, and its test fails on the exit code.
					timeout: 3_000,
				});
				const asked = existsSync(join(dir, 'asked'))
					? readFileSync(join(dir, 'asked'), 'utf8').trim().split('\n')
					: [];
				return { code: run.exitCode, out: run.stdout.toString(), asked };
			} finally {
				rmSync(dir, { recursive: true, force: true });
			}
		};
		const ENGINE = '@null3d/engine@0.1.4';
		const WATER = '@null3d/water@0.1.4';
		const WIND = '@null3d/wind@0.1.4';

		it('passes once npm serves every package, asking about each one', () => {
			const { code, asked } = wait([ENGINE, WATER, WIND], { [ENGINE]: 1, [WATER]: 1, [WIND]: 1 });
			expect(code).toBe(0);
			expect(asked).toEqual([ENGINE, WATER, WIND]);
		});

		it('keeps asking about a package that npm is still scanning', () => {
			const { code, out, asked } = wait([ENGINE, WATER], { [ENGINE]: 1, [WATER]: 4 }, 1, {
				[ENGINE]: 1,
				[WATER]: 1,
			});
			expect(code).toBe(0);
			expect(asked.filter((spec) => spec === WATER)).toHaveLength(4);
			expect(out).toContain(`Waiting for npm to serve ${WATER}.`);
		});

		// npm listed the version before it served the version's file, so a wait that stops at the
		// listing starts the website's sync on a file that does not exist yet.
		it('keeps asking while a listed version has no file to download', () => {
			const { code, out, asked } = wait([ENGINE], { [ENGINE]: 1 }, 1, { [ENGINE]: 3 });
			expect(code).toBe(0);
			expect(asked.filter((spec) => spec === ENGINE)).toHaveLength(3);
			expect(out).toContain(`Waiting for npm to serve ${ENGINE}.`);
		});

		it('fails, naming the package, when npm never serves the last one', () => {
			const { code, out } = wait([ENGINE, WATER, WIND], { [ENGINE]: 1, [WATER]: 1 }, 0);
			expect(code).toBe(1);
			expect(out).toContain(`::error::npm does not serve ${WIND}`);
		});

		it('fails when the publish job names no packages', () => {
			const { code, out, asked } = wait([], {});
			expect(code).toBe(1);
			expect(out).toContain('::error::The publish job named no packages.');
			expect(asked).toEqual([]);
		});
	});
});
