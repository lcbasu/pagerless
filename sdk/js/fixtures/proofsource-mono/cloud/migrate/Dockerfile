FROM golang:1.27 AS build
RUN go build -o /out/migrate ./cloud/migrate
FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/migrate /app/migrate
ENTRYPOINT ["/app/migrate"]
