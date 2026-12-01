import Foundation
import JavaScriptCore

struct BenchmarkResult {
    /// The benchmark's own object, as JSON.
    let fullJSON: String
    /// A summary that fits one screen and one log entry.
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

/// Runs the replay benchmark in an in-process JavaScriptCore context on a
/// background thread. The context owns its script and is never shared.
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
              entry.hasProperty("run") || entry.hasProperty("runJSON") else {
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

        let summary = Self.compactResult(from: json)
        NSLog("%@ %@", Self.resultPrefix, summary)
        return .success(BenchmarkResult(fullJSON: json, summaryJSON: summary))
    }

    /// The full result is larger than one system-log entry, which is truncated
    /// near one kilobyte. This keeps the scalar figures, the per-repeat
    /// summaries and the per-frame counts, and drops the large maps.
    private static func compactResult(from json: String) -> String {
        guard let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return String(json.prefix(900))
        }

        var summary: [String: Any] = [:]
        for (key, value) in object {
            if value is [Any] || value is [String: Any] { continue }
            summary[key] = value
        }
        if let repeats = object["perRepeat"] as? [[String: Any]] {
            summary["perRepeat"] = repeats.map { entry in
                var compact: [String: Any] = [:]
                for key in ["medianMs", "p95Ms", "meanMs", "frames"] {
                    if let value = entry[key] { compact[key] = value }
                }
                return compact
            }
        }

        var encoded = (try? JSONSerialization.data(withJSONObject: summary))
            .flatMap { String(data: $0, encoding: .utf8) }
        if let value = encoded, value.utf8.count > 900 {
            summary.removeValue(forKey: "perRepeat")
            encoded = (try? JSONSerialization.data(withJSONObject: summary))
                .flatMap { String(data: $0, encoding: .utf8) }
        }
        return encoded ?? String(json.prefix(900))
    }

    // MARK: - Script configuration

    private static let entryPointName = "Null3DReplayBench"

    /// Calls the benchmark entry with one options object and returns the result
    /// as a JSON string. `runJSON` already returns a string; `run` returns an
    /// object that this wrapper serialises.
    private static let invocationSource = """
    (function (warmupFrames, measuredFrames, repeats, runtimeName) {
        var api = globalThis.Null3DReplayBench;
        if (!api) {
            throw new Error("Null3DReplayBench is not defined");
        }
        var options = {
            warmup: warmupFrames,
            frames: measuredFrames,
            repeats: repeats,
            runtime: runtimeName
        };
        if (typeof api.runJSON === "function") {
            return api.runJSON(options);
        }
        if (typeof api.run !== "function") {
            throw new Error("Null3DReplayBench has no run function");
        }
        var result = api.run(options);
        return typeof result === "string" ? result : JSON.stringify(result);
    })
    """

    private func injectHostObjects(into context: JSContext) {
        let log: @convention(block) (String) -> Void = { message in
            NSLog("H2JSLOG: %@", message)
        }
        context.setObject(log, forKeyedSubscript: "__h2Log" as NSString)

        let now: @convention(block) () -> Double = {
            Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000.0
        }
        context.setObject(now, forKeyedSubscript: "__h2Now" as NSString)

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
