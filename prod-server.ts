/**
 * Cerebro IA — Servidor de producción (un único proceso / un único puerto)
 *
 * En producción (p. ej. Render) Next.js y el motor de chat comparten el mismo
 * proceso HTTP: el motor socket.io cuelga de SOCKET_PATH (/socket-io) y el
 * resto de rutas las atiende Next. Arranque: `bun prod-server.ts` tras `next build`.
 */
import { createServer } from "node:http";
import next from "next";
import { Server } from "socket.io";
import { startEngine } from "./mini-services/chat-engine/engine-core";

const PORT = Number(process.env.PORT || 3000);
const SOCKET_PATH = process.env.SOCKET_PATH || "/socket-io";

// Evita que instrumentation.ts lance otra instancia del motor: aquí corre integrado
process.env.CEREBRO_CUSTOM_SERVER = "1";
process.env.CEREBRO_SIMULATOR = "0"; // en producción nunca simulador

const app = next({ dev: false });
await app.prepare();
const handle = app.getRequestHandler();

const httpServer = createServer((req, res) => {
  void handle(req, res);
});

const io = new Server(httpServer, {
  path: SOCKET_PATH,
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
    credentials: true,
  },
  pingTimeout: 60000,
  pingInterval: 25000,
});

startEngine(io);

httpServer.listen(PORT, () => {
  console.log(`[cerebro] Servidor de producción en puerto ${PORT} (socket en ${SOCKET_PATH})`);
});

process.on("SIGTERM", () => {
  httpServer.close(() => process.exit(0));
});
process.on("SIGINT", () => {
  httpServer.close(() => process.exit(0));
});
