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
}

- (void)viewDidLoad {
  [super viewDidLoad];
  self.view.backgroundColor = [UIColor blackColor];
  _metalView = [[MetalView alloc] initWithFrame:self.view.bounds];
  _metalView.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  [self.view addSubview:_metalView];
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
