// The local app record: the bs:// URL of each platform's uploaded app, with the file and hash
// that produced it. The record is a convenience for a later run; it holds no credentials.

import { readJson, writeJson } from './util.mjs';

export const PLATFORMS = ['ios', 'android'];

const EXTENSIONS = { '.ipa': 'ios', '.apk': 'android', '.aab': 'android', '.xapk': 'android' };

/** The platform of an app file from its extension, or undefined when the runner does not know it. */
export function platformOf(file) {
	const lower = String(file).toLowerCase();
	return Object.entries(EXTENSIONS).find(([extension]) => lower.endsWith(extension))?.[1];
}

/** Reads the app record, which holds one entry per platform. */
export function readApps(path) {
	const stored = readJson(path);
	if (!stored || typeof stored !== 'object') return {};
	const apps = {};
	for (const platform of PLATFORMS) {
		const entry = stored[platform];
		if (entry && typeof entry.appUrl === 'string') apps[platform] = entry;
	}
	return apps;
}

/** Adds or replaces one platform's entry in the app record. */
export function saveApp(path, platform, entry) {
	if (!PLATFORMS.includes(platform)) throw new Error(`no such platform ${platform}`);
	const apps = readApps(path);
	apps[platform] = entry;
	writeJson(path, apps);
	return apps;
}
