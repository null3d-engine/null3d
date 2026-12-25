// A second import of a module whose first import failed. A weak network can lose a module's
// download, as a cloud phone's tunnel can. Firefox and Safari download a module that did not
// arrive again at the same address, so the second import gets it. Chrome keeps the failed download
// and fails again at once, and every browser keeps a module whose code threw, so a second import
// costs those only the wait.

import { reasonOf } from '../errors/message';

/** How long the engine waits before it imports a module that did not load once more, in ms. */
export const IMPORT_RETRY_WAIT_MS = 500;

/**
 * Runs `load`, and once more after `waitMs` when it fails. The console notes the second import of
 * `what`. When both fail, it fails with the first failure, which names the download's own reason.
 */
export async function importOnceMore<Module>(
	load: () => Promise<Module>,
	what: string,
	waitMs = IMPORT_RETRY_WAIT_MS,
): Promise<Module> {
	try {
		return await load();
	} catch (first) {
		console.warn(
			`null3D: ${what} did not load (${reasonOf(first)}), so the engine imports it once more`,
		);
		await new Promise((resolve) => setTimeout(resolve, waitMs));
		try {
			return await load();
		} catch {
			throw first;
		}
	}
}
