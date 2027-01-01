#include <curl/curl.h>
#include <ngx_config.h>
#include <ngx_core.h>
#include <ngx_event.h>
#include <ngx_thread_pool.h>
#include <opentelemetry/proto/trace/v1/trace.pb-c.h>
#include <quickjs.h>

typedef Opentelemetry__Proto__Common__V1__KeyValue KeyValue;
typedef Opentelemetry__Proto__Common__V1__AnyValue AnyValue;
typedef Opentelemetry__Proto__Trace__V1__Span Span;

// The worker writes one buffer while libcurl owns the other.
static uint8_t buffers[2][4 * 1024 * 1024];
static uint8_t *buffer = buffers[0];
static size_t used;

typedef struct
{
    uint8_t *start;
    size_t header;
} Group;
static Group resource_group, scope_group;

// Reserve four varint bytes for each enclosing length. Even a full 4 MiB
// buffer fits. Backfilling them never moves the encoded spans.
static void finish(Group group)
{
    uint8_t *p = group.start + 1;
    size_t n = buffer + used - (p + 4);
    p[0] = (n & 127) | 128;
    p[1] = ((n >> 7) & 127) | 128;
    p[2] = ((n >> 14) & 127) | 128;
    p[3] = n >> 21;
}

static int matches(Group group, const uint8_t *bytes, size_t size)
{
    return group.header == size && !memcmp(group.start + 5, bytes, size);
}

static void begin(Group *group, uint8_t tag, const uint8_t *bytes, size_t size)
{
    *group = (Group){buffer + used, size};
    *group->start = tag;
    memcpy(group->start + 5, bytes, size);
    used += 5 + size;
}

static int append(Span *span, uint8_t *resource, size_t r, uint8_t *scope, size_t s)
{
    // A ScopeSpans containing only field 2 encodes exactly one framed span.
    Opentelemetry__Proto__Trace__V1__ScopeSpans item = OPENTELEMETRY__PROTO__TRACE__V1__SCOPE_SPANS__INIT;
    item.spans = &span;
    item.n_spans = 1;
    int new_resource = !used || !matches(resource_group, resource, r);
    int new_scope = new_resource || !matches(scope_group, scope, s);
    size_t size = protobuf_c_message_get_packed_size(&item.base);
    if (new_resource)
        size += 5 + r;
    if (new_scope)
        size += 5 + s;
    if (size > sizeof(buffers[0]) - used)
        return 0;

    if (used && new_scope)
        finish(scope_group);
    if (used && new_resource)
        finish(resource_group);
    // Field 1 of ExportTraceServiceRequest and field 2 of ResourceSpans.
    if (new_resource)
        begin(&resource_group, 0x0a, resource, r);
    if (new_scope)
        begin(&scope_group, 0x12, scope, s);
    used += protobuf_c_message_pack(&item.base, buffer + used);
    return 1;
}

static const char *text(JSContext *ctx, JSValue obj, const char *key)
{
    JSValue value = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(value))
        return NULL;
    const char *s = JS_IsUndefined(value) ? NULL : JS_ToCString(ctx, value);
    JS_FreeValue(ctx, value);
    return s;
}

static int id(JSContext *ctx, const char *s, ProtobufCBinaryData *dest)
{
    if (!s)
        return 0;
    int valid = strlen(s) == 2 * dest->len;
    for (size_t i = 0; valid && i < dest->len; i++)
    {
        ngx_int_t b = ngx_hextoi((u_char *)s + 2 * i, 2);
        if (b == NGX_ERROR)
            valid = 0;
        else
            dest->data[i] = b;
    }
    JS_FreeCString(ctx, s);
    return valid;
}

static int timestamp(JSContext *ctx, JSValue obj, const char *key, uint64_t *out)
{
    const char *s = text(ctx, obj, key);
    if (!s)
        return 0;
    int64_t n = ngx_atoof((u_char *)s, strlen(s));
    JS_FreeCString(ctx, s);
    if (n < 0)
        return 0;
    *out = n;
    return 1;
}

static int number(JSContext *ctx, JSValue obj, const char *key, uint32_t *out)
{
    JSValue value = JS_GetPropertyStr(ctx, obj, key);
    if (JS_IsException(value))
        return 0;
    int ok = JS_IsNumber(value) && JS_ToUint32(ctx, out, value) == 0;
    JS_FreeValue(ctx, value);
    return ok;
}

static void release(JSContext *ctx, KeyValue **attrs, size_t count)
{
    for (size_t i = 0; i < count; i++)
    {
        KeyValue *kv = attrs[i];
        JS_FreeCString(ctx, kv->key);
        if (kv->value->value_case == OPENTELEMETRY__PROTO__COMMON__V1__ANY_VALUE__VALUE_STRING_VALUE)
            JS_FreeCString(ctx, kv->value->string_value);
    }
    js_free(ctx, attrs);
}

static int attributes(JSContext *ctx, JSValue obj, KeyValue ***attrs, size_t *count)
{
    if (!JS_IsObject(obj))
    {
        JS_ThrowTypeError(ctx, "Expected span attributes");
        return 0;
    }
    JSPropertyEnum *keys;
    uint32_t n;
    if (JS_GetOwnPropertyNames(ctx, &keys, &n, obj, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY) < 0)
        return 0;
    if (!n)
    {
        JS_FreePropertyEnum(ctx, keys, n);
        return 1;
    }
    int ok = 0;
    // The generated API wants an array of pointers. Keep the entries and
    // their values in the same allocation until the message is packed.
    KeyValue **list = js_malloc(ctx, n * (sizeof(KeyValue *) + sizeof(KeyValue) + sizeof(AnyValue)));
    if (!list)
        goto done;
    *attrs = list;
    KeyValue *entries = (KeyValue *)(list + n);
    AnyValue *values = (AnyValue *)(entries + n);
    for (uint32_t i = 0; i < n; i++)
    {
        KeyValue *kv = &entries[i];
        AnyValue *v = &values[i];
        opentelemetry__proto__common__v1__key_value__init(kv);
        opentelemetry__proto__common__v1__any_value__init(v);
        kv->key = (char *)JS_AtomToCString(ctx, keys[i].atom);
        if (!kv->key)
            goto done;
        kv->value = v;
        list[(*count)++] = kv;
        JSValue value = JS_GetProperty(ctx, obj, keys[i].atom);
        if (JS_IsException(value))
            goto done;
        if (JS_IsNumber(value))
        {
            double x;
            JS_ToFloat64(ctx, &x, value);
            if (x >= -9007199254740991. && x <= 9007199254740991. && x == (int64_t)x)
            {
                v->value_case = OPENTELEMETRY__PROTO__COMMON__V1__ANY_VALUE__VALUE_INT_VALUE;
                v->int_value = (int64_t)x;
            }
            else
            {
                v->value_case = OPENTELEMETRY__PROTO__COMMON__V1__ANY_VALUE__VALUE_DOUBLE_VALUE;
                v->double_value = x;
            }
        }
        else
        {
            v->value_case = OPENTELEMETRY__PROTO__COMMON__V1__ANY_VALUE__VALUE_STRING_VALUE;
            v->string_value = (char *)JS_ToCString(ctx, value);
        }
        JS_FreeValue(ctx, value);
        if (v->value_case == OPENTELEMETRY__PROTO__COMMON__V1__ANY_VALUE__VALUE_STRING_VALUE && !v->string_value)
            goto done;
    }
    ok = 1;
done:
    JS_FreePropertyEnum(ctx, keys, n);
    return ok;
}

static int encode(JSContext *ctx, JSValue obj, Span *span)
{
    Opentelemetry__Proto__Resource__V1__Resource resource = OPENTELEMETRY__PROTO__RESOURCE__V1__RESOURCE__INIT;
    Opentelemetry__Proto__Common__V1__InstrumentationScope scope =
        OPENTELEMETRY__PROTO__COMMON__V1__INSTRUMENTATION_SCOPE__INIT;
    Opentelemetry__Proto__Trace__V1__ResourceSpans rs = OPENTELEMETRY__PROTO__TRACE__V1__RESOURCE_SPANS__INIT;
    Opentelemetry__Proto__Trace__V1__ScopeSpans ss = OPENTELEMETRY__PROTO__TRACE__V1__SCOPE_SPANS__INIT;
    rs.resource = &resource;
    ss.scope = &scope;
    JSValue sc = JS_GetPropertyStr(ctx, obj, "instrumentationScope");
    if (JS_IsException(sc))
        return 0;
    scope.name = (char *)text(ctx, sc, "name");
    JS_FreeValue(ctx, sc);
    if (!scope.name)
        return 0;

    int ok = 0;
    JSValue res = JS_GetPropertyStr(ctx, obj, "resource");
    if (JS_IsException(res) || !attributes(ctx, res, &resource.attributes, &resource.n_attributes))
        goto done;
    size_t r = protobuf_c_message_get_packed_size(&rs.base);
    size_t s = protobuf_c_message_get_packed_size(&ss.base);
    uint8_t *bytes = js_malloc(ctx, r + s);
    if (!bytes)
        goto done;
    protobuf_c_message_pack(&rs.base, bytes);
    protobuf_c_message_pack(&ss.base, bytes + r);
    ok = append(span, bytes, r, bytes + r, s);
    js_free(ctx, bytes);
done:
    JS_FreeValue(ctx, res);
    JS_FreeCString(ctx, scope.name);
    release(ctx, resource.attributes, resource.n_attributes);
    return ok;
}

static int consume_span(JSContext *ctx, JSValue obj)
{
    Opentelemetry__Proto__Trace__V1__Status status = OPENTELEMETRY__PROTO__TRACE__V1__STATUS__INIT;
    Span span = OPENTELEMETRY__PROTO__TRACE__V1__SPAN__INIT;
    JSValue context = JS_GetPropertyStr(ctx, obj, "context");
    JSValue st = JS_GetPropertyStr(ctx, obj, "status");
    JSValue attrs = JS_GetPropertyStr(ctx, obj, "attributes");

    int ok = 0;
    uint8_t trace[16], child[8], ancestor[8];
    uint32_t kind, code;
    span.trace_id = (ProtobufCBinaryData){16, trace};
    span.span_id = (ProtobufCBinaryData){8, child};
    span.name = (char *)text(ctx, obj, "name");
    span.trace_state = NULL;
    if (!JS_IsObject(context))
        goto done;
    span.trace_state = (char *)text(ctx, context, "traceState");

    if (!span.name || !number(ctx, obj, "kind", &kind) || !number(ctx, context, "traceFlags", &span.flags) ||
        !id(ctx, text(ctx, context, "traceId"), &span.trace_id) ||
        !id(ctx, text(ctx, context, "spanId"), &span.span_id) ||
        !timestamp(ctx, obj, "startTimeUnixNano", &span.start_time_unix_nano) ||
        !timestamp(ctx, obj, "endTimeUnixNano", &span.end_time_unix_nano))
        goto done;
    span.kind = kind + 1;
    const char *parent = text(ctx, obj, "parentSpanId");
    if (parent)
    {
        span.parent_span_id = (ProtobufCBinaryData){8, ancestor};
        if (!id(ctx, parent, &span.parent_span_id))
            goto done;
    }
    if (!JS_IsUndefined(st))
    {
        if (!number(ctx, st, "code", &code))
            goto done;
        status.code = code;
        span.status = &status;
    }
    if (!JS_HasException(ctx) && attributes(ctx, attrs, &span.attributes, &span.n_attributes))
        ok = encode(ctx, obj, &span);
done:
    release(ctx, span.attributes, span.n_attributes);
    JS_FreeCString(ctx, span.name);
    JS_FreeCString(ctx, span.trace_state);
    JS_FreeValue(ctx, context);
    JS_FreeValue(ctx, st);
    JS_FreeValue(ctx, attrs);

    return ok;
}

static JSValue consume_spans(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv)
{
    // njs Buffer.from(ArrayBuffer) can leave a failed TypedArray probe pending.
    // Only report exceptions raised while consuming this batch.
    if (JS_HasException(ctx))
        JS_FreeValue(ctx, JS_GetException(ctx));

    uint32_t count;
    if (argc < 1 || JS_IsArray(ctx, argv[0]) <= 0 || !number(ctx, argv[0], "length", &count))
        return JS_HasException(ctx) ? JS_EXCEPTION : JS_ThrowTypeError(ctx, "Expected an array of spans");

    for (uint32_t i = 0; i < count; i++)
    {
        JSValue span = JS_GetPropertyUint32(ctx, argv[0], i);
        int ok = JS_IsObject(span) && consume_span(ctx, span);
        JS_FreeValue(ctx, span);
        if (!ok)
            return JS_HasException(ctx) ? JS_EXCEPTION : JS_NewUint32(ctx, count - i);
    }
    return JS_NewUint32(ctx, 0);
}

static int init(JSContext *ctx, JSModuleDef *module)
{
    return JS_SetModuleExport(ctx, module, "consumeSpans", JS_NewCFunction(ctx, consume_spans, "consumeSpans", 1));
}

JSModuleDef *js_init_module(JSContext *ctx, const char *name)
{
    JSModuleDef *module = JS_NewCModule(ctx, name, init);
    if (!module || JS_AddModuleExport(ctx, module, "consumeSpans") < 0)
    {
        return NULL;
    }
    return module;
}

static ngx_thread_pool_t *pool;
static ngx_thread_task_t task;
static ngx_event_t tick;
static ngx_msec_t interval = 200;
static CURL *client;
static struct curl_slist *headers;
static size_t length;
static CURLcode result;
static long status;

static size_t discard(char *data, size_t size, size_t count, void *ctx)
{
    return size * count;
}

// Only the pool thread uses the easy handle while the task is active.
static void send_batch(void *data, ngx_log_t *log)
{
    result = curl_easy_setopt(client, CURLOPT_POSTFIELDSIZE, (long)length);
    if (!result)
        result = curl_easy_setopt(client, CURLOPT_POSTFIELDS, data);
    if (!result)
        result = curl_easy_perform(client);
    if (!result)
        result = curl_easy_getinfo(client, CURLINFO_RESPONSE_CODE, &status);
}

static void complete(ngx_event_t *ev)
{
    if (result || status != 200)
    {
        ngx_log_error(NGX_LOG_WARN, ev->log, 0, "Failed to export spans (curl %d, HTTP %l)", (int)result,
                      result ? 0L : status);
    }
}

static void finish_batch(void)
{
    finish(scope_group);
    finish(resource_group);
    length = used;
}

static void collect(ngx_event_t *ev)
{
    if (ngx_exiting || ngx_terminate)
        return;
    ngx_add_timer(ev, interval);
    if (!used || task.event.active)
        return;

    // Hand off the full buffer until NGINX runs the completion handler.
    finish_batch();
    task.ctx = buffer;
    if (ngx_thread_task_post(pool, &task) != NGX_OK)
        return;
    buffer = buffer == buffers[0] ? buffers[1] : buffers[0];
    used = 0;
}

static ngx_int_t start(ngx_cycle_t *cycle)
{
    if (ngx_process != NGX_PROCESS_WORKER && ngx_process != NGX_PROCESS_SINGLE)
    {
        return NGX_OK;
    }

    ngx_str_t name = ngx_string("telemetry");
    pool = ngx_thread_pool_get(cycle, &name);
    if (!pool)
    {
        ngx_log_error(NGX_LOG_EMERG, cycle->log, 0, "Missing telemetry thread pool");
        return NGX_ERROR;
    }

    const char *url = getenv("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
    if (!url || !*url)
    {
        ngx_log_error(NGX_LOG_EMERG, cycle->log, 0, "Missing OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
        return NGX_ERROR;
    }
    if (curl_global_init(CURL_GLOBAL_DEFAULT))
        return NGX_ERROR;
    client = curl_easy_init();
    headers = curl_slist_append(NULL, "Content-Type: application/x-protobuf");
    if (!client || !headers || curl_easy_setopt(client, CURLOPT_URL, url) ||
        curl_easy_setopt(client, CURLOPT_PROTOCOLS_STR, "http,https") ||
        curl_easy_setopt(client, CURLOPT_HTTPHEADER, headers) || curl_easy_setopt(client, CURLOPT_NOSIGNAL, 1L) ||
        curl_easy_setopt(client, CURLOPT_TIMEOUT_MS, 5000L) || curl_easy_setopt(client, CURLOPT_WRITEFUNCTION, discard))
    {
        return NGX_ERROR;
    }

    task.handler = send_batch;
    task.event.handler = complete;
    task.event.log = cycle->log;
    const char *delay = getenv("OTEL_BSP_SCHEDULE_DELAY");
    if (delay)
    {
        ngx_int_t ms = ngx_atoi((u_char *)delay, strlen(delay));
        if (ms > 0)
            interval = ms;
    }
    tick.handler = collect;
    tick.cancelable = 1;
    tick.log = cycle->log;
    ngx_add_timer(&tick, interval);
    return NGX_OK;
}

static void stop(ngx_cycle_t *cycle)
{
    if (!client)
        return;
    // NGINX has drained the thread pool before this exit hook runs.
    if (used)
    {
        finish_batch();
        curl_easy_setopt(client, CURLOPT_TIMEOUT_MS, 1000L);
        send_batch(buffer, cycle->log);
        complete(&task.event);
    }
    curl_easy_cleanup(client);
    curl_slist_free_all(headers);
    curl_global_cleanup();
}

static ngx_core_module_t module = {ngx_string("qjs_otel"), NULL, NULL};
ngx_module_t qjs_otel = {NGX_MODULE_V1, &module, NULL, NGX_CORE_MODULE,      NULL, NULL, start, NULL,
                              NULL,          stop,    NULL, NGX_MODULE_V1_PADDING};
