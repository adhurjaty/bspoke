# syntax=docker/dockerfile:1.7
# jetstream-spaces at the commit we run, with our patches applied
# (patches/*.patch; each explains itself in its first file). Mirrors upstream's
# Dockerfile: a static build on distroless, same entrypoint and data dir.
ARG JSS_COMMIT=7916fc1dad4476a09818550f9e52c7899ec26946

FROM --platform=$BUILDPLATFORM golang:1.27.4-bookworm AS build
ARG JSS_COMMIT
ARG TARGETOS
ARG TARGETARCH
WORKDIR /src
ADD https://github.com/bluesky-social/jetstream-spaces/archive/${JSS_COMMIT}.tar.gz /upstream.tar.gz
RUN tar xzf /upstream.tar.gz --strip-components=1 && rm /upstream.tar.gz
COPY patches/ /patches/
RUN git apply --verbose /patches/*.patch
RUN --mount=type=cache,target=/go/pkg/mod go mod download
ENV CGO_ENABLED=0
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    go test ./internal/core/ -run TestRepoNotFoundMeansDeleted -count=1 && \
    GOOS=${TARGETOS} GOARCH=${TARGETARCH} \
    go build -trimpath -buildvcs=false -ldflags="-s -w" \
      -o /out/jetstream-spaces ./cmd/jetstream-spaces && \
    mkdir /out/data

FROM gcr.io/distroless/static-debian12:nonroot
ARG JSS_COMMIT
LABEL org.opencontainers.image.source="https://github.com/adhurjaty/bspoke" \
      org.opencontainers.image.description="jetstream-spaces ${JSS_COMMIT} with bspoke's patches" \
      org.opencontainers.image.revision="${JSS_COMMIT}"
COPY --from=build /out/jetstream-spaces /usr/local/bin/jetstream-spaces
COPY --from=build --chown=65532:65532 /out/data /data
ENV JETSTREAM_SPACES_DATA_DIR=/data
WORKDIR /data
USER 65532:65532
EXPOSE 3002 3004
ENTRYPOINT ["/usr/local/bin/jetstream-spaces"]
