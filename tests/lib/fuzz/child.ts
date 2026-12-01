// One fuzz target's cases, in a process of its own, which the fuzz command starts (tests/fuzz.ts).
// The process first reads each of the target's seed files, which must read as they are, or be
// refused when the file's name starts with `refused-`. Then it runs its range of cases. Before
// each case it writes the case's number to its output, at once and without a buffer, so a case
// that hangs leaves its number as the last line, and the command stops the process and names it.
//
//   bun tests/lib/fuzz/child.ts <target> <seed> <first case> <end> [--seeds] [--keep <folder>]
//
// It writes one line per event: `case <n>`, `fault <JSON>`, and `done <JSON>` with its counts.

import { mkdirSync, readdirSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { armGuard, disarmGuard, installGuard } from './guard.ts';
import { caseRandom, mutate } from './mutate.ts';

/** The memory that the process may hold after a case, which only an unbounded allocation passes. */
const RESIDENT_CEILING = 3 * 1024 * 1024 * 1024;

/** A fault, as the command reports it. */
export interface Fault {
	/** The case's number, or the seed file's name for a seed that failed. */
	case: number | string;
	/** A crash, an allocation past the allowance, memory past the ceiling, or a seed's outcome. */
	kind: 'crash' | 'allocation' | 'memory' | 'seed';
	message: string;
	/** The seed file that the case changed, and the changes. */
	from?: string;
	changes?: string[];
	/** Where the case's input is kept. */
	kept?: string;
}

/** The counts of a finished range. */
export interface Counts {
	read: number;
	refused: number;
}

/**
 * The cause of a fault, for grouping: its kind and the first line of its message, with the
 * numbers left out, since one fault gives other numbers in other cases.
 */
export function causeOf(fault: Pick<Fault, 'kind' | 'message'>): string {
	return `${fault.kind}: ${fault.message.split('\n')[0]?.replace(/\d+/g, '#')}`;
}

/** Writes one line to the output at once. */
function say(line: string): void {
	writeSync(1, `${line}\n`);
}

/** The words of an error, with the first lines of its stack. */
function described(error: unknown): string {
	if (!(error instanceof Error)) return `a thrown ${typeof error}: ${String(error)}`;
	const stack = (error.stack ?? '').split('\n').slice(1, 6).join('\n');
	return `${error.constructor.name}: ${error.message}${stack ? `\n${stack}` : ''}`;
}

async function main(): Promise<void> {
	const [name = '', seedText = '0', fromText = '0', endText = '0', ...flags] =
		process.argv.slice(2);
	const seed = Number(seedText);
	const from = Number(fromText);
	const end = Number(endText);
	const keep = flags.includes('--keep') ? flags[flags.indexOf('--keep') + 1] : undefined;
	// The guard wraps the constructors before the readers' modules load.
	installGuard();
	const { FIXTURES, targetNamed } = await import('./targets.ts');
	const target = targetNamed(name);
	if (!target) throw new Error(`there is no fuzz target named ${name}`);
	const folder = join(FIXTURES, name);
	const files = readdirSync(folder)
		.filter((file) => !file.startsWith('.'))
		.sort();
	const seeds = files.map((file) => new Uint8Array(readFileSync(join(folder, file))));
	if (seeds.length === 0) throw new Error(`the fuzz target ${name} has no seed files in ${folder}`);
	const context = await target.setup?.();

	/** Reads one input: 'read', 'refused', or a fault without its case. */
	const run = async (bytes: Uint8Array): Promise<'read' | 'refused' | Omit<Fault, 'case'>> => {
		armGuard(bytes.length);
		let outcome: 'read' | 'refused' | Omit<Fault, 'case'>;
		try {
			await target.read(bytes, context);
			outcome = 'read';
		} catch (error) {
			outcome = target.refuses(error) ? 'refused' : { kind: 'crash', message: described(error) };
		}
		const tripped = disarmGuard();
		if (tripped) return { kind: 'allocation', message: `the allocation guard stopped ${tripped}` };
		if (process.memoryUsage.rss() > RESIDENT_CEILING) {
			Bun.gc(true);
			const held = process.memoryUsage.rss();
			if (held > RESIDENT_CEILING)
				return {
					kind: 'memory',
					message: `the process holds ${Math.round(held / 1048576)} MiB after the case, past the ${RESIDENT_CEILING / 1048576} MiB ceiling`,
				};
		}
		return outcome;
	};

	/** The causes whose first case's input is kept. */
	const kept = new Set<string>();
	/** Keeps the input of a cause's first case, and reports the fault. */
	const report = (fault: Fault, bytes: Uint8Array): void => {
		const cause = causeOf(fault);
		if (keep && !kept.has(cause)) {
			kept.add(cause);
			const path = join(keep, name, `case-${fault.case}.bin`);
			mkdirSync(join(keep, name), { recursive: true });
			writeFileSync(path, bytes);
			fault.kept = path;
		}
		say(`fault ${JSON.stringify(fault)}`);
	};

	if (flags.includes('--seeds'))
		for (const [k, file] of files.entries()) {
			say(`seed ${file}`);
			const bytes = seeds[k] as Uint8Array;
			const outcome = await run(bytes);
			const expected = file.startsWith('refused-') ? 'refused' : 'read';
			if (typeof outcome !== 'string') report({ case: file, ...outcome }, bytes);
			else if (outcome !== expected)
				report(
					{
						case: file,
						kind: 'seed',
						message: `the seed is ${outcome}, and a seed whose name ${expected === 'read' ? 'does not start' : 'starts'} with refused- must be ${expected}. Make the seeds again with bun run fuzz --write-seeds, or replace the file`,
					},
					bytes,
				);
		}

	const counts: Counts = { read: 0, refused: 0 };
	for (let index = from; index < end; index++) {
		say(`case ${index}`);
		const random = caseRandom(seed, name, index);
		const input = mutate(seeds, random, target.mutators);
		const outcome = await run(input.bytes);
		if (outcome === 'read' || outcome === 'refused') counts[outcome]++;
		else
			report(
				{ case: index, ...outcome, from: files[input.seed], changes: input.changes },
				input.bytes,
			);
	}
	say(`done ${JSON.stringify(counts)}`);
}

if (import.meta.main) {
	await main();
	// A reader's module can leave a handle open, such as a WebAssembly worker, so the process ends here.
	process.exit(0);
}
