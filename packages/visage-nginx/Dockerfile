FROM --platform=$BUILDPLATFORM node:26-alpine AS build

COPY package.json package-lock.json tsconfig.base.json /workspace/
COPY packages/visage-nginx/package.json /workspace/packages/visage-nginx/
RUN npm --prefix /workspace ci --workspace packages/visage-nginx --include=dev

COPY packages/visage-nginx/tsconfig.json packages/visage-nginx/tsconfig.build.json /workspace/packages/visage-nginx/
COPY packages/visage-nginx/src/ /workspace/packages/visage-nginx/src/
RUN npm --prefix /workspace run build --workspace packages/visage-nginx

FROM nginx:1.31.11-alpine AS base

FROM base AS loader
RUN apk add --no-cache g++ musl-dev make pkgconf grpc-dev pcre2-dev zlib-dev protobuf-dev protoc
WORKDIR /native
COPY packages/visage-nginx/native/Makefile packages/visage-nginx/native/config* ./
RUN make configure
COPY packages/visage-nginx/native/opentelemetry-proto/opentelemetry/ ./opentelemetry-proto/opentelemetry/
RUN make headers
COPY packages/visage-nginx/native/*.c packages/visage-nginx/native/*.cpp packages/visage-nginx/native/*.h ./
RUN make

FROM base

ENV NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx/http.d

RUN set -eux; \
    rm /etc/nginx/conf.d/default.conf; \
    alpine_version="$(cut -d. -f1,2 /etc/alpine-release)"; \
    apk add --no-cache \
      --repository "https://nginx.org/packages/mainline/alpine/v${alpine_version}/main" \
      "nginx-module-otel~${NGINX_VERSION}"; \
    mkdir -p "$NGINX_ENVSUBST_OUTPUT_DIR"

COPY --from=build /workspace/packages/visage-nginx/dist/ /etc/nginx/visage/
COPY packages/visage-nginx/nginx/edge.conf /etc/nginx/visage/edge.conf
COPY packages/visage-nginx/nginx/otel.conf /etc/nginx/visage/otel.conf
COPY packages/visage-nginx/nginx/session.conf /etc/nginx/visage/session.conf
COPY packages/visage-nginx/nginx/health.conf /etc/nginx/conf.d/health.conf
COPY packages/visage-nginx/nginx/otel.conf.template /etc/nginx/templates/otel.conf.template
COPY --from=loader /native/dist/*.so /usr/lib/nginx/modules/

HEALTHCHECK --interval=1s --timeout=1s \
    CMD ["curl", "--fail", "--silent", "--show-error", "http://localhost"]
