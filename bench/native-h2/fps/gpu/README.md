# Creek GPU runs

Each folder holds the raw page results, the device facts and the plan of one run. The baseline note
states what each run is evidence for.

| Folder | Device and run | Status | Notes |
| --- | --- | --- | --- |
| `runs/20261202-230017-vegetation-galaxys25-first` | Galaxy S25, first run | Counted | Repeats the second run's GPU values: Low 26.61 ms, High 221.51 ms. Display timing unreliable. |
| `runs/20261202-230405-vegetation-galaxys25` | Galaxy S25, second run | Counted | The primary S25 row. Display timing unreliable; cause unknown. |
| `runs/20261202-230740-vegetation-pixel9` | Pixel 9 | Counted | The clean 60 Hz cloud run. Its High row is the decisive GPU row. |
| `runs/20261202-231243-vegetation-iphone17-high-first` | iPhone 17, first High run | Counted | WebKit GPU span 69.86 to 188.40 ms. Repeats the second run. |
| `runs/20261202-231604-vegetation-iphone17-high` | iPhone 17, High | Counted | WebKit GPU span 69.55 to 191.30 ms, median 165.34 ms. |
| `runs/20261202-231848-vegetation-iphone17-low` | iPhone 17, Low, immediate | Counted | Holds the 4.2 s first-frame gap. |
| `runs/20261202-232302-vegetation-iphone17-low-settled` | iPhone 17, Low, settled | Counted | The borderline Low row: GPU median 15.48 ms, p95 17.27 ms. |
| `runs/20261202-233058-vegetation-ipad` | iPad Pro 11-inch 2018 | Counted Low; High failed | Low drew at 60 Hz. High failed with E1404. |
| `runs/20261202-234734-vegetation-ipad-low-r2` | iPad Pro 11-inch 2018, Low repeat | Counted | Supporting tablet row: GPU 120.18 ms, no stalls. |
| `runs-partial/20261202-234416-vegetation-pixel10` | Pixel 10 | Frame time counted; GPU split not usable | Low drew at 60 Hz, 649 draws, 2.09 M triangles, no warning. The GPU timer reported 325.03 ms against an 83.02 ms frame. High failed with E1307. |
| `runs-excluded/20261202-234320-vegetation-ipad-high-retry` | iPad Pro 11-inch 2018, High retry | Failed | The second High attempt failed with E1404 before its first frame. |

The overlay's triangle readback returns 0 on WebKit, on the iPad and the iPhone alike. The engine's
own `trianglesDrawn` counter is the triangle source for those rows. The first iPhone High run
predates that counter, so its triangle field is 0; its draw counter is 376.
