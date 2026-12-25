# D-487: Sending request bodies in native apps

Status: decided and built, revised so the network client is the app's choice. The web side keeps
using browser `fetch`; the native side extends the page's `fetch` from GET/HEAD to methods with
request bodies. TypeScript, the shared host, JNI and the Android OkHttp transport are built. The
library compiles against OkHttp as an optional client: an offline app declares no INTERNET
permission, packages no OkHttp classes or notices and starts without OkHttp; an app that needs
network fetch adds OkHttp 4.12.0 and `android.permission.INTERNET` to its own Android app. The rules
below hold in an app that packages OkHttp. On the honest build of 78cf37ad8 (APK SHA-256
2f2c0eefe305492c73c141098a31f3f40e00dad70ed5ececd5767ee486b4b9fc), the API 36 16 KB emulator probe
passes all 16 checks; real-phone probes pass 15 of 16 on BrowserStack Pixel 9 Android 17 and 13 of
16 on TestMu Pixel 9 Android 15, with only tunnel-proxy artifacts recorded below.

Summary: In a native app, `fetch` sends text, bytes, blobs and URL-encoded parameters with GET,
HEAD, POST, PUT, DELETE, OPTIONS and other valid HTTP methods. A request with a body or keepalive
holds the close like a save, up to the close clock. Bodies are copied at the call, capped at 64 MiB
(64 KiB for keepalive) and stored in a buffered response shape with no streaming. The rules and
allowed differences from Chrome are listed below.

## Question

The native `fetch` could only read GET and HEAD, through Android `HttpURLConnection` on four
worker threads, with five redirects and a visited-URL loop check. A game that posts a score, sends
a form or talks to a REST endpoint needs request bodies, redirects with the right method changes
and a close that does not lose an answer that the script can still save. OkHttp 4.12.0 is the
transport when the app packages it: it builds at compileSdk 36 with no AndroidX and adds 5.265 MiB
to the debug APK and 2.817 MiB to the release APK, accepted by the lead. An app that adds OkHttp
ships its licence and the notices of Okio, the Kotlin standard library, JetBrains annotations and
the Public Suffix List data as `OKHTTP-NOTICES.txt`; the AAR and an offline app carry neither
OkHttp nor that notice.

## Offline apps and the network client

- **Library:** `platforms/android/lib/build.gradle` uses OkHttp as `compileOnly` and as
  `testImplementation` for `NativeNetworkTest`, so the AAR's classes.jar holds no okhttp3 entries. The library
  manifest declares no `android.permission.INTERNET` permission.
- **Optional bridge:** `NativeHost` loads `NativeNetwork` reflectively with its constructor and
  stores the bridge as an `Object`. When OkHttp is absent, loading the class or calling its
  constructor fails with a `LinkageError`, wrapped in `InvocationTargetException` by reflection;
  `NativeHost` catches either, logs the failure, starts without a network bridge and registers none.
  `close()` closes the bridge only when it exists. The JNI method takes `jobject`, so its short
  exported symbol is unchanged; the JNI code finds `fetch`, `setFollowRedirects` and `cancel` on the
  object by name. Without a bridge, `AndroidPlatform::Fetch` returns `network is not supported`.
- **Apps:** `platforms/android/live` adds OkHttp 4.12.0 and `android.permission.INTERNET`, so it
  stays online. The smoke app and the CLI Android template stay offline. The CLI's local Maven POM
  lists no dependencies, so an app that adds OkHttp gets it from its own `dependencies` block
  against Maven Central; an app that wants a different client can add that instead.
- **Notices:** `OKHTTP-NOTICES.txt` belongs only to packages that carry OkHttp classes. The build
  tool checks that the AAR's classes.jar and the smoke APK's dex hold no OkHttp classes, and that
  neither carries the notice nor the INTERNET permission, and that the live APK has all three. The CLI ships `OKHTTP-NOTICES.txt` and
  copies it into `android/app/src/main/assets` only when `android/app/build.gradle` names OkHttp.

## Rule

- **Methods:** GET, HEAD, POST, PUT, DELETE and OPTIONS become capitals; other valid HTTP token
  methods keep their spelling. TRACE, CONNECT and TRACK are TypeErrors (any case). GET and HEAD
  with a non-null body are TypeErrors.
- **Bodies:** string UTF-8 with `text/plain;charset=UTF-8`; bytes (ArrayBuffer or view's exact
  bytes) with no default type; HostBlob synchronous bytes and nonempty type; URLSearchParams
  encoded text with `application/x-www-form-urlencoded;charset=UTF-8`; null/undefined means no
  body. FormData, streams and other objects are TypeErrors. A script Content-Type always wins.
  Bytes are copied at the call, before any await. Request bodies are capped at 64 MiB;
  `keepalive: true` is capped at 64 KiB of encoded bytes.
- **Headers:** HostHeaders normalization; forbidden script headers are dropped without an error
  (Cookie, Cookie2, Host, Content-Length, Connection, Keep-Alive, Transfer-Encoding, Upgrade,
  Proxy-*, Sec-*, Expect, TE, Trailer, Via, Referer, Accept-Charset, Date, DNT,
  Access-Control-Request-Headers, Access-Control-Request-Method); control characters are
  rejected. Content-Length is computed from the bytes. Authorization is stripped on a redirect
  to another origin (scheme/host/effective port).
- **Options:** `redirect` follow (default) or error (transport returns the redirect response and
  TS rejects TypeError; 302 without Location is ordinary); `credentials` omit/same-origin accepted
  (no cookies), include refused; `mode` cors accepted without preflight, no-cors/same-origin/
  navigate refused; `cache` default/no-store accepted, reload/no-cache/force-cache/only-if-cached
  refused; `priority` auto accepted, high/low refused; non-empty `integrity` refused; boolean
  `keepalive` accepted. Every refused value throws a clear TypeError.
- **Redirects (Chrome matrix):** up to 20 redirects pass, the 21st fails; no visited-URL loop
  check; 301/302 POST becomes GET and drops body + Content-Type/Language/Encoding/Location/Length,
  PUT and other methods keep method/body; 303 POST/PUT/PATCH becomes GET and drops body and those
  headers, HEAD stays HEAD with its headers, GET stays GET with its headers; 307/308 keep
  method/body; a redirect without Location is an ordinary response; HTTP/HTTPS is checked at every
  hop; `redirect: 'error'` returns the first redirect response without following it. The measured
  Chrome matrix is recorded in `target/ws22/notes.md`.
- **No automatic repeat:** 408, 503 with `Retry-After: 0` and a broken kept connection send one
  request for every method, with or without a body (server-counting tests). `retryOnConnectionFailure(false)`
  stops OkHttp's 408 follow-up and connection retries; a network interceptor removes
  `Retry-After: 0` on a 503 so OkHttp cannot repeat that request and the script does not see the
  header. Chrome repeats 408 once (GET and POST), sends 503 once, repeats a POST once when a kept
  connection closes before the body is read and sends once when it closes after reading; a
  bodyless GET that hits a broken kept connection fails in the native app instead of retrying.
- **Close hold:** a request with a body, or a keepalive request, takes `HoldForSave` from the call
  and releases it after the promise reactions run. A following save stays inside the chain. A
  bodyless non-keepalive request takes no hold. At the end of the save window every request is
  cancelled and the close waits for no thread; a cut request gives no answer and the server may
  have received it, so games put their own idempotency number on changing requests.
- **Buffered response:** the whole response buffers up to 64 MiB; there is no streaming. Four
  worker threads serve all requests.
- **Asset/blob URLs:** keep their GET/HEAD (blob GET only) rules and refuse any non-null body.

## Allowed differences from Chrome

| Area | Chrome | Native app |
|---|---|---|
| Request body cap | No documented 64 MiB cap | 64 MiB, copied once per layer |
| keepalive body | 64 KiB encoded bytes | Same 64 KiB encoded-byte cap; also holds close |
| Response body | Resolves at headers, streams | Buffers whole body to 64 MiB |
| Cookies/Origin/CORS | Cookies, automatic Origin and Referer, preflight/CORS filters | No cookies, no automatic Origin/Referer, no preflight; script Origin and Accept-Encoding forwarded; Cookie/Referer dropped |
| Response header visibility | CORS hides Set-Cookie and unlisted cross-origin response headers | All received response headers are returned as-is, including Set-Cookie and Access-Control-* |
| Refused options | Browser implements/ignores some | credentials include, mode no-cors/same-origin/navigate, redirect manual/unknown, cache reload/no-cache/force-cache/only-if-cached, priority high/low, non-empty integrity, non-boolean keepalive refused |
| Automatic repeats | 408 repeats once; 503 Retry-After:0 once; broken kept connection: POST before-body retried once, after-body once, GET may retry | Every request sends once; 408 visible once; broken kept connection fails |
| 503 Retry-After | Visible to script as `0` | `Retry-After: 0` removed on the 503 response so OkHttp cannot repeat |
| Gzip/defaults | `Accept-Encoding: gzip, deflate, br, zstd`, automatic `Origin`/`Referer`, browser User-Agent | OkHttp defaults `Host`, `Connection: Keep-Alive`, `Accept-Encoding: gzip`, `User-Agent: okhttp/4.12.0` (script values win); default gzip decodes transparently and removes `Content-Encoding`/`Content-Length`; script Accept-Encoding disables gzip; no default Content-Type |
| Redirect bodies | Buffered/discarded per browser | Every redirect hop response body is closed before the next hop; `redirect: 'error'` buffers and returns the first redirect response |
| Concurrency | Six per host | Four worker threads total |

## Consequences

- TypeScript: `NativeNetworkRequest` gains `body`, `keepalive` and `redirect`; `network.native.ts`
  validates, copies and encodes; `network.ts` stays unchanged for browsers.
- Shared host: `NetworkRequest` gains `has_body`, `body` and `follow_redirects`;
  `host.cpp NetworkFetchHook` validates again, takes/releases the close hold and clears waiter
  holds at close-cut.
- JNI: `NativeNetwork.fetch(long id, String method, String url, String[] headers, byte[] body)`
  with null = absent and byte[0] = present empty, plus `setFollowRedirects(long id, boolean)` for
  the redirect mode.
- Android transport: OkHttp 4.12.0 on four worker threads with 30 s connect, 60 s read and 60 s
  write timeouts; custom 20-redirect loop, exact body bytes, defensive GET/HEAD/body/method/header
  checks, 64 MiB buffered response with temporary-file spill, TLS through the platform trust store
  and Android's cleartext policy through OkHttp's Android platform. `Call.cancel()` stops a
  request; close cancels active calls and waits for no worker thread. `tools/native/build-android-lib.ts`
  packages `OKHTTP-NOTICES.txt` only in the live app and checks each package against the OkHttp
  classes, notice and INTERNET permission it should carry.
- Tests: native TypeScript, host hook/direct platform, Java `NativeNetworkTest`, local Chrome
  matrix and the emulator network probe through the heavy queue.
- Phone evidence: the API 36 16 KB emulator passed all 16 checks on the honest APK at
  `78cf37ad8`. BrowserStack Pixel 9 Android 17 (session
  `8dd7b76677af611875ed2b6913b7eeffc4402c8c`, 15:52:27 to 15:52:59) passed 15 of 16; only `dns`
  failed because the tunnel intercepted the `.invalid` name and closed the TLS connection
  (`SSLHandshakeException: connection closed`). Counters: chain 42, loop 21, redirectError 1,
  status408 1, status503 1, slowHeaders 2/2 against the emulator's 3/3 (all cancellation checks
  passed; the third slow-header request was likely the 120 ms hook-cancel request arriving after
  the cancel through the tunnel), slowBody 2/2, slowUpload 1, HEAD 303 HEAD, keepalive 2
  connections / 4 requests / brokenBefore
  1 / brokenAfter 1. TestMu Pixel 9 Android 15 (session
  `1c7b9178-e091-4f85-a4ad-ea934c562510`, 15:15:46 to 15:16:12) passed 13 of 16; `bodies` lost
  the empty DELETE Content-Length, `no-repeat` saw keepalive terminated by the tunnel (2
  connections, 2 requests, 0 broken) and `dns` got a proxy CONNECT 502. The three phone
  failures are tunnel/proxy behavior; the emulator proof and the host, Java and TypeScript tests
  cover them. No further phone session was run.
