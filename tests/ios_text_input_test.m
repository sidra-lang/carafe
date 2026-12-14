// Exercise the actual UITextInput & UIEditMenuInteraction adapter against a synchronous UTF-16 document.
#import <UIKit/UIKit.h>

extern int32_t carafe_host_native_input_edit_menu(void);
extern void carafe_host_clipboard_write(const char *text);
extern void carafe_host_clipboard_read(void);

@interface CarafeIOSView : UIView <UITextInput, UIEditMenuInteractionDelegate>
- (void)syncImeFromSidraNotify:(BOOL)notify;
- (void)focusImeInputId:(int32_t)inputId rect:(CGRect)r enterKeyHint:(NSString *)hint;
- (void)blurIme;
- (CGRect)currentEditMenuTargetRect;
@end

static NSMutableString *doc;
static NSRange selection;
static int32_t gen;
static int32_t editMenuState;
static int32_t editMenuGen;
static int32_t filePasteActive;
static NSMutableString *pastedFileName;
static int32_t pastedFileBytes;
static BOOL simulateFocused = YES;
static int32_t clipboardCallbackCount;

int32_t carafe_ime_info(int32_t field, void *fv) {
    (void)fv;
    if (field == 8) return gen;
    if (field == 21) return editMenuGen;
    if (!simulateFocused) return (field == 1) ? -1 : 0;
    switch (field) {
        case 0: case 1: return 1;
        case 2: return (int32_t)selection.location;
        case 3: return (int32_t)NSMaxRange(selection);
        case 14: return 16;
        case 15: return 100;
        case 16: return 320;
        case 17: return 40;
        case 20: return editMenuState;
        default: return 0;
    }
}
const char *carafe_ime_text(void *fv) { (void)fv; return doc.UTF8String; }
void carafe_ime_preedit(const char *pre, void *fv) { (void)pre; (void)fv; gen++; }
void carafe_ime_set_selection(int32_t start, int32_t end, void *fv) {
    (void)fv;
    selection = NSMakeRange(start, end - start);
    gen++;
}
void carafe_ime_commit(const char *txt, void *fv) {
    (void)fv;
    NSString *s = @(txt);
    [doc replaceCharactersInRange:selection withString:s];
    selection = NSMakeRange(selection.location + s.length, 0);
    gen++;
}
double carafe_ime_caret_rect(int32_t u16Pos, int32_t field, void *fv) {
    (void)fv;
    if (!simulateFocused) return -1.0;
    if (field == 0) return 16.0 + (double)u16Pos * 10.0;
    if (field == 1) return 108.0;
    if (field == 2) return 22.0;
    return -1.0;
}
int32_t carafe_file_paste_info(int32_t field, void *fv) {
    (void)fv;
    if (!filePasteActive) return (field == 1) ? -1 : 0;
    if (field == 0) return 1;
    if (field == 1) return 42;
    if (field == 2) return 1024 * 1024;
    return 0;
}
void carafe_on_file_pasted(int32_t nodeId, const char *name, const char *mime, int32_t sz, const char *b64, const char *err, void *fv) {
    (void)nodeId; (void)mime; (void)b64; (void)err; (void)fv;
    [pastedFileName setString:(name ? @(name) : @"")];
    pastedFileBytes = sz;
}
void carafe_on_clipboard(const char *txt, void *fv) {
    (void)fv;
    clipboardCallbackCount++;
    NSString *s = txt ? @(txt) : @"";
    if (s.length > 0) {
        [doc replaceCharactersInRange:selection withString:s];
        selection = NSMakeRange(selection.location + s.length, 0);
        gen++;
    }
}
@interface MockPasteboard : NSObject
@property (nonatomic, copy) NSString *string;
@property (nonatomic, strong) UIImage *image;
@property (nonatomic, copy) NSData *pngData;
@property (nonatomic, copy) NSArray<NSDictionary<NSString *, id> *> *items;
- (BOOL)hasStrings;
- (BOOL)hasImages;
- (NSData *)dataForPasteboardType:(NSString *)pasteboardType;
@end
@implementation MockPasteboard
- (BOOL)hasStrings { return _string.length > 0; }
- (BOOL)hasImages { return _image != nil || _pngData.length > 0; }
- (void)setItems:(NSArray<NSDictionary<NSString *, id> *> *)items {
    _items = [items copy];
    if (items.count == 0) { _string = nil; _image = nil; _pngData = nil; }
}
- (NSData *)dataForPasteboardType:(NSString *)pasteboardType {
    if ([pasteboardType isEqualToString:@"public.png"]) return _pngData;
    return nil;
}
@end

static MockPasteboard *g_test_pb;

void carafe_key_down(const char *key, uint8_t shift, uint8_t cmd, void *fv) {
    (void)shift; (void)fv;
    if (!cmd || !key) return;
    if (strcmp(key, "a") == 0) {
        selection = NSMakeRange(0, doc.length);
        gen++;
    } else if (strcmp(key, "c") == 0) {
        if (selection.length > 0) {
            NSString *sel = [doc substringWithRange:selection];
            g_test_pb.string = sel;
        }
    } else if (strcmp(key, "x") == 0) {
        if (selection.length > 0) {
            NSString *sel = [doc substringWithRange:selection];
            g_test_pb.string = sel;
            [doc deleteCharactersInRange:selection];
            selection = NSMakeRange(selection.location, 0);
            gen++;
        }
    } else if (strcmp(key, "v") == 0) {
        carafe_on_clipboard(g_test_pb.string.UTF8String ?: "", NULL);
    }
}

static void moveCaret(id<UITextInput> input, NSInteger delta) {
    UITextPosition *p = [input positionFromPosition:input.selectedTextRange.start offset:delta];
    input.selectedTextRange = [input textRangeFromPosition:p toPosition:p];
}

// Helper subclass so headless simctl CLI tests can simulate firstResponder & in-memory pasteboard without XPC pasteboardd.
@interface TestableCarafeIOSView : CarafeIOSView
@property (nonatomic) BOOL mockFirstResponder;
@property (nonatomic, strong) MockPasteboard *mockPB;
@end
@implementation TestableCarafeIOSView
- (BOOL)isFirstResponder { return self.mockFirstResponder || [super isFirstResponder]; }
- (UIPasteboard *)activePasteboard { return (UIPasteboard *)self.mockPB; }
@end

extern void carafe_host_focus_ime(int32_t inputId, const char *text, float x, float y, float w, float h, const char *enterKeyHint);

int main(void) {
    @autoreleasepool {
        pastedFileName = [NSMutableString new];
        if (carafe_host_native_input_edit_menu() != 1) {
            fprintf(stderr, "FAIL: carafe_host_native_input_edit_menu() != 1\n");
            return 1;
        }
        MockPasteboard *pb = [MockPasteboard new];
        TestableCarafeIOSView *view = [[TestableCarafeIOSView alloc] initWithFrame:CGRectMake(0, 0, 390, 844)];
        view.mockFirstResponder = YES;
        view.mockPB = pb;
        // Register g_ios_view indirectly? Wait: carafe_host_clipboard_write uses carafe_ios_pasteboard(),
        // so test direct clipboard write/read through mockPB via carafe_key_down!

        // Verify UIEditMenuInteraction is attached to CarafeIOSView
        BOOL hasEditMenuInteraction = NO;
        if (@available(iOS 16.0, *)) {
            for (id<UIInteraction> inter in view.interactions) {
                if ([inter isKindOfClass:[UIEditMenuInteraction class]]) hasEditMenuInteraction = YES;
            }
        }
        if (!hasEditMenuInteraction) {
            fprintf(stderr, "FAIL: CarafeIOSView missing UIEditMenuInteraction\n");
            return 2;
        }

        // 1. Existing UITextInput CJK/markedText/emoji round-trip tests
        for (NSNumber *marked in @[@NO, @YES]) {
            doc = [@"汉字" mutableCopy];
            selection = NSMakeRange(0, 0);
            [view syncImeFromSidraNotify:NO];
            if (marked.boolValue) {
                [view setMarkedText:@"abc" selectedRange:NSMakeRange(3, 0)];
                [view setMarkedText:@"abc " selectedRange:NSMakeRange(3, 0)];
                [view unmarkText];
            } else {
                [view insertText:@"abc "];
                moveCaret(view, -1);
            }
            NSInteger before = [view offsetFromPosition:view.beginningOfDocument toPosition:view.selectedTextRange.start];
            moveCaret(view, 1); // Space accepts the automatic separator.
            UITextRange *right = [view textRangeFromPosition:view.selectedTextRange.start toPosition:view.endOfDocument];
            fprintf(stderr, "%s: %s, caret %ld -> %lu, right=%s\n", marked.boolValue ? "marked" : "direct",
                    doc.UTF8String, (long)before, (unsigned long)selection.location, [view textInRange:right].UTF8String);
            if (before != 3 || !NSEqualRanges(selection, NSMakeRange(4, 0)) ||
                ![doc isEqual:@"abc 汉字"] || ![[view textInRange:right] isEqual:@"汉字"]) return 1;
        }
        // Marked offsets are relative to the insertion point in UTF-16 units.
        doc = [@"😀汉字" mutableCopy];
        selection = NSMakeRange(2, 0);
        [view syncImeFromSidraNotify:NO];
        [view setMarkedText:@"a😀b" selectedRange:NSMakeRange(1, 2)];
        [view unmarkText];
        if (!NSEqualRanges(selection, NSMakeRange(3, 2)) ||
            ![[view textInRange:view.selectedTextRange] isEqual:@"😀"]) return 1;

        // 2. canPerformAction matrix across empty / caret / partial selection / full selection / markedText / clipboard
        g_test_pb = pb;
        pb.items = @[];
        filePasteActive = 0;
        doc = [@"" mutableCopy];
        selection = NSMakeRange(0, 0);
        gen++;
        [view syncImeFromSidraNotify:NO];
        if ([view canPerformAction:@selector(cut:) withSender:nil] ||
            [view canPerformAction:@selector(copy:) withSender:nil] ||
            [view canPerformAction:@selector(paste:) withSender:nil] ||
            [view canPerformAction:@selector(select:) withSender:nil] ||
            [view canPerformAction:@selector(selectAll:) withSender:nil]) {
            fprintf(stderr, "FAIL: empty input + empty clipboard should allow no actions\n");
            return 3;
        }

        // Empty input + clipboard string -> only paste
        pb.string = @"clip";
        if ([view canPerformAction:@selector(cut:) withSender:nil] ||
            [view canPerformAction:@selector(copy:) withSender:nil] ||
            ![view canPerformAction:@selector(paste:) withSender:nil] ||
            [view canPerformAction:@selector(select:) withSender:nil] ||
            [view canPerformAction:@selector(selectAll:) withSender:nil]) {
            fprintf(stderr, "FAIL: empty input + clipboard string should allow only paste\n");
            return 4;
        }

        // Non-empty input + collapsed caret -> select, selectAll, paste (no cut/copy)
        doc = [@"hello world" mutableCopy];
        selection = NSMakeRange(2, 0);
        gen++;
        [view syncImeFromSidraNotify:NO];
        if ([view canPerformAction:@selector(cut:) withSender:nil] ||
            [view canPerformAction:@selector(copy:) withSender:nil] ||
            ![view canPerformAction:@selector(paste:) withSender:nil] ||
            ![view canPerformAction:@selector(select:) withSender:nil] ||
            ![view canPerformAction:@selector(selectAll:) withSender:nil]) {
            fprintf(stderr, "FAIL: collapsed caret on non-empty input action matrix wrong\n");
            return 5;
        }

        // Active markedText disables edit menu actions
        [view setMarkedText:@"ni" selectedRange:NSMakeRange(2, 0)];
        if ([view canPerformAction:@selector(select:) withSender:nil] ||
            [view canPerformAction:@selector(selectAll:) withSender:nil] ||
            [view canPerformAction:@selector(paste:) withSender:nil]) {
            fprintf(stderr, "FAIL: markedText must suppress edit menu actions\n");
            return 6;
        }
        [view setMarkedText:@"" selectedRange:NSMakeRange(0, 0)];

        // 3. select: selects word at caret -> partial selection allows cut/copy/paste/selectAll, NOT select
        [view select:nil];
        if (!NSEqualRanges(selection, NSMakeRange(0, 5))) {
            fprintf(stderr, "FAIL: select: expected range (0,5) for 'hello', got (%lu,%lu)\n",
                    (unsigned long)selection.location, (unsigned long)selection.length);
            return 7;
        }
        if (![view canPerformAction:@selector(cut:) withSender:nil] ||
            ![view canPerformAction:@selector(copy:) withSender:nil] ||
            ![view canPerformAction:@selector(paste:) withSender:nil] ||
            [view canPerformAction:@selector(select:) withSender:nil] ||
            ![view canPerformAction:@selector(selectAll:) withSender:nil]) {
            fprintf(stderr, "FAIL: partial selection action matrix wrong\n");
            return 8;
        }

        // Target rect for selection spans [16..66] (width ~50)
        CGRect selRect = [view currentEditMenuTargetRect];
        if (selRect.size.width < 45.0 || selRect.size.width > 55.0) {
            fprintf(stderr, "FAIL: unexpected selection target rect width %.1f\n", selRect.size.width);
            return 9;
        }

        // 4. copy: writes selection to pasteboard without deleting text
        [view copy:nil];
        if (![pb.string isEqualToString:@"hello"] || ![doc isEqualToString:@"hello world"]) {
            fprintf(stderr, "FAIL: copy: mismatch (pb=%s doc=%s)\n",
                    pb.string.UTF8String, doc.UTF8String);
            return 10;
        }

        // 5. selectAll: selects entire document -> selectAll: now returns NO
        [view selectAll:nil];
        if (!NSEqualRanges(selection, NSMakeRange(0, doc.length)) ||
            [view canPerformAction:@selector(selectAll:) withSender:nil] ||
            ![view canPerformAction:@selector(cut:) withSender:nil]) {
            fprintf(stderr, "FAIL: selectAll: mismatch\n");
            return 11;
        }

        // 6. cut: copies entire text and empties document
        [view cut:nil];
        if (![pb.string isEqualToString:@"hello world"] || doc.length != 0 || selection.length != 0) {
            fprintf(stderr, "FAIL: cut: mismatch (pb=%s doc=%s)\n",
                    pb.string.UTF8String, doc.UTF8String);
            return 12;
        }

        // 7. paste: inserts clipboard string through Carafe clipboard path
        clipboardCallbackCount = 0;
        [view paste:nil];
        if (clipboardCallbackCount != 1 || ![doc isEqualToString:@"hello world"] || !NSEqualRanges(selection, NSMakeRange(11, 0))) {
            fprintf(stderr, "FAIL: paste: mismatch (cb=%d doc=%s)\n", clipboardCallbackCount, doc.UTF8String);
            return 13;
        }

        // 8. Image paste support: paste: enabled when pasteboard has image and carafe_file_paste_info(0) == 1
        UIGraphicsBeginImageContextWithOptions(CGSizeMake(4, 4), YES, 1.0);
        [[UIColor redColor] setFill];
        UIRectFill(CGRectMake(0, 0, 4, 4));
        UIImage *img = UIGraphicsGetImageFromCurrentImageContext();
        UIGraphicsEndImageContext();
        pb.items = @[];
        pb.image = img;
        pb.pngData = UIImagePNGRepresentation(img);
        filePasteActive = 0;
        if ([view canPerformAction:@selector(paste:) withSender:nil]) {
            fprintf(stderr, "FAIL: image paste should be disabled when filePasteActive == 0\n");
            return 14;
        }
        filePasteActive = 1;
        if (![view canPerformAction:@selector(paste:) withSender:nil]) {
            fprintf(stderr, "FAIL: image paste should be enabled when filePasteActive == 1\n");
            return 15;
        }
        [view paste:nil];
        if (pastedFileBytes <= 0 || ![pastedFileName hasPrefix:@"pasted-image."]) {
            fprintf(stderr, "FAIL: image paste did not deliver file (name=%s bytes=%d)\n",
                    pastedFileName.UTF8String, pastedFileBytes);
            return 16;
        }

        // 9. Unfocused view disallows all edit actions
        view.mockFirstResponder = NO;
        if ([view canPerformAction:@selector(paste:) withSender:nil] ||
            [view canPerformAction:@selector(selectAll:) withSender:nil]) {
            fprintf(stderr, "FAIL: non-first-responder should disallow all actions\n");
            return 17;
        }

        pb.items = @[];
        fprintf(stderr, "[PASS] iOS UITextInput + UIEditMenuInteraction actions, targetRect, markedText & image paste\n");
    }
    return 0;
}

// Unrelated callbacks referenced by the UIKit implementation.
void carafe_init(double w, double h, void *fv) { (void)w; (void)h; (void)fv; abort(); }
uint8_t carafe_step_frame(double w, double h, void *fv) { (void)w; (void)h; (void)fv; abort(); }
void carafe_touch_start(double x, double y, void *fv) { (void)x; (void)y; (void)fv; abort(); }
void carafe_touch_move(double x, double y, void *fv) { (void)x; (void)y; (void)fv; abort(); }
void carafe_touch_end(double x, double y, void *fv) { (void)x; (void)y; (void)fv; abort(); }
void carafe_on_image_loaded(const char *url, double w, double h, void *fv) { (void)url; (void)w; (void)h; (void)fv; abort(); }
void carafe_on_sse_error(int32_t subId, const char *err, void *fv) { (void)subId; (void)err; (void)fv; abort(); }
