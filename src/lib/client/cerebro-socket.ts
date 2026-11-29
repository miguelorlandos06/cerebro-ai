"use client";

import { io, type Socket } from "socket.io-client";
import { useAppStore } from "@/store/app-store";

let socket: Socket | null = null;

/**
 * Conecta el navegador al motor (socket.io).
 * En el sandbox se llega vía Caddy: /?XTransformPort=3003 (mismo origen, envía la cookie).
 * En producción el mismo origen apunta al servidor único (path configurable).
 */
export function connectSocket(): void {
  if (socket && socket.connected) return;
  disconnectSocket();

  const engine = useAppStore.getState().config?.engine ?? { path: "/", port: 3003 };
  const query: Record<string, unknown> = engine.port
    ? { XTransformPort: engine.port }
    : {};

  socket = io("/", {
    path: engine.path || "/",
    query,
    transports: ["websocket", "polling"],
    reconnection: true,
    reconnectionDelay: 1500,
    reconnectionDelayMax: 5000,
    forceNew: true,
  });

  socket.on("connect", () => useAppStore.getState().setSocketConnected(true));
  socket.on("disconnect", () => useAppStore.getState().setSocketConnected(false));

  socket.on("runner:status", (d: { online?: boolean; model?: string | null }) => {
    useAppStore.getState().setRunner({
      online: !!d?.online,
      model: d?.model ?? null,
    });
  });

  socket.on("job:accepted", (d: { jobId: string; chatId: string }) => {
    if (!d?.jobId) return;
    useAppStore.getState().setStreaming({ chatId: d.chatId, jobId: d.jobId, text: "" });
  });

  socket.on("job:chunk", (d: { jobId: string; delta?: string }) => {
    if (!d?.jobId) return;
    useAppStore.getState().appendChunkToStreaming(d.jobId, d.delta || "");
  });

  socket.on("job:done", (d: { jobId: string; chatId: string; message?: { id: string; role: string; content: string; createdAt: string } }) => {
    const st = useAppStore.getState();
    if (d?.chatId === st.currentChatId && d.message) {
      st.appendMessage({
        id: d.message.id,
        role: "assistant",
        content: d.message.content,
        createdAt: d.message.createdAt,
      });
    } else {
      // Respuesta en otro chat: la lista se refresca al cargar los chats
    }
    if (d?.jobId === st.streaming?.jobId) st.setStreaming(null);
    void useAppStore.getState().loadChats();
  });

  socket.on("job:error", async (d: { jobId: string; chatId: string; error: string }) => {
    const st = useAppStore.getState();
    if (st.streaming?.jobId === d?.jobId) st.setStreaming(null);
    const { toast } = await import("sonner");
    toast.error(d?.error || "El job de inferencia falló");
    void useAppStore.getState().loadChats();
  });

  socket.on("auth:error", () => {
    // Sesión caducada: el resto de la app lo detecta por /api/auth/me
    disconnectSocket();
  });
}

export function disconnectSocket(): void {
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
  useAppStore.getState().setSocketConnected(false);
}

export function getSocket(): Socket | null {
  return socket;
}
