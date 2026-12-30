// The record of what each showcase demo takes of the quality presets' fixed limits: its form, the
// hash that ties it to the demo's files, and the check that judges it. `tools/showcase-limits.ts`
// writes the record.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { DEMOS } from '../../examples/demos.ts';
import { presetSettings } from '../../packages/engine/src/quality/presets.ts';

const REPO = join(import.meta.dirname, '../..');

/** The checked-in record. */
export const RECORD_PATH = join(REPO, 'tools/showcase-limits.json');

/** The command that measures the showcases again. */
export const RENEW_COMMAND = 'bun tools/showcase-limits.ts';

/** The presets with fixed limits. Ultra has none on desktops. */
export const LIMITED_PRESETS = ['low', 'medium', 'high'] as const;
export type LimitedPreset = (typeof LIMITED_PRESETS)[number];

/** The costs that a preset limits, by their names in `engine.measure().limits`. */
export const COSTS = ['textures', 'geometry', 'shadows', 'pixels'] as const;
export type Cost = (typeof COSTS)[number];

/**
 * What a page took of each limit in bytes or pixels, what it asked for without the limit, the limit
 * that it ran with, and whether the engine cut something to stay within it. `used` counts the room
 * that the buffers of the meshes keep to grow and the free layers of texture arrays, which depend on
 * the order of the loads, and `asked` does not. So `asked` says how large a limit must be. Of a model
 * with stages, it counts the next stage that waits for room, and not those after it.
 */
export type Costs = Record<Cost, { used: number; asked: number; limit: number; cut: boolean }>;

/**
 * The canvas that each preset is measured on, in device pixels: the largest that the preset draws,
 * so the figures hold the most detail that a view of the scene asks for.
 */
export const CANVAS: Record<LimitedPreset, { width: number; height: number }> = {
	low: { width: 2560, height: 1440 },
	medium: { width: 3840, height: 2160 },
	high: { width: 6016, height: 3384 },
};

/** One entry for each showcase demo, by its name. */
export type LimitsRecord = Record<
	string,
	{ files: string; presets: Partial<Record<LimitedPreset, Costs>> }
>;

/** The checked-in record, or an empty one before the first measurement. */
export function readRecord(): LimitsRecord {
	if (!existsSync(RECORD_PATH)) return {};
	return JSON.parse(readFileSync(RECORD_PATH, 'utf8')) as LimitsRecord;
}

/** The limit of a cost on a preset, in the record's units. */
export function limitOf(preset: LimitedPreset, cost: Cost): number {
	const settings = presetSettings(preset);
	const MIB = 1024 * 1024;
	switch (cost) {
		case 'textures':
			return settings.textureMemoryMiB * MIB;
		case 'geometry':
			return settings.geometryMemoryMiB * MIB;
		case 'shadows':
			return settings.shadowMemoryMiB * MIB;
		case 'pixels':
			return settings.maxPixels;
	}
}

/** A hash of a demo's own files, without its tests. */
export function demoHash(name: string): string {
	const code = DEMOS.find((demo) => demo.name === name)?.code;
	if (!code) throw new Error(`examples/demos.ts names no folder for the demo ${name}`);
	const folder = join(REPO, 'examples', code);
	const files = readdirSync(folder, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && !entry.name.endsWith('.test.ts'))
		.map((entry) => join(entry.parentPath, entry.name))
		.map((path) => ({ path, name: relative(folder, path).split(sep).join('/') }))
		.sort((a, b) => (a.name < b.name ? -1 : 1));
	const hash = createHash('sha256');
	for (const file of files) hash.update(`${file.name}\0`).update(readFileSync(file.path));
	return hash.digest('hex').slice(0, 16);
}

/**
 * What is wrong with the record: a showcase or a preset that it lacks, files or a limit that
 * changed since their figures, a cost past its limit, and a cost that the engine cut but `cuts`
 * does not name as `<demo> <preset> <cost>`. Empty when every showcase fits.
 */
export function limitProblems(
	record: LimitsRecord,
	cuts: ReadonlySet<string>,
	names: readonly string[],
	hash: (name: string) => string = demoHash,
	limit: (preset: LimitedPreset, cost: Cost) => number = limitOf,
): string[] {
	const problems: string[] = [];
	for (const name of names) {
		const entry = record[name];
		if (!entry) {
			problems.push(`${name} has no figures: run ${RENEW_COMMAND} --demo ${name}`);
			continue;
		}
		if (entry.files !== hash(name))
			problems.push(`${name} changed since its figures: run ${RENEW_COMMAND} --demo ${name}`);
		for (const preset of LIMITED_PRESETS) {
			const costs = entry.presets[preset];
			if (!costs) {
				problems.push(
					`${name} has no figures at ${preset}: run ${RENEW_COMMAND} --demo ${name} --preset ${preset}`,
				);
				continue;
			}
			for (const cost of COSTS) {
				const { used, asked, cut, limit: ran } = costs[cost];
				const most = limit(preset, cost);
				if (ran !== most)
					problems.push(
						`${name} at ${preset} ran with a limit of ${ran} on ${cost}, now ${most}: run ${RENEW_COMMAND} --demo ${name} --preset ${preset}`,
					);
				if (used > most) problems.push(`${name} at ${preset}: ${cost} take ${used} of ${most}`);
				const key = `${name} ${preset} ${cost}`;
				if (cut && !cuts.has(key))
					problems.push(
						`${name} at ${preset}: the limit on ${cost} cuts the scene, which asks for ${asked} of ${most}`,
					);
				if (!cut && cuts.has(key)) problems.push(`${key} is a known cut, and nothing is cut there`);
			}
		}
	}
	for (const name of Object.keys(record))
		if (!names.includes(name)) problems.push(`${name} has figures and is no showcase demo`);
	return problems;
}
