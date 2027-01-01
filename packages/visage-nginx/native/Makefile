NGINX_VERSION ?= $(shell awk -F '[: -]' '/^FROM nginx:/ {print $$3; exit}' ../Dockerfile)
PKG_RELEASE ?= 1
nginx = dist/nginx-$(NGINX_VERSION)
pkg = https://raw.githubusercontent.com/nginx/pkg-oss/$(NGINX_VERSION)-$(PKG_RELEASE)

proto = opentelemetry/proto
schemas = $(proto)/common/v1/common.proto $(proto)/resource/v1/resource.proto $(proto)/trace/v1/trace.proto
trace_header = dist/$(proto)/trace/v1/trace.pb-c.h

tools = $(firstword $(CC)) curl curl-config tar protoc protoc-gen-c pkg-config

ifeq ($(shell uname),Darwin)
CONFIGURE_ARGS = --without-http_rewrite_module
LDFLAGS += -Wl,-undefined,dynamic_lookup
endif

.PHONY: all configure headers check
all: dist/qjs_bundle_loader.so dist/qjs_otel.so

configure: dist/quickjs.h $(nginx)/Makefile

headers: configure $(trace_header)

check:
	@missing=; \
	for tool in $(tools); do \
		command -v "$$tool" >/dev/null || missing="$$missing $$tool"; \
	done; \
	if [ -n "$$missing" ]; then \
		echo "Missing build dependencies:$$missing" >&2; \
		if [ "$$(uname)" = Darwin ]; then \
			packages=; \
			case "$$missing " in \
				*" protoc-gen-c "*) packages=" protobuf-c" ;; \
				*" protoc "*) packages=" protobuf" ;; \
			esac; \
			case "$$missing " in \
				*" pkg-config "*) packages="$$packages pkgconf" ;; \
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

dist/qjs_otel.so: qjs_otel.c dist/quickjs.h $(nginx)/Makefile $(trace_header)
	@echo "Building $(@F)"
	@$(MAKE) -s -C $(nginx) modules
	@cp $(nginx)/objs/qjs_otel.so $@

dist/quickjs.h: Makefile $(wildcard ../Dockerfile) | check
	@echo "Downloading QuickJS headers"
	@mkdir -p dist
	@commit=$$(curl -fsSL $(pkg)/contrib/src/quickjs/version | awk '$$1 == "QUICKJS_GITHASH" {print $$3}'); \
	echo "$$commit" | grep -Eq '^[0-9a-f]{40}$$' && \
	curl -fsSL "https://raw.githubusercontent.com/bellard/quickjs/$$commit/quickjs.h" -o $@

$(nginx)/Makefile: config Makefile | check
	@echo "Configuring NGINX $(NGINX_VERSION)"
	@mkdir -p dist
	@curl -fsSL https://nginx.org/download/nginx-$(NGINX_VERSION).tar.gz | tar -xz -C dist
	@cd $(nginx) && ./configure --with-compat --with-threads \
		--with-cc-opt="$$(curl-config --cflags) $$(pkg-config --cflags libprotobuf-c)" \
		--add-dynamic-module=../.. $(CONFIGURE_ARGS) > configure.log || { cat configure.log; exit 1; }

opentelemetry-proto/opentelemetry: | check
	@echo "Initializing OpenTelemetry schemas"
	@git submodule update --quiet --init -- opentelemetry-proto

$(addprefix opentelemetry-proto/,$(schemas)): | opentelemetry-proto/opentelemetry

$(trace_header): Makefile $(addprefix opentelemetry-proto/,$(schemas))
	@echo "Generating OpenTelemetry bindings"
	@mkdir -p dist
	@protoc -Iopentelemetry-proto --c_out=dist $(schemas)
