// The local app record: the lt:// URL of each platform's uploaded app, with the file and hash
// that produced it. The record is a convenience for a later run; it holds no credentials.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { formatBytes, readJson, sha256, writeJson } from './util.mjs';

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
		if (typeof entry?.appUrl !== 'string') continue;
		if (!entry.appUrl.startsWith('lt://'))
			throw new Error(
				`the app record ${path} names ${entry.appUrl}, which is no address of the phone service; upload the app again`,
			);
		apps[platform] = entry;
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

/** Reads an app file, with the record that the results keep of it. */
export function readApp(file, platform = platformOf(file)) {
	if (!PLATFORMS.includes(platform))
		throw new Error(`cannot tell the platform of ${file}; pass --platform ios or android`);
	if (!existsSync(file) || !statSync(file).isFile()) throw new Error(`no app file at ${file}`);
	const bytes = readFileSync(file);
	const app = {
		platform,
		fileName: basename(file),
		sizeBytes: bytes.length,
		sha256: sha256(bytes),
	};
	return {
		app,
		file,
		bytes,
		text: `${app.fileName} (${formatBytes(bytes.length)}, sha256 ${app.sha256})`,
	};
}

/** Uploads an app file that `readApp` read, and saves its record with the address to `path`. */
export async function uploadApp(service, { app, file, bytes }, path) {
	const appUrl = await service.upload({ record: { path: file, sha256: app.sha256 }, bytes });
	const entry = { ...app, appUrl, uploadedAt: new Date().toISOString() };
	saveApp(path, app.platform, entry);
	service.log(`uploaded: ${appUrl}`);
	return entry;
}
