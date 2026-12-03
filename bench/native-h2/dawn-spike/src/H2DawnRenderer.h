#import <Foundation/Foundation.h>
#import <QuartzCore/QuartzCore.h>

NS_ASSUME_NONNULL_BEGIN

/// Owns the Dawn device and a JavaScriptCore context. The JavaScript context
/// receives one native function, and each frame is drawn only when JavaScript
/// calls it.
@interface H2DawnRenderer : NSObject

/// Creates the instance, surface, adapter, device, pipeline and JavaScript
/// context. Returns NO and fills `error` when setup fails.
- (BOOL)startWithLayer:(CAMetalLayer *)layer error:(NSError **)error;

/// Evaluates the JavaScript frame entry point. The draw happens inside the
/// native callback that the script calls.
- (void)runJavaScriptFrame;

/// Writes the final counters to the evidence file and log.
- (void)writeSummary;

/// Replays the captured steady frame through the packed decoder and logs its
/// cost, field counts and resource coverage. Runs after the triangle frames.
- (void)runDecodeBenchmark;

@property (nonatomic, readonly) NSInteger drawnFrames;
@property (nonatomic, readonly) NSInteger javaScriptCalls;

@end

NS_ASSUME_NONNULL_END
