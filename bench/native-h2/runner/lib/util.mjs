// Small helpers that the runner shares: waiting, reading and writing JSON, hashes, byte counts
// and a time stamp for a build name.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Waits for a number of milliseconds. */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Reads a JSON file, or returns undefined when the file is missing or not JSON. */
export function readJson(path) {
	try {
		return JSON.parse(readFileSync(path, 'utf8'));
	} catch {
		return undefined;
	}
}

/** Writes a value as JSON, with its folders, and ends the file with a newline. */
export function writeJson(path, value) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value, null, '\t')}\n`);
}

/** Writes a text file, with its folders. */
export function writeText(path, text) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

/** Writes a base64 payload, such as a screenshot, with its folders. */
export function writeBase64(path, text) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, Buffer.from(text, 'base64'));
}

/** The SHA-256 hash of a buffer, as lower-case hex. */
export function sha256(buffer) {
	return createHash('sha256').update(buffer).digest('hex');
}

/** A byte count as people read it, such as 34.2 MB. */
export function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes < 0) return 'unknown size';
	const units = ['B', 'KB', 'MB', 'GB'];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/** A time stamp for a build name, such as a date and a time joined by hyphens. */
export function buildStamp(date = new Date()) {
	return date.toISOString().replace(/[:.]/g, '-').replace('T', '-').slice(0, 19);
}

/** A name that a file system and a dashboard both accept. */
export function safeName(name) {
	return (
		String(name)
			.replace(/[^a-z0-9._-]+/gi, '-')
			.replace(/^-+|-+$/g, '') || 'run'
	);
}

/** A short hash for a custom app identifier. */
export const shortHash = (hash) => hash.slice(0, 8);
