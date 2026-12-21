// The text of a thrown value, which may be an Error or anything else. A module of its own, so a
// worker that reports failures does not load the error table with it.

/**
 * The message of `error` when it is an Error, or its text otherwise. An Error whose message is no
 * string gives the text of that message. A value that has no text, such as an object with no
 * prototype, a revoked proxy or one whose text or message throws, gets words that say so. It never
 * throws.
 */
export function messageOf(error: unknown): string {
	try {
		const message = error instanceof Error ? error.message : error;
		return typeof message === 'string' ? message : String(message);
	} catch {
		return 'a value that has no text';
	}
}

/** The message of `error` without its closing period, to quote inside a sentence. */
export function reasonOf(error: unknown): string {
	return messageOf(error).replace(/\.$/, '');
}
