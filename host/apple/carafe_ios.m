// Carafe Native iOS UIKit Shell (`host/apple/carafe_ios.m`)
//
// Thin UIKit host (`UIApplicationDelegate`, `CAMetalLayer`, `<UITextInput>` CJK IME,
// Safe Area insets, keyboard overlap height, `PHPickerViewController` + `UIDocumentPickerViewController`,
// dark mode, lifecycle events, edge-swipe forwarding, `UIPasteboard`, `UIApplication.openURL`) sharing
// 100% of the Metal 4-primitive shader, CoreText Glyph Atlas, `OP_IMAGE`, and `NSURLSession`
// core in `carafe_apple_core.h`.

#import "carafe_apple_core.h"
#import <PhotosUI/PhotosUI.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

@interface CarafeTextPos : UITextPosition
@property (nonatomic) NSInteger index;
+ (instancetype)pos:(NSInteger)idx;
@end
@implementation CarafeTextPos
+ (instancetype)pos:(NSInteger)idx { CarafeTextPos *p = [CarafeTextPos new]; p.index = idx; return p; }
- (BOOL)isEqual:(id)other {
    if (self == other) return YES;
    if (![other isKindOfClass:[CarafeTextPos class]]) return NO;
    return _index == ((CarafeTextPos *)other).index;
}
- (NSUInteger)hash { return (NSUInteger)_index; }
@end

@interface CarafeTextRng : UITextRange
@property (nonatomic) NSRange range;
+ (instancetype)rng:(NSRange)r;
@end
@implementation CarafeTextRng
+ (instancetype)rng:(NSRange)r { CarafeTextRng *tr = [CarafeTextRng new]; tr.range = r; return tr; }
- (UITextPosition *)start { return [CarafeTextPos pos:(NSInteger)_range.location]; }
- (UITextPosition *)end { return [CarafeTextPos pos:(NSInteger)(_range.location + _range.length)]; }
- (BOOL)isEmpty { return _range.length == 0; }
- (BOOL)isEqual:(id)other {
    if (self == other) return YES;
    if (![other isKindOfClass:[CarafeTextRng class]]) return NO;
    return NSEqualRanges(_range, ((CarafeTextRng *)other).range);
}
- (NSUInteger)hash { return _range.location ^ (_range.length << 16); }
@end

@interface CarafeTextSelectionRect : UITextSelectionRect
@property (nonatomic) CGRect rectValue;
@property (nonatomic) BOOL isStart;
@property (nonatomic) BOOL isEnd;
@end
@implementation CarafeTextSelectionRect
- (CGRect)rect { return _rectValue; }
- (NSWritingDirection)writingDirection { return NSWritingDirectionLeftToRight; }
- (BOOL)containsStart { return _isStart; }
- (BOOL)containsEnd { return _isEnd; }
- (BOOL)isVertical { return NO; }
@end

@class CarafeIOSView;

@interface CarafeStatusBarScrollView : UIScrollView
@property (nonatomic, weak) CarafeIOSView *contentView;
@end

@interface CarafeIOSView : UIView <UITextInput, UIScrollViewDelegate, UIEditMenuInteractionDelegate, UIDocumentPickerDelegate, PHPickerViewControllerDelegate> {
    CarafeMetalRenderer *_renderer;
    CADisplayLink *_displayLink;
    BOOL _needsFrame;
    BOOL _presentedScrollThisStep;
    int32_t _idleDisplayTicks;
    BOOL _inited;
    CGFloat _lastDpr;
    float _lastPacedHz;
    NSMutableString *_docText;
    NSRange _docSel;
    BOOL _imeBridgeActive;
    BOOL _imeFocused;
    int32_t _focusedInputId;
    int32_t _lastImeGen;
    NSInteger _uiKitMutationDepth;
    NSMutableString *_markedText;
    NSUInteger _markedOrigin;
    NSRange _markedSel;
    CGRect _imeCaretRect;
    UIReturnKeyType _returnKeyType;
    BOOL _floatingCursorActive;
    CGPoint _floatingStartPt;
    CGPoint _floatingCaretOrigin;
    int32_t _pickReqId;
    int32_t _pickMaxBytes;
    BOOL _pinchActive;
    UIEditMenuInteraction *_editMenuInteraction API_AVAILABLE(ios(16.0));
    BOOL _editMenuVisible;
    BOOL _editMenuDismissing;
    BOOL _pendingReopenEditMenu;
    int32_t _lastPresentedEditMenuGen;
    int32_t _lastEditMenuState;
    CGRect _editMenuTargetRect;
    CGPoint _touchStartPt;
}
@property (nonatomic, weak) id<UITextInputDelegate> inputDelegate;
@property (nonatomic, readonly) id<UITextInputTokenizer> tokenizer;
@property (nonatomic, copy) NSDictionary<NSAttributedStringKey, id> *markedTextStyle;
@property (nonatomic) UITextStorageDirection selectionAffinity;
- (UIViewController *)topPresentingVC;
- (void)redrawIfDirty:(BOOL)force;
- (int32_t)presentCompScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv;
- (int32_t)presentCompElasticScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv bands:(const float *)bands bandCount:(int32_t)bandCount tailDy:(float)tailDy;
- (void)wakeDisplayLink;
- (void)onDisplayLink:(CADisplayLink *)link;
- (void)syncSafeAreaAndTheme;
- (void)focusImeInputId:(int32_t)inputId rect:(CGRect)r enterKeyHint:(NSString *)hint;
- (void)blurIme;
- (void)syncImeFromSidraNotify:(BOOL)notifyDelegate;
- (void)syncEditMenuFromSidraAllowPresent:(BOOL)allowPresent;
- (void)dismissEditMenu;
- (UIPasteboard *)activePasteboard;
- (BOOL)deliverPastedImageFromPasteboard:(UIPasteboard *)pb;
- (void)presentFilePickerReqId:(int32_t)reqId accept:(NSString *)accept multiple:(BOOL)multiple maxBytes:(int32_t)maxBytes;
- (BOOL)isInUIKitMutation;
- (NSInteger)uiKitMutationDepth;
- (void)withUIKitMutation:(void (^)(void))block;
@end

static CarafeIOSView *g_ios_view = nil;
static atomic_bool    g_ios_redraw_pending = ATOMIC_VAR_INIT(false);

static void carafe_platform_schedule_redraw(void) {
    if (!g_ios_view) return;
    if ([NSThread isMainThread]) {
        [g_ios_view wakeDisplayLink];
        return;
    }
    bool expected = false;
    if (!atomic_compare_exchange_strong(&g_ios_redraw_pending, &expected, true)) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        atomic_store(&g_ios_redraw_pending, false);
        if (g_ios_view) [g_ios_view wakeDisplayLink];
    });
}

static int32_t carafe_platform_present_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay
) {
    if (!g_ios_view) return 0;
    return [g_ios_view presentCompScrollClipX:clipX clipY:clipY clipW:clipW clipH:clipH
                                       deltaY:deltaY thumbY:thumbY inOverlay:inOverlay];
}

static int32_t carafe_platform_present_elastic_scroll(
    float clipX, float clipY, float clipW, float clipH,
    float deltaY, float thumbY, int32_t inOverlay,
    const float *bands, int32_t bandCount, float tailDy
) {
    if (!g_ios_view) return 0;
    return [g_ios_view presentCompElasticScrollClipX:clipX clipY:clipY clipW:clipW clipH:clipH
                                              deltaY:deltaY thumbY:thumbY inOverlay:inOverlay
                                               bands:bands bandCount:bandCount tailDy:tailDy];
}

int32_t carafe_host_reduced_motion(void) {
    return UIAccessibilityIsReduceMotionEnabled() ? 1 : 0;
}

int32_t carafe_host_dark_mode(void) {
    return UITraitCollection.currentTraitCollection.userInterfaceStyle == UIUserInterfaceStyleDark ? 1 : 0;
}

int32_t carafe_host_native_input_edit_menu(void) {
    if (@available(iOS 16.0, *)) return 1;
    return 0;
}

int32_t carafe_host_modifiers(void) { return 0; }

void carafe_host_window_action(int32_t action) {
    (void)action;
}

void carafe_host_set_window_appearance(int32_t dark, int32_t bgRgba) {
    (void)dark; (void)bgRgba;
}

void carafe_host_set_cursor(const char *cursor) { (void)cursor; }

void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h, const char *enterKeyHint) {
    (void)text;
    if (!g_ios_view) return;
    NSString *hint = enterKeyHint ? [NSString stringWithUTF8String:enterKeyHint] : @"";
    [g_ios_view focusImeInputId:inputId rect:CGRectMake(x, y, w, h) enterKeyHint:hint];
}

void carafe_host_blur_ime(void) {
    if (g_ios_view) [g_ios_view blurIme];
}

static UIPasteboard *carafe_ios_pasteboard(void) {
    return g_ios_view ? [g_ios_view activePasteboard] : UIPasteboard.generalPasteboard;
}

void carafe_host_clipboard_write_rich(const char *plain, const char *html) {
    NSMutableDictionary *d = [NSMutableDictionary dictionary];
    d[@"public.utf8-plain-text"] = plain ? [NSString stringWithUTF8String:plain] : @"";
    if (html && html[0]) d[@"public.html"] = [NSString stringWithUTF8String:html];
    carafe_ios_pasteboard().items = @[d];
}
void carafe_host_clipboard_write(const char *text) { carafe_ios_pasteboard().string = text ? [NSString stringWithUTF8String:text] : @""; }

void carafe_host_clipboard_read(void) {
    UIPasteboard *pb = carafe_ios_pasteboard();
    NSString *s = pb.string ?: @"";
    if (s.length == 0 && pb.hasImages && g_ios_view && [g_ios_view deliverPastedImageFromPasteboard:pb]) {
        return;
    }
    carafe_on_clipboard(s.UTF8String ?: "", NULL);
    if (g_ios_view && [g_ios_view isFirstResponder]) {
        [g_ios_view syncImeFromSidraNotify:YES];
    }
    carafe_platform_schedule_redraw();
}

void carafe_host_open_url(const char *url) {
    if (!url || url[0] == '\0') return;
    NSURL *u = [NSURL URLWithString:[NSString stringWithUTF8String:url]];
    if (u.isFileURL) {
        // UIApplication cannot open private sandbox files. Export only an
        // explicit staging copy, never arbitrary file URLs from rich text.
        NSString *root = [NSTemporaryDirectory() stringByAppendingPathComponent:@"CarafeExports"];
        NSString *prefix = [root.stringByResolvingSymlinksInPath stringByAppendingString:@"/"];
        NSString *path = u.path.stringByResolvingSymlinksInPath;
        BOOL directory = NO;
        if (![path hasPrefix:prefix] || ![[NSFileManager defaultManager] fileExistsAtPath:path isDirectory:&directory] || directory) return;
        NSURL *file = [NSURL fileURLWithPath:path];
        dispatch_async(dispatch_get_main_queue(), ^{
            UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc]
                initForExportingURLs:@[file] asCopy:YES];
            [[g_ios_view topPresentingVC] presentViewController:picker animated:YES completion:nil];
        });
    } else if (u) {
        [[UIApplication sharedApplication] openURL:u options:@{} completionHandler:nil];
    }
}

void carafe_host_pick_files(int32_t reqId, const char *accept, int32_t multiple, int32_t maxBytes) {
    if (!g_ios_view) return;
    NSString *acc = accept ? [NSString stringWithUTF8String:accept] : @"";
    dispatch_async(dispatch_get_main_queue(), ^{
        [g_ios_view presentFilePickerReqId:reqId accept:acc multiple:(multiple != 0) maxBytes:maxBytes];
    });
}

void carafe_host_set_file_drop(int32_t enabled, int32_t maxBytes) {
    (void)enabled; (void)maxBytes;
}

void carafe_host_open_path_dialog(int32_t reqId, const char *title, int32_t multiple) {
    (void)title; (void)multiple;
    dispatch_async(dispatch_get_main_queue(), ^{
        carafe_on_path_dialog(reqId, "", 1, "unsupported", NULL);
        carafe_platform_schedule_redraw();
    });
}

void carafe_host_save_path_dialog(int32_t reqId, const char *title, const char *suggestedName) {
    (void)title; (void)suggestedName;
    dispatch_async(dispatch_get_main_queue(), ^{
        carafe_on_path_dialog(reqId, "", 1, "unsupported", NULL);
        carafe_platform_schedule_redraw();
    });
}

void carafe_host_add_menu_item(const char *menuTitle, const char *itemTitle, const char *keyEquiv, int32_t modMask, int32_t actionId) {
    (void)menuTitle; (void)itemTitle; (void)keyEquiv; (void)modMask; (void)actionId;
}

@implementation CarafeIOSView

+ (Class)layerClass { return [CAMetalLayer class]; }

- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    CAMetalLayer *ml = (CAMetalLayer *)self.layer;
    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    ml.device = dev;
    ml.pixelFormat = MTLPixelFormatBGRA8Unorm;
    ml.framebufferOnly = YES;
    if (dev) _renderer = [[CarafeMetalRenderer alloc] initWithDevice:dev];
    _inited = NO;
    _pinchActive = NO;
    self.multipleTouchEnabled = YES;
    _lastPacedHz = -1.0f;
    _docText = [[NSMutableString alloc] init];
    _docSel = NSMakeRange(0, 0);
    _imeBridgeActive = NO;
    _imeFocused = NO;
    _focusedInputId = -1;
    _lastImeGen = -1;
    _uiKitMutationDepth = 0;
    _markedText = [[NSMutableString alloc] init];
    _markedOrigin = 0;
    _markedSel = NSMakeRange(0, 0);
    _imeCaretRect = CGRectMake(0, 0, 2, 20);
    _returnKeyType = UIReturnKeyDefault;
    _floatingCursorActive = NO;
    _selectionAffinity = UITextStorageDirectionForward;
    _tokenizer = [[UITextInputStringTokenizer alloc] initWithTextInput:self];
    _editMenuVisible = NO;
    _editMenuDismissing = NO;
    _pendingReopenEditMenu = NO;
    _lastPresentedEditMenuGen = -1;
    _lastEditMenuState = 0;
    _editMenuTargetRect = CGRectZero;
    _touchStartPt = CGPointZero;
    if (@available(iOS 16.0, *)) {
        _editMenuInteraction = [[UIEditMenuInteraction alloc] initWithDelegate:self];
        [self addInteraction:_editMenuInteraction];
    }

    NSNotificationCenter *nc = [NSNotificationCenter defaultCenter];
    [nc addObserver:self selector:@selector(onKeyboardFrameChange:) name:UIKeyboardWillChangeFrameNotification object:nil];
    [nc addObserver:self selector:@selector(onKeyboardWillHide:) name:UIKeyboardWillHideNotification object:nil];
    [nc addObserver:self selector:@selector(onMemoryWarning:) name:UIApplicationDidReceiveMemoryWarningNotification object:nil];
    return self;
}

- (void)dealloc {
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    if (_displayLink) {
        [_displayLink invalidate];
        _displayLink = nil;
    }
}

- (void)willMoveToWindow:(UIWindow *)newWindow {
    if (!newWindow && _displayLink) {
        [_displayLink invalidate];
        _displayLink = nil;
    }
    [super willMoveToWindow:newWindow];
}

- (void)didMoveToWindow {
    [super didMoveToWindow];
    if (self.window && !_displayLink) {
        _displayLink = [CADisplayLink displayLinkWithTarget:self selector:@selector(onDisplayLink:)];
        _displayLink.preferredFrameRateRange = CAFrameRateRangeMake(80.0f, 120.0f, 120.0f);
        _lastPacedHz = 0.0f;
        _displayLink.paused = !_needsFrame;
        [_displayLink addToRunLoop:[NSRunLoop mainRunLoop] forMode:NSRunLoopCommonModes];
    }
    [self syncSafeAreaAndTheme];
}

- (void)syncSafeAreaAndTheme {
    if (!_inited) return;
    UIEdgeInsets sa = self.superview ? self.superview.safeAreaInsets : self.safeAreaInsets;
    carafe_set_safe_area((double)sa.top, (double)sa.right, (double)sa.bottom, (double)sa.left, NULL);
    uint8_t isDark = (self.traitCollection.userInterfaceStyle == UIUserInterfaceStyleDark) ? 1 : 0;
    carafe_set_system_dark(isDark, NULL);
    carafe_platform_schedule_redraw();
}

- (void)safeAreaInsetsDidChange {
    [super safeAreaInsetsDidChange];
    [self syncSafeAreaAndTheme];
}

- (void)traitCollectionDidChange:(UITraitCollection *)previousTraitCollection {
    [super traitCollectionDidChange:previousTraitCollection];
    if (previousTraitCollection.userInterfaceStyle != self.traitCollection.userInterfaceStyle) {
        [self syncSafeAreaAndTheme];
    }
}

- (void)onKeyboardFrameChange:(NSNotification *)note {
    if (!_inited) return;
    NSValue *endVal = note.userInfo[UIKeyboardFrameEndUserInfoKey];
    if (!endVal) return;
    CGRect endScreen = endVal.CGRectValue;
    CGRect endLocal = [self convertRect:endScreen fromView:nil];
    CGRect inter = CGRectIntersection(self.bounds, endLocal);
    CGFloat kbH = CGRectIsNull(inter) ? 0.0 : inter.size.height;
    carafe_set_keyboard_height((double)kbH, NULL);
    carafe_platform_schedule_redraw();
}

- (void)onKeyboardWillHide:(NSNotification *)note {
    (void)note;
    if (!_inited) return;
    [self dismissEditMenu];
    carafe_set_keyboard_height(0.0, NULL);
    carafe_platform_schedule_redraw();
}

- (void)onMemoryWarning:(NSNotification *)note {
    (void)note;
    void (^work)(void) = ^{
        if (self->_renderer) {
            [self->_renderer clearCachesForMemoryWarning];
        }
        if (self->_inited) {
            carafe_on_memory_warning(NULL);
            if (rc_trim) rc_trim();
        }
        if (self.window && [UIApplication sharedApplication].applicationState != UIApplicationStateBackground) {
            carafe_platform_schedule_redraw();
        }
    };
    if ([NSThread isMainThread]) work();
    else dispatch_async(dispatch_get_main_queue(), work);
}

- (BOOL)isInUIKitMutation {
    return _uiKitMutationDepth > 0;
}

- (NSInteger)uiKitMutationDepth {
    return _uiKitMutationDepth;
}

- (void)withUIKitMutation:(void (^)(void))block {
    if (!block) return;
    _uiKitMutationDepth++;
    @try {
        block();
    } @finally {
        if (_uiKitMutationDepth > 0) _uiKitMutationDepth--;
    }
}

- (void)focusImeInputId:(int32_t)inputId rect:(CGRect)r enterKeyHint:(NSString *)hint {
    UIReturnKeyType nextKey = UIReturnKeyDefault;
    if ([hint isEqualToString:@"send"]) nextKey = UIReturnKeySend;
    else if ([hint isEqualToString:@"search"]) nextKey = UIReturnKeySearch;
    else if ([hint isEqualToString:@"done"]) nextKey = UIReturnKeyDone;
    else if ([hint isEqualToString:@"go"]) nextKey = UIReturnKeyGo;
    else if ([hint isEqualToString:@"next"]) nextKey = UIReturnKeyNext;

    BOOL keyChanged = (nextKey != _returnKeyType);
    BOOL idChanged = (inputId != _focusedInputId);
    if (idChanged) {
        [self dismissEditMenu];
        _lastEditMenuState = 0;
    }
    _imeCaretRect = r;
    _returnKeyType = nextKey;

    if (![self isFirstResponder]) {
        [self syncImeFromSidraNotify:NO];
        _focusedInputId = inputId;
        [self becomeFirstResponder];
    } else {
        if (![self isInUIKitMutation]) [self syncImeFromSidraNotify:YES];
        _focusedInputId = inputId;
        if (keyChanged || idChanged) [self reloadInputViews];
    }
}

- (void)blurIme {
    [self dismissEditMenu];
    _lastEditMenuState = 0;
    _floatingCursorActive = NO;
    [_markedText setString:@""];
    _markedOrigin = 0;
    _markedSel = NSMakeRange(0, 0);
    _imeFocused = NO;
    _focusedInputId = -1;
    if ([self isFirstResponder]) [self resignFirstResponder];
}

- (void)syncImeFromSidraNotify:(BOOL)notifyDelegate {
    int32_t focused = carafe_ime_info(0, NULL);
    if (focused == -999999) {
        _imeBridgeActive = NO;
        return;
    }
    _imeBridgeActive = YES;
    BOOL nowFocused = (focused == 1);
    int32_t gen = carafe_ime_info(8, NULL);
    int32_t inputId = nowFocused ? carafe_ime_info(1, NULL) : -1;
    if (notifyDelegate && gen == _lastImeGen && nowFocused == _imeFocused && inputId == _focusedInputId) return;
    NSString *newText = @"";
    NSRange newSel = NSMakeRange(0, 0);
    if (nowFocused) {
        const char *utf8 = carafe_ime_text(NULL);
        if (utf8 && utf8[0]) newText = [NSString stringWithUTF8String:utf8] ?: @"";
        int32_t s = carafe_ime_info(2, NULL);
        int32_t e = carafe_ime_info(3, NULL);
        NSUInteger len = newText.length;
        NSUInteger lo = (NSUInteger)MAX(0, MIN((NSInteger)len, (NSInteger)s));
        NSUInteger hi = (NSUInteger)MAX((NSInteger)lo, MIN((NSInteger)len, (NSInteger)e));
        newSel = NSMakeRange(lo, hi - lo);
    }

    BOOL textChanged = ![newText isEqualToString:_docText] || (inputId != _focusedInputId);
    BOOL selChanged = !NSEqualRanges(newSel, _docSel) || (nowFocused != _imeFocused);
    BOOL dropMarked = (_markedText.length > 0 && notifyDelegate && (textChanged || selChanged || !nowFocused));

    if (notifyDelegate && ![self isInUIKitMutation] && self.inputDelegate && (textChanged || selChanged || dropMarked)) {
        if (textChanged || dropMarked) [self.inputDelegate textWillChange:self];
        if (selChanged || textChanged || dropMarked) [self.inputDelegate selectionWillChange:self];
        [_docText setString:newText];
        _docSel = newSel;
        _imeFocused = nowFocused;
        _focusedInputId = inputId;
        _lastImeGen = gen;
        if (dropMarked) {
            [_markedText setString:@""];
            _markedSel = NSMakeRange(0, 0);
            _markedOrigin = newSel.location;
        }
        if (selChanged || textChanged || dropMarked) [self.inputDelegate selectionDidChange:self];
        if (textChanged || dropMarked) [self.inputDelegate textDidChange:self];
    } else {
        [_docText setString:newText];
        _docSel = newSel;
        _imeFocused = nowFocused;
        _focusedInputId = inputId;
        _lastImeGen = gen;
        if (dropMarked) {
            [_markedText setString:@""];
            _markedSel = NSMakeRange(0, 0);
            _markedOrigin = newSel.location;
        }
    }
}

- (NSString *)effectiveDocText {
    if (_markedText.length == 0) return _docText;
    NSUInteger origin = MIN(_markedOrigin, _docText.length);
    return [NSString stringWithFormat:@"%@%@%@",
            [_docText substringToIndex:origin],
            _markedText,
            [_docText substringFromIndex:origin]];
}

- (UIReturnKeyType)returnKeyType { return _returnKeyType; }
- (UIView *)textInputView { return self; }

- (UIViewController *)topPresentingVC {
    UIViewController *root = self.window.rootViewController;
    while (root.presentedViewController) root = root.presentedViewController;
    return root;
}

- (void)deliverPickedFileURL:(NSURL *)url data:(NSData *)d name:(NSString *)name mime:(NSString *)mime reqId:(int32_t)reqId maxBytes:(int32_t)maxBytes {
    NSString *nm = name.length > 0 ? name : @"file";
    NSString *mt = mime.length > 0 ? mime : @"application/octet-stream";
    unsigned long long fsize = 0;
    BOOL hasFile = NO;
    if (url && url.isFileURL) {
        NSDictionary *attrs = [[NSFileManager defaultManager] attributesOfItemAtPath:url.path error:nil];
        if (attrs && attrs[NSFileSize]) {
            fsize = [attrs[NSFileSize] unsignedLongLongValue];
            hasFile = YES;
        }
    }
    if (!hasFile && d) {
        fsize = (unsigned long long)d.length;
        hasFile = YES;
    }
    int32_t sz = (fsize > (unsigned long long)INT32_MAX) ? INT32_MAX : (int32_t)fsize;
    NSString *err = !hasFile ? @"read failed" : (fsize > (unsigned long long)maxBytes ? @"file exceeds size limit" : @"");
    NSString *tmpPath = nil;
    int32_t hid = 0;
    if (err.length == 0) {
        NSString *tmpName = [NSString stringWithFormat:@"carafe_pick_%@.bin", [[NSUUID UUID] UUIDString]];
        tmpPath = [NSTemporaryDirectory() stringByAppendingPathComponent:tmpName];
        BOOL copied = NO;
        if (url && url.isFileURL) {
            copied = [[NSFileManager defaultManager] copyItemAtURL:url toURL:[NSURL fileURLWithPath:tmpPath] error:nil];
        }
        if (!copied && d) {
            copied = [d writeToFile:tmpPath atomically:YES];
        }
        if (copied) {
            hid = carafe_register_file_handle_path(tmpPath);
        } else {
            tmpPath = nil;
        }
    }
    void (^send)(void) = ^{
        if ((err.length > 0 || hid > 0) && carafe_on_file_handle("pick", reqId, hid, nm.UTF8String ?: "", mt.UTF8String ?: "", sz, err.UTF8String ?: "", NULL)) {
            carafe_platform_schedule_redraw();
            return;
        }
        NSData *raw = d ?: (tmpPath ? [NSData dataWithContentsOfFile:tmpPath] : (url ? [NSData dataWithContentsOfURL:url] : nil));
        if (hid > 0) carafe_host_file_close(hid);
        NSString *b64 = (err.length == 0 && raw) ? [raw base64EncodedStringWithOptions:0] : @"";
        carafe_on_file_picked(reqId, nm.UTF8String ?: "", mt.UTF8String ?: "", sz, b64.UTF8String ?: "", err.UTF8String ?: "", NULL);
        carafe_platform_schedule_redraw();
    };
    if ([NSThread isMainThread]) send();
    else dispatch_async(dispatch_get_main_queue(), send);
}

- (void)presentPhotoPickerFilter:(PHPickerFilter *)filter multiple:(BOOL)multiple {
    PHPickerConfiguration *cfg = [[PHPickerConfiguration alloc] init];
    cfg.selectionLimit = multiple ? 0 : 1;
    cfg.preferredAssetRepresentationMode = PHPickerConfigurationAssetRepresentationModeCompatible;
    if (filter) cfg.filter = filter;
    PHPickerViewController *picker = [[PHPickerViewController alloc] initWithConfiguration:cfg];
    picker.delegate = self;
    [[self topPresentingVC] presentViewController:picker animated:YES completion:nil];
}

- (void)presentDocumentPickerAccept:(NSString *)accept multiple:(BOOL)multiple {
    NSMutableArray<UTType *> *types = [NSMutableArray array];
    BOOL any = (accept.length == 0);
    for (NSString *raw in [accept componentsSeparatedByString:@","]) {
        NSString *t = [[raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString];
        if (t.length == 0) continue;
        if ([t isEqualToString:@"*/*"] || [t isEqualToString:@"public.item"]) { any = YES; break; }
        UTType *u = [t hasPrefix:@"."] ? [UTType typeWithFilenameExtension:[t substringFromIndex:1]]
            : ([t isEqualToString:@"image/*"] ? UTTypeImage
            : ([t isEqualToString:@"video/*"] ? UTTypeMovie
            : ([t isEqualToString:@"audio/*"] ? UTTypeAudio : [UTType typeWithMIMEType:t])));
        if (u) [types addObject:u]; else { any = YES; break; }
    }
    if (any || types.count == 0) { [types removeAllObjects]; [types addObject:UTTypeItem]; }
    UIDocumentPickerViewController *picker = [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:types asCopy:YES];
    picker.delegate = self;
    picker.allowsMultipleSelection = multiple;
    [[self topPresentingVC] presentViewController:picker animated:YES completion:nil];
}

- (void)presentFilePickerReqId:(int32_t)reqId accept:(NSString *)accept multiple:(BOOL)multiple maxBytes:(int32_t)maxBytes {
    _pickReqId = reqId;
    _pickMaxBytes = maxBytes > 0 ? maxBytes : (16 * 1024 * 1024);
    NSString *trimmed = [accept stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";
    if ([trimmed.lowercaseString isEqualToString:@"public.item"]) {
        [self presentDocumentPickerAccept:@"" multiple:multiple];
        return;
    }
    BOOL wantsImg = NO, wantsVid = NO, wantsOther = NO;
    if (trimmed.length == 0 || [trimmed isEqualToString:@"*/*"]) {
        wantsImg = wantsVid = wantsOther = YES;
    } else {
        for (NSString *raw in [trimmed componentsSeparatedByString:@","]) {
            NSString *tok = [[raw stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] lowercaseString];
            if (tok.length == 0) continue;
            if ([tok isEqualToString:@"*/*"]) wantsImg = wantsVid = wantsOther = YES;
            else if ([tok hasPrefix:@"image/"]) wantsImg = YES;
            else if ([tok hasPrefix:@"video/"]) wantsVid = YES;
            else wantsOther = YES;
        }
    }
    if ((wantsImg || wantsVid) && !wantsOther) {
        PHPickerFilter *f = (wantsImg && wantsVid) ? nil
            : (wantsImg ? [PHPickerFilter imagesFilter] : [PHPickerFilter videosFilter]);
        [self presentPhotoPickerFilter:f multiple:multiple];
        return;
    }
    if (!wantsImg && !wantsVid) { [self presentDocumentPickerAccept:trimmed multiple:multiple]; return; }
    BOOL isZh = [[NSLocale preferredLanguages].firstObject hasPrefix:@"zh"];
    UIAlertController *sheet = [UIAlertController alertControllerWithTitle:nil message:nil preferredStyle:UIAlertControllerStyleActionSheet];
    __weak typeof(self) weakSelf = self;
    [sheet addAction:[UIAlertAction actionWithTitle:(isZh ? @"照片与视频" : @"Photos & Videos") style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
        (void)a; [weakSelf presentPhotoPickerFilter:nil multiple:multiple];
    }]];
    [sheet addAction:[UIAlertAction actionWithTitle:(isZh ? @"选取文件" : @"Choose Files") style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) {
        (void)a; [weakSelf presentDocumentPickerAccept:trimmed multiple:multiple];
    }]];
    [sheet addAction:[UIAlertAction actionWithTitle:(isZh ? @"取消" : @"Cancel") style:UIAlertActionStyleCancel handler:nil]];
    UIPopoverPresentationController *pop = sheet.popoverPresentationController;
    if (pop) {
        pop.sourceView = self;
        pop.sourceRect = CGRectMake(CGRectGetMidX(self.bounds), CGRectGetMaxY(self.bounds) - 64.0, 1.0, 1.0);
        pop.permittedArrowDirections = UIPopoverArrowDirectionDown;
    }
    [[self topPresentingVC] presentViewController:sheet animated:YES completion:nil];
}

- (void)picker:(PHPickerViewController *)picker didFinishPicking:(NSArray<PHPickerResult *> *)results {
    [picker dismissViewControllerAnimated:YES completion:nil];
    if (results.count == 0) { carafe_platform_schedule_redraw(); return; }
    int32_t reqId = _pickReqId, maxBytes = _pickMaxBytes;
    __weak typeof(self) weakSelf = self;
    for (PHPickerResult *res in results) {
        NSItemProvider *p = res.itemProvider;
        NSString *typeId = [p hasItemConformingToTypeIdentifier:UTTypeMovie.identifier] ? UTTypeMovie.identifier
            : ([p hasItemConformingToTypeIdentifier:UTTypeGIF.identifier] ? UTTypeGIF.identifier
            : ([p hasItemConformingToTypeIdentifier:UTTypeImage.identifier] ? UTTypeImage.identifier
            : (p.registeredTypeIdentifiers.firstObject ?: UTTypeData.identifier)));
        [p loadFileRepresentationForTypeIdentifier:typeId completionHandler:^(NSURL *url, NSError *err) {
            NSURL *effUrl = (!err && url) ? url : nil;
            NSString *ext = url.pathExtension.length > 0 ? url.pathExtension : ([UTType typeWithIdentifier:typeId].preferredFilenameExtension ?: @"bin");
            NSString *name = p.suggestedName.length > 0 ? p.suggestedName : (url.lastPathComponent ?: @"media");
            if (ext.length > 0 && ![name.pathExtension.lowercaseString isEqualToString:ext.lowercaseString]) {
                if (name.pathExtension.length > 0 && [UTType typeWithFilenameExtension:name.pathExtension])
                    name = [name.stringByDeletingPathExtension stringByAppendingPathExtension:ext];
                else
                    name = [name stringByAppendingPathExtension:ext];
            }
            UTType *ut = [UTType typeWithFilenameExtension:name.pathExtension] ?: [UTType typeWithIdentifier:typeId];
            [weakSelf deliverPickedFileURL:effUrl data:nil name:name mime:(ut.preferredMIMEType ?: @"application/octet-stream") reqId:reqId maxBytes:maxBytes];
        }];
    }
}

- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
    (void)controller;
    for (NSURL *u in urls) {
        NSString *name = u.lastPathComponent ?: @"file";
        UTType *ut = [UTType typeWithFilenameExtension:u.pathExtension ?: @""];
        NSString *mime = ut.preferredMIMEType ?: @"application/octet-stream";
        [self deliverPickedFileURL:u data:nil name:name mime:mime reqId:_pickReqId maxBytes:_pickMaxBytes];
    }
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
    (void)controller;
    carafe_platform_schedule_redraw();
}

- (void)wakeDisplayLink {
    _needsFrame = YES;
    _idleDisplayTicks = 0;
    if (_displayLink) {
        carafe_update_display_link_rate(_displayLink, &_lastPacedHz);
        if (_displayLink.paused) _displayLink.paused = NO;
    } else {
        bool expected = false;
        if (atomic_compare_exchange_strong(&g_ios_redraw_pending, &expected, true)) {
            dispatch_async(dispatch_get_main_queue(), ^{
                atomic_store(&g_ios_redraw_pending, false);
                [self redrawIfDirty:NO];
            });
        }
    }
}

- (void)onDisplayLink:(CADisplayLink *)link {
    if (!_needsFrame) {
        if (++_idleDisplayTicks >= 4) {
            link.paused = YES;
        }
        return;
    }
    _idleDisplayTicks = 0;
    _needsFrame = NO;
    [self redrawIfDirty:NO];
    if (_needsFrame) carafe_update_display_link_rate(link, &_lastPacedHz);
}

- (BOOL)scrollViewShouldScrollToTop:(UIScrollView *)scrollView {
    (void)scrollView;
    carafe_on_status_bar_tap(NULL);
    carafe_platform_schedule_redraw();
    return NO;
}

- (BOOL)canBecomeFirstResponder { return YES; }

- (void)layoutSubviews {
    [super layoutSubviews];
    [self redrawIfDirty:YES];
    [self syncSafeAreaAndTheme];
}

- (int32_t)presentCompScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch
                           deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv {
    CGFloat dpr = self.window.screen.scale > 0 ? self.window.screen.scale : [UIScreen mainScreen].scale;
    if (dpr < 1.0) dpr = 2.0;
    return carafe_metal_present_scroll(_renderer, (CAMetalLayer *)self.layer, self.bounds.size, dpr, &_lastDpr,
                                       &_presentedScrollThisStep, cx, cy, cw, ch, dy, ty, inOv);
}

- (int32_t)presentCompElasticScrollClipX:(float)cx clipY:(float)cy clipW:(float)cw clipH:(float)ch
                                  deltaY:(float)dy thumbY:(float)ty inOverlay:(int32_t)inOv
                                   bands:(const float *)bands bandCount:(int32_t)bandCount tailDy:(float)tailDy {
    CGFloat dpr = self.window.screen.scale > 0 ? self.window.screen.scale : [UIScreen mainScreen].scale;
    if (dpr < 1.0) dpr = 2.0;
    return carafe_metal_present_elastic_scroll(_renderer, (CAMetalLayer *)self.layer, self.bounds.size, dpr, &_lastDpr,
                                               &_presentedScrollThisStep, cx, cy, cw, ch, dy, ty, inOv,
                                               bands, bandCount, tailDy);
}

- (void)redrawIfDirty:(BOOL)force {
    CGSize sz = self.bounds.size;
    if (sz.width <= 0 || sz.height <= 0) return;
    CGFloat dpr = self.window.screen.scale > 0 ? self.window.screen.scale : [UIScreen mainScreen].scale;
    if (dpr < 1.0) dpr = 2.0;

    if (!_inited) {
        _inited = YES;
        carafe_init((double)sz.width, (double)sz.height, NULL);
        [self syncSafeAreaAndTheme];
    }

    BOOL dprChanged = (fabs(dpr - _lastDpr) > 0.01);
    if (_renderer) [_renderer setViewportW:(float)sz.width h:(float)sz.height dpr:(float)dpr];
    _presentedScrollThisStep = NO;
    uint8_t changed = carafe_step_frame((double)sz.width, (double)sz.height, NULL);
    if ([self isFirstResponder] && ![self isInUIKitMutation]) {
        [self syncImeFromSidraNotify:YES];
    }
    [self syncEditMenuFromSidraAllowPresent:NO];
    if (_presentedScrollThisStep) return;
    if (!changed && !force && !dprChanged) return;
    if (!_renderer) return;

    id<CAMetalDrawable> drawable = carafe_metal_next_drawable((CAMetalLayer *)self.layer, sz, dpr, &_lastDpr);
    if (!drawable) { _needsFrame = YES; return; }
    [_renderer renderIntoTexture:drawable.texture drawable:drawable logicalW:(float)sz.width logicalH:(float)sz.height dpr:(float)dpr];
}

- (NSUInteger)collectActiveTouchesFromEvent:(UIEvent *)event excluding:(NSSet<UITouch *> *)excluded pts:(CGPoint[2])outPts {
    NSUInteger count = 0;
    for (UITouch *t in [event touchesForView:self]) {
        if (excluded && [excluded containsObject:t]) continue;
        if (t.phase == UITouchPhaseEnded || t.phase == UITouchPhaseCancelled) continue;
        if (count < 2) outPts[count] = [t locationInView:self];
        count++;
    }
    return count;
}

- (void)touchesBegan:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    CGPoint pts[2];
    NSUInteger active = [self collectActiveTouchesFromEvent:event excluding:nil pts:pts];
    if (active >= 2) {
        [self dismissEditMenu];
        int32_t phase = _pinchActive ? 1 : 0;
        _pinchActive = YES;
        carafe_pinch_touch(phase, (double)pts[0].x, (double)pts[0].y, (double)pts[1].x, (double)pts[1].y, NULL);
        carafe_platform_schedule_redraw();
        return;
    }
    if (_pinchActive) return;
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    _touchStartPt = p;
    carafe_touch_start((double)p.x, (double)p.y, NULL);
    [self syncEditMenuFromSidraAllowPresent:NO];
    carafe_platform_schedule_redraw();
}

- (void)touchesMoved:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    CGPoint pts[2];
    NSUInteger active = [self collectActiveTouchesFromEvent:event excluding:nil pts:pts];
    if (active >= 2) {
        [self dismissEditMenu];
        int32_t phase = _pinchActive ? 1 : 0;
        _pinchActive = YES;
        carafe_pinch_touch(phase, (double)pts[0].x, (double)pts[0].y, (double)pts[1].x, (double)pts[1].y, NULL);
        carafe_platform_schedule_redraw();
        return;
    }
    if (_pinchActive) return;
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    if (_editMenuVisible && (fabs(p.x - _touchStartPt.x) > 4.0 || fabs(p.y - _touchStartPt.y) > 4.0)) {
        [self dismissEditMenu];
    }
    carafe_touch_move((double)p.x, (double)p.y, NULL);
    if (_editMenuVisible) [self syncEditMenuFromSidraAllowPresent:NO];
    carafe_platform_schedule_redraw();
}

- (void)touchesEnded:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    if (_pinchActive) {
        CGPoint pts[2];
        NSUInteger remaining = [self collectActiveTouchesFromEvent:event excluding:touches pts:pts];
        if (remaining < 2) {
            _pinchActive = NO;
            carafe_pinch_touch(2, 0.0, 0.0, 0.0, 0.0, NULL);
        }
        carafe_platform_schedule_redraw();
        return;
    }
    UITouch *t = [touches anyObject];
    if (!t) return;
    CGPoint p = [t locationInView:self];
    carafe_touch_end((double)p.x, (double)p.y, NULL);
    if ([self isFirstResponder] && ![self isInUIKitMutation]) {
        [self syncImeFromSidraNotify:YES];
    }
    [self syncEditMenuFromSidraAllowPresent:YES];
    carafe_platform_schedule_redraw();
}

- (void)touchesCancelled:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event {
    (void)touches; (void)event;
    [self dismissEditMenu];
    if (_pinchActive) {
        _pinchActive = NO;
        carafe_pinch_touch(3, 0.0, 0.0, 0.0, 0.0, NULL);
    }
    carafe_touch_cancel(NULL);
    if ([self isFirstResponder] && ![self isInUIKitMutation]) {
        [self syncImeFromSidraNotify:YES];
    }
    carafe_platform_schedule_redraw();
}

// UITextInput + UIKeyInput for iOS CJK marked-text IME, Juxu & system keyboard spacebar trackpad
- (BOOL)hasText {
    if (!_imeBridgeActive) return YES;
    return (_docText.length > 0 || _markedText.length > 0);
}

- (void)insertText:(NSString *)text {
    [self dismissEditMenu];
    BOOL isNewline = [text isEqualToString:@"\n"];
    NSUInteger prevDocLen = _docText.length;
    [self withUIKitMutation:^{
        BOOL hadMarked = (_markedText.length > 0);
        if (hadMarked) {
            [_markedText setString:@""];
            _markedSel = NSMakeRange(0, 0);
            carafe_ime_preedit("", NULL);
        }
        if (isNewline) {
            carafe_key_down("Enter", 0, 0, NULL);
        } else if (text.length > 0) {
            carafe_ime_commit(text.UTF8String ?: "", NULL);
        } else if (!hadMarked && _docSel.length > 0 && _imeBridgeActive && _imeFocused &&
                   carafe_ime_info(3, NULL) > carafe_ime_info(2, NULL)) {
            // Standard UIKeyInput/UITextInput contract: inserting empty text replaces
            // (deletes) the active selection; when collapsed it remains a safe no-op.
            carafe_key_down("Backspace", 0, 0, NULL);
        }
        [self syncImeFromSidraNotify:NO];
    }];
    if (isNewline && self.inputDelegate && _docText.length < prevDocLen) {
        [self.inputDelegate textWillChange:self];
        [self.inputDelegate selectionWillChange:self];
        [self.inputDelegate selectionDidChange:self];
        [self.inputDelegate textDidChange:self];
    }
    carafe_platform_schedule_redraw();
}

- (void)deleteBackward {
    [self dismissEditMenu];
    [self withUIKitMutation:^{
        if (_markedText.length > 0) {
            NSRange lastChar = [_markedText rangeOfComposedCharacterSequenceAtIndex:_markedText.length - 1];
            [_markedText deleteCharactersInRange:lastChar];
            _markedSel = NSMakeRange(_markedText.length, 0);
            carafe_ime_preedit(_markedText.UTF8String ?: "", NULL);
            if (_imeBridgeActive) _lastImeGen = carafe_ime_info(8, NULL);
        } else {
            carafe_key_down("Backspace", 0, 0, NULL);
            [self syncImeFromSidraNotify:NO];
        }
    }];
    carafe_platform_schedule_redraw();
}

- (UITextRange *)markedTextRange {
    if (_markedText.length == 0) return nil;
    NSUInteger origin = MIN(_markedOrigin, _docText.length);
    return [CarafeTextRng rng:NSMakeRange(origin, _markedText.length)];
}

- (void)setMarkedText:(NSString *)markedText selectedRange:(NSRange)selectedRange {
    [self dismissEditMenu];
    [self withUIKitMutation:^{
        NSString *mt = markedText ?: @"";
        if (_markedText.length == 0) {
            if (mt.length > 0 && _docSel.length > 0 && _imeBridgeActive && _imeFocused &&
                carafe_ime_info(3, NULL) > carafe_ime_info(2, NULL)) {
                carafe_key_down("Backspace", 0, 0, NULL);
                [self syncImeFromSidraNotify:NO];
            }
            _markedOrigin = MIN(_docSel.location, _docText.length);
        }
        [_markedText setString:mt];
        NSUInteger loc = MIN(selectedRange.location, _markedText.length);
        NSUInteger len = MIN(selectedRange.length, _markedText.length - loc);
        _markedSel = NSMakeRange(loc, len);
        carafe_ime_preedit(_markedText.UTF8String ?: "", NULL);
        if (_imeBridgeActive) _lastImeGen = carafe_ime_info(8, NULL);
    }];
    carafe_platform_schedule_redraw();
}

- (void)unmarkText {
    if (_markedText.length > 0) {
        [self withUIKitMutation:^{
            NSString *committed = [_markedText copy];
            // Unmark removes the marking, preserving UIKit's document selection.
            // Capture it before clearing the marked overlay. Sidra's normal insert
            // collapses the selection to the end of the inserted text.
            NSRange selected = ((CarafeTextRng *)self.selectedTextRange).range;
            int32_t inputId = _focusedInputId;
            NSString *expected = _markedSel.location == committed.length ? nil : [self effectiveDocText];
            [_markedText setString:@""];
            _markedSel = NSMakeRange(0, 0);
            carafe_ime_preedit("", NULL);
            carafe_ime_commit(committed.UTF8String ?: "", NULL);
            [self syncImeFromSidraNotify:NO];
            if (expected && _imeFocused && inputId == _focusedInputId && [_docText isEqualToString:expected]) {
                self.selectedTextRange = [CarafeTextRng rng:selected];
            }
        }];
        carafe_platform_schedule_redraw();
    }
}

- (NSString *)textInRange:(UITextRange *)range {
    if (!range) return @"";
    NSString *doc = [self effectiveDocText];
    NSRange r = ((CarafeTextRng *)range).range;
    if (r.location > doc.length) return @"";
    NSUInteger len = MIN(r.length, doc.length - r.location);
    return [doc substringWithRange:NSMakeRange(r.location, len)];
}

- (void)replaceRange:(UITextRange *)range withText:(NSString *)text {
    [self withUIKitMutation:^{
        if (range && _imeBridgeActive && _imeFocused) {
            [self setSelectedTextRange:range];
        }
        NSString *t = text ?: @"";
        if (t.length == 0) {
            if (_markedText.length > 0 && _markedSel.length > 0 && NSMaxRange(_markedSel) <= _markedText.length) {
                [_markedText deleteCharactersInRange:_markedSel];
                _markedSel = NSMakeRange(_markedSel.location, 0);
                carafe_ime_preedit(_markedText.UTF8String ?: "", NULL);
                if (_imeBridgeActive) _lastImeGen = carafe_ime_info(8, NULL);
                carafe_platform_schedule_redraw();
            } else if ((_docSel.length > 0 && (!_imeBridgeActive || (_imeFocused && carafe_ime_info(3, NULL) > carafe_ime_info(2, NULL)))) ||
                       (!_imeBridgeActive && _markedText.length > 0)) {
                [self deleteBackward];
            }
        } else {
            [self insertText:t];
        }
    }];
}

- (UITextRange *)selectedTextRange {
    if (_markedText.length > 0) {
        NSUInteger origin = MIN(_markedOrigin, _docText.length);
        NSUInteger loc = MIN(_markedSel.location, _markedText.length);
        NSUInteger len = MIN(_markedSel.length, _markedText.length - loc);
        return [CarafeTextRng rng:NSMakeRange(origin + loc, len)];
    }
    NSUInteger docLen = _docText.length;
    NSUInteger lo = MIN(_docSel.location, docLen);
    NSUInteger len = MIN(_docSel.length, docLen - lo);
    return [CarafeTextRng rng:NSMakeRange(lo, len)];
}

- (void)setSelectedTextRange:(UITextRange *)selectedTextRange {
    if (!selectedTextRange) return;
    NSRange r = ((CarafeTextRng *)selectedTextRange).range;
    NSString *doc = [self effectiveDocText];
    NSUInteger docLen = doc.length;
    NSUInteger lo = MIN(r.location, docLen);
    NSUInteger hi = MIN(r.location + r.length, docLen);
    if (r.length == 0) {
        if (lo > 0 && lo < docLen && CFStringIsSurrogateLowCharacter([doc characterAtIndex:lo])) {
            BOOL movingRight = (_markedText.length == 0 && lo >= _docSel.location);
            lo = movingRight ? (lo + 1) : (lo - 1);
        }
        hi = lo;
    } else {
        if (lo > 0 && lo < docLen && CFStringIsSurrogateLowCharacter([doc characterAtIndex:lo])) lo -= 1;
        if (hi > 0 && hi < docLen && CFStringIsSurrogateLowCharacter([doc characterAtIndex:hi])) hi += 1;
        if (hi < lo) hi = lo;
    }
    r = NSMakeRange(lo, hi - lo);

    if (_markedText.length > 0) {
        NSUInteger mStart = MIN(_markedOrigin, _docText.length);
        NSUInteger mEnd = mStart + _markedText.length;
        if (lo >= mStart && hi <= mEnd) {
            _markedSel = NSMakeRange(lo - mStart, hi - lo);
            return;
        }
        NSUInteger mappedLo = (lo > mEnd) ? (lo - _markedText.length) : MIN(lo, _docText.length);
        NSUInteger mappedHi = (hi > mEnd) ? (hi - _markedText.length) : MIN(hi, _docText.length);
        [self withUIKitMutation:^{
            [_markedText setString:@""];
            _markedSel = NSMakeRange(0, 0);
            carafe_ime_preedit("", NULL);
            _docSel = NSMakeRange(mappedLo, mappedHi - mappedLo);
            if (_imeBridgeActive && _imeFocused) {
                carafe_ime_set_selection((int32_t)mappedLo, (int32_t)mappedHi, NULL);
                _lastImeGen = carafe_ime_info(8, NULL);
            }
        }];
        carafe_platform_schedule_redraw();
        return;
    }

    _docSel = r;
    if (_imeBridgeActive && _imeFocused) {
        [self withUIKitMutation:^{
            carafe_ime_set_selection((int32_t)lo, (int32_t)hi, NULL);
            _lastImeGen = carafe_ime_info(8, NULL);
        }];
        carafe_platform_schedule_redraw();
    }
}

- (UITextPosition *)beginningOfDocument { return [CarafeTextPos pos:0]; }
- (UITextPosition *)endOfDocument { return [CarafeTextPos pos:(NSInteger)[self effectiveDocText].length]; }

- (UITextRange *)textRangeFromPosition:(UITextPosition *)from toPosition:(UITextPosition *)to {
    if (!from || !to) return nil;
    NSInteger len = (NSInteger)[self effectiveDocText].length;
    NSInteger a = MAX(0, MIN(len, ((CarafeTextPos *)from).index));
    NSInteger b = MAX(0, MIN(len, ((CarafeTextPos *)to).index));
    return [CarafeTextRng rng:NSMakeRange((NSUInteger)MIN(a, b), (NSUInteger)labs(b - a))];
}

- (UITextPosition *)positionFromPosition:(UITextPosition *)pos offset:(NSInteger)offset {
    if (!pos) return nil;
    NSString *doc = [self effectiveDocText];
    NSInteger len = (NSInteger)doc.length;
    NSInteger cur = MAX(0, MIN(len, ((CarafeTextPos *)pos).index));
    if (offset == 0) return [CarafeTextPos pos:cur];
    NSInteger v = cur + offset;
    if (v < 0 || v > len) return nil;
    if (v > 0 && v < len && CFStringIsSurrogateLowCharacter([doc characterAtIndex:(NSUInteger)v])) {
        v += (offset > 0) ? 1 : -1;
        if (v < 0 || v > len) return nil;
    }
    return [CarafeTextPos pos:v];
}

- (UITextPosition *)positionFromPosition:(UITextPosition *)pos inDirection:(UITextLayoutDirection)dir offset:(NSInteger)off {
    if (!pos) return nil;
    if (off == 0) return pos;
    if (dir == UITextLayoutDirectionLeft) return [self positionFromPosition:pos offset:-off];
    if (dir == UITextLayoutDirectionRight) return [self positionFromPosition:pos offset:off];
    if (dir == UITextLayoutDirectionUp || dir == UITextLayoutDirectionDown) {
        if (!_imeBridgeActive || !_imeFocused) return nil;
        NSInteger cur = ((CarafeTextPos *)pos).index;
        int32_t lines = (dir == UITextLayoutDirectionDown) ? (int32_t)off : (int32_t)(-off);
        int32_t next = carafe_ime_move_vertical((int32_t)cur, lines, NULL);
        if (next < 0) return nil;
        NSInteger len = (NSInteger)[self effectiveDocText].length;
        return [CarafeTextPos pos:MAX(0, MIN(len, (NSInteger)next))];
    }
    return nil;
}

- (NSComparisonResult)comparePosition:(UITextPosition *)p1 toPosition:(UITextPosition *)p2 {
    NSInteger a = p1 ? ((CarafeTextPos *)p1).index : 0;
    NSInteger b = p2 ? ((CarafeTextPos *)p2).index : 0;
    return a < b ? NSOrderedAscending : (a > b ? NSOrderedDescending : NSOrderedSame);
}

- (NSInteger)offsetFromPosition:(UITextPosition *)from toPosition:(UITextPosition *)to {
    if (!from || !to) return 0;
    return ((CarafeTextPos *)to).index - ((CarafeTextPos *)from).index;
}

- (UITextPosition *)positionWithinRange:(UITextRange *)range farthestInDirection:(UITextLayoutDirection)dir {
    if (!range) return nil;
    return (dir == UITextLayoutDirectionLeft || dir == UITextLayoutDirectionUp) ? range.start : range.end;
}

- (UITextRange *)characterRangeByExtendingPosition:(UITextPosition *)pos inDirection:(UITextLayoutDirection)dir {
    if (!pos) return nil;
    NSInteger len = (NSInteger)[self effectiveDocText].length;
    NSInteger idx = MAX(0, MIN(len, ((CarafeTextPos *)pos).index));
    if (dir == UITextLayoutDirectionLeft || dir == UITextLayoutDirectionUp) {
        return [CarafeTextRng rng:NSMakeRange(0, (NSUInteger)idx)];
    }
    return [CarafeTextRng rng:NSMakeRange((NSUInteger)idx, (NSUInteger)(len - idx))];
}

- (NSWritingDirection)baseWritingDirectionForPosition:(UITextPosition *)pos inDirection:(UITextStorageDirection)dir {
    (void)pos; (void)dir; return NSWritingDirectionLeftToRight;
}

- (void)setBaseWritingDirection:(NSWritingDirection)writingDirection forRange:(UITextRange *)range { (void)writingDirection; (void)range; }

- (CGRect)caretRectForPosition:(UITextPosition *)position {
    if (_imeBridgeActive && _imeFocused && position) {
        NSInteger idx = ((CarafeTextPos *)position).index;
        double x = carafe_ime_caret_rect((int32_t)idx, 0, NULL);
        double y = carafe_ime_caret_rect((int32_t)idx, 1, NULL);
        double h = carafe_ime_caret_rect((int32_t)idx, 2, NULL);
        if (h > 0.0) return CGRectMake((CGFloat)x, (CGFloat)y, 2.0, (CGFloat)h);
    }
    return _imeCaretRect;
}

- (CGRect)firstRectForRange:(UITextRange *)range {
    if (!range) return _imeCaretRect;
    CGRect a = [self caretRectForPosition:range.start];
    if (range.isEmpty) return a;
    CGRect b = [self caretRectForPosition:range.end];
    if (fabs(a.origin.y - b.origin.y) < 1.0) {
        CGFloat minX = MIN(a.origin.x, b.origin.x);
        CGFloat maxX = MAX(a.origin.x, b.origin.x);
        return CGRectMake(minX, a.origin.y, MAX(2.0, maxX - minX), a.size.height);
    }
    CGFloat rightEdge = CGRectGetMaxX(_imeCaretRect);
    return CGRectMake(a.origin.x, a.origin.y, MAX(2.0, rightEdge - a.origin.x), a.size.height);
}

- (NSArray<UITextSelectionRect *> *)selectionRectsForRange:(UITextRange *)range {
    if (!range || range.isEmpty) return @[];
    CarafeTextSelectionRect *sr = [CarafeTextSelectionRect new];
    sr.rectValue = [self firstRectForRange:range];
    sr.isStart = YES;
    sr.isEnd = YES;
    return @[sr];
}

- (UITextPosition *)closestPositionToPoint:(CGPoint)point {
    if (_imeBridgeActive && _imeFocused) {
        int32_t u16 = carafe_ime_pos_at_point((double)point.x, (double)point.y, NULL);
        if (u16 >= 0) {
            NSInteger len = (NSInteger)[self effectiveDocText].length;
            return [CarafeTextPos pos:MAX(0, MIN(len, (NSInteger)u16))];
        }
    }
    return self.endOfDocument;
}

- (UITextPosition *)closestPositionToPoint:(CGPoint)point withinRange:(UITextRange *)range {
    UITextPosition *p = [self closestPositionToPoint:point];
    if (!range) return p;
    NSRange r = ((CarafeTextRng *)range).range;
    NSInteger idx = ((CarafeTextPos *)p).index;
    NSInteger clamped = MAX((NSInteger)r.location, MIN((NSInteger)(r.location + r.length), idx));
    return [CarafeTextPos pos:clamped];
}

- (UITextRange *)characterRangeAtPoint:(CGPoint)point {
    NSString *doc = [self effectiveDocText];
    if (doc.length == 0) return nil;
    UITextPosition *p = [self closestPositionToPoint:point];
    NSInteger idx = ((CarafeTextPos *)p).index;
    if (idx >= (NSInteger)doc.length) idx = (NSInteger)doc.length - 1;
    if (idx < 0) return nil;
    NSRange cr = [doc rangeOfComposedCharacterSequenceAtIndex:(NSUInteger)idx];
    return [CarafeTextRng rng:cr];
}

- (void)beginFloatingCursorAtPoint:(CGPoint)point {
    [self dismissEditMenu];
    if (![self isInUIKitMutation]) [self syncImeFromSidraNotify:NO];
    _floatingCursorActive = YES;
    _floatingStartPt = point;
    UITextPosition *curPos = self.selectedTextRange ? self.selectedTextRange.start : self.endOfDocument;
    CGRect cr = [self caretRectForPosition:curPos];
    _floatingCaretOrigin = CGPointMake(CGRectGetMidX(cr), CGRectGetMidY(cr));
}

- (void)updateFloatingCursorAtPoint:(CGPoint)point {
    if (!_floatingCursorActive || !_imeBridgeActive || !_imeFocused || _markedText.length > 0) return;
    CGPoint target = CGPointMake(
        _floatingCaretOrigin.x + (point.x - _floatingStartPt.x),
        _floatingCaretOrigin.y + (point.y - _floatingStartPt.y)
    );
    UITextPosition *pos = [self closestPositionToPoint:target];
    if (!pos) return;
    NSRange nextSel = NSMakeRange((NSUInteger)((CarafeTextPos *)pos).index, 0);
    if (!NSEqualRanges(nextSel, _docSel)) {
        int32_t scrollBefore = carafe_ime_info(13, NULL);
        [self setSelectedTextRange:[CarafeTextRng rng:nextSel]];
        int32_t scrollAfter = carafe_ime_info(13, NULL);
        if (scrollAfter != scrollBefore) {
            _floatingCaretOrigin.y -= (CGFloat)(scrollAfter - scrollBefore);
        }
    }
}

- (void)endFloatingCursor {
    _floatingCursorActive = NO;
}

// Native iOS 16+ UIEditMenuInteraction & UIResponderStandardEditActions for focused TextInput/TextArea
- (UIPasteboard *)activePasteboard { return UIPasteboard.generalPasteboard; }

- (BOOL)canPasteFromPasteboard {
    UIPasteboard *pb = [self activePasteboard];
    if (pb.hasStrings) return YES;
    if (pb.hasImages && carafe_file_paste_info(0, NULL) > 0) return YES;
    return NO;
}

- (BOOL)hasAvailableEditMenuActions {
    if (![self isFirstResponder] || !_imeFocused || _markedText.length > 0) return NO;
    if (_docSel.length > 0 || _docText.length > 0) return YES;
    return [self canPasteFromPasteboard];
}

- (BOOL)canPerformAction:(SEL)action withSender:(id)sender {
    (void)sender;
    if (![self isFirstResponder] || !_imeFocused || _markedText.length > 0) return NO;
    if (action == @selector(cut:) || action == @selector(copy:)) {
        return _docSel.length > 0;
    }
    if (action == @selector(paste:)) {
        return [self canPasteFromPasteboard];
    }
    if (action == @selector(select:)) {
        return _docText.length > 0 && _docSel.length == 0;
    }
    if (action == @selector(selectAll:)) {
        return _docText.length > 0 && _docSel.length < _docText.length;
    }
    return NO;
}

- (BOOL)deliverPastedImageFromPasteboard:(UIPasteboard *)pb {
    if (!pb || !pb.hasImages) return NO;
    if (carafe_file_paste_info(0, NULL) <= 0) return NO;
    int32_t nid = carafe_file_paste_info(1, NULL);
    int32_t maxBytes = carafe_file_paste_info(2, NULL);
    if (maxBytes <= 0) maxBytes = 16 * 1024 * 1024;

    NSData *data = nil;
    NSString *ext = @"png";
    NSString *mime = @"image/png";
    if ((data = [pb dataForPasteboardType:UTTypePNG.identifier]) && data.length > 0) {
        ext = @"png"; mime = @"image/png";
    } else if ((data = [pb dataForPasteboardType:UTTypeJPEG.identifier]) && data.length > 0) {
        ext = @"jpg"; mime = @"image/jpeg";
    } else if ((data = [pb dataForPasteboardType:UTTypeGIF.identifier]) && data.length > 0) {
        ext = @"gif"; mime = @"image/gif";
    } else if ((data = [pb dataForPasteboardType:UTTypeWebP.identifier]) && data.length > 0) {
        ext = @"webp"; mime = @"image/webp";
    } else {
        UIImage *img = pb.image;
        if (img) data = UIImagePNGRepresentation(img);
    }
    if (!data || data.length == 0) return NO;

    NSString *name = [NSString stringWithFormat:@"pasted-image.%@", ext];
    unsigned long long fsize = (unsigned long long)data.length;
    int32_t sz = (fsize > (unsigned long long)INT32_MAX) ? INT32_MAX : (int32_t)fsize;
    NSString *err = (fsize > (unsigned long long)maxBytes) ? @"file exceeds size limit" : @"";
    int32_t hid = 0;
    if (err.length == 0) {
        NSString *tmpName = [NSString stringWithFormat:@"carafe_paste_%@.%@", [[NSUUID UUID] UUIDString], ext];
        NSString *tmpPath = [NSTemporaryDirectory() stringByAppendingPathComponent:tmpName];
        if ([data writeToFile:tmpPath atomically:YES]) {
            hid = carafe_register_file_handle_path(tmpPath);
        }
    }
    if ((err.length > 0 || hid > 0) &&
        carafe_on_file_handle("paste", nid, hid, name.UTF8String ?: "", mime.UTF8String ?: "", sz, err.UTF8String ?: "", NULL)) {
        carafe_platform_schedule_redraw();
        return YES;
    }
    if (hid > 0) carafe_host_file_close(hid);
    NSString *b64 = (err.length == 0) ? [data base64EncodedStringWithOptions:0] : @"";
    carafe_on_file_pasted(nid, name.UTF8String ?: "", mime.UTF8String ?: "", sz, b64.UTF8String ?: "", err.UTF8String ?: "", NULL);
    carafe_platform_schedule_redraw();
    return YES;
}

- (CGRect)currentEditMenuTargetRect {
    CGRect inner = CGRectZero;
    if (_imeBridgeActive && _imeFocused) {
        int32_t ix = carafe_ime_info(14, NULL);
        int32_t iy = carafe_ime_info(15, NULL);
        int32_t iw = carafe_ime_info(16, NULL);
        int32_t ih = carafe_ime_info(17, NULL);
        if (iw > 0 && ih > 0) inner = CGRectMake((CGFloat)ix, (CGFloat)iy, (CGFloat)iw, (CGFloat)ih);
    }
    if (CGRectIsEmpty(inner)) inner = _imeCaretRect;

    CGRect r;
    UITextRange *sel = self.selectedTextRange;
    if (sel && !sel.isEmpty) {
        CGRect a = [self caretRectForPosition:sel.start];
        CGRect b = [self caretRectForPosition:sel.end];
        if (fabs(a.origin.y - b.origin.y) < 1.0) {
            CGFloat minX = MIN(a.origin.x, b.origin.x);
            CGFloat maxX = MAX(a.origin.x, b.origin.x);
            r = CGRectMake(minX, a.origin.y, MAX(2.0, maxX - minX), MAX(16.0, a.size.height));
        } else {
            CGFloat minY = MIN(a.origin.y, b.origin.y);
            CGFloat maxY = MAX(CGRectGetMaxY(a), CGRectGetMaxY(b));
            CGFloat rx = !CGRectIsEmpty(inner) ? inner.origin.x : MIN(a.origin.x, b.origin.x);
            CGFloat rw = !CGRectIsEmpty(inner) ? inner.size.width : MAX(2.0, fabs(b.origin.x - a.origin.x));
            r = CGRectMake(rx, minY, MAX(2.0, rw), MAX(16.0, maxY - minY));
        }
        if (!CGRectIsEmpty(inner)) {
            CGRect clipped = CGRectIntersection(r, CGRectInset(inner, -4.0, -4.0));
            if (!CGRectIsNull(clipped) && clipped.size.height >= 4.0) r = clipped;
        }
        // Leave vertical clearance for the top lollipop selection handle.
        r = CGRectInset(r, 0.0, -6.0);
    } else {
        UITextPosition *pos = sel ? sel.start : self.endOfDocument;
        r = [self caretRectForPosition:pos];
        if (r.size.height < 12.0) r.size.height = 18.0;
        if (r.size.width < 2.0) r.size.width = 2.0;
        r = CGRectInset(r, 0.0, -2.0);
    }
    if (!CGRectIsEmpty(self.bounds)) {
        CGFloat x = MAX(self.bounds.origin.x, MIN(CGRectGetMaxX(self.bounds) - 2.0, r.origin.x));
        CGFloat y = MAX(self.bounds.origin.y, MIN(CGRectGetMaxY(self.bounds) - 2.0, r.origin.y));
        CGFloat w = MAX(2.0, MIN(CGRectGetMaxX(self.bounds) - x, r.size.width));
        CGFloat h = MAX(2.0, MIN(CGRectGetMaxY(self.bounds) - y, r.size.height));
        r = CGRectMake(x, y, w, h);
    }
    return r;
}

- (void)dismissEditMenu {
    _pendingReopenEditMenu = NO;
    if (@available(iOS 16.0, *)) {
        if (_editMenuInteraction && (_editMenuVisible || _editMenuDismissing)) {
            [_editMenuInteraction dismissMenu];
        }
    }
    _editMenuVisible = NO;
}

- (void)presentEditMenuNow {
    if (@available(iOS 16.0, *)) {
        if (!_editMenuInteraction || !self.window) return;
        if (![self hasAvailableEditMenuActions]) return;
        CGRect target = [self currentEditMenuTargetRect];
        _editMenuTargetRect = target;
        CGPoint pt = CGPointMake(CGRectGetMidX(target), CGRectGetMinY(target));
        UIEditMenuConfiguration *cfg = [UIEditMenuConfiguration configurationWithIdentifier:nil sourcePoint:pt];
        cfg.preferredArrowDirection = UIEditMenuArrowDirectionAutomatic;
        [_editMenuInteraction presentEditMenuWithConfiguration:cfg];
    }
}

- (void)scheduleReopenEditMenu {
    _pendingReopenEditMenu = YES;
    BOOL waitForDismiss = (_editMenuVisible || _editMenuDismissing);
    if (@available(iOS 16.0, *)) {
        if (_editMenuInteraction && _editMenuVisible && !_editMenuDismissing) {
            [_editMenuInteraction dismissMenu];
        }
    }
    __weak typeof(self) weakSelf = self;
    void (^tryPresent)(void) = ^{
        CarafeIOSView *s = weakSelf;
        if (!s || !s->_pendingReopenEditMenu || s->_editMenuDismissing) return;
        s->_pendingReopenEditMenu = NO;
        if (s->_imeFocused && s->_markedText.length == 0 && s->_docSel.length > 0 && [s hasAvailableEditMenuActions]) {
            s->_lastEditMenuState = 2;
            if (s->_imeBridgeActive) s->_lastPresentedEditMenuGen = carafe_ime_info(21, NULL);
            [s presentEditMenuNow];
        }
    };
    if (waitForDismiss) {
        // Primary path is willDismissMenuForConfiguration's animator completion;
        // fallback fires only if UIKit dismissed without invoking the delegate.
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.25 * NSEC_PER_SEC)), dispatch_get_main_queue(), tryPresent);
    } else {
        dispatch_async(dispatch_get_main_queue(), tryPresent);
    }
}

- (void)syncEditMenuFromSidraAllowPresent:(BOOL)allowPresent {
    if (!_imeBridgeActive) return;
    int32_t state = carafe_ime_info(20, NULL);
    int32_t gen = carafe_ime_info(21, NULL);
    if (state <= 0 || ![self isFirstResponder] || !_imeFocused || _markedText.length > 0) {
        _lastEditMenuState = 0;
        if (_editMenuVisible) [self dismissEditMenu];
        return;
    }
    if (allowPresent && (gen != _lastPresentedEditMenuGen || state != _lastEditMenuState)) {
        _lastPresentedEditMenuGen = gen;
        _lastEditMenuState = state;
        if (![self hasAvailableEditMenuActions]) {
            if (_editMenuVisible) [self dismissEditMenu];
            return;
        }
        if (_editMenuVisible || _editMenuDismissing) {
            _pendingReopenEditMenu = YES;
            if (@available(iOS 16.0, *)) {
                if (_editMenuVisible && !_editMenuDismissing) [_editMenuInteraction dismissMenu];
            }
            __weak typeof(self) weakSelf = self;
            dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(0.25 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
                CarafeIOSView *s = weakSelf;
                if (!s || !s->_pendingReopenEditMenu || s->_editMenuDismissing) return;
                s->_pendingReopenEditMenu = NO;
                if (carafe_ime_info(20, NULL) > 0 && [s hasAvailableEditMenuActions]) {
                    [s presentEditMenuNow];
                }
            });
        } else {
            [self presentEditMenuNow];
        }
    } else if (_editMenuVisible) {
        CGRect cur = [self currentEditMenuTargetRect];
        if (fabs(cur.origin.x - _editMenuTargetRect.origin.x) > 2.0 ||
            fabs(cur.origin.y - _editMenuTargetRect.origin.y) > 2.0 ||
            fabs(cur.size.width - _editMenuTargetRect.size.width) > 2.0 ||
            fabs(cur.size.height - _editMenuTargetRect.size.height) > 2.0) {
            _editMenuTargetRect = cur;
            if (@available(iOS 16.0, *)) {
                [_editMenuInteraction updateVisibleMenuPositionAnimated:NO];
            }
        }
    }
}

- (CGRect)editMenuInteraction:(UIEditMenuInteraction *)interaction
    targetRectForConfiguration:(UIEditMenuConfiguration *)configuration API_AVAILABLE(ios(16.0)) {
    (void)interaction; (void)configuration;
    _editMenuTargetRect = [self currentEditMenuTargetRect];
    return _editMenuTargetRect;
}

- (void)editMenuInteraction:(UIEditMenuInteraction *)interaction
    willPresentMenuForConfiguration:(UIEditMenuConfiguration *)configuration
    animator:(id<UIEditMenuInteractionAnimating>)animator API_AVAILABLE(ios(16.0)) {
    (void)interaction; (void)configuration; (void)animator;
    _editMenuVisible = YES;
    _editMenuDismissing = NO;
}

- (void)editMenuInteraction:(UIEditMenuInteraction *)interaction
    willDismissMenuForConfiguration:(UIEditMenuConfiguration *)configuration
    animator:(id<UIEditMenuInteractionAnimating>)animator API_AVAILABLE(ios(16.0)) {
    (void)interaction; (void)configuration;
    _editMenuVisible = NO;
    _editMenuDismissing = YES;
    __weak typeof(self) weakSelf = self;
    [animator addCompletion:^{
        CarafeIOSView *s = weakSelf;
        if (!s) return;
        s->_editMenuDismissing = NO;
        if (s->_pendingReopenEditMenu) {
            s->_pendingReopenEditMenu = NO;
            if (s->_imeFocused && s->_markedText.length == 0 && [s hasAvailableEditMenuActions]) {
                int32_t st = s->_imeBridgeActive ? carafe_ime_info(20, NULL) : (s->_docSel.length > 0 ? 2 : 0);
                if (st > 0) {
                    s->_lastEditMenuState = st;
                    if (s->_imeBridgeActive) s->_lastPresentedEditMenuGen = carafe_ime_info(21, NULL);
                    [s presentEditMenuNow];
                }
            }
        }
    }];
}

- (void)cut:(id)sender {
    (void)sender;
    if (!_imeFocused || _docSel.length == 0) return;
    [self dismissEditMenu];
    if (_markedText.length > 0) [self unmarkText];
    carafe_key_down("x", 0, 1, NULL);
    [self syncImeFromSidraNotify:YES];
    carafe_platform_schedule_redraw();
}

- (void)copy:(id)sender {
    (void)sender;
    if (!_imeFocused || _docSel.length == 0) return;
    [self dismissEditMenu];
    if (_markedText.length > 0) [self unmarkText];
    carafe_key_down("c", 0, 1, NULL);
    if (_imeBridgeActive) _lastPresentedEditMenuGen = carafe_ime_info(21, NULL);
    carafe_platform_schedule_redraw();
}

- (void)paste:(id)sender {
    (void)sender;
    if (!_imeFocused) return;
    [self dismissEditMenu];
    if (_markedText.length > 0) [self unmarkText];
    UIPasteboard *pb = [self activePasteboard];
    if (pb.hasStrings) {
        carafe_key_down("v", 0, 1, NULL);
        if ([self isFirstResponder] && ![self isInUIKitMutation]) [self syncImeFromSidraNotify:YES];
        carafe_platform_schedule_redraw();
    } else if (pb.hasImages) {
        [self deliverPastedImageFromPasteboard:pb];
    }
}

- (void)select:(id)sender {
    (void)sender;
    if (!_imeFocused || _docText.length == 0 || _markedText.length > 0) return;
    NSUInteger caret = MIN(_docSel.location, _docText.length);
    UITextPosition *pos = [CarafeTextPos pos:(NSInteger)caret];
    UITextRange *wordRange = [self.tokenizer rangeEnclosingPosition:pos
                                                    withGranularity:UITextGranularityWord
                                                        inDirection:UITextStorageDirectionForward];
    if (!wordRange || wordRange.isEmpty) {
        wordRange = [self.tokenizer rangeEnclosingPosition:pos
                                           withGranularity:UITextGranularityWord
                                               inDirection:UITextStorageDirectionBackward];
    }
    if (!wordRange || wordRange.isEmpty) {
        NSUInteger idx = (caret < _docText.length) ? caret : (_docText.length - 1);
        NSRange cr = [_docText rangeOfComposedCharacterSequenceAtIndex:idx];
        wordRange = [CarafeTextRng rng:cr];
    }
    if (self.inputDelegate) [self.inputDelegate selectionWillChange:self];
    [self setSelectedTextRange:wordRange];
    if (self.inputDelegate) [self.inputDelegate selectionDidChange:self];
    carafe_platform_schedule_redraw();
    [self scheduleReopenEditMenu];
}

- (void)selectAll:(id)sender {
    (void)sender;
    if (!_imeFocused || _docText.length == 0) return;
    if (_markedText.length > 0) [self unmarkText];
    carafe_key_down("a", 0, 1, NULL);
    [self syncImeFromSidraNotify:YES];
    carafe_platform_schedule_redraw();
    [self scheduleReopenEditMenu];
}

@end

@implementation CarafeStatusBarScrollView

- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (!self) return nil;
    self.backgroundColor = UIColor.clearColor;
    self.showsVerticalScrollIndicator = NO;
    self.showsHorizontalScrollIndicator = NO;
    self.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    self.bounces = NO;
    self.delaysContentTouches = NO;
    self.canCancelContentTouches = NO;
    self.scrollEnabled = YES;
    self.scrollsToTop = YES;
    self.panGestureRecognizer.enabled = NO;
    self.pinchGestureRecognizer.enabled = NO;
    self.contentSize = CGSizeMake(MAX(1.0, frame.size.width), MAX(2.0, frame.size.height + 1.0));
    [super setContentOffset:CGPointMake(0.0, 1.0)];
    return self;
}

- (void)layoutSubviews {
    [super layoutSubviews];
    CGSize sz = self.bounds.size;
    if (sz.width > 0 && sz.height > 0) {
        CGSize targetContent = CGSizeMake(sz.width, sz.height + 1.0);
        if (!CGSizeEqualToSize(self.contentSize, targetContent)) {
            self.contentSize = targetContent;
        }
        if (fabs(self.contentOffset.x) > 0.01 || fabs(self.contentOffset.y - 1.0) > 0.01) {
            [super setContentOffset:CGPointMake(0.0, 1.0)];
        }
        if (self.contentView) {
            CGRect targetFrame = CGRectMake(0.0, 1.0, sz.width, sz.height);
            if (!CGRectEqualToRect(self.contentView.frame, targetFrame)) {
                self.contentView.frame = targetFrame;
            }
        }
    }
}

- (void)safeAreaInsetsDidChange {
    [super safeAreaInsetsDidChange];
    if (self.contentView) [self.contentView syncSafeAreaAndTheme];
}

- (void)setContentOffset:(CGPoint)contentOffset {
    (void)contentOffset;
    [super setContentOffset:CGPointMake(0.0, 1.0)];
}

- (void)setContentOffset:(CGPoint)contentOffset animated:(BOOL)animated {
    (void)contentOffset; (void)animated;
    [super setContentOffset:CGPointMake(0.0, 1.0) animated:NO];
}

- (void)scrollRectToVisible:(CGRect)rect animated:(BOOL)animated {
    (void)rect; (void)animated;
}

- (BOOL)touchesShouldBegin:(NSSet<UITouch *> *)touches withEvent:(UIEvent *)event inContentView:(UIView *)view {
    (void)touches; (void)event; (void)view;
    return YES;
}

- (BOOL)touchesShouldCancelInContentView:(UIView *)view {
    (void)view;
    return NO;
}

@end

@interface CarafeSceneDelegate : UIResponder <UIWindowSceneDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation CarafeSceneDelegate

- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)opts {
    (void)session; (void)opts;
    if (![scene isKindOfClass:[UIWindowScene class]]) return;
    UIWindowScene *ws = (UIWindowScene *)scene;
    CGRect bounds = ws.coordinateSpace.bounds;
    self.window = [[UIWindow alloc] initWithWindowScene:ws];
    UIViewController *vc = [[UIViewController alloc] init];
    CarafeStatusBarScrollView *hostScroll = [[CarafeStatusBarScrollView alloc] initWithFrame:bounds];
    hostScroll.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    CarafeIOSView *view = [[CarafeIOSView alloc] initWithFrame:CGRectMake(0.0, 1.0, bounds.size.width, bounds.size.height)];
    hostScroll.contentView = view;
    hostScroll.delegate = view;
    [hostScroll addSubview:view];
    g_ios_view = view;
    vc.view = hostScroll;
    self.window.rootViewController = vc;
    [self.window makeKeyAndVisible];
    [view syncSafeAreaAndTheme];
    [view redrawIfDirty:YES];
}

- (void)sceneWillEnterForeground:(UIScene *)scene {
    (void)scene;
    carafe_on_lifecycle(1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)sceneDidEnterBackground:(UIScene *)scene {
    (void)scene;
    if (g_ios_view) [g_ios_view dismissEditMenu];
    carafe_on_lifecycle(0, NULL);
}

@end

@interface CarafeIOSAppDelegate : UIResponder <UIApplicationDelegate>
@property (strong, nonatomic) UIWindow *window;
@end

@implementation CarafeIOSAppDelegate

- (UISceneConfiguration *)application:(UIApplication *)application configurationForConnectingSceneSession:(UISceneSession *)session options:(UISceneConnectionOptions *)opts {
    (void)application; (void)opts;
    UISceneConfiguration *cfg = [[UISceneConfiguration alloc] initWithName:@"Default Configuration" sessionRole:session.role];
    cfg.delegateClass = [CarafeSceneDelegate class];
    return cfg;
}

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application; (void)launchOptions;
    return YES;
}

- (void)applicationWillEnterForeground:(UIApplication *)application {
    (void)application;
    carafe_on_lifecycle(1, NULL);
    carafe_platform_schedule_redraw();
}

- (void)applicationDidEnterBackground:(UIApplication *)application {
    (void)application;
    carafe_on_lifecycle(0, NULL);
}

@end

int main(int argc, char *argv[]) {
    __sidra_carafe_boot();
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([CarafeIOSAppDelegate class]));
    }
}
