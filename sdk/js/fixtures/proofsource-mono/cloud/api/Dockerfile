FROM golang:1.27 AS builder
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -o /out/api ./cloud/api
FROM alpine:3.24 AS final
COPY --from=builder /out/api /app/api
ENTRYPOINT ["/app/api"]
