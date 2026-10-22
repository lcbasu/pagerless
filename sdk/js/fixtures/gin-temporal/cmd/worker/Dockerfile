FROM golang:1.24 AS build
WORKDIR /src
COPY . .
RUN go build -o /worker ./cmd/worker

FROM gcr.io/distroless/base
COPY --from=build /worker /worker
ENTRYPOINT ["/worker"]
