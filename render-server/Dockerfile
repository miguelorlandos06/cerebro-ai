# ---- build ----
FROM golang:1.25-alpine AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/cerebro .

# ---- runtime ----
FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata
COPY --from=build /out/cerebro /usr/local/bin/cerebro
# Render monta el disco persistente (si existe) en /data
ENV PORT=10000 DATABASE_PATH=/data/cerebro.db
EXPOSE 10000
ENTRYPOINT ["cerebro"]
