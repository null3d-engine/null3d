// The in-page inspector's native side: there is no DOM panel, so opening one makes no panel.

/** The attribute that marks the panel's element on the web. */
export const INSPECTOR_ATTRIBUTE = 'data-null3d-inspector';

/** The no-op inspector panel. */
export class Inspector {
	remove(): void {}
}

/** Opens the inspector panel; the native host has none, so the result removes nothing. */
export function openInspector(_bridge: unknown): Inspector {
	return new Inspector();
}
