import Foundation
import JavaScriptCore

struct BenchmarkResult {
    /// The benchmark's own object, as JSON. It holds both modes: js and nativeHook.
    let fullJSON: String
    /// A summary that fits one log entry and one screen.
    let summaryJSON: String
}

struct BenchmarkOptions {
    var warmupFrames: Int = 30
    var measuredFrames: Int = 300
    var repeats: Int = 3
    var runtimeName: String = "javascriptcore-ios"
}

enum BenchmarkError: LocalizedError {
    case missingScript
    case unreadableScript(String)
    case contextUnavailable
    case scriptFailed(String)
    case entryMissing
    case invocationFailed(String)
    case emptyResult

    var errorDescription: String? {
        switch self {
        case .missingScript:
            return "replay-bench.js is not in the app bundle"
        case .unreadableScript(let detail):
            return "could not read replay-bench.js: \(detail)"
        case .contextUnavailable:
            return "could not create a JavaScriptCore context"
        case .scriptFailed(let detail):
            return "the benchmark script threw: \(detail)"
        case .entryMissing:
            return "the benchmark script did not define its entry point"
        case .invocationFailed(let detail):
            return "the benchmark entry threw: \(detail)"
        case .emptyResult:
            return "the benchmark entry returned no JSON"
        }
    }
}

/// Runs both benchmark modes in one JavaScriptCore context on a background
/// thread: the replay alone, then the replay with a native call at every mock
/// GPU method. The difference is the JavaScript-to-native binding cost.
final class BenchmarkRunner {
    static let resultPrefix = "H2RESULT:"

    func run(options: BenchmarkOptions = BenchmarkOptions(),
             completion: @escaping (Result<BenchmarkResult, BenchmarkError>) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let result = self.runSynchronously(options: options)
            DispatchQueue.main.async { completion(result) }
        }
    }

    private func runSynchronously(options: BenchmarkOptions) -> Result<BenchmarkResult, BenchmarkError> {
        guard let url = Bundle.main.url(forResource: "replay-bench", withExtension: "js") else {
            return .failure(.missingScript)
        }
        let source: String
        do {
            source = try String(contentsOf: url, encoding: .utf8)
        } catch {
            return .failure(.unreadableScript(error.localizedDescription))
        }
        guard let context = JSContext() else {
            return .failure(.contextUnavailable)
        }

        var pendingException: String?
        context.exceptionHandler = { _, exception in
            pendingException = exception?.toString() ?? "unknown JavaScript exception"
        }
        injectHostObjects(into: context)

        context.evaluateScript(source, withSourceURL: url)
        if let pendingException {
            return .failure(.scriptFailed(pendingException))
        }

        guard let entry = context.objectForKeyedSubscript(Self.entryPointName),
              entry.hasProperty("runModesJSON") else {
            return .failure(.entryMissing)
        }

        pendingException = nil
        let invocation = context.evaluateScript(Self.invocationSource)
        guard let invocation else {
            return .failure(.entryMissing)
        }
        let value = invocation.call(withArguments: [
            options.warmupFrames,
            options.measuredFrames,
            options.repeats,
            options.runtimeName
        ])
        if let pendingException {
            return .failure(.invocationFailed(pendingException))
        }
        guard let json = value?.toString(), json != "undefined", !json.isEmpty else {
            return .failure(.emptyResult)
        }

        let summary = Self.compactModes(from: json)
        NSLog("%@ %@", Self.resultPrefix, summary)
        return .success(BenchmarkResult(fullJSON: json, summaryJSON: summary))
    }

    /// Keeps the figures that every result must carry, for both modes, in one
    /// object that fits one log entry and one screen read.
    private static func compactModes(from json: String) -> String {
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return String(json.prefix(900))
        }

        let keys = [
            "runtime", "frames", "warmup", "repeats", "samples",
            "medianMs", "p95Ms", "meanMs", "minMs", "maxMs",
            "native", "nativeCallsPerFrame", "nativeCallSink",
            "commandCount", "drawCallsPerFrame", "dispatchesPerFrame",
            "trianglesPerFrame", "instancesPerFrame", "skippedDrawsPerFrame"
        ]
        var summary: [String: Any] = [:]
        for mode in ["js", "nativeHook"] {
            guard let result = object[mode] as? [String: Any] else { continue }
            var compact: [String: Any] = [:]
            for key in keys {
                if let value = result[key] { compact[key] = value }
            }
            summary[mode] = compact
        }

        var encoded = (try? JSONSerialization.data(withJSONObject: summary))
            .flatMap { String(data: $0, encoding: .utf8) }
        if let value = encoded, value.utf8.count > 900 {
            // The sink proves the hook ran; the call count is the load figure.
            if var js = summary["js"] as? [String: Any],
               var native = summary["nativeHook"] as? [String: Any] {
                js.removeValue(forKey: "nativeCallSink")
                native.removeValue(forKey: "nativeCallSink")
                summary["js"] = js
                summary["nativeHook"] = native
            }
            encoded = (try? JSONSerialization.data(withJSONObject: summary))
                .flatMap { String(data: $0, encoding: .utf8) }
        }
        return encoded ?? String(json.prefix(900))
    }

    // MARK: - Script configuration

    private static let entryPointName = "Null3DReplayBench"

    /// Runs both modes from one call. The bundle runs the JS-only pass with the
    /// hook disabled and the native pass with it enabled.
    private static let invocationSource = """
    (function (warmupFrames, measuredFrames, repeats, runtimeName) {
        var api = globalThis.Null3DReplayBench;
        if (!api) {
            throw new Error("Null3DReplayBench is not defined");
        }
        if (typeof api.runModesJSON !== "function") {
            throw new Error("Null3DReplayBench has no runModesJSON function");
        }
        return api.runModesJSON({
            warmup: warmupFrames,
            frames: measuredFrames,
            repeats: repeats,
            runtime: runtimeName
        });
    })
    """

    private final class NativeCallCounter {
        private(set) var value = 0

        func next() -> Int32 {
            value &+= 1
            return Int32(truncatingIfNeeded: value)
        }
    }

    private func injectHostObjects(into context: JSContext) {
        let log: @convention(block) (String) -> Void = { message in
            NSLog("H2JSLOG: %@", message)
        }
        context.setObject(log, forKeyedSubscript: "__h2Log" as NSString)

        let now: @convention(block) () -> Double = {
            Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000.0
        }
        context.setObject(now, forKeyedSubscript: "__h2Now" as NSString)

        // The benchmark calls this once for every mock GPU method in the
        // native pass and adds the return value to its sink. It does no GPU
        // work; it only pays the JavaScript-to-native hop.
        let counter = NativeCallCounter()
        let nativeCall: @convention(block) (Int32, Int32, Int32, Int32) -> Int32 = { a, b, c, d in
            let next = counter.next()
            return a &+ b &+ c &+ d &+ next
        }
        context.setObject(nativeCall, forKeyedSubscript: "__h2NativeCall" as NSString)

        context.evaluateScript(Self.hostPrelude)
        if let exception = context.exception {
            NSLog("H2HOSTEXCEPTION: %@", exception.toString() ?? "unknown")
        }
    }

    /// JavaScriptCore has no browser globals. The benchmark uses a monotonic
    /// clock and a console, so both are provided here. `performance.now` reads
    /// the host clock in milliseconds with sub-microsecond resolution.
    private static let hostPrelude = """
    (function () {
        var join = function (args) {
            var parts = [];
            for (var i = 0; i < args.length; i++) {
                parts.push(String(args[i]));
            }
            return parts.join(" ");
        };
        globalThis.console = {
            log: function () { __h2Log(join(arguments)); },
            info: function () { __h2Log(join(arguments)); },
            warn: function () { __h2Log("WARN " + join(arguments)); },
            error: function () { __h2Log("ERROR " + join(arguments)); }
        };
        globalThis.print = console.log;

        if (typeof globalThis.performance === "undefined") {
            globalThis.performance = {};
        }
        globalThis.performance.now = function () { return __h2Now(); };
        globalThis.performance.timeOrigin = 0;

        if (typeof globalThis.global === "undefined") {
            globalThis.global = globalThis;
        }
        if (typeof globalThis.setTimeout === "undefined") {
            globalThis.setTimeout = function (fn) { fn(); return 0; };
            globalThis.clearTimeout = function () {};
        }
    })();
    """
}
