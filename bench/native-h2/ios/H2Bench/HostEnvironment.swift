import Foundation
import JavaScriptCore

/// The browser globals that both benchmark bundles expect. The console writes to the system log;
/// the clock is monotonic and reads in milliseconds.
enum HostEnvironment {
    static func inject(into context: JSContext) {
        let log: @convention(block) (String) -> Void = { message in
            NSLog("H2JSLOG: %@", message)
        }
        context.setObject(log, forKeyedSubscript: "__h2Log" as NSString)

        let now: @convention(block) () -> Double = {
            Double(DispatchTime.now().uptimeNanoseconds) / 1_000_000.0
        }
        context.setObject(now, forKeyedSubscript: "__h2Now" as NSString)

        context.evaluateScript(prelude)
        if let exception = context.exception {
            NSLog("H2HOSTEXCEPTION: %@", exception.toString() ?? "unknown")
        }
    }

    private static let prelude = """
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
