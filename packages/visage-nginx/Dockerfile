FROM --platform=$BUILDPLATFORM node:26-alpine AS build

COPY package.json package-lock.json tsconfig.base.json /workspace/
COPY packages/visage-nginx/package.json /workspace/packages/visage-nginx/
RUN npm --prefix /workspace ci --workspace packages/visage-nginx --include=dev

COPY packages/visage-nginx/tsconfig.json packages/visage-nginx/tsconfig.build.json /workspace/packages/visage-nginx/
COPY packages/visage-nginx/src/ /workspace/packages/visage-nginx/src/
RUN npm --prefix /workspace run build --workspace packages/visage-nginx

FROM nginx:1.31.11-alpine AS base

FROM base AS loader
RUN set -eux; \
    apk add --no-cache gcc musl-dev; \
    pkg="https://raw.githubusercontent.com/nginx/pkg-oss/${NGINX_VERSION}-${PKG_RELEASE}"; \
    commit="$(curl -fsSL "$pkg/contrib/src/quickjs/version" | awk '$1 == "QUICKJS_GITHASH" {print $3}')"; \
    echo "$commit" | grep -Eq '^[0-9a-f]{40}$'; \
    curl -fsSL "https://raw.githubusercontent.com/bellard/quickjs/$commit/quickjs.h" -o quickjs.h
COPY packages/visage-nginx/native/qjs_bundle_loader.c /
RUN gcc -O2 -Wall -fPIC -shared -I. -o qjs_bundle_loader.so qjs_bundle_loader.c

FROM base

ENV NGINX_ENVSUBST_OUTPUT_DIR=/etc/nginx/http.d

COPY --from=build /workspace/packages/visage-nginx/dist/ /etc/nginx/visage/
COPY packages/visage-nginx/nginx/edge.conf /etc/nginx/visage/edge.conf
COPY packages/visage-nginx/nginx/session.conf /etc/nginx/visage/session.conf
COPY packages/visage-nginx/nginx/health.conf /etc/nginx/conf.d/health.conf
COPY packages/visage-nginx/nginx/otel.conf.template /etc/nginx/templates/otel.conf.template

RUN set -eux; \
    rm /etc/nginx/conf.d/default.conf; \
    alpine_version="$(cut -d. -f1,2 /etc/alpine-release)"; \
    apk add --no-cache \
      --repository "https://nginx.org/packages/mainline/alpine/v${alpine_version}/main" \
      "nginx-module-otel~${NGINX_VERSION}"; \
    mkdir -p "$NGINX_ENVSUBST_OUTPUT_DIR"

COPY --from=loader /qjs_bundle_loader.so /usr/lib/nginx/modules/qjs_bundle_loader.so

HEALTHCHECK --interval=1s --timeout=1s \
    CMD ["curl", "--fail", "--silent", "--show-error", "http://localhost"]
