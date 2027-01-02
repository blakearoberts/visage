cat <<'END' >> "$NGX_MAKEFILE"
qjs_otel_cxxflags := -std=c++23 $(shell pkg-config --cflags protobuf grpc++)

%/qjs_otel.so: LINK = $(CXX)
%/qjs_otel.o %/otlp_grpc.o %.pb.o: CC = $(CXX) $(CXXFLAGS) $(qjs_otel_cxxflags)
END
