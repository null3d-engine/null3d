// The fuzz harness: feeds changed copies of seed files to every reader of user-supplied bytes, and
// fails when a reader crashes, traps, hangs or allocates past what its input allows, rather than
// refusing a broken file with an error of its own. A fixed seed and a fixed count of cases make
// every run the same, so a fault reproduces by its target and case number alone.
//
//   bun run fuzz                         the bounded pass: every target, as each pull request runs it
//   bun run fuzz --long                  the long pass of the scheduled workflow
//   bun run fuzz --target spz --case 17  one case again, with its changes and the reader's stack
//
// Options: `--cases <n>` cases a target, `--seed <n>`, `--target <name,...>`, `--lanes <n>`
// processes at once, `--only typescript` or `--only rust`, and `--write-seeds`, which writes the
// seed files that the engine's own writers make again after a format changes.
//
// Each TypeScript target runs in a process of its own (tests/lib/fuzz/child.ts), so a case that
// hangs is stopped and named, and the run goes on from the next case. The Rust targets are the
// tests of the null3d-fuzz crate, which this runs with the same seed and count. CI's Rust test job
// runs those tests on each pull request too, so CI's fuzz job passes `--only typescript`.
// `.dev/tests.md` lists the readers that each side covers.

import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { type Counts, causeOf, type Fault } from './lib/fuzz/child.ts';
import { rerunLine } from './lib/fuzz/report.ts';
import { RUST_TARGETS, unknownTargets } from './lib/fuzz/rust-targets.ts';
import { writeSeeds } from './lib/fuzz/seeds.ts';
import { TARGETS } from './lib/fuzz/targets.ts';

const ROOT = join(import.meta.dirname, '..');
const CHILD = join(import.meta.dirname, 'lib/fuzz/child.ts');

/**
 * The cases a target of weight 1 runs in the bounded pass, as the Rust targets' own default
 * (`DEFAULT_CASES` in crates/null3d-fuzz), and in the long pass.
 */
const CASES = 10_000;
const LONG_CASES = 1_000_000;
/** The seed of every run that names none. */
const SEED = 1;
/** How long one case may run before the harness calls it a hang. */
const HANG_MS = 20_000;
/** Where the inputs of failed cases are kept. */
const KEEP = join(ROOT, 'target/fuzz-inputs');
/** The hangs and process crashes after which a run stops a target, which each cost a new process. */
const MOST_RESTARTS = 5;

/** The options of a run. */
interface Options {
	cases: number;
	/** The long pass, whose Rust targets build optimized. */
	long: boolean;
	seed: number;
	targets: string[] | undefined;
	only: 'typescript' | 'rust' | undefined;
	lanes: number;
	single: number | undefined;
	writeSeeds: boolean;
}

/** The value of option `name`, or undefined. */
function option(args: readonly string[], name: string): string | undefined {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : undefined;
}

/** A whole number option, or `fallback`. */
function count(args: readonly string[], name: string, fallback: number): number {
	const value = option(args, name);
	if (value === undefined) return fallback;
	const number = Number(value);
	if (!Number.isSafeInteger(number) || number < 0)
		throw new Error(`${name} takes a whole number, not ${value}`);
	return number;
}

/** The options that `args` give. */
export function readOptions(args: readonly string[]): Options {
	const only = option(args, '--only');
	if (only !== undefined && only !== 'typescript' && only !== 'rust')
		throw new Error(`--only takes typescript or rust, not ${only}`);
	const targets = option(args, '--target')?.split(',');
	const single = option(args, '--case') === undefined ? undefined : count(args, '--case', 0);
	if (single !== undefined && targets?.length !== 1)
		throw new Error('--case runs one case of one target: name the target with --target');
	// CI's runner does nothing else, and this machine is shared.
	const lanes = Math.max(1, Math.min(4, process.env.CI ? availableParallelism() : 2));
	return {
		cases: count(args, '--cases', args.includes('--long') ? LONG_CASES : CASES),
		long: args.includes('--long'),
		seed: count(args, '--seed', SEED),
		targets,
		only,
		lanes: count(args, '--lanes', lanes),
		single,
		writeSeeds: args.includes('--write-seeds'),
	};
}

/** What one target's run gave. */
interface Result {
	counts: Counts;
	faults: Fault[];
}

/**
 * Runs cases `from` to `end` of one target in child processes. A child that stops writing during a
 * case is stopped, the case is a hang, and a new child runs on from the next case.
 */
async function runTarget(name: string, seed: number, from: number, end: number): Promise<Result> {
	const result: Result = { counts: { read: 0, refused: 0 }, faults: [] };
	let next = from;
	let seeds = true;
	for (let restarts = 0; restarts <= MOST_RESTARTS; restarts++) {
		const args = [CHILD, name, `${seed}`, `${next}`, `${end}`, '--keep', KEEP];
		if (seeds) args.push('--seeds');
		const ran = await runChild(args);
		result.faults.push(...ran.faults);
		if (ran.counts) {
			result.counts.read += ran.counts.read;
			result.counts.refused += ran.counts.refused;
			break;
		}
		// The child stopped during a case: a hang, or a crash of the process itself.
		const at = ran.last;
		result.faults.push({
			case: at ?? 'the start',
			kind: 'crash',
			message: ran.hung
				? `the reader ran for more than ${HANG_MS / 1000} seconds on the case, so the harness stopped it`
				: `the process ended during the case: ${ran.output.trim().split('\n').slice(-8).join('\n')}`,
		});
		if (typeof at !== 'number') break;
		seeds = false;
		next = at + 1;
		if (next >= end) break;
	}
	return result;
}

/** What one child process gave. */
interface ChildRun {
	counts: Counts | undefined;
	faults: Fault[];
	/** The last case or seed it started. */
	last: number | string | undefined;
	hung: boolean;
	output: string;
}

/** Runs one child, and stops it when a case runs past the hang limit. */
function runChild(args: string[]): Promise<ChildRun> {
	return new Promise((done) => {
		const child = spawn('bun', ['--conditions=null3d-source', ...args], {
			cwd: ROOT,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		const run: ChildRun = {
			counts: undefined,
			faults: [],
			last: undefined,
			hung: false,
			output: '',
		};
		let pending = '';
		let timer: ReturnType<typeof setTimeout> | undefined;
		const watch = () => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				run.hung = true;
				child.kill('SIGKILL');
			}, HANG_MS);
		};
		watch();
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', (text: string) => {
			run.output += text;
		});
		child.stdout.on('data', (text: string) => {
			pending += text;
			const lines = pending.split('\n');
			pending = lines.pop() ?? '';
			for (const line of lines) {
				const space = line.indexOf(' ');
				const kind = line.slice(0, space);
				const rest = line.slice(space + 1);
				if (kind === 'case') {
					run.last = Number(rest);
					watch();
				} else if (kind === 'seed') {
					run.last = rest;
					watch();
				} else if (kind === 'fault') run.faults.push(JSON.parse(rest) as Fault);
				else if (kind === 'done') run.counts = JSON.parse(rest) as Counts;
				else run.output += `${line}\n`;
			}
		});
		child.on('close', () => {
			clearTimeout(timer);
			done(run);
		});
	});
}

/** The lines that report one target's run: its counts, then each cause of fault with its first case. */
function report(name: string, cases: number, seed: number, result: Result): string[] {
	const { counts, faults } = result;
	const lines = [
		`${name.padEnd(20)} ${cases} cases: ${counts.read} read, ${counts.refused} refused, ${faults.length} faults`,
	];
	const causes = new Map<string, Fault[]>();
	for (const fault of faults)
		causes.set(causeOf(fault), [...(causes.get(causeOf(fault)) ?? []), fault]);
	for (const group of causes.values()) {
		const fault = group[0] as Fault;
		const where = typeof fault.case === 'number' ? `case ${fault.case}` : `seed ${fault.case}`;
		const more = group.length > 1 ? `, and ${group.length - 1} more cases of the same cause` : '';
		lines.push(
			`  fault in ${where}${more} (${fault.kind}): ${fault.message.split('\n').join('\n    ')}`,
		);
		if (fault.from) lines.push(`    from seed ${fault.from}: ${fault.changes?.join('; ')}`);
		if (fault.kept) lines.push(`    input kept in ${fault.kept}`);
		if (typeof fault.case === 'number') lines.push(rerunLine(name, seed, fault.case));
	}
	return lines;
}

/** Runs the TypeScript targets, a few at once, and prints each target's lines in the list's order. */
async function runTypeScript(options: Options): Promise<number> {
	const chosen = TARGETS.filter(
		(target) => !options.targets || options.targets.includes(target.name),
	);
	const blocks: (string[] | undefined)[] = chosen.map(() => undefined);
	let printed = 0;
	let faults = 0;
	let next = 0;
	const lane = async () => {
		while (next < chosen.length) {
			const at = next++;
			const target = chosen[at] as (typeof chosen)[number];
			const cases = Math.max(1, Math.round(options.cases * (target.weight ?? 1)));
			const [from, end] =
				options.single === undefined ? [0, cases] : [options.single, options.single + 1];
			const result = await runTarget(target.name, options.seed, from, end);
			faults += result.faults.length;
			blocks[at] = report(target.name, end - from, options.seed, result);
			while (printed < blocks.length && blocks[printed])
				console.log((blocks[printed++] as string[]).join('\n'));
		}
	};
	await Promise.all(Array.from({ length: Math.min(options.lanes, chosen.length) }, lane));
	return faults;
}

/** The null3d-fuzz crate's test file, whose tests are the Rust targets, named as the targets are. */
const RUST_TEST = 'targets';

/**
 * Runs the Rust targets through cargo, and prints their lines. The long pass builds them with the
 * fuzz profile, which optimizes and keeps a test build's checks.
 */
function runRust(options: Options, env: Record<string, string> = {}): Promise<number> {
	const args = ['test', '-q', ...(options.long ? ['--profile', 'fuzz'] : [])];
	args.push('-p', 'null3d-fuzz', '--test', RUST_TEST, '--', '--nocapture');
	args.push(`--test-threads=${options.lanes}`);
	if (options.targets)
		args.push('--exact', ...options.targets.map((name) => name.replaceAll('-', '_')));
	return new Promise((done) => {
		const child = spawn('cargo', args, {
			cwd: ROOT,
			stdio: ['ignore', 'pipe', 'pipe'],
			env: {
				...process.env,
				NULL3D_FUZZ_CASES: `${options.cases}`,
				NULL3D_FUZZ_SEED: `${options.seed}`,
				...(options.single === undefined ? {} : { NULL3D_FUZZ_CASE: `${options.single}` }),
				...env,
			},
		});
		let output = '';
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stdout.on('data', (text: string) => {
			output += text;
		});
		child.stderr.on('data', (text: string) => {
			output += text;
		});
		child.on('close', (code) => {
			// Each target prints its block between these lines, which the test runner's progress dots
			// can start; cargo's own lines, which hold times, stay out.
			const blocks = [...output.matchAll(/fuzz-block\n([\s\S]*?)\nfuzz-end/g)].map(
				(m) => m[1] as string,
			);
			for (const block of blocks.sort()) console.log(block);
			const faults = blocks.reduce(
				(sum, block) => sum + Number(/(\d+) faults$/m.exec(block)?.[1] ?? 0),
				0,
			);
			if (code !== 0) {
				console.log(output.trim().split('\n').slice(-60).join('\n'));
				done(Math.max(1, faults));
			} else done(faults);
		});
	});
}

async function main(): Promise<void> {
	const options = readOptions(process.argv.slice(2));
	const unknown = unknownTargets(
		TARGETS.map((target) => target.name),
		options.targets ?? [],
	);
	if (unknown.length > 0) {
		const known = [...TARGETS.map((target) => target.name), ...RUST_TARGETS];
		console.error(
			`there is no fuzz target named ${unknown.join(', ')}; the targets are ${known.join(', ')}`,
		);
		process.exit(1);
	}
	if (options.writeSeeds) {
		const written = await writeSeeds();
		for (const path of written) console.log(`wrote ${path}`);
		const failed = await runRust(
			{ ...options, cases: 0, targets: undefined },
			{ NULL3D_FUZZ_WRITE_SEEDS: '1' },
		);
		process.exit(failed > 0 ? 1 : 0);
	}
	console.log(
		`fuzz: seed ${options.seed}, ${options.single === undefined ? `${options.cases} cases for a target of weight 1, fewer for the costly readers` : `case ${options.single}`}`,
	);
	let faults = 0;
	if (options.only !== 'rust') faults += await runTypeScript(options);
	const rustNames = options.targets?.filter(
		(name) => !TARGETS.some((target) => target.name === name),
	);
	if (options.only !== 'typescript' && (!options.targets || (rustNames && rustNames.length > 0)))
		faults += await runRust({ ...options, targets: rustNames });
	console.log(faults === 0 ? 'fuzz: no faults' : `fuzz: ${faults} faults`);
	process.exit(faults === 0 ? 0 : 1);
}

if (import.meta.main) await main();
