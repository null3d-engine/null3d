// Rewrites calls to the URL host service's `assetUrl` into the literal `new URL(address,
// import.meta.url)` form that Vite and the native build read to ship the named file.

/** True when a module's code may call the URL service's `assetUrl`. */
export function mayCallAssetUrl(code: string): boolean {
	return /\bassetUrl\b/.test(code);
}

/** The local names that a module imports for the URL service's `assetUrl`, following aliases. */
function assetUrlNames(code: string): string[] {
	const names: string[] = [];
	const imports = /\bimport\s*\{([^}]*)\}\s*from\s*(['"])([^'"]+)\2/g;
	for (const match of code.matchAll(imports)) {
		if (!/(?:^|\/)host\/services\/url(?:\.[cm]?[jt]s)?$/.test(match[3] ?? '')) continue;
		for (const part of (match[1] ?? '').split(',')) {
			const [original, alias] = part.trim().split(/\s+as\s+/);
			if (original?.trim() === 'assetUrl') names.push(alias?.trim() || 'assetUrl');
		}
	}
	return names;
}

/**
 * Replaces each `assetUrl('literal')` call with `new URL('literal', import.meta.url)`. Returns
 * undefined when the module has no such call.
 */
export function rewriteAssetUrlCalls(code: string): string | undefined {
	const names = assetUrlNames(code);
	if (names.length === 0) return undefined;
	let text = code;
	let changed = false;
	for (const name of new Set(names)) {
		const call = new RegExp(`\\b${name}\\s*\\(\\s*(['"])([^'"]+)\\1\\s*\\)`, 'g');
		text = text.replace(call, (_all, quote: string, address: string) => {
			changed = true;
			return `new URL(${quote}${address}${quote}, import.meta.url)`;
		});
	}
	return changed ? text : undefined;
}
