// Lets a caller cancel a step of the engine's start with an abort signal.

import type { HostAbortSignalLike } from '../host/types';

/** Settles as `promise` does, or rejects with the signal's reason as soon as the signal aborts. */
export function abortable<T>(
	promise: Promise<T>,
	signal: HostAbortSignalLike | undefined,
): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(signal.reason);
		signal.addEventListener('abort', onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener('abort', onAbort);
				resolve(value);
			},
			(error: unknown) => {
				signal.removeEventListener('abort', onAbort);
				reject(error);
			},
		);
	});
}
