// Rewrites a native build's source map so its sources name repository files and it carries no
// source contents. The app reads these maps on the device to turn a stack location into source.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

/** Rewrites one built script's source map to repository paths and drops its source contents. */
export function normalizeNativeSourceMap(root: string, mapPath: string): void {
	if (!existsSync(mapPath)) return;
	const map = JSON.parse(readFileSync(mapPath, 'utf8')) as {
		sources?: string[];
		sourceRoot?: string;
		sourcesContent?: unknown;
	};
	if (Array.isArray(map.sources)) {
		map.sources = map.sources.map((source) => {
			if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(source) || isAbsolute(source)) return source;
			const resolved = resolve(dirname(mapPath), source);
			const rel = relative(root, resolved).split(sep).join('/');
			return rel === '' || rel.startsWith('../') ? source : rel;
		});
	}
	delete map.sourceRoot;
	delete map.sourcesContent;
	writeFileSync(mapPath, JSON.stringify(map));
}
