FROM golang:1.24 AS build
WORKDIR /src
COPY . .
RUN go build -o /api ./cmd/api

FROM gcr.io/distroless/base
COPY --from=build /api /api
ENTRYPOINT ["/api"]
