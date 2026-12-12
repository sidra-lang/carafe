// Exercise the actual UITextInput adapter against a synchronous UTF-16 document.
#import <UIKit/UIKit.h>

@interface CarafeIOSView : UIView <UITextInput>
- (void)syncImeFromSidraNotify:(BOOL)notify;
@end

static NSMutableString *doc;
static NSRange selection;
static int32_t gen;

int32_t carafe_ime_info(int32_t field, void *fv) {
    switch (field) {
        case 0: case 1: return 1;
        case 2: return (int32_t)selection.location;
        case 3: return (int32_t)NSMaxRange(selection);
        case 8: return gen;
        default: return 0;
    }
}
const char *carafe_ime_text(void *fv) { return doc.UTF8String; }
void carafe_ime_preedit(const char *pre, void *fv) { gen++; }
void carafe_ime_set_selection(int32_t start, int32_t end, void *fv) {
    selection = NSMakeRange(start, end - start);
    gen++;
}
void carafe_ime_commit(const char *txt, void *fv) {
    NSString *s = @(txt);
    [doc replaceCharactersInRange:selection withString:s];
    selection = NSMakeRange(selection.location + s.length, 0);
    gen++;
}

static void moveCaret(id<UITextInput> input, NSInteger delta) {
    UITextPosition *p = [input positionFromPosition:input.selectedTextRange.start offset:delta];
    input.selectedTextRange = [input textRangeFromPosition:p toPosition:p];
}

int main(void) {
    @autoreleasepool {
        CarafeIOSView *view = [[CarafeIOSView alloc] initWithFrame:CGRectZero];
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
    }
    return 0;
}

// Unrelated callbacks referenced by the UIKit implementation.
void carafe_init(double w, double h, void *fv) { abort(); }
uint8_t carafe_step_frame(double w, double h, void *fv) { abort(); }
void carafe_touch_start(double x, double y, void *fv) { abort(); }
void carafe_touch_move(double x, double y, void *fv) { abort(); }
void carafe_touch_end(double x, double y, void *fv) { abort(); }
void carafe_key_down(const char *key, uint8_t shift, uint8_t cmd, void *fv) { abort(); }
void carafe_on_image_loaded(const char *url, double w, double h, void *fv) { abort(); }
void carafe_on_sse_error(int32_t subId, const char *err, void *fv) { abort(); }
