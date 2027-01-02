extern "C"
{
#include <ngx_config.h>
#include <ngx_core.h>
#include <ngx_event.h>
}

#include "otlp_grpc.h"

#include <charconv>
#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <utility>

#include <google/protobuf/repeated_ptr_field.h>
#include <opentelemetry/proto/common/v1/common.pb.h>
#include <opentelemetry/proto/resource/v1/resource.pb.h>
#include <opentelemetry/proto/trace/v1/trace.pb.h>
#include <quickjs.h>

using opentelemetry::proto::common::v1::InstrumentationScope;
using opentelemetry::proto::common::v1::KeyValue;
using opentelemetry::proto::resource::v1::Resource;
using opentelemetry::proto::trace::v1::Span;
using opentelemetry::proto::trace::v1::Status;

static std::optional<OtlpGrpcExporter> exporter;

class Value
{
    JSContext *ctx;
    JSValue value;

public:
    Value(JSContext *ctx, JSValue value) : ctx(ctx), value(value) {}
    Value(const Value &) = delete;
    Value &operator=(const Value &) = delete;
    ~Value() { JS_FreeValue(ctx, value); }

    Value get(const char *key) const
    {
        return Value(ctx, JS_GetPropertyStr(ctx, value, key));
    }

    bool isNumber() const { return JS_IsNumber(value); }
    bool isUndefined() const { return JS_IsUndefined(value); }

    uint32_t uint32() const
    {
        uint32_t result = 0;
        JS_ToUint32(ctx, &result, value);
        return result;
    }

    double number() const
    {
        double result = 0;
        JS_ToFloat64(ctx, &result, value);
        return result;
    }

    std::string string() const
    {
        size_t length;
        auto release = [this](const char *p) { JS_FreeCString(ctx, p); };
        std::unique_ptr<const char, decltype(release)> str(JS_ToCStringLen(ctx, &length, value), release);
        return str ? std::string(str.get(), length) : std::string{};
    }

    template <typename F>
    void forEach(F visit) const
    {
        JSPropertyEnum *keys = nullptr;
        uint32_t count = 0;
        JS_GetOwnPropertyNames(ctx, &keys, &count, value, JS_GPN_STRING_MASK | JS_GPN_ENUM_ONLY);
        auto release = [this, count](JSPropertyEnum *p) { JS_FreePropertyEnum(ctx, p, count); };
        std::unique_ptr<JSPropertyEnum[], decltype(release)> properties(keys, release);

        for (uint32_t i = 0; i < count; i++)
        {
            JSAtom atom = properties[i].atom;
            visit(Value(ctx, JS_AtomToString(ctx, atom)).string(), Value(ctx, JS_GetProperty(ctx, value, atom)));
        }
    }
};

struct ReadableSpan
{
    Value obj;

    Span span() const
    {
        auto context = obj.get("context");
        Span result;
        result.set_name(obj.get("name").string());
        result.set_kind(static_cast<Span::SpanKind>(obj.get("kind").uint32() + 1));
        result.set_flags(context.get("traceFlags").uint32());
        result.set_trace_id(id(context.get("traceId")));
        result.set_span_id(id(context.get("spanId")));
        result.set_start_time_unix_nano(timestamp(obj.get("startTimeUnixNano")));
        result.set_end_time_unix_nano(timestamp(obj.get("endTimeUnixNano")));
        *result.mutable_attributes() = attributes(obj.get("attributes"));

        if (auto state = context.get("traceState"); !state.isUndefined())
        {
            result.set_trace_state(state.string());
        }
        if (auto parent = obj.get("parentSpanId"); !parent.isUndefined())
        {
            result.set_parent_span_id(id(parent));
        }
        if (auto status = obj.get("status"); !status.isUndefined())
        {
            result.mutable_status()->set_code(static_cast<Status::StatusCode>(status.get("code").uint32()));
        }
        return result;
    }

    Resource resource() const
    {
        Resource result;
        *result.mutable_attributes() = attributes(obj.get("resource"));
        return result;
    }

    InstrumentationScope scope() const
    {
        InstrumentationScope result;
        result.set_name(obj.get("instrumentationScope").get("name").string());
        return result;
    }

private:
    static std::string id(const Value &value)
    {
        auto bytes = value.string();
        const size_t size = bytes.size() / 2;
        for (size_t i = 0; i < size; i++)
        {
            const char *start = bytes.data() + 2 * i;
            uint8_t byte = 0;
            std::from_chars(start, start + 2, byte, 16);
            bytes[i] = static_cast<char>(byte);
        }
        bytes.resize(size);
        return bytes;
    }

    static uint64_t timestamp(const Value &value)
    {
        auto text = value.string();
        uint64_t nanos = 0;
        std::from_chars(text.data(), text.data() + text.size(), nanos);
        return nanos;
    }

    static google::protobuf::RepeatedPtrField<KeyValue> attributes(const Value &obj)
    {
        google::protobuf::RepeatedPtrField<KeyValue> result;
        obj.forEach([&result](std::string key, const Value &field) {
            auto *entry = result.Add();
            entry->set_key(std::move(key));
            auto *attr = entry->mutable_value();
            if (!field.isNumber())
            {
                attr->set_string_value(field.string());
                return;
            }

            double x = field.number();
            if (x >= -9007199254740991. && x <= 9007199254740991. && x == static_cast<int64_t>(x))
            {
                attr->set_int_value(static_cast<int64_t>(x));
            }
            else
            {
                attr->set_double_value(x);
            }
        });
        return result;
    }
};

static JSValue consume_spans(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv)
{
    if (JS_HasException(ctx))
    {
        // njs Buffer.from(ArrayBuffer) can leak an exception, free it.
        JS_FreeValue(ctx, JS_GetException(ctx));
    }

    const uint32_t count = Value(ctx, JS_GetPropertyStr(ctx, argv[0], "length")).uint32();
    uint32_t consumed = 0;
    for (; consumed < count; consumed++)
    {
        ReadableSpan item{Value(ctx, JS_GetPropertyUint32(ctx, argv[0], consumed))};
        auto span = item.span();
        auto resource = item.resource();
        auto scope = item.scope();
        if (JS_HasException(ctx) || !exporter->consumeSpan(span, resource, scope))
        {
            break;
        }
    }
    return JS_HasException(ctx) ? JS_EXCEPTION : JS_NewUint32(ctx, count - consumed);
}

static int init(JSContext *ctx, JSModuleDef *module)
{
    return JS_SetModuleExport(ctx, module, "consumeSpans", JS_NewCFunction(ctx, consume_spans, "consumeSpans", 1));
}

extern "C" JSModuleDef *js_init_module(JSContext *ctx, const char *name)
{
    JSModuleDef *module = JS_NewCModule(ctx, name, init);
    if (!module || JS_AddModuleExport(ctx, module, "consumeSpans") < 0)
    {
        return nullptr;
    }
    return module;
}

static ngx_event_t tick;
static ngx_msec_t interval = 200;

static void collect(ngx_event_t *ev)
{
    if (ngx_exiting || ngx_terminate)
    {
        return;
    }
    ngx_add_timer(ev, interval);
    exporter->exportTraces();
}

static ngx_int_t start(ngx_cycle_t *cycle)
{
    if (ngx_process != NGX_PROCESS_WORKER && ngx_process != NGX_PROCESS_SINGLE)
    {
        return NGX_OK;
    }

    try
    {
        exporter.emplace();
    }
    catch (const std::invalid_argument &error)
    {
        ngx_log_error(NGX_LOG_EMERG, cycle->log, 0, "%s", error.what());
        return NGX_ERROR;
    }
    catch (...)
    {
        ngx_log_error(NGX_LOG_EMERG, cycle->log, 0, "Failed to initialize OTLP gRPC client");
        return NGX_ERROR;
    }

    const char *delay = std::getenv("OTEL_BSP_SCHEDULE_DELAY");
    if (delay)
    {
        ngx_int_t ms = ngx_atoi((u_char *)delay, std::strlen(delay));
        if (ms > 0)
        {
            interval = ms;
        }
    }
    tick.handler = collect;
    tick.cancelable = 1;
    tick.log = cycle->log;
    ngx_add_timer(&tick, interval);
    return NGX_OK;
}

static void stop(ngx_cycle_t *cycle)
{
    exporter.reset();
}

static ngx_core_module_t module = {ngx_string("qjs_otel"), nullptr, nullptr};
ngx_module_t qjs_otel = {NGX_MODULE_V1, &module, nullptr, NGX_CORE_MODULE,
                         nullptr, nullptr, start, nullptr, nullptr, stop,
                         nullptr, NGX_MODULE_V1_PADDING};
