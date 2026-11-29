/**
 * Instrumentación de Next.js 16: se ejecuta al iniciar el servidor.
 * Lanza el motor de chat (socket.io :3003) y el simulador de runner como hijos
 * del servidor para que dispongan del ciclo de vida del dev server.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { spawnEngineServices } = await import("@/lib/server/engine-spawn");
  try {
    await spawnEngineServices();
  } catch (e) {
    console.error("[cerebro] no se pudieron lanzar los servicios del motor:", e);
  }
}
