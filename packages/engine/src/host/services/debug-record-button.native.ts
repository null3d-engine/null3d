// The save-recording button's native side: the native host has no page DOM, so there is no button.

/** The global that holds the last recording a page saved, on the web. */
export const RECORDING_GLOBAL = '__null3dRecording';

/** Shows the page's save button; the native host has none. */
export function showRecordButton(_engine?: unknown): void {}
