# Cerebro IA — imagen de producción (Next.js + motor socket.io en un proceso)
# Base Bun: el motor usa bun:sqlite y el servidor de producción corre con Bun.
FROM oven/bun:1 AS builder

WORKDIR /app

# Dependencias
COPY package.json bun.lock* ./
RUN bun install

# Código (el repositorio ya contiene: src/, prisma/, mini-services/, prod-server.ts, next.config.ts)
COPY . .

# Cliente Prisma y build de Next
RUN bunx prisma generate
RUN bunx next build

# --- Imagen final ---
FROM oven/bun:1

WORKDIR /app
ENV NODE_ENV=production

COPY --from=builder /app ./

# Volumen de datos (SQLite) montado en /data
VOLUME ["/data"]

EXPOSE 3000

# Sincroniza el esquema y arranca el servidor único (Next + motor en :3000)
CMD ["sh", "-c", "bunx prisma db push --accept-data-loss && bun prod-server.ts"]
