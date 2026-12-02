#import <Foundation/Foundation.h>
#import <QuartzCore/QuartzCore.h>

NS_ASSUME_NONNULL_BEGIN

/// Owns the Dawn device, the packed decoder and a JavaScriptCore context. It evaluates the
/// integrated-frame bundle, installs the bridge callbacks the bundle calls, and writes the result.
@interface H2IntegratedHost : NSObject

/// Creates the instance, surface, adapter, device, decoder and JavaScript context.
- (BOOL)startWithLayer:(CAMetalLayer *)layer error:(NSError **)error;

/// Evaluates the bundle's run entry and writes its result to the documents folder.
- (BOOL)runBenchmark:(NSError **)error;

/// Writes the final counters to the evidence file and log.
- (void)writeSummary;

@end

NS_ASSUME_NONNULL_END
