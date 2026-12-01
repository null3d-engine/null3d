# Security policy

## Supported versions

null3D is at 0.x, so its API can still change. Security fixes go into the newest minor release.
Use the newest release of each package.

## Report a vulnerability

Do not open a public issue for a security problem.

Report it through GitHub's private vulnerability reporting:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe the problem, and say which package and version it affects.

Include these when you can:

- the affected package and version;
- the browser, its version and the device;
- the smallest page or set of steps that shows the problem;
- the output of `console.log(JSON.stringify(engine.report))`;
- a recording: open the page with `?record`, press **Save recording**, zip the `.n3dr` file, and
  attach the zip. GitHub does not accept `.n3dr` attachments.

The maintainers answer as soon as they can, and say what they plan and when. Keep the report
private until a fix is released.

## Scope

This policy covers `@null3d/engine`, the add-ons, `@null3d/vite-plugin`, `@null3d/cli`, the build
tools and this repository's scripts.

A fault in a third-party dependency belongs upstream. Tell the maintainers as well when it affects
null3D, so that the dependency can move to a fixed version.
