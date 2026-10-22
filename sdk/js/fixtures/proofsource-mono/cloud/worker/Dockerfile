FROM golang:1.27 AS builder
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -o /out/worker ./cloud/worker && \
    CGO_ENABLED=0 go build -o /out/citations-backfill ./cloud/worker/cmd/citations-backfill && \
    CGO_ENABLED=0 go build -o /out/emailpreview ./cloud/worker/cmd/emailpreview
FROM alpine:3.24
COPY --from=builder /out/ /app/
# CMD (not ENTRYPOINT) so a run-task override can invoke a one-off tool.
CMD ["/app/worker"]
