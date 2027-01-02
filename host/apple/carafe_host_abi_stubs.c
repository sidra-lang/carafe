/* Unreachable link-time fallback stubs for the Web/Windows/Android `extern "carafe_host_*"`
 * declarations in `src/host.sdr`.
 *
 * On macOS and iOS, 100% of the Carafe host (SVG, HTTP/SSE/Timer/FileHandle, CoreText,
 * Metal Uber renderer, AppKit & UIKit shells) runs in pure Sidra (`src/apple/`) via
 * `carafe.host.registerNativeHostHooks` registered before `carafe_init`. Zero Objective-C
 * source code, zero `owns_main`, zero `boot_symbol`, and zero Sidra memory-layout reads.
 */
#include <stdint.h>

float carafe_host_measure_text(const char *t, int32_t f, float s, int32_t w) { (void)t; (void)f; (void)s; (void)w; return 0.0f; }
void carafe_host_present(void *o, int32_t oc, void *f, int32_t fc, void *i, int32_t ic, void *s, int32_t sc, int32_t bg) { (void)o; (void)oc; (void)f; (void)fc; (void)i; (void)ic; (void)s; (void)sc; (void)bg; }
int32_t carafe_host_present_scroll(float x, float y, float w, float h, float dy, float ty, int32_t ov) { (void)x; (void)y; (void)w; (void)h; (void)dy; (void)ty; (void)ov; return 0; }
int32_t carafe_host_present_elastic_scroll(float x, float y, float w, float h, float dy, float ty, int32_t ov, void *b, int32_t bc, float td) { (void)x; (void)y; (void)w; (void)h; (void)dy; (void)ty; (void)ov; (void)b; (void)bc; (void)td; return 0; }
void carafe_host_set_cursor(const char *c) { (void)c; }
void carafe_host_focus_ime(int32_t id, const char *t, float x, float y, float w, float h, const char *hint) { (void)id; (void)t; (void)x; (void)y; (void)w; (void)h; (void)hint; }
void carafe_host_blur_ime(void) {}
void carafe_host_http_send(int32_t id, const char *m, const char *u, const char *h, const char *b) { (void)id; (void)m; (void)u; (void)h; (void)b; }
void carafe_host_http_send_bytes(int32_t id, const char *m, const char *u, const char *h, void *b, int32_t n) { (void)id; (void)m; (void)u; (void)h; (void)b; (void)n; }
void carafe_host_http_send_file_slice(int32_t id, const char *m, const char *u, const char *h, int32_t fid, int32_t off, int32_t n) { (void)id; (void)m; (void)u; (void)h; (void)fid; (void)off; (void)n; }
void carafe_host_http_abort(int32_t id) { (void)id; }
void carafe_host_file_close(int32_t id) { (void)id; }
const char *carafe_host_file_path(int32_t id) { (void)id; return ""; }
void carafe_host_sse_open(int32_t id, const char *u) { (void)id; (void)u; }
void carafe_host_sse_close(int32_t id) { (void)id; }
void carafe_host_timer_start(int32_t id, int32_t ms, int32_t rep) { (void)id; (void)ms; (void)rep; }
void carafe_host_timer_stop(int32_t id) { (void)id; }
void carafe_host_clipboard_write(const char *t) { (void)t; }
void carafe_host_clipboard_write_rich(const char *p, const char *h) { (void)p; (void)h; }
void carafe_host_clipboard_read(void) {}
void carafe_host_open_url(const char *u) { (void)u; }
void carafe_host_request_redraw(void) {}
int32_t carafe_host_reduced_motion(void) { return 0; }
int32_t carafe_host_dark_mode(void) { return 0; }
int32_t carafe_host_native_input_edit_menu(void) { return 0; }
int32_t carafe_host_modifiers(void) { return 0; }
const char *carafe_host_system_locale(void) { return ""; }
void carafe_host_pick_files(int32_t id, const char *a, int32_t m, int32_t mb) { (void)id; (void)a; (void)m; (void)mb; }
void carafe_host_open_path_dialog(int32_t id, const char *t, int32_t f) { (void)id; (void)t; (void)f; }
void carafe_host_save_path_dialog(int32_t id, const char *t, const char *n) { (void)id; (void)t; (void)n; }
void carafe_host_add_menu_item(const char *mt, const char *it, const char *ke, int32_t mm, int32_t aid) { (void)mt; (void)it; (void)ke; (void)mm; (void)aid; }
void carafe_host_set_file_drop(int32_t e, int32_t mb) { (void)e; (void)mb; }
void carafe_host_upload_image(const char *u, const char *b) { (void)u; (void)b; }
void carafe_host_configure_font_slot(int32_t f, const char *n, float s, int32_t wo, int32_t bw) { (void)f; (void)n; (void)s; (void)wo; (void)bw; }
void carafe_host_invalidate_fonts(void) {}
void carafe_host_window_action(int32_t a) { (void)a; }
void carafe_host_set_window_appearance(int32_t d, int32_t bg) { (void)d; (void)bg; }
const char *carafe_host_render_offscreen_png(void *o, int32_t oc, void *f, int32_t fc, void *i, int32_t ic, void *s, int32_t sc, int32_t bg, float w, float h, float dpr) {
  (void)o; (void)oc; (void)f; (void)fc; (void)i; (void)ic; (void)s; (void)sc; (void)bg; (void)w; (void)h; (void)dpr; return "";
}
