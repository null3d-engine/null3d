# Galaxy S24+ (SM-S926B) in Brave

- Device: Galaxy S24+ (SM-S926B)
- OS: Android 16
- Browser: Brave 154.0.0.0, Shields on
- GPU: Hidden: Brave reports its WebGL2 renderer as "Brave"
- GPU paths: WebGL2; no WebGPU adapter
- Where: The owner's phone, over USB
- Memory: 12 GB

## Known issues

Brave reports 5 to 9 cores and 4 or 8 GB from run to run.
The WebGL2 context is lost at 7808 MiB of GPU buffers ([D-12](../../decisions/D-12-memory-budgets.md)).
No run has tested Brave with Shields off.
