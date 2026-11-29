/**
 * Mini-servicio: motor de chat (socket.io) en puerto 3003.
 * En el sandbox, el navegador llega vía Caddy con /?XTransformPort=3003.
 */
import { createServer } from "node:http";
import { Server } from "socket.io";
import { startEngine } from "./engine-core";

const PORT = Number(process.env.PORT || 3003);

const httpServer = createServer();
const io = new Server(httpServer, {
  // NO cambiar el path: Caddy lo usa para reenviar al puerto correcto
  path: "/",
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
  console.log(`[chat-engine] Escuchando en puerto ${PORT}`);
});

// Si otro proceso ya ocupa el puerto (p. ej. dev.sh/mini-services), salir sin error
httpServer.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EADDRINUSE") {
    console.log(`[chat-engine] puerto ${PORT} ya en uso; otro motor está corriendo, salgo`);
    process.exit(0);
  }
  console.error("[chat-engine] error:", e);
  process.exit(1);
});

process.on("SIGTERM", () => {
  httpServer.close(() => process.exit(0));
});
process.on("SIGINT", () => {
  httpServer.close(() => process.exit(0));
});
