# iPad Air 3 in Safari

- Device: iPad Pro 11-inch (2018), iPad8,1, the owner's own iPad
- OS: iPadOS 26
- Browser: Safari 26.6.2, reporting a Mac user agent
- Screen: 834 x 1194 at 2 device pixels per CSS pixel; 8 cores; display at 59 Hz
- GPU: Apple GPU; WebGPU adapter `apple`, compatibility mode present, WebGL2 renderer `Apple GPU`
- GPU paths: WebGPU, compatibility mode, WebGL2
- Where: on the local network, driven by the runner page over HTTPS on a Mac's own server
- Memory: 4 or 6 GB

## Known issues

The iPad's automation agent can time out waiting for WebDriverAgent after a clean reinstall, through every replug and a reinstall with the Apple profile.
Deploying an app from Xcode to the device lets it start again.
The cloud iPad Pro 13 can stand in while the agent does not start.

The iPad's Safari reports the page hidden when another app takes the screen.
A page that loses the screen stops its run with "the browser reports the page hidden".
Nothing may touch the device while a timed row runs, and no other browser may raise a dialog.
A Brave crash prompt can take the screen and fail a row.

This device is an Air-class machine with an A12 chip, so its figures sit well below the iPad Pro 13's on the heavy scenes.
Compare it with itself, not with the Pro.
