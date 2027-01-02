#pragma once

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <memory>
#include <string_view>

#include <grpcpp/generic/generic_stub_callback.h>
#include <opentelemetry/proto/common/v1/common.pb.h>
#include <opentelemetry/proto/resource/v1/resource.pb.h>
#include <opentelemetry/proto/trace/v1/trace.pb.h>

class OtlpGrpcExporter
{
public:
    OtlpGrpcExporter();
    OtlpGrpcExporter(const OtlpGrpcExporter &) = delete;
    OtlpGrpcExporter &operator=(const OtlpGrpcExporter &) = delete;
    ~OtlpGrpcExporter();

    bool consumeSpan(const opentelemetry::proto::trace::v1::Span &span,
                     const opentelemetry::proto::resource::v1::Resource &resource,
                     const opentelemetry::proto::common::v1::InstrumentationScope &scope);
    void exportTraces() noexcept;

private:
    template <typename Message>
    struct SpanBlock
    {
        uint8_t *start;
        std::string_view metadata;

        uint8_t *begin(uint8_t *cursor, uint8_t tag, const Message &message);
        void end(const uint8_t *cursor) const;
    };

    grpc::GenericStubCallback stub;
    // The callback must keep the flag alive through notify_one(), even after wait() returns.
    std::shared_ptr<std::atomic_bool> exporting = std::make_shared<std::atomic_bool>(false);
    uint8_t buffer[4 * 1024 * 1024];
    size_t used = 0;
    SpanBlock<opentelemetry::proto::resource::v1::Resource> resource;
    SpanBlock<opentelemetry::proto::common::v1::InstrumentationScope> scope;
};
