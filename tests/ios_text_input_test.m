// Exercise the actual UITextInput & UIEditMenuInteraction adapter against a synchronous UTF-16 document.
#import <UIKit/UIKit.h>
#import <objc/runtime.h>

extern int32_t carafe_host_native_input_edit_menu(void);
extern void carafe_host_clipboard_write(const char *text);
extern void carafe_host_clipboard_read(void);

@interface CarafeIOSView : UIView <UITextInput, UIEditMenuInteractionDelegate>
- (void)syncImeFromSidraNotify:(BOOL)notify;
- (void)focusImeInputId:(int32_t)inputId rect:(CGRect)r enterKeyHint:(NSString *)hint;
- (void)blurIme;
- (CGRect)currentEditMenuTargetRect;
- (BOOL)isInUIKitMutation;
- (NSInteger)uiKitMutationDepth;
@end

@interface MockInputDelegate : NSObject <UITextInputDelegate>
@property (nonatomic) NSInteger textWillChangeCount;
@property (nonatomic) NSInteger textDidChangeCount;
@property (nonatomic) NSInteger selectionWillChangeCount;
@property (nonatomic) NSInteger selectionDidChangeCount;
- (void)reset;
@end
@implementation MockInputDelegate
- (void)reset {
    _textWillChangeCount = 0;
    _textDidChangeCount = 0;
    _selectionWillChangeCount = 0;
    _selectionDidChangeCount = 0;
}
- (void)textWillChange:(id<UITextInput>)textInput { (void)textInput; _textWillChangeCount++; }
- (void)textDidChange:(id<UITextInput>)textInput { (void)textInput; _textDidChangeCount++; }
- (void)selectionWillChange:(id<UITextInput>)textInput { (void)textInput; _selectionWillChangeCount++; }
- (void)selectionDidChange:(id<UITextInput>)textInput { (void)textInput; _selectionDidChangeCount++; }
#if defined(__IPHONE_18_4) && __IPHONE_OS_VERSION_MAX_ALLOWED >= __IPHONE_18_4
- (void)conversationContext:(UIConversationContext *)context didChange:(id<UITextInput>)textInput API_AVAILABLE(ios(18.4)) {
    (void)context; (void)textInput;
}
#endif
@end

static CarafeIOSView *g_observed_view;
static NSInteger g_depth_in_set_selection = -1;
static BOOL g_throw_in_commit = NO;
static int g_mem_warning_cb_count = 0;
static int g_rc_trim_cb_count = 0;

void carafe_on_memory_warning(void *fv) { (void)fv; g_mem_warning_cb_count++; }
void rc_trim(void) { g_rc_trim_cb_count++; }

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
static int32_t mockInputScrollY;
static double mockCaretLineY = 108.0;

int32_t carafe_ime_info(int32_t field, void *fv) {
    (void)fv;
    if (field == 8) return gen;
    if (field == 21) return editMenuGen;
    if (!simulateFocused) return (field == 1) ? -1 : 0;
    switch (field) {
        case 0: case 1: return 1;
        case 2: return (int32_t)selection.location;
        case 3: return (int32_t)NSMaxRange(selection);
        case 13: return mockInputScrollY;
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
    if (g_observed_view) g_depth_in_set_selection = [g_observed_view uiKitMutationDepth];
    selection = NSMakeRange(start, end - start);
    gen++;
}
void carafe_ime_commit(const char *txt, void *fv) {
    (void)fv;
    if (g_throw_in_commit) {
        @throw [NSException exceptionWithName:@"CarafeTestException" reason:@"simulated commit failure" userInfo:nil];
    }
    NSString *s = @(txt);
    [doc replaceCharactersInRange:selection withString:s];
    selection = NSMakeRange(selection.location + s.length, 0);
    gen++;
}
double carafe_ime_caret_rect(int32_t u16Pos, int32_t field, void *fv) {
    (void)fv;
    if (!simulateFocused) return -1.0;
    if (field == 0) return 16.0 + (double)u16Pos * 10.0;
    if (field == 1) return mockCaretLineY;
    if (field == 2) return 22.0;
    return -1.0;
}
int32_t carafe_ime_pos_at_point(double x, double y, void *fv) {
    (void)fv;
    if (!simulateFocused) return -1;
    // Simulate a single-line text area clamped to row 0 (ignores vertical drift).
    (void)y;
    double local = x - 16.0;
    if (local <= 0.0) return 0;
    int32_t idx = (int32_t)llround(local / 10.0);
    if (idx > (int32_t)doc.length) idx = (int32_t)doc.length;
    return idx;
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
    if (!key) return;
    if (!cmd) {
        if (strcmp(key, "Backspace") == 0) {
            if (selection.length > 0) {
                [doc deleteCharactersInRange:selection];
                selection = NSMakeRange(selection.location, 0);
                gen++;
            } else if (selection.location > 0 && selection.location <= doc.length) {
                NSRange prev = [doc rangeOfComposedCharacterSequenceAtIndex:selection.location - 1];
                [doc deleteCharactersInRange:prev];
                selection = NSMakeRange(prev.location, 0);
                gen++;
            }
        }
        return;
    }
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
@property (nonatomic) BOOL probeAfterSetSelectedTextRange;
@property (nonatomic) NSInteger depthAfterSetSelectedTextRange;
@end
@implementation TestableCarafeIOSView
- (BOOL)isFirstResponder { return self.mockFirstResponder || [super isFirstResponder]; }
- (UIPasteboard *)activePasteboard { return (UIPasteboard *)self.mockPB; }
- (void)setSelectedTextRange:(UITextRange *)selectedTextRange {
    [super setSelectedTextRange:selectedTextRange];
    if (self.probeAfterSetSelectedTextRange) {
        self.depthAfterSetSelectedTextRange = [self uiKitMutationDepth];
        // Simulate a re-entrant Sidra sync arriving while the outer UIKit mutation (e.g. unmarkText) is still active.
        gen++;
        [self syncImeFromSidraNotify:YES];
    }
}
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

        // 10. Nested UIKit mutation depth counter across unmarkText -> setSelectedTextRange:
        view.mockFirstResponder = YES;
        MockInputDelegate *delegate = [MockInputDelegate new];
        view.inputDelegate = delegate;
        g_observed_view = view;
        doc = [@"汉字" mutableCopy];
        selection = NSMakeRange(0, 0);
        gen++;
        [view syncImeFromSidraNotify:NO];
        [delegate reset];

        [view setMarkedText:@"abc " selectedRange:NSMakeRange(3, 0)];
        g_depth_in_set_selection = -1;
        view.depthAfterSetSelectedTextRange = -1;
        view.probeAfterSetSelectedTextRange = YES;
        [view unmarkText];
        view.probeAfterSetSelectedTextRange = NO;
        g_observed_view = nil;

        if (g_depth_in_set_selection != 2) {
            fprintf(stderr, "FAIL: expected nested mutation depth 2 inside setSelectedTextRange from unmarkText, got %ld\n",
                    (long)g_depth_in_set_selection);
            return 18;
        }
        if (view.depthAfterSetSelectedTextRange != 1) {
            fprintf(stderr, "FAIL: expected outer mutation depth 1 after nested setSelectedTextRange returned, got %ld\n",
                    (long)view.depthAfterSetSelectedTextRange);
            return 19;
        }
        if ([view uiKitMutationDepth] != 0 || [view isInUIKitMutation]) {
            fprintf(stderr, "FAIL: mutation depth leaked after unmarkText (%ld)\n", (long)[view uiKitMutationDepth]);
            return 20;
        }
        if (delegate.textWillChangeCount != 0 || delegate.textDidChangeCount != 0 ||
            delegate.selectionWillChangeCount != 0 || delegate.selectionDidChangeCount != 0) {
            fprintf(stderr, "FAIL: nested re-entrant sync during unmarkText spuriously notified inputDelegate\n");
            return 21;
        }
        if (![doc isEqualToString:@"abc 汉字"] || !NSEqualRanges(selection, NSMakeRange(3, 0))) {
            fprintf(stderr, "FAIL: unmarkText state mismatch (doc=%s sel=(%lu,%lu))\n",
                    doc.UTF8String, (unsigned long)selection.location, (unsigned long)selection.length);
            return 22;
        }

        // Non-UIKit external sync after unmarkText returns MUST still notify inputDelegate normally.
        [doc setString:@"external"];
        selection = NSMakeRange(8, 0);
        gen++;
        [view syncImeFromSidraNotify:YES];
        if (delegate.textWillChangeCount != 1 || delegate.textDidChangeCount != 1 ||
            delegate.selectionWillChangeCount != 1 || delegate.selectionDidChangeCount != 1) {
            fprintf(stderr, "FAIL: external sync after mutation did not notify inputDelegate\n");
            return 23;
        }

        // 11. Exception unwinding inside a UIKit mutation must not leak _uiKitMutationDepth
        g_throw_in_commit = YES;
        BOOL caught = NO;
        @try {
            [view insertText:@"boom"];
        } @catch (NSException *ex) {
            caught = [ex.name isEqualToString:@"CarafeTestException"];
        }
        g_throw_in_commit = NO;
        if (!caught || [view uiKitMutationDepth] != 0 || [view isInUIKitMutation]) {
            fprintf(stderr, "FAIL: exception unwinding leaked mutation depth (caught=%d depth=%ld)\n",
                    caught, (long)[view uiKitMutationDepth]);
            return 24;
        }

        // Nested replaceRange:withText: keeps outer mutation depth >= 1 across setSelectedTextRange: + delete/insert
        [delegate reset];
        g_observed_view = view;
        doc = [@"abcdef" mutableCopy];
        selection = NSMakeRange(0, 0);
        gen++;
        [view syncImeFromSidraNotify:NO];
        UITextPosition *rStart = [view positionFromPosition:view.beginningOfDocument offset:1];
        UITextPosition *rEnd = [view positionFromPosition:view.beginningOfDocument offset:4];
        UITextRange *midRange = [view textRangeFromPosition:rStart toPosition:rEnd];
        g_depth_in_set_selection = -1;
        view.depthAfterSetSelectedTextRange = -1;
        view.probeAfterSetSelectedTextRange = YES;
        [view replaceRange:midRange withText:@""];
        view.probeAfterSetSelectedTextRange = NO;
        g_observed_view = nil;
        if (g_depth_in_set_selection != 2 || view.depthAfterSetSelectedTextRange != 1 ||
            [view uiKitMutationDepth] != 0 || ![doc isEqualToString:@"aef"] ||
            !NSEqualRanges(selection, NSMakeRange(1, 0)) ||
            delegate.textWillChangeCount != 0 || delegate.selectionWillChangeCount != 0) {
            fprintf(stderr, "FAIL: nested replaceRange:withText:@\"\" mismatch (depthIn=%ld depthAfter=%ld finalDepth=%ld doc=%s)\n",
                    (long)g_depth_in_set_selection, (long)view.depthAfterSetSelectedTextRange,
                    (long)[view uiKitMutationDepth], doc.UTF8String);
            return 31;
        }

        // 12. insertText:@"" / nil contract: deletes active selection, safe no-op when collapsed
        [delegate reset];
        doc = [@"hello world" mutableCopy];
        selection = NSMakeRange(0, 5);
        gen++;
        [view syncImeFromSidraNotify:NO];
        [view insertText:@""];
        if (![doc isEqualToString:@" world"] || !NSEqualRanges(selection, NSMakeRange(0, 0))) {
            fprintf(stderr, "FAIL: insertText:@\"\" with ASCII selection should delete selection (doc=%s sel=(%lu,%lu))\n",
                    doc.UTF8String, (unsigned long)selection.location, (unsigned long)selection.length);
            return 25;
        }
        UITextRange *fullRange = [view textRangeFromPosition:view.beginningOfDocument toPosition:view.endOfDocument];
        if (![[view textInRange:fullRange] isEqualToString:@" world"] || !view.selectedTextRange.isEmpty ||
            [view offsetFromPosition:view.beginningOfDocument toPosition:view.selectedTextRange.start] != 0) {
            fprintf(stderr, "FAIL: UITextInput mirror out of sync after insertText:@\"\" deletion\n");
            return 26;
        }

        // Multi-byte CJK + emoji surrogate pair selection deleted by insertText:@""
        doc = [@"你😀好世界" mutableCopy];
        selection = NSMakeRange(1, 3); // "😀好" (2 + 1 UTF-16 code units)
        gen++;
        [view syncImeFromSidraNotify:NO];
        [view insertText:@""];
        if (![doc isEqualToString:@"你世界"] || !NSEqualRanges(selection, NSMakeRange(1, 0))) {
            fprintf(stderr, "FAIL: insertText:@\"\" with CJK/emoji selection mismatch (doc=%s sel=(%lu,%lu))\n",
                    doc.UTF8String, (unsigned long)selection.location, (unsigned long)selection.length);
            return 27;
        }

        // Collapsed caret (start, middle, end): insertText:@"" and insertText:nil must be safe no-ops
        doc = [@"keep me" mutableCopy];
        for (NSNumber *pos in @[@0, @4, @7]) {
            selection = NSMakeRange(pos.unsignedIntegerValue, 0);
            gen++;
            [view syncImeFromSidraNotify:NO];
            [view insertText:@""];
            [view insertText:(NSString * _Nonnull)nil];
            if (![doc isEqualToString:@"keep me"] || !NSEqualRanges(selection, NSMakeRange(pos.unsignedIntegerValue, 0))) {
                fprintf(stderr, "FAIL: insertText:@\"\" with collapsed caret at %lu mutated text (doc=%s)\n",
                        (unsigned long)pos.unsignedIntegerValue, doc.UTF8String);
                return 28;
            }
        }

        // Active marked text + insertText:@"" clears marked text without deleting surrounding document text
        doc = [@"hello" mutableCopy];
        selection = NSMakeRange(2, 0);
        gen++;
        [view syncImeFromSidraNotify:NO];
        [view setMarkedText:@"ni" selectedRange:NSMakeRange(2, 0)];
        [view insertText:@""];
        if (view.markedTextRange != nil || ![doc isEqualToString:@"hello"] || !NSEqualRanges(selection, NSMakeRange(2, 0))) {
            fprintf(stderr, "FAIL: insertText:@\"\" with active markedText corrupted document (doc=%s)\n", doc.UTF8String);
            return 29;
        }

        // Stale local selection mirror when Sidra already collapsed selection must not trigger unintended backspace
        doc = [@"hello" mutableCopy];
        selection = NSMakeRange(0, 5);
        gen++;
        [view syncImeFromSidraNotify:NO];
        selection = NSMakeRange(5, 0); // Sidra collapsed externally before mirror resynced
        gen++;
        [view insertText:@""];
        if (![doc isEqualToString:@"hello"] || !NSEqualRanges(selection, NSMakeRange(5, 0))) {
            fprintf(stderr, "FAIL: insertText:@\"\" with stale local selection deleted text (doc=%s)\n", doc.UTF8String);
            return 30;
        }
        // 12. Spacebar floating cursor (system keyboard) & adjustTextPosition (custom keyboard / Juxu)
        // Fresh sync on beginFloatingCursorAtPoint: even when Sidra caret changed externally
        doc = [@"Hi你好😀!" mutableCopy]; // UTF-16 length 7 (😀 occupies 4..5)
        selection = NSMakeRange(7, 0);
        mockInputScrollY = 0;
        gen++;
        [view syncImeFromSidraNotify:NO];
        selection = NSMakeRange(6, 0); // external change before floating cursor starts
        gen++;
        [view beginFloatingCursorAtPoint:CGPointMake(200.0, 600.0)];
        if ([view offsetFromPosition:view.beginningOfDocument toPosition:view.selectedTextRange.start] != 6 ||
            !view.selectedTextRange.isEmpty) {
            fprintf(stderr, "FAIL: beginFloatingCursorAtPoint: did not sync latest Sidra selection\n");
            return 31;
        }
        // Drag left 30pt with ±15pt vertical wobble: moves smoothly from 6 -> 3
        [view updateFloatingCursorAtPoint:CGPointMake(170.0, 585.0)];
        if (!NSEqualRanges(selection, NSMakeRange(3, 0)) ||
            [view offsetFromPosition:view.beginningOfDocument toPosition:view.selectedTextRange.start] != 3 ||
            !view.selectedTextRange.isEmpty) {
            fprintf(stderr, "FAIL: floating cursor drag left with -15pt wobble expected 3, got (%lu,%lu)\n",
                    (unsigned long)selection.location, (unsigned long)selection.length);
            return 32;
        }
        // Drag right 10pt with +15pt wobble (3 -> 4, before emoji) and another 10pt (4 -> 5 snaps across surrogate to 6, stays collapsed)
        [view updateFloatingCursorAtPoint:CGPointMake(180.0, 615.0)];
        if (!NSEqualRanges(selection, NSMakeRange(4, 0))) {
            fprintf(stderr, "FAIL: floating cursor drag right to emoji start expected (4,0), got (%lu,%lu)\n",
                    (unsigned long)selection.location, (unsigned long)selection.length);
            return 33;
        }
        [view updateFloatingCursorAtPoint:CGPointMake(190.0, 615.0)];
        if (!NSEqualRanges(selection, NSMakeRange(6, 0))) {
            fprintf(stderr, "FAIL: floating cursor across emoji surrogate expected (6,0), got (%lu,%lu)\n",
                    (unsigned long)selection.location, (unsigned long)selection.length);
            return 34;
        }
        // End floating cursor ignores subsequent updates
        [view endFloatingCursor];
        [view updateFloatingCursorAtPoint:CGPointMake(140.0, 600.0)];
        if (!NSEqualRanges(selection, NSMakeRange(6, 0))) {
            fprintf(stderr, "FAIL: updateFloatingCursorAtPoint: mutated selection after endFloatingCursor\n");
            return 35;
        }
        // Custom keyboard (Juxu) path: positionFromPosition:offset: across emoji + setSelectedTextRange:
        moveCaret(view, -1); // 6 -> 5 snaps left to 4
        if (!NSEqualRanges(selection, NSMakeRange(4, 0))) {
            fprintf(stderr, "FAIL: moveCaret(-1) across emoji expected 4, got %lu\n", (unsigned long)selection.location);
            return 36;
        }
        moveCaret(view, 1); // 4 -> 5 snaps right to 6
        if (!NSEqualRanges(selection, NSMakeRange(6, 0))) {
            fprintf(stderr, "FAIL: moveCaret(+1) across emoji expected 6, got %lu\n", (unsigned long)selection.location);
            return 37;
        }
        // Active markedText blocks floating cursor movement
        [view setMarkedText:@"a" selectedRange:NSMakeRange(1, 0)];
        [view beginFloatingCursorAtPoint:CGPointMake(200.0, 600.0)];
        [view updateFloatingCursorAtPoint:CGPointMake(150.0, 600.0)];
        [view endFloatingCursor];
        if (view.markedTextRange == nil) {
            fprintf(stderr, "FAIL: floating cursor cleared active markedText\n");
            return 38;
        }
        [view setMarkedText:@"" selectedRange:NSMakeRange(0, 0)];

        view.inputDelegate = nil;

        // Memory warning observer & iOS 64 MiB image budget + zero observer leak on dealloc.
        __weak CarafeIOSView *weakMemView = nil;
        @autoreleasepool {
            CarafeIOSView *memView = [[CarafeIOSView alloc] initWithFrame:CGRectMake(0, 0, 100, 100)];
            weakMemView = memView;
            Ivar initedIv = class_getInstanceVariable([memView class], "_inited");
            *(BOOL *)((char *)(__bridge void *)memView + ivar_getOffset(initedIv)) = YES;
            Ivar rendererIv = class_getInstanceVariable([memView class], "_renderer");
            id renderer = object_getIvar(memView, rendererIv);
            if (renderer) {
                size_t budget = [[renderer valueForKey:@"imgCacheBudgetBytes"] unsignedLongValue];
                if (budget != (64u * 1024u * 1024u)) {
                    fprintf(stderr, "FAIL: expected iOS 64 MiB imgCacheBudgetBytes, got %zu\n", budget);
                    return 39;
                }
            }
            g_mem_warning_cb_count = 0;
            g_rc_trim_cb_count = 0;
            [[NSNotificationCenter defaultCenter] postNotificationName:UIApplicationDidReceiveMemoryWarningNotification object:nil];
            if (g_mem_warning_cb_count != 1 || g_rc_trim_cb_count != 1) {
                fprintf(stderr, "FAIL: memory warning expected cb=1 trim=1, got cb=%d trim=%d\n",
                        g_mem_warning_cb_count, g_rc_trim_cb_count);
                return 40;
            }
        }
        if (weakMemView != nil) {
            fprintf(stderr, "FAIL: CarafeIOSView leaked after autoreleasepool (observer retain cycle?)\n");
            return 41;
        }
        [[NSNotificationCenter defaultCenter] postNotificationName:UIApplicationDidReceiveMemoryWarningNotification object:nil];
        if (g_mem_warning_cb_count != 1 || g_rc_trim_cb_count != 1) {
            fprintf(stderr, "FAIL: memory warning fired after CarafeIOSView dealloc (cb=%d trim=%d)\n",
                    g_mem_warning_cb_count, g_rc_trim_cb_count);
            return 42;
        }

        pb.items = @[];
        fprintf(stderr, "[PASS] iOS UITextInput + UIEditMenuInteraction actions, targetRect, markedText, nested mutation depth, empty insertText, floating cursor & memory warning contract\n");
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
