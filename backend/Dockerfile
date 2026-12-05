# Build from the repo root (the backend depends on ../lexicons):
#   docker build -f backend/Dockerfile .
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY lexicons/go.mod lexicons/go.sum lexicons/
COPY backend/go.mod backend/go.sum backend/
RUN cd backend && go mod download
COPY lexicons/ lexicons/
COPY backend/ backend/
# Coolify passes the deployed commit as SOURCE_COMMIT (with "include source
# commit in build" on); /health reports it.
ARG SOURCE_COMMIT=dev
RUN cd backend && CGO_ENABLED=0 go build -ldflags "-s -w -X main.version=${SOURCE_COMMIT}" -o /api ./cmd/api

FROM alpine:3.23
RUN adduser -D -H app
COPY --from=build /api /usr/local/bin/api
USER app
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["api"]
