# D-482: A native release passes on classes of phone that hold over 90% of the market

Status: the owner decided the rule and the services. The table of classes, the pass list and the runner
are written. The first round ran on BrowserStack and TestMu AI, and no phone passed the whole list. The
owner then chose TestMu AI as the only device service. Google's device labs come after it.
Phones older than 5 years are not supported, with one named exception, the Huawei P50 Pro. The 90%
counts only phones that we support. iOS follows Android.

Summary: A release of the native build needs a pass on current devices that stand for over 90% of the
Android devices in use, Xiaomi and Huawei phones with Android among them. The set counts classes of
phone, not models. **TestMu AI can give phones of brands that hold 71.97% now. With Infinix and Tecno from
Google's labs it is 80.90%, so the set cannot reach the goal at present.** TestMu AI does not give the
HONOR and the realme phone of the list now. With them the brands would hold 82.08%, and 91.01% with
Google's labs.

One phone of the set is older than 5 years, the Huawei P50 Pro, because TestMu AI offers no younger Huawei
phone. No phone of the set has Android 10. Its versions hold 88.2% of all devices, and 93.9% of those with
Android 10 or later. No public source counts only the supported phones. The same rule then holds for iOS.

## Question

The milestones judge the native build on a Pixel 9 and a few Galaxy phones. Which devices must it pass
on before a developer can trust it in an app store?

## Rule

The set must stand for over 90% of the supported devices in use, and each device in it must pass the
same list.
The share must come from a named source. Where no source gives a share, the table says so.

### Phones that are too old

The owner's ruling, word for word: "for phones/tablets that are older than 5 years (e.g m32) we dont
support them."

We read it in this way. A model is too old when it was first sold more than 5 years before the release.
For a release on 20 December 2026, that is a first sale before 20 December 2021. The first sale in any
country counts. Where a source gives only a month, its first day counts, so a doubt takes a phone out.
Some sources give the day when a model came out, and the sale can follow some days later.
The app does not refuse an old phone. We only do not test it, and promise nothing for it.
<!-- outside date -->

`countedOn` in `bench/native-h2/phones/classes.json` holds the day of the count. Set it to the day of the
release. A test then refuses each phone that is too old for that day, and the table tool names each one
that is too old today.

These models left the list:

| Model | First sale | What takes its place |
| --- | --- | --- |
| Samsung Galaxy M32 5G | [2 September 2021](https://androidcentral.com/samsung-galaxy-m32-5g-launches-india-take-oneplus-nord-ce) | Nothing in the first round. The Galaxy A16 of Google's labs has a GPU of the same family |
| Samsung Galaxy S20 | [6 March 2020](https://en.wikipedia.org/wiki/Samsung_Galaxy_S20) | Google Pixel 7, with a Mali-G710. The Oppo Reno8 keeps the Mali-G77 |
| Samsung Galaxy S21 | [29 January 2021](https://en.wikipedia.org/wiki/Samsung_Galaxy_S21) | Nothing. The first round had the Galaxy Tab S10 Plus for it, which TestMu AI does not have |
| Huawei P30 | [26 March 2019](https://en.wikipedia.org/wiki/Huawei_P30) | Huawei P50 Pro, by the exception below |
| vivo V20 | [20 October 2020](https://m.gsmarena.com/vivo_v20_india_sale_price-news-45872.php) | Vivo T1 5G, with an Adreno 619 |
| Samsung Galaxy Tab A7 Lite | [18 June 2021](https://en.wikipedia.org/wiki/Samsung_Galaxy_Tab_A7) | Nothing. The Moto G22 stays as the one phone with a GE8320 |
<!-- outside date -->

The Pixel 6 is too old as well. It was first sold on
[28 October 2021](https://en.wikipedia.org/wiki/Pixel_6).
<!-- outside date -->

**One exception: the Huawei P50 Pro.** It was first sold on
[12 August 2021](https://www.engadget.com/huawei-p50-pro-smartphones-harmony-os-2-snapdragon-888-144502211.html),
so the rule would take it out. The owner keeps it in the set, because TestMu AI offers no younger Huawei
phone, and Huawei phones must be tested. The phone carries this reason as `ageException` in
`classes.json`. The age test refuses every other old phone. When TestMu AI offers a young Huawei phone,
that phone takes its place and the exception ends.
<!-- outside date -->

**Look at this list again in February 2027.** Four of its 21 phones pass the line in February and March
2027: the Vivo T1 5G, the Galaxy S22, the Moto G22 and the Oppo A96. After that no phone of the list has
a PowerVR GE8320 or Android 11.
<!-- outside date -->

### The lowest Android version

A supported phone can still have Android 10. The Huawei nova Y70 Plus was first sold on
[1 May 2022](https://m.gsmarena.com/huawei_nova_y70_plus-11489.php). A review of the nova Y70 found
[Android 10 and a Mali-G51](https://www.ixbt.com/mobile/huawei-nova-y70-review.html) on it. The Android
version there comes from a benchmark tool. No Vulkan report of that
model was found. An older Huawei phone with a chip of the same line reports
[Vulkan 1.1 on Android 10](https://vulkan.gpuinfo.org/displayreport.php?id=11259).
<!-- outside date -->

More of them have Android 11. The
[Oppo A96](https://vulkan.gpuinfo.org/displayreport.php?id=15559) and the
[Huawei nova 9 SE](https://vulkan.gpuinfo.org/displayreport.php?id=26785) reported it with Vulkan 1.1, and the
[Vivo Y01](https://en.wikipedia.org/wiki/Vivo_Y01) was sold with it. All three were first sold in March 2022.
<!-- outside date -->

The app's minimum stays at Android 10. The recommendation is to keep it, because a higher one would shut
out supported phones. But no young phone on TestMu AI has Android 10, so the oldest system that a
phone can prove is Android 11, on the Oppo A96. That phone failed the first round, so milestone A5 stays
open until it passes. Android 10 is checked on the emulator only.

## What the 90% counts

No public source gives the share of a brand on one Android version, of a GPU family, or of a memory
size. So no figure here is a share of classes, and none says that so many phones were proved to work.
The set is checked on two separate counts: the brands of its phones, and their Android versions.

| Count | Share of Android devices | Source and age |
| --- | ---: | --- |
| TestMu AI now: Samsung 30.37, Xiaomi 16.03, vivo 10.71, Oppo 9.15, Motorola 2.14, Huawei 2.11, Google 0.78, OnePlus 0.68 | **71.97%** | [AppBrain](https://www.appbrain.com/stats/top-manufacturers), December 2026, over 100 million monthly users |
| With Google's labs: the same, with Infinix 4.58 and Tecno 4.35 | **80.90%** | The same page |
| The whole list: the same, with Honor 5.32 and realme 4.79 | **91.01%** | The same page |
| Android 11 10.5, 12 9.6, 13 11.8, 14 15.3, 15 14.7, 16 25.4, 17 0.9 | **88.2%** | Google's [figures for Android Studio](https://dl.google.com/android/studio/metadata/distributions.json), 1 October 2026 |
| Vulkan 1.1 or later, which the app needs | 88.77% | Google's [dashboard](https://developer.android.com/about/dashboards), 28 days to 24 November 2025, phones and other handhelds |
<!-- outside date -->

**Two figures decide a release.** One is the brands' share of all Android devices. The other is the
versions' share of the devices with Android 10 or later. Each must be over 90% with phones that passed.

| State of the list | Brands | Versions, of Android 10 or later |
| --- | ---: | ---: |
| TestMu AI now | 71.97% | 93.9% |
| With Google's labs | 80.90% | 93.9% |
| TestMu AI, when it gives HONOR and realme again | 82.08% | 93.9% |
| The same with Google's labs | 91.01% | 93.9% |
| Without the Oppo A96 with Android 11 | The same | 82.7% |

**So a release cannot pass now, also when every phone that we can rent passes.** The brands miss the goal by
9.10 points. Two phones make the gap:

- **HONOR X9a 5G**, 5.32 points. TestMu AI's catalog has no HONOR phone, and none of its three data centers
  lists one. The phone opened there before. It passed the small sketch, and it did not run the pass list.
- **realme P3 5G**, 4.79 points. The catalog names it with Android 15 and 16 and marks it as not bookable.
  Three tries to open it failed.

Both stay on the list, and `classes.json` marks them as `not-now`. The table tool names them, keeps them in
the count of phones, and counts nothing for their brands. When TestMu AI gives one again, take its mark
away. A run that reaches the phone counts in any case.

The choice of one service does not make this gap. The first round took both phones from TestMu AI, and the
list of BrowserStack had no HONOR and no realme phone.

Both public figures still count old phones, because no source counts only supported ones.

The goal in the owner's words is "a good representative list of current devices that combined have over
90% of the Android market share". On 20 December 2026 the question was: "Does your 90% target count only
phones we support, so not too old and with enough graphics power? I recommend yes." The owner's answer
was "yes". The figures above were known then, and the first round had not started.
<!-- outside date -->

A supported phone passes the age rule and meets the engine's minimum: Android 10, Vulkan 1.1 and a 64-bit
system. The figures give this much about that group:

- **Android versions.** Devices with Android 10 or later are 93.9% of all. The versions of the set hold
  88.2 of those 93.9 points, which is 93.9% of them. The part that is missing is Android 10.
- **Brands.** The phones of TestMu AI hold 71.97% now, and 80.90% with Google's labs. Both
  are shares of all devices, and no source gives the share inside the group.
- **Age.** Both sources count old phones too, and no source gives their age. So old phones are still in
  each of these figures, and nobody can say how the shares change without them.

**Of all Android devices, the set misses 90% on the versions: it holds 88.2%.** Before the age rule it
held 93.9%, because the Galaxy S20 and the Huawei P30 had Android 10, which holds 5.7%. Both are too old
now, and no young phone of TestMu AI or of Google's labs has Android 10. The 88.2% also counts
devices that we no longer support.

**The 88.2% depends on one phone, the Oppo A96.** The list had it with Android 13. It now has the same
model with Android 11, because the vivo V20 left and no other phone of the list has Android 11. That
was decided before any run. The GPU is the same, and its driver is older. Without this phone the
versions hold 77.7% of all devices, and 82.7% of those with Android 10 or later.

The brands' shares hold only under these conditions:

- Huawei's 2.11 points rest on the one phone that the age rule would take out. Without it the brands hold
  69.86% on TestMu AI, and 78.79% with Google's labs. The whole list would hold 88.90%. So the goal depends
  on the exception too.
- AppBrain counts devices that run an app with its kit, tablets and TV sticks among them.
- A brand counts in full, with its old and its cheap models, when the few phones of it pass.
- Infinix and Tecno each have a second name on that page, "Infinix mobility limited" and "Tecno mobile
  limited". Without the second names each sum with Google's labs is 1.30 points lower, and
  the whole list holds 89.71%.
<!-- outside date -->

realme rests on one model, the P3 5G. The phone with Android 15 stands in for the one with Android 16
after three tries, an hour apart or more, in which the service had no free phone. When neither opens, realme
counts for nothing.

So also the whole list passes 90% by a thin margin, which depends on how the names are counted. The way of counting
was set before any run, and the result of a run does not change it.
<!-- outside date -->

No newer Vulkan figure than that of November 2025 is public. At most 88.77% of handhelds had Vulkan 1.1
then, so no set of phones could reach 90% of all devices with this app. Of all devices, brand and
version together hold for at least 69.10% and at most 80.90%. With Vulkan added, the least is 57.87%.
<!-- outside date -->

A game's own page in Play Console, "Reach and devices", gives joint shares, but only to its owner.

Page views count differently. In StatCounter's
[share of phone brands](https://gs.statcounter.com/vendor-market-share/mobile) for November 2026,
Samsung has 21.03% of all phones, Xiaomi 10.69%, Oppo 7.23% and vivo 7.12%, and Android has 72.06%.
StatCounter can count China too low.
<!-- outside date -->

### Phones outside the set

| Devices | Why | What would reach them |
| --- | --- | --- |
| Phones first sold more than 5 years ago. No source gives their share | The owner's ruling | Nothing. They may work, and nobody tests them |
| Android 10, 5.7% | No young phone with it is on TestMu AI. The app still takes it | A young phone with Android 10 |
| Android 9 and older, 6.1% | The app needs Android 10 | An older minimum version, and a test of the host on it |
| Vulkan 1.0 or none, 11.23% in November 2025, such as Mali-T8xx phones | Dawn refuses a device below Vulkan 1.1 | An OpenGL ES path in the native host. The web build has a WebGL2 path |
| 32-bit systems on cheap phones | The app holds 64-bit code only. No source gives their share | A 32-bit build of every native library |
| Phones with PowerVR BXM-8-256 and an older driver, such as the Moto G54 5G and G73 5G | Dawn needs room for 72 components between two shader stages, and this driver offers 64 | [One setting of Dawn](../native-port.md#the-webgpu-binding), which accepts 14 variables between stages. The host now sets it. The small sketch passed on a Moto G54 5G, and Creek has not run there. So they count as outside until it does |
| Huawei's newer phones, with HarmonyOS 5 or later | They run no Android app. [HarmonyOS 4 and older still do](https://en.wikipedia.org/wiki/HarmonyOS_5) | A build for HarmonyOS |

The P50 Pro of TestMu AI runs Huawei's own system, HarmonyOS 3.0.0 with EMUI 13, under the name of
Android 12. Our Android app starts on it, and the small picture passes.

## The classes

A class is a GPU family with its driver age and its memory. The phones of a class differ in brand and
Android version. The frame rate is the target of the class, in frames a second.

Each GPU links to its source: a driver report of that model, or the phone's data sheet. A report proves
the GPU. It does not prove the age of the driver on the cloud phone. By these reports each phone meets
the engine's minimum.

Where a model was sold with two GPUs, the table names both, and the run shows which one the phone has.
The name Redmi Note 13 Pro also exists with another GPU, so the runner reads the GPU of each phone.

The Vivo Y22 is the one phone of TestMu AI on the list with a cheap Mali, and its GPU is a G52. A young
phone with a Mali-G57 waits for Google's
labs. In one trial Creek reached only 6.8 to 6.9 frames a second on the Galaxy M32 5G, at Low, with a
Mali-G57 MC3 and Android 11. That phone is now out, but younger phones have this GPU family too, such as
the Galaxy A16. So the class stays on the list with its target. No supported phone with a
Mali-G57 can run our app today, so its speed there is not known.

TestMu AI has the Redmi Note 13 Pro with Android 13 and 14. Both named an Adreno 710. Its Vivo
T1 5G named the model V2141 and an Adreno 619.

The realme P3 5G with Android 15 stands in for the one with Android 16, and is no phone of its own.

The Galaxy S24 exists with two GPUs. On TestMu AI the one with Android 14 has the Xclipse 940, and the one
with Android 16 has an Adreno 750. So the list takes Android 14.

The P50 Pro was made with a Kirin 9000, which has a Mali-G78, and with a Snapdragon 888, which has an
Adreno 660. Two sessions on TestMu AI named the models JAD-AL80 and JAD-AL00, both with an Adreno 660. So
the phone is in the class of the fast Adreno GPUs.

T is TestMu AI. G is Google's labs, later. A star marks a phone that TestMu AI does not give now.

| Class | Target | Memory | Phones |
| --- | ---: | --- | --- |
| Cheap Mali: G52 and G57 | 30 | 2 to 6 GB | Vivo Y22 (Android 14, [Mali-G52 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=53567), T); Infinix SMART 8 (Android 13, [Mali-G57](https://vulkan.gpuinfo.org/displayreport.php?id=30881), G, later); TECNO SPARK 10C (Android 12, [Mali-G57](https://vulkan.gpuinfo.org/displayreport.php?id=22150), G, later); Galaxy A06 (Android 15, [Mali-G52 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=44528), G, later); Galaxy A16 (Android 15, [Mali-G57 MC2](https://vulkan.gpuinfo.org/displayreport.php?id=42840), G, later) |
| Cheap Adreno: 610 and 619 | 30 | 4 to 8 GB | Samsung Galaxy Tab A9+ (Android 15, [Adreno 619](https://vulkan.gpuinfo.org/displayreport.php?id=45634), T); Vivo T1 5G (Android 12, [Adreno 619](https://www.gsmarena.com/vivo_t1_5g-11351.php), T); Oppo A96 (Android 11, [Adreno 610](https://vulkan.gpuinfo.org/displayreport.php?id=15559), T); HONOR X9a 5G (Android 13, [Adreno 619](https://vulkan.gpuinfo.org/displayreport.php?id=27178), T*) |
| Old cheap PowerVR: GE8320 | 30 | 2 to 4 GB | Moto G22 (Android 12, [PowerVR GE8320](https://vulkan.gpuinfo.org/displayreport.php?id=19627), T) |
| Cheap PowerVR with narrow stages: BXM-8-256 | 30 | 4 to 12 GB | Moto G54 5G (Android 15, [PowerVR BXM-8-256](https://vulkan.gpuinfo.org/displayreport.php?id=46943), T) |
| Middle: Mali-G68, Adreno 642L, 710 and 810 | 30 | 6 to 8 GB | realme P3 5G (Android 16, [Adreno 810](https://vulkan.gpuinfo.org/displayreport.php?id=51486), T*); realme P3 5G (Android 15, [Adreno 810](https://vulkan.gpuinfo.org/displayreport.php?id=51486), T*, stand-in); OnePlus Nord CE 3 (Android 14, [Adreno 642L](https://vulkan.gpuinfo.org/displayreport.php?id=48878), T); Redmi Note 13 Pro (Android 14, [Adreno 710](https://vulkan.gpuinfo.org/displayreport.php?id=49549), T); Galaxy A35 5G (Android 14, [Mali-G68](https://vulkan.gpuinfo.org/displayreport.php?id=41475), G, later); Galaxy A36 5G (Android 16, [Adreno 710](https://vulkan.gpuinfo.org/displayreport.php?id=50147), G, later) |
| Fast Mali: G77, G710 and G715 | 60 | 8 to 12 GB | Google Pixel 7 (Android 13, [Mali-G710](https://vulkan.gpuinfo.org/displayreport.php?id=46266), T); Google Pixel 9 (Android 16, [Mali-G715](https://vulkan.gpuinfo.org/displayreport.php?id=52097), T); Oppo Reno8 (Android 14, [Mali-G77 MC9](https://vulkan.gpuinfo.org/displayreport.php?id=32260), T) |
| Fast Adreno: 660, 740, 750 and 830 | 60 | 8 to 16 GB | Samsung Galaxy S23 (Android 13, [Adreno 740](https://vulkan.gpuinfo.org/displayreport.php?id=53287), T); Samsung Galaxy S24 Ultra (Android 14, [Adreno 750](https://vulkan.gpuinfo.org/displayreport.php?id=53683), T); Samsung Galaxy S25 (Android 15, [Adreno 830](https://vulkan.gpuinfo.org/displayreport.php?id=49865), T); Huawei P50 Pro (Android 12, [Adreno 660](https://www.gsmarena.com/huawei_p50_pro-11029.php), T) |
| Samsung Xclipse: 530, 920 and 940 | 60 | 8 GB | Samsung Galaxy S22 5G (Android 13, [Xclipse 920 or Adreno 730](https://vulkan.gpuinfo.org/displayreport.php?id=14243) and [a second report](https://vulkan.gpuinfo.org/displayreport.php?id=15803), T); Samsung Galaxy S24 (Android 14, [Xclipse 940](https://vulkan.gpuinfo.org/displayreport.php?id=49028), T); Galaxy A55 5G (Android 16, [Xclipse 530](https://vulkan.gpuinfo.org/displayreport.php?id=52796), G, later) |
| New PowerVR: Pixel 10 and 11 | 60 | 12 to 16 GB | Google Pixel 10 (Android 16, [PowerVR DXT-48-1536](https://vulkan.gpuinfo.org/displayreport.php?id=51806), T); Google Pixel 11 (Android 17, [PowerVR CXTP-48-1536](https://vulkan.gpuinfo.org/displayreport.php?id=53788), T) |

The first sale of each model:

| Model | First sale | Service |
| --- | --- | --- |
| Huawei P50 Pro, the exception | [12 August 2021](https://www.engadget.com/huawei-p50-pro-smartphones-harmony-os-2-snapdragon-888-144502211.html) | T |
| Vivo T1 5G | [14 February 2022](https://www.techradar.com/news/vivo-t1-5g-goes-on-sale-for-the-first-time-today-in-india) | T |
| Samsung Galaxy S22 5G | [25 February 2022](https://en.wikipedia.org/wiki/Samsung_Galaxy_S22) | T |
| Oppo A96 | [March 2022](https://gadgets.beebom.com/mobile/oppo-a96) | T |
| Moto G22 | [March 2022](https://en.wikipedia.org/wiki/Moto_G22) | T |
| Oppo Reno8 | [1 June 2022](https://www.techadvisor.com/news/mobile-phone/oppo-reno-8-3815010/) | T |
| Vivo Y22 | [September 2022](https://www.notebookcheck.net/Vivo-Y22.657492.0.html) | T |
| Google Pixel 7 | [13 October 2022](https://en.wikipedia.org/wiki/Pixel_7) | T |
| HONOR X9a 5G | [4 January 2023](https://www.honor.com/global/news/honor-x9a-honor-x7a-launch/) | T |
| Samsung Galaxy S23 | [17 February 2023](https://en.wikipedia.org/wiki/Samsung_Galaxy_S23) | T |
| TECNO SPARK 10C | [March 2023](https://en.wikipedia.org/wiki/Tecno_Spark_10) | G, later |
| OnePlus Nord CE 3 | [4 August 2023](https://www.gizmochina.com/2023/08/01/oneplus-nord-ce-3-5g-first-sale-date-for-india-officially-confirmed/) | T |
| Moto G54 5G | [5 September 2023](https://en.wikipedia.org/wiki/Moto_G54_5G) | T |
| Redmi Note 13 Pro | [21 September 2023](https://en.wikipedia.org/wiki/Redmi_Note_13) | T |
| Samsung Galaxy Tab A9+ | [17 October 2023](https://en.wikipedia.org/wiki/Samsung_Galaxy_Tab_A9) | T |
| Infinix SMART 8 | [November 2023](https://www.gsmarena.com/infinix_smart_8_brings_90hz_refresh_rate_and_5000_mah_battery_-news-60529.php) | G, later |
| Samsung Galaxy S24 Ultra | [31 January 2024](https://en.wikipedia.org/wiki/Samsung_Galaxy_S24) | T |
| Samsung Galaxy S24 | [31 January 2024](https://en.wikipedia.org/wiki/Samsung_Galaxy_S24) | T |
| Galaxy A35 5G | [15 March 2024](https://en.wikipedia.org/wiki/Samsung_Galaxy_A35_5G) | G, later |
| Galaxy A55 5G | [15 March 2024](https://en.wikipedia.org/wiki/Samsung_Galaxy_A55_5G) | G, later |
| Galaxy A06 | [22 August 2024](https://en.wikipedia.org/wiki/Samsung_Galaxy_A06) | G, later |
| Google Pixel 9 | [22 August 2024](https://en.wikipedia.org/wiki/Pixel_9) | T |
| Galaxy A16 | [November 2024](https://news.samsung.com/be_fr/samsung-presente-la-serie-galaxy-a16-composee-de-deux-nouveaux-appareils) | G, later |
| Samsung Galaxy S25 | [7 February 2025](https://en.wikipedia.org/wiki/Samsung_Galaxy_S25) | T |
| Galaxy A36 5G | [March 2025](https://news.samsung.com/uk/samsung-galaxy-a56-5g-galaxy-a36-5g-and-galaxy-a26-5g-are-now-available-worldwide) | G, later |
| realme P3 5G | [19 March 2025](https://www.businesstoday.in/technology/news/story/realme-p3-to-cost-rs16999-in-india-launch-on-19-march-alongside-p3-ultra-and-buds-air-7-468169-2025-03-17) | T |
| Google Pixel 10 | [28 August 2025](https://en.wikipedia.org/wiki/Pixel_10) | T |
| Google Pixel 11 | [20 August 2026](https://en.wikipedia.org/wiki/Pixel_11) | T |
<!-- outside date -->

The list has 21 phones of TestMu AI, and Google's labs add 7 later. TestMu AI gives 19 of the 21 now. TestMu AI does not have the Galaxy Tab
S10 Plus and the Huawei Nova 11 SE, which the first round used, so both are out. No phone of the list has
the Mali-G720 of that tablet now. The Oppo A96 has the Adreno 610 of the Nova 11 SE.

In the first round 12 phones ran on BrowserStack and 7 on TestMu AI, and none passed the whole list. The
results stay under the service that gave them. The phones that ran on BrowserStack count as not run until
they run on TestMu AI. The HONOR X9a 5G, the Redmi Note 13 Pro, the realme P3 5G and the Huawei P50 Pro
have not run the list.

**The round cannot pass yet, for two known reasons:**

- The Galaxy S24 draws Creek wrong, because of a fault in its driver. Its kept picture differs from the
  Pixel 9's in 0.393% of pixels and is over the limits in 128 tiles. The owner chose a repair in the
  engine. The row cannot pass before that repair, and its limits stay.
- No phone passed the memory line and the frame rate line with Creek
  ([round 1](../../bench/native-h2/phones/results/round-1-table.md) and
  [round 2](../../bench/native-h2/phones/results/round-2-table.md)).

The web firewall of TestMu AI refuses most of our app files. TestMu AI fetches them from a link instead
([the runner](../native-port.md#the-runner)). If it stops taking our app, no run of the native build on a
rented phone is left.

**Every phone of the list stays in the count.** Three results stand beside pass and fail: the service never
had the phone free, the service refused the app, or the app does not install or start. The last one is a
failure of the app. While one of the 21 phones has not passed, the table gives no share and names the
open classes. The exceptions are the HONOR and the realme phone, as [above](#what-the-90-counts).

These classes stay thin in the first round:

- **Cheap Xiaomi phones.** Xiaomi holds 16.03%, and the set has one phone of it, the Redmi Note 13 Pro.
  It has an Adreno 710, which is no GPU of the cheapest phones. TestMu AI gives its other cheap ones, such
  as the Redmi 9A and Note 8, for use by hand only. Google has only
  the Xiaomi 14.
- **Infinix and Tecno**, which hold 8.93%, have no phone.
- **Honor and realme**, which hold 10.11%, have no phone that TestMu AI gives now.
- **Huawei**, which holds 2.11%, has one phone, the P50 Pro, and it is older than 5 years.
- **GPUs with no phone**: Mali-G57, Mali-G68, Mali-G720 and Xclipse 530.
- **GPUs of the years between**: Mali-G610 and G615, and Adreno 730 when the Galaxy S22 is the
  model with Xclipse.

Cheap phones count by their weight. AppBrain's
[20 most used models](https://www.appbrain.com/stats/top-android-phones) hold 12.5% of devices. Most are
cheap phones with Mali-G52, Mali-G57 or PowerVR GE8320, such as the Galaxy A12, the Galaxy A16 and the
Redmi A5. So 10 of the 21 phones have a target of 30 frames a second.
<!-- outside date -->

The old cheap PowerVR phones offer textures of 4,096 pixels at most, so they draw in WebGPU's
compatibility mode. Whether the picture matches is open until a phone runs.

No source with a stated method was found for the share of each GPU family.

### Services

Each row comes from the service's own pages. Google's labs have run nothing.

| Service | Round | What it adds | Price | How a test reaches the phone |
| --- | --- | --- | --- | --- |
| [TestMu AI](https://www.testmuai.com/list-of-real-devices/), once LambdaTest | First | Samsung, Google, Xiaomi, vivo, Oppo, OnePlus, Motorola and one Huawei phone | [A paid plan](https://www.testmuai.com/pricing/) for one phone at a time, for apps and web pages together | Appium and the device log |
| Google's [Developer Device Platform](https://docs.cloud.google.com/developer-device-platform/device-catalog) | Later | Infinix and Tecno, and more cheap Galaxy A and Motorola phones | [15 cents a minute for streaming and 8.3 cents for automatic tests, and 20 cents for both from April 2027](https://cloud.google.com/products/developer-device-platform). 30 streaming minutes a month are free | Streaming gives ADB. An automatic test alone does not |
<!-- outside date -->

Google's model list is public. It has 241 real phones and tablets, and none from vivo, Honor, Huawei or
Redmi. The platform replaces Firebase Test Lab, which
[closes on 2027-09-30](https://firebase.google.com/docs/test-lab/migrate-faq), and it needs a billing
account. [Android Device Streaming](https://developer.android.com/studio/run/android-device-streaming)
stays. AWS Device Farm shows its list only after sign-in, and costs 17 cents a minute.
<!-- outside date -->

## Look

Every option draws the same pictures. The choice is only where they are checked.

## Decision

Count classes of phone: the GPU family and the age of its driver, the Android version, the memory size
and the brand. These decide whether a game runs. The options rejected are three:

- **A list of models that adds up to 90%.** Thousands of models share the market, so no list that a
  team can run gets there.
- **The phones of BrowserStack.** It has none from three brands that hold about 35% of Android phones, and
  few cheap ones. A second service for its other phones costs a second plan, and TestMu AI has almost all
  of them.
- **The milestone phones only.** Nearly all of them are expensive phones, and cheap phones with little
  memory are the likeliest to fail.

Huawei's newer phones run HarmonyOS without Android apps, so an Android build cannot run there. They
are outside this rule.

The runs use TestMu AI alone, as the owner decided. Google's labs follow as a later step, for Infinix,
Tecno and more cheap phones. The table of classes marks those phones as later. The runner's table names
them as not run, and never counts them as passed.

One module of the runner holds all that it knows of the service, so a change of service changes no rule.

## Cost of one round

One round takes each phone through the pass list once. It has two long runs of 10 minutes, because a
frame rate needs two good sessions. In the first round a phone took 37 minutes on TestMu AI and 31 on
BrowserStack, with the opening and the wait for the log.

TestMu AI gives one phone at a time, and app runs and web runs share it. So everything comes one after the
other:

| Part | Hours, about |
| --- | ---: |
| The pass list on 21 phones | 12 |
| The picture from each phone's own Chrome | 1.5 |
| The web pages on a Pixel 9, a Galaxy S25, an iPhone and an iPad. The Pixel 9 alone takes about 49 minutes | 2.5 |
| **The whole round** | **16** |

Without the two phones that TestMu AI does not give now, the round is about 1.5 hours shorter. Busy phones
and repeats come on top. So a round takes two nights, or one phone for 16 hours without a
break. Google's 7 phones add about 6 hours later, and 48 dollars for streaming after the free minutes.

TestMu AI also gives Chrome with WebGPU on its phones. It has the full mode on the Redmi Note 13 Pro,
and the compatibility mode on the Moto G54 5G. The versions of Chrome differ between phones, so each
picture's record holds its version.

So one paid month of TestMu AI is enough for a round, and for several repeats.

## Consequences

The app asks Android for Vulkan 1.1 before it starts, by the feature that the store filters by, and shows a
text on a device that does not declare it. Two questions stood behind this rule:

- **Does the declared version follow the driver?** Yes. It is a line in a file of the maker. Android's
  compatibility test suite compares it with the version that the driver gives, and fails the device when
  they differ. The loader's own version is not part of it, so Android 12 changes nothing here. The suite
  skips a device that has only a software renderer.
- **Does a device declare less than 1.1 and still draw?** We know of none. A device with Google Play passed
  the suite, and the store hides the app from it anyway. A Huawei phone or a system that its owner built can
  be wrong. Such a device shows the text, and its log names the model after `NULL3D_START_FAILED`. Each
  rented phone of a round gives this answer for its model.

[Phones for a release](../native-port.md#phones-for-a-release) holds the pass list and the order of the
work. Milestone A5 needs the whole set to pass, Google's phones among them. The wide run starts when the
Android features are complete, and the iOS work starts after it.
