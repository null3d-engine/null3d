#import "AppDelegate.h"

#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIKit.h>

#import "H2DawnRenderer.h"

static const NSInteger kFrameLimit = 120;

@interface SceneDelegate : UIResponder <UIWindowSceneDelegate>
@property (nonatomic, strong) UIWindow *window;
@end

@interface MetalView : UIView
@property (nonatomic, readonly) CAMetalLayer *metalLayer;
@end

@implementation MetalView

+ (Class)layerClass {
  return [CAMetalLayer class];
}

- (CAMetalLayer *)metalLayer {
  return (CAMetalLayer *)self.layer;
}

- (instancetype)initWithFrame:(CGRect)frame {
  self = [super initWithFrame:frame];
  if (self) {
    self.opaque = YES;
    self.backgroundColor = [UIColor blackColor];
    self.contentScaleFactor = UIScreen.mainScreen.scale;
    CAMetalLayer *layer = self.metalLayer;
    layer.device = MTLCreateSystemDefaultDevice();
    layer.pixelFormat = MTLPixelFormatBGRA8Unorm;
    layer.framebufferOnly = NO;
    layer.opaque = YES;
  }
  return self;
}

- (void)layoutSubviews {
  [super layoutSubviews];
  CGFloat scale = UIScreen.mainScreen.scale;
  self.contentScaleFactor = scale;
  self.metalLayer.frame = self.bounds;
  self.metalLayer.contentsScale = scale;
  self.metalLayer.drawableSize = CGSizeMake(self.bounds.size.width * scale,
                                            self.bounds.size.height * scale);
}

@end

@interface TriangleViewController : UIViewController
@end

@implementation TriangleViewController {
  MetalView *_metalView;
  H2DawnRenderer *_renderer;
  CADisplayLink *_displayLink;
  NSInteger _frame;
  UITextView *_resultView;
  id _logObserver;
}

- (void)viewDidLoad {
  [super viewDidLoad];
  self.view.backgroundColor = [UIColor blackColor];
  _metalView = [[MetalView alloc] initWithFrame:self.view.bounds];
  _metalView.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  [self.view addSubview:_metalView];

  _resultView = [[UITextView alloc] initWithFrame:CGRectZero];
  _resultView.editable = NO;
  _resultView.selectable = NO;
  _resultView.backgroundColor = [UIColor colorWithWhite:0.0 alpha:0.72];
  _resultView.textColor = [UIColor whiteColor];
  _resultView.font = [UIFont monospacedSystemFontOfSize:9 weight:UIFontWeightRegular];
  _resultView.textContainerInset = UIEdgeInsetsMake(6, 6, 6, 6);
  _resultView.accessibilityIdentifier = @"h2decode.result";
  _resultView.translatesAutoresizingMaskIntoConstraints = NO;
  [self.view addSubview:_resultView];
  [NSLayoutConstraint activateConstraints:@[
    [_resultView.leadingAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.leadingAnchor],
    [_resultView.trailingAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.trailingAnchor],
    [_resultView.bottomAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.bottomAnchor],
    [_resultView.heightAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.heightAnchor
                                          multiplier:0.55]
  ]];
  __weak TriangleViewController *weakSelf = self;
  _logObserver = [[NSNotificationCenter defaultCenter]
      addObserverForName:@"H2DawnLogLine"
                  object:nil
                   queue:[NSOperationQueue mainQueue]
              usingBlock:^(NSNotification *note) {
                NSString *line = (NSString *)note.object;
                if (![line isKindOfClass:[NSString class]]) return;
                if ([line hasPrefix:@"H2DECODE"] || [line hasPrefix:@"H2SPIKE_SUMMARY"] ||
                    [line hasPrefix:@"H2SPIKE_ERROR"]) {
                  [weakSelf appendResultLine:line];
                }
              }];
}

- (void)appendResultLine:(NSString *)line {
  NSString *text = _resultView.text.length > 0
                       ? [_resultView.text stringByAppendingFormat:@"\n%@", line]
                       : line;
  _resultView.text = text;
  NSRange end = NSMakeRange(_resultView.text.length, 0);
  [_resultView scrollRangeToVisible:end];
}

- (void)viewDidAppear:(BOOL)animated {
  [super viewDidAppear:animated];
  if (_renderer != nil) {
    return;
  }
  [_metalView layoutIfNeeded];
  _renderer = [[H2DawnRenderer alloc] init];
  NSError *error = nil;
  if (![_renderer startWithLayer:_metalView.metalLayer error:&error]) {
    UILabel *label = [[UILabel alloc] initWithFrame:self.view.bounds];
    label.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    label.backgroundColor = [UIColor colorWithRed:0.35 green:0.02 blue:0.02 alpha:1.0];
    label.textColor = [UIColor whiteColor];
    label.textAlignment = NSTextAlignmentCenter;
    label.numberOfLines = 0;
    label.text = error.localizedDescription ?: @"Dawn setup failed";
    [self.view addSubview:label];
    [_renderer writeSummary];
    return;
  }
  _displayLink = [CADisplayLink displayLinkWithTarget:self selector:@selector(tick)];
  [_displayLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
}

- (void)tick {
  if (_frame >= kFrameLimit) {
    return;
  }
  [_renderer runJavaScriptFrame];
  _frame += 1;
  if (_frame == kFrameLimit) {
    [_renderer writeSummary];
    [_renderer runDecodeBenchmark];
    [_displayLink invalidate];
    _displayLink = nil;
  }
}

- (void)dealloc {
  [_displayLink invalidate];
  if (_logObserver != nil) {
    [[NSNotificationCenter defaultCenter] removeObserver:_logObserver];
  }
}

@end

@implementation SceneDelegate

- (void)scene:(UIScene *)scene
    willConnectToSession:(UISceneSession *)session
                 options:(UISceneConnectionOptions *)connectionOptions {
  UIWindowScene *windowScene = (UIWindowScene *)scene;
  self.window = [[UIWindow alloc] initWithWindowScene:windowScene];
  self.window.rootViewController = [[TriangleViewController alloc] init];
  [self.window makeKeyAndVisible];
}

@end

@implementation AppDelegate

- (UISceneConfiguration *)application:(UIApplication *)application
    configurationForConnectingSceneSession:(UISceneSession *)connectingSceneSession
                                   options:(UISceneConnectionOptions *)options {
  UISceneConfiguration *configuration =
      [[UISceneConfiguration alloc] initWithName:@"Default Configuration"
                                     sessionRole:connectingSceneSession.role];
  configuration.delegateClass = [SceneDelegate class];
  return configuration;
}

@end
