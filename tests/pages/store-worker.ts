// Runs the store's cases in a worker, where a sketch runs.
import { storeCases } from './lib/store-cases';

storeCases().then(
	(passed) => self.postMessage({ passed }),
	(error: Error) => self.postMessage({ error: error.message }),
);
