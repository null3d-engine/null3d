// The stats panel's DOM implementation lives in the host web module. Native builds substitute the
// no-DOM stub. This path stays for existing imports and the stats entry point.
export * from '../host/services/debug-stats-panel';
