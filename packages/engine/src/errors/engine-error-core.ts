// The parts of an engine error that need no text of the fixes: the docs address, the message's form
// and the mark that makes instanceof accept an error. engine-error.ts builds EngineError on them and
// loads the fixes at a thread's first error. Code that a deterministic simulation bundles, such as
// the maths entry's `createMath`, throws an EngineErrorWithFix from here instead, with its fix
// given, so the bundle holds neither the table of fixes nor the dynamic import that loads it.
//
// Every class that puts the mark on its errors makes errors that `instanceof EngineError` accepts,
// as the errors of a second copy of engine-error.ts in a thread are.

import type { ErrorCode } from './fixes';

/** The address of the folder that holds each code's docs page. */
export const DOCS_BASE = 'https://github.com/null3d-engine/null3d/blob/generated/docs/errors/';

/** The mark that every engine error carries, which every copy of EngineError reads. */
export const ENGINE_ERROR = Symbol.for('null3d.engineError');

/**
 * The key of the detail that an engine error was made with, which another error's message quotes
 * without the fix and the docs link.
 */
export const ERROR_DETAIL = Symbol.for('null3d.errorDetail');

/** An error that may hold, under its key, the detail that it was made with. */
export type WithDetail = { [ERROR_DETAIL]?: unknown };

/**
 * The descriptor of an error's detail, which every error shares. The field is not enumerable, so
 * a printed error and a copy of an error leave the detail out, and no error makes an object for it.
 * It stays writable and configurable, so a second write replaces the detail and never throws.
 */
const DETAIL: PropertyDescriptor = { value: undefined, writable: true, configurable: true };

/** Keeps `detail` on `error` under its key, as a field that is not enumerable. */
export function keepDetail(error: Error, detail: string): void {
	DETAIL.value = detail;
	Object.defineProperty(error, ERROR_DETAIL, DETAIL);
	DETAIL.value = undefined;
}

/** Texts an error's message: its code and detail, the code's fix once loaded, and its docs page. */
export function messageFor(code: ErrorCode, detail: string, fix: string | undefined): string {
	// A message that came from another thread may hold its fix already.
	const text = fix !== undefined && !detail.endsWith(` ${fix}`) ? `${detail} ${fix}` : detail;
	return `${code}: ${text} See ${DOCS_BASE}${code}.md`;
}

/**
 * An engine error whose maker gives its fix, for code that may not load the table of fixes. It
 * carries the code, the message and the docs page as EngineError does, and `instanceof EngineError`
 * accepts it by the mark.
 */
export class EngineErrorWithFix extends Error {
	/** The error's code, such as `E1213`. */
	readonly code: ErrorCode;
	/** The docs page for this code. */
	readonly docs: string;

	constructor(code: ErrorCode, detail: string, fix: string) {
		super(messageFor(code, detail, fix));
		this.name = 'EngineError';
		this.code = code;
		this.docs = `${DOCS_BASE}${code}.md`;
		keepDetail(this, detail);
	}

	/** Marks the error as an engine error. */
	get [ENGINE_ERROR](): true {
		return true;
	}
}
