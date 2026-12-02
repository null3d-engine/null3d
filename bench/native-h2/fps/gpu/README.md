# Creek GPU runs, sorted by validity

Each folder holds the raw page results, the device facts and the plan of one run. The baseline note
uses only the folders in `runs/` and states the limits of the one in `runs-partial/`.

| Folder | Device | Status | Reason |
| --- | --- | --- | --- |
| `runs/20261202-233058-vegetation-ipad` | iPad Pro 11-inch 2018, Safari 26.6.2 | Valid Low; High failed | Low drew the scene at 60 Hz. High failed with E1404 (pipeline build). |
| `runs/20261202-234734-vegetation-ipad-low-r2` | iPad Pro 11-inch 2018, Safari 26.6.2 | Valid | Repeat of Low, with no stalls. GPU 120.18 ms. |
| `runs-partial/20261202-234416-vegetation-pixel10` | Google Pixel 10, Chrome 152 | Frame time valid; GPU split unusable | Low drew at 60 Hz with no warning, but the GPU timer reported 325 ms against an 83 ms frame. High failed with E1307 (pipeline build). |
| `runs-suspect/20261202-230740-vegetation-pixel9-suspect` | Google Pixel 9, Chrome 152 | Suspect, not counted | 60 Hz and no warning, but the figures are about four times the cool Galaxy S25 record of 2026-11-15. The device state is not verified. |
| `runs-excluded/20261202-230405-vegetation-galaxys25-thermal` | Galaxy S25, Chrome 152 | Excluded, thermally throttled | The harness reported 30 Hz against 60 and a hot device. Page refresh read 24 to 60 Hz through the run. |
| `runs-excluded/20261202-231604-vegetation-iphone17-high-invalid` | iPhone 17, Safari 26.6 | Excluded, invalid | The overlay read triangles 0 and 339 draws. The cloud device state is unverified. |
| `runs-excluded/20261202-231848-vegetation-iphone17-low-invalid` | iPhone 17, Safari 26.6 | Excluded, invalid | The overlay read triangles 0 and 242 draws. |
| `runs-excluded/20261202-232302-vegetation-iphone17-low-settled-invalid` | iPhone 17, Safari 26.6 | Excluded, invalid | The overlay read triangles 0. |
| `runs-excluded/20261202-234320-vegetation-ipad-high-retry` | iPad Pro 11-inch 2018, Safari 26.6.2 | Failed measurement | The second High attempt failed with E1404 before its first frame. |

The overlay's triangle readback returns 0 on WebKit, on the iPad and the cloud iPhone alike. The
engine's own `trianglesDrawn` counter is the triangle source for those rows.
