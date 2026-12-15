// The task worker: runs the on-demand loader's tasks, such as the KTX2 transcoder, where the engine
// has no job workers to run them: in the single-threaded build, and with job workers turned off.
// The loader starts it with its first task, or the page starts it and hands the thread a port. It
// loads no engine core.

import { setWorkerMessageHandler, workerPostMessage } from '../host/services/messaging';
import { serveTasks, type TaskSource } from './tasks';

/** The port that the page's thread sends its requests through, once the page delivers it. */
let port: MessagePort | undefined;
/** The handler that `serveTasks` installs, which a later port takes over. */
let handler: TaskSource['onmessage'] = null;

/**
 * Takes a message that delivers the page's port, which carries no task. Returns true for that
 * message, so the task handler ignores it.
 */
function deliverPort(data: unknown): boolean {
	if (typeof data !== 'object' || data === null) return false;
	const message = data as { type?: string; port?: MessagePort };
	if (message.type !== 'task-port' || !message.port) return false;
	port = message.port;
	if (handler) port.onmessage = handler as (event: MessageEvent<unknown>) => void;
	return true;
}

/** The receiving end, which forwards to the worker's global until the page delivers a port. */
const source: TaskSource = {
	get onmessage() {
		return handler;
	},
	set onmessage(next) {
		handler = next;
		if (port) {
			port.onmessage = next as (event: MessageEvent<unknown>) => void;
			return;
		}
		// The global also receives the message that delivers the page's port, which is no task.
		setWorkerMessageHandler((event: MessageEvent<unknown>) => {
			if (!deliverPort(event.data))
				(next as ((event: MessageEvent<unknown>) => unknown) | null)?.(event);
		});
	},
	postMessage(message, transfer) {
		if (port) port.postMessage(message, transfer);
		else workerPostMessage(message, transfer);
	},
};
serveTasks(source);
