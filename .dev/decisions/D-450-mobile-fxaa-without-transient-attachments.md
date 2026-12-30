# D-450: A phone or tablet without transient attachments smooths with FXAA

Status: decided and built. It extends the anti-aliasing rules that [D-417](D-417-preset-values.md) sets. Since [D-556](D-556-fxaa-below-ultra.md), only Ultra and a page's own `antialias: 'msaa'` ask for MSAA, so the rule acts there alone.

Summary: A phone or tablet whose WebGPU device reports no transient attachments takes FXAA in place of the preset's MSAA. Safari keeps its multisampled scene and reflection targets in memory, where Chrome and Android Chrome keep them in tile memory, and Safari's GPU process has a 300 to 450 MiB budget. At an iPad's canvas the MSAA targets alone take about 288 MiB.

## Question

Which anti-aliasing mode may a phone or tablet take, where the device keeps its multisampled render targets in memory instead of tile memory? Safari on iPadOS reports no transient attachments, while Chrome 146 and later, on a desktop or on Android, does.

## Rule

The engine plans each preset's GPU memory within the device's smallest measured GPU process budget ([D-12](D-12-memory-budgets.md)). A target the device keeps in tile memory costs no memory. A target it keeps in memory costs its size times its sample count. The preset may use MSAA where the targets stay in tile memory, and must use FXAA where they do not and the device is a phone or tablet.

## Data

The browser's own report:

| Fact | iPad Pro 11-inch 2018, Safari 26.7 | Chrome 146+, Android or desktop |
| --- | --- | --- |
| `GPUTextureUsage.TRANSIENT_ATTACHMENT` accepted | No | Yes |
| GPU process budget | 300 MB soft, killed at 450 MB highwater | Several GB |

The 300 MB soft limit and the kill at 28,801 pages of 16 KB (450 MiB) come from the iPad's syslog and its `JetsamEvent-2026-12-07-210331.ips`, taken while Creek loaded at Medium. The scene had run at 8 fps alone and failed once other demo tabs shared the GPU process.

The render targets at Medium, on the iPad's 2388 x 1668 canvas, computed from the frame graph's targets:

| Target | Bytes |
| --- | ---: |
| Scene color, `rg11b10ufloat`, 4 samples | 63.7 MiB |
| Scene depth, `depth32float`, 4 samples | 63.7 MiB |
| Reflection color, 4 samples | 63.7 MiB |
| Reflection depth, 4 samples | 63.7 MiB |
| One-sample resolves | 31.9 MiB |
| Total | 286.7 MiB |

With FXAA each of those targets has one sample: about 82 MiB, or 205 MiB less. Textures, buffers, shadow maps and shader modules share the rest of the budget. Chrome and Android Chrome pay neither, because their drivers keep the multisampled targets in tile memory.

How the data was produced: the syslog and crash report from the owner's iPad while Creek loaded at Medium, and `bun tests/real-browsers.ts --lan ipad-safari` runs of Creek at Medium and Low. The target sizes are `crates/null3d-render/src/frame_graph.rs`'s declarations multiplied out, not a GPU counter.

## Look

FXAA blurs thin lines a little, as [the backends page](../../docs/concepts/backends.md) says; MSAA keeps sharper edges. The demos are still readable at Low, which uses FXAA on every device ([D-556](D-556-fxaa-below-ultra.md)). The alternative, halving the render scale, softens every edge and the text in the scene, so it looks worse for the same memory. MSAA with a smaller canvas costs the same as FXAA and looks worse.

## Decision

- A phone or tablet takes FXAA when the device reports no transient attachments. Desktops keep the MSAA that Ultra or the page asks for.
- The engine reports `transientAttachments` only after a device accepts a 1 x 1 texture with the usage. A browser that exposes the constant but rejects the usage reports false. `packages/engine/src/gpu/webgpu/transient.ts` makes the probe, and the probe worker runs it on the device that the engine draws with.
- A page that names `antialias: 'msaa'` still gets FXAA on such a device. A page that needs MSAA can force it with `?gpu=webgpu` only where the device accepts transient attachments; no switch overrides this rule.

## Consequences

- `packages/engine/src/page/limits.ts` `coreDevice` takes `mobile`, and `packages/engine/src/page/engine.ts` gives it `deviceKind(hints) !== 'desktop'`.
- `packages/engine/src/page/capabilities.ts` reads `transientAttachments` from the probe worker, not from the usage constant.
- The engine releases each shader module once its last pipeline settles, so the GPU process holds about one module per pipeline that builds, not every module of the scene. This is separate from this decision and helps every WebKit device.
- Image references of phones and tablets without transient attachments may move, because their scenes now smooth with FXAA. The branch that made the change redrew them.
