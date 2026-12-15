// Loads the in-page inspector panel on first use. The panel's file loads from its source address:
// a development build runs the source, whose file is TypeScript, and the published package holds
// the compiled JavaScript. A production build removes the caller's branch, and emits no file for
// it. The panel file stays out of the page's start.

import type { Inspector, InspectorBridge } from './debug-inspector';

/** Opens the inspector panel on the page, loading its code on first use. */
export async function loadInspector(bridge: InspectorBridge): Promise<Inspector> {
	const extension = new URL(import.meta.url).pathname.endsWith('.ts') ? 'ts' : 'js';
	const source = `../../debug/inspector.${extension}`;
	const url = new URL(source, import.meta.url).href;
	const module = (await import(/* @vite-ignore */ url)) as typeof import('../../debug/inspector');
	return module.openInspector(bridge);
}
