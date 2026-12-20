// The report of finished GPU work, browser side: the queue resolves one promise for each request.

/**
 * Returns the call that asks for one `onDone`, once the GPU has finished everything submitted to
 * `queue` up to that call. The answers come in the order of the requests.
 */
export function workDoneRequester(queue: GPUQueue, onDone: () => void): () => void {
	return () => {
		queue.onSubmittedWorkDone().then(onDone, onDone);
	};
}
