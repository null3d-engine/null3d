// Raises an engine warning: prints it as `null3D <code>: <message>` and gives it back as
// `{ code, message }` for the call's own list. The table of codes and their docs text is
// warnings.ts, which no runtime code imports.

import { logWarn } from '../host/services/log';
import type { EngineWarning, WarningCode } from './warnings';

/** Prints a warning, adds it to `into`, and returns it. */
export function raiseWarning(
	code: WarningCode,
	message: string,
	into?: EngineWarning[],
): EngineWarning {
	const warning: EngineWarning = { code, message };
	logWarn(`null3D ${code}: ${message}`);
	into?.push(warning);
	return warning;
}
