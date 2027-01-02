#include "otlp_grpc.h"

#include <chrono>
#include <cstdlib>
#include <memory>
#include <stdexcept>
#include <strings.h>

#include <absl/log/absl_log.h>
#include <google/protobuf/io/coded_stream.h>
#include <grpcpp/channel.h>
#include <grpcpp/client_context.h>
#include <grpcpp/create_channel.h>
#include <grpcpp/security/credentials.h>
#include <grpcpp/support/byte_buffer.h>
#include <grpcpp/support/slice.h>
#include <grpcpp/support/status.h>
#include <opentelemetry/proto/common/v1/common.pb.h>
#include <opentelemetry/proto/resource/v1/resource.pb.h>
#include <opentelemetry/proto/trace/v1/trace.pb.h>

using google::protobuf::io::CodedOutputStream;
using opentelemetry::proto::common::v1::InstrumentationScope;
using opentelemetry::proto::resource::v1::Resource;
using opentelemetry::proto::trace::v1::Span;

static std::shared_ptr<grpc::Channel> createChannel()
{
    const char *endpoint = std::getenv("OTEL_EXPORTER_OTLP_ENDPOINT");
    if (!endpoint || !*endpoint)
    {
        throw std::invalid_argument("Missing OTEL_EXPORTER_OTLP_ENDPOINT");
    }

    // Match ngx_otel_module's endpoint handling.
    bool tls = strncasecmp(endpoint, "https://", 8) == 0;
    if (tls)
    {
        endpoint += 8;
    }
    else if (strncasecmp(endpoint, "http://", 7) == 0)
    {
        endpoint += 7;
    }
    if (!*endpoint)
    {
        throw std::invalid_argument("Invalid OTEL_EXPORTER_OTLP_ENDPOINT");
    }

    auto credentials = tls ? grpc::SslCredentials({}) : grpc::InsecureChannelCredentials();
    return grpc::CreateChannel(endpoint, credentials);
}

OtlpGrpcExporter::OtlpGrpcExporter() : stub(createChannel()) {}

OtlpGrpcExporter::~OtlpGrpcExporter()
{
    exporting->wait(true);
    exportTraces();
    exporting->wait(true);
}

template <typename Message>
uint8_t *OtlpGrpcExporter::SpanBlock<Message>::begin(uint8_t *cursor, uint8_t tag, const Message &message)
{
    start = cursor;
    *cursor = tag;
    cursor += 5;
    *cursor++ = 0x0a; // Resource and instrumentation scope are both field 1.
    const auto size = message.GetCachedSize();
    cursor = CodedOutputStream::WriteVarint32ToArray(size, cursor);
    metadata = {reinterpret_cast<const char *>(cursor), static_cast<size_t>(size)};
    return message.SerializeWithCachedSizesToArray(cursor);
}

// Reserve four varint bytes for each enclosing length. Even a full 4 MiB
// buffer fits. Backfilling them never moves the encoded spans.
template <typename Message>
void OtlpGrpcExporter::SpanBlock<Message>::end(const uint8_t *cursor) const
{
    uint8_t *p = start + 1;
    size_t n = cursor - (p + 4);
    p[0] = (n & 127) | 128;
    p[1] = ((n >> 7) & 127) | 128;
    p[2] = ((n >> 14) & 127) | 128;
    p[3] = n >> 21;
}

static size_t fieldSize(size_t size)
{
    return 1 + CodedOutputStream::VarintSize32(size) + size;
}

bool OtlpGrpcExporter::consumeSpan(const Span &span, const Resource &resource,
                                   const InstrumentationScope &scope)
{
    bool newResource = !used || this->resource.metadata != resource.SerializeAsString();
    bool newScope = newResource || this->scope.metadata != scope.SerializeAsString();
    size_t spanSize = span.ByteSizeLong();
    size_t size = fieldSize(spanSize);
    if (newResource)
    {
        size += 5 + fieldSize(resource.ByteSizeLong());
    }
    if (newScope)
    {
        size += 5 + fieldSize(scope.ByteSizeLong());
    }
    if (size > sizeof(buffer) - used)
    {
        return false;
    }

    auto *cursor = buffer + used;
    if (used && newScope)
    {
        this->scope.end(cursor);
    }
    if (used && newResource)
    {
        this->resource.end(cursor);
    }
    // Field 1 of ExportTraceServiceRequest and field 2 of ResourceSpans.
    if (newResource)
    {
        cursor = this->resource.begin(cursor, 0x0a, resource);
    }
    if (newScope)
    {
        cursor = this->scope.begin(cursor, 0x12, scope);
    }
    *cursor++ = 0x12; // ScopeSpans.spans
    cursor = CodedOutputStream::WriteVarint32ToArray(spanSize, cursor);
    used = span.SerializeWithCachedSizesToArray(cursor) - buffer;
    return true;
}

void OtlpGrpcExporter::exportTraces() noexcept
{
    if (!used || exporting->load())
    {
        return;
    }

    struct Call
    {
        grpc::ClientContext context;
        grpc::ByteBuffer request, response;

        explicit Call(const grpc::Slice &slice) : request(&slice, 1) {}
    };

    scope.end(buffer + used);
    resource.end(buffer + used);
    exporting->store(true);
    try
    {
        // gRPC owns the copy until the callback runs.
        auto call = std::make_shared<Call>(grpc::Slice(buffer, used));
        call->context.set_deadline(std::chrono::system_clock::now() + std::chrono::seconds(5));
        stub.UnaryCall(&call->context, "/opentelemetry.proto.collector.trace.v1.TraceService/Export", {},
                       &call->request, &call->response,
                       [call, exporting = exporting](grpc::Status status)
                       {
                           if (!status.ok())
                           {
                               ABSL_LOG(ERROR) << "Failed to export spans (gRPC "
                                               << static_cast<int>(status.error_code()) << ")";
                           }
                           exporting->store(false);
                           exporting->notify_one();
                       });
    }
    catch (...)
    {
        // Keep the batch for the next tick if the RPC could not start.
        ABSL_LOG(ERROR) << "Failed to start span export";
        exporting->store(false);
        return;
    }
    used = 0;
}
