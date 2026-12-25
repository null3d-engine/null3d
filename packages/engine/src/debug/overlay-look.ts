// The stats overlay's look lives in the host web module. Native builds substitute the no-DOM stub.
// This path stays for existing imports and tests.
export * from '../host/services/debug-overlay-look';
