#include <quickjs.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#define ROOT "/etc/nginx/bundles/"
#define VERSION_LEN 16
#define MAX_BUNDLE_SIZE (16 * 1024 * 1024)

static JSValue load(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv)
{
    char path[sizeof(ROOT ".js") + VERSION_LEN];
    struct stat st;
    size_t len;

    if (argc != 1 || !JS_IsString(argv[0])) {
        return JS_ThrowTypeError(ctx, "Expected a bundle version");
    }

    const char *id = JS_ToCStringLen(ctx, &len, argv[0]);
    if (!id) {
        return JS_EXCEPTION;
    }

    if (len != VERSION_LEN || strspn(id, "0123456789abcdef") != VERSION_LEN) {
        JS_FreeCString(ctx, id);
        return JS_ThrowTypeError(ctx, "Invalid bundle version");
    }

    snprintf(path, sizeof(path), ROOT "%s.js", id);
    JS_FreeCString(ctx, id);

    int fd = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    if (fd < 0) {
        if (errno == ENOENT) {
            JSValue error = JS_NewError(ctx);
            if (JS_IsException(error)) {
                return JS_EXCEPTION;
            }
            JS_SetPropertyStr(ctx, error, "name", JS_NewString(ctx, "BundleNotFoundError"));
            JS_SetPropertyStr(ctx, error, "message", JS_NewString(ctx, "Bundle not found"));
            return JS_Throw(ctx, error);
        }
        return JS_ThrowInternalError(ctx, "Cannot open bundle");
    }

    if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size <= 0
        || st.st_size > MAX_BUNDLE_SIZE) {
        close(fd);
        return JS_ThrowInternalError(ctx, "Invalid bundle file");
    }

    size_t length = st.st_size;
    char *source = js_malloc(ctx, length + 1);
    if (!source) {
        close(fd);
        return JS_EXCEPTION;
    }

    size_t offset = 0;
    while (offset < length) {
        ssize_t n = read(fd, source + offset, length - offset);
        if (n < 0 && errno == EINTR) {
            continue;
        }
        if (n <= 0) {
            break;
        }
        offset += n;
    }
    close(fd);
    if (offset != length) {
        js_free(ctx, source);
        return JS_ThrowInternalError(ctx, "Cannot read bundle");
    }
    source[length] = '\0';
    JSValue result = JS_Eval(ctx, source, length, path, JS_EVAL_TYPE_GLOBAL);
    js_free(ctx, source);
    return result;
}

static int init(JSContext *ctx, JSModuleDef *module)
{
    JSValue fn = JS_NewCFunction(ctx, load, "load", 1);
    if (JS_IsException(fn)) {
        return -1;
    }
    return JS_SetModuleExport(ctx, module, "load", fn);
}

JSModuleDef *js_init_module(JSContext *ctx, const char *name)
{
    JSModuleDef *module = JS_NewCModule(ctx, name, init);
    if (!module || JS_AddModuleExport(ctx, module, "load") < 0) {
        return NULL;
    }
    return module;
}
