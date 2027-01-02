NGINX_VERSION ?= $(shell awk -F '[: -]' '/^FROM nginx:/ {print $$3; exit}' ../Dockerfile)
PKG_RELEASE ?= 1
nginx := dist/nginx-$(NGINX_VERSION)
pkg = https://raw.githubusercontent.com/nginx/pkg-oss/$(NGINX_VERSION)-$(PKG_RELEASE)

proto = opentelemetry/proto
schemas = $(proto)/common/v1/common.proto $(proto)/resource/v1/resource.proto $(proto)/trace/v1/trace.proto
bindings := $(schemas:%.proto=dist/%.pb.h) $(schemas:%.proto=dist/%.pb.cc)
nginx_outputs := Makefile ngx_auto_config.h ngx_auto_headers.h
nginx_files := $(addprefix $(nginx)/objs/,$(nginx_outputs))

tools = $(firstword $(CC)) $(firstword $(CXX)) curl tar protoc pkg-config
libs = protobuf grpc++

ifeq ($(shell uname),Darwin)
CONFIGURE_ARGS = --without-http_rewrite_module
LDFLAGS += -Wl,-undefined,dynamic_lookup
endif

.DELETE_ON_ERROR:
.PHONY: all configure headers check
all: dist/qjs_bundle_loader.so dist/qjs_otel.so

configure: dist/quickjs.h $(nginx_files)

headers: configure $(bindings)

check:
	@missing=; \
	for tool in $(tools); do \
		command -v "$$tool" >/dev/null || missing="$$missing $$tool"; \
	done; \
	if command -v pkg-config >/dev/null && ! pkg-config --exists $(libs); then \
		for lib in $(libs); do \
			pkg-config --exists "$$lib" || missing="$$missing $$lib"; \
		done; \
	fi; \
	if [ -n "$$missing" ]; then \
		echo "Missing build dependencies:$$missing" >&2; \
		if [ "$$(uname)" = Darwin ]; then \
			packages=; \
			case "$$missing " in \
				*" protoc "*|*" protobuf "*) packages=" protobuf" ;; \
			esac; \
			case "$$missing " in \
				*" pkg-config "*) packages="$$packages pkgconf" ;; \
			esac; \
			case "$$missing " in \
				*" grpc++ "*) packages="$$packages grpc" ;; \
			esac; \
			if [ -n "$$packages" ]; then \
				printf '\nInstall them with:\n  brew install%s\n' "$$packages" >&2; \
			fi; \
		fi; \
		exit 1; \
	fi

dist/qjs_bundle_loader.so: qjs_bundle_loader.c dist/quickjs.h
	@echo "Building $(@F)"
	@$(CC) -Idist -O2 -Wall -fPIC -shared $(LDFLAGS) -o $@ $<

dist/qjs_otel.so: qjs_otel.cpp otlp_grpc.cpp otlp_grpc.h dist/quickjs.h $(nginx_files) $(bindings)
	@echo "Building $(@F)"
	@# Recursive make runs even during an IDE dry run, before configure has run.
	@if test -f $(nginx)/objs/Makefile; then \
		$(MAKE) -s -C $(nginx) -f objs/Makefile modules; \
	fi
	@cp $(nginx)/objs/qjs_otel.so $@

dist:
	@mkdir -p $@

dist/quickjs.h: Makefile $(wildcard ../Dockerfile) | check dist
	@echo "Downloading QuickJS headers"
	@commit=$$(curl -fsSL $(pkg)/contrib/src/quickjs/version | awk '$$1 == "QUICKJS_GITHASH" {print $$3}'); \
	echo "$$commit" | grep -Eq '^[0-9a-f]{40}$$' && \
	curl -fsSL "https://raw.githubusercontent.com/bellard/quickjs/$$commit/quickjs.h" -o $@

$(addprefix dist/nginx-%/objs/,$(nginx_outputs)): config config.make Makefile | check dist
	@echo "Configuring NGINX $(NGINX_VERSION)"
	@curl -fsSL https://nginx.org/download/nginx-$(NGINX_VERSION).tar.gz | tar -xz -C dist
	@cd $(nginx) && ./configure --with-compat \
		--add-dynamic-module=../.. $(CONFIGURE_ARGS) > configure.log || { cat configure.log; exit 1; }

opentelemetry-proto/opentelemetry: | check
	@echo "Initializing OpenTelemetry schemas"
	@git submodule update --quiet --init -- opentelemetry-proto

$(addprefix opentelemetry-proto/,$(schemas)): | opentelemetry-proto/opentelemetry

dist/%.pb.h dist/%.pb.cc: opentelemetry-proto/%.proto Makefile | check dist
	@echo "Generating $*.pb.h and $*.pb.cc"
	@protoc -Iopentelemetry-proto --cpp_out=dist $<
