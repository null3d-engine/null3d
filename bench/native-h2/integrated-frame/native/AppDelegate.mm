#import "AppDelegate.h"

#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIKit.h>

#import "H2IntegratedHost.h"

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
  self.metalLayer.drawableSize =
      CGSizeMake(self.bounds.size.width * scale, self.bounds.size.height * scale);
}

@end

@interface IntegratedViewController : UIViewController
@end

@implementation IntegratedViewController {
  MetalView *_metalView;
  H2IntegratedHost *_host;
  UILabel *_status;
}

- (void)viewDidLoad {
  [super viewDidLoad];
  self.view.backgroundColor = [UIColor blackColor];
  _metalView = [[MetalView alloc] initWithFrame:self.view.bounds];
  _metalView.autoresizingMask =
      UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
  [self.view addSubview:_metalView];

  _status = [[UILabel alloc] initWithFrame:CGRectZero];
  _status.textColor = [UIColor whiteColor];
  _status.backgroundColor = [UIColor colorWithWhite:0.0 alpha:0.7];
  _status.font = [UIFont monospacedSystemFontOfSize:11 weight:UIFontWeightRegular];
  _status.numberOfLines = 0;
  _status.textAlignment = NSTextAlignmentLeft;
  _status.translatesAutoresizingMaskIntoConstraints = NO;
  [self.view addSubview:_status];
  [NSLayoutConstraint activateConstraints:@[
    [_status.leadingAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.leadingAnchor],
    [_status.trailingAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.trailingAnchor],
    [_status.bottomAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.bottomAnchor],
    [_status.heightAnchor constraintEqualToAnchor:self.view.safeAreaLayoutGuide.heightAnchor
                                      multiplier:0.5]
  ]];
}

- (void)viewDidAppear:(BOOL)animated {
  [super viewDidAppear:animated];
  if (_host != nil) {
    return;
  }
  [_metalView layoutIfNeeded];
  _host = [[H2IntegratedHost alloc] init];
  NSError *error = nil;
  if (![_host startWithLayer:_metalView.metalLayer error:&error]) {
    _status.text = error.localizedDescription ?: @"Dawn setup failed";
    [_host writeSummary];
    return;
  }
  _status.text = @"running integrated frame";
  __weak IntegratedViewController *weakSelf = self;
  _host.completion = ^(BOOL ok, NSError *runError) {
    IntegratedViewController *strongSelf = weakSelf;
    if (strongSelf == nil) return;
    strongSelf->_status.text = ok ? @"integrated frame complete"
                                  : (runError.localizedDescription ?: @"run failed");
  };
  // Let the window settle before the setup. The host then advances one frame per run-loop tick.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, static_cast<int64_t>(0.2 * NSEC_PER_SEC)),
                 dispatch_get_main_queue(), ^{
                   NSError *runError = nil;
                   if (![self->_host runBenchmark:&runError]) {
                     self->_status.text =
                         runError.localizedDescription ?: @"run failed to start";
                     [self->_host writeSummary];
                   }
                 });
}

@end

@implementation SceneDelegate

- (void)scene:(UIScene *)scene
    willConnectToSession:(UISceneSession *)session
                 options:(UISceneConnectionOptions *)connectionOptions {
  UIWindowScene *windowScene = (UIWindowScene *)scene;
  self.window = [[UIWindow alloc] initWithWindowScene:windowScene];
  self.window.rootViewController = [[IntegratedViewController alloc] init];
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
