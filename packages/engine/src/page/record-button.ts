// The save-recording button's DOM implementation lives in the host web module. Native builds
// substitute the no-DOM stub. This path stays for existing dynamic imports.
export * from '../host/services/debug-record-button';
