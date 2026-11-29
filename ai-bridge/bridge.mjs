#!/usr/bin/env node
/**
 * Cerebro IA — Puente del runner (GitHub Actions → web)
 *
 * Corre DENTRO del runner de GitHub Actions junto a llama-server:
 *   1. Abre un WebSocket persistente con la web (CEREBRO_WEB_URL) autenticándose
 *      con RUNNER_TOKEN (CEREBRO_RUNNER_TOKEN en los secrets del repo).
 *   2. Cuando un usuario chatea, el motor le envía un job con el historial.
 *   3. Este puente consulta a llama-server (API compatible OpenAI, streaming)
 *      y reenvía cada token como job:chunk; al terminar emite job:done.
 *
 * El job también puede llevar las credenciales de GitHub/Telegram que el usuario
 * vinculó y autorizó en Ajustes: úsalas aquí para las herramientas del agente.
 */
import { io } from "socket.io-client";

const WEB_URL = process.env.CEREBRO_WEB_URL || "";
const RUNNER_TOKEN = process.env.CEREBRO_RUNNER_TOKEN || "";
const SOCKET_PATH = process.env.CEREBRO_SOCKET_PATH || "/socket-io";
const LLM_URL = process.env.LLM_URL || "http://127.0.0.1:8080";
const MODEL_NAME = process.env.MODEL_NAME || "Qwen2.5-Coder 7B Q4_K_M · llama.cpp";
const SYSTEM_PROMPT =
  process.env.SYSTEM_PROMPT ||
  "Eres Cerebro IA, un asistente de programación. Responde en el idioma del usuario, con markdown claro y bloques de código cuando aplique.";

if (!WEB_URL || !RUNNER_TOKEN) {
  console.error("[puente] Faltan CEREBRO_WEB_URL o CEREBRO_RUNNER_TOKEN");
  process.exit(1);
}

function log(...args) {
  console.log(new Date().toISOString(), "[puente]", ...args);
}

log("Iniciando puente →", WEB_URL, "path:", SOCKET_PATH, "llm:", LLM_URL);

const socket = io(WEB_URL, {
  path: SOCKET_PATH,
  transports: ["websocket", "polling"],
  auth: { runner: RUNNER_TOKEN },
  reconnection: true,
  reconnectionDelay: 3000,
  reconnectionDelayMax: 15000,
});

socket.on("connect", () => {
  log("Conectado al motor de la web");
  socket.emit("status", { model: MODEL_NAME });
});
socket.on("reconnect", () => {
  socket.emit("status", { model: MODEL_NAME });
});
socket.on("disconnect", (reason) => log("Desconectado:", reason));
socket.on("connect_error", (e) => log("Error de conexión:", e.message));

socket.on("job:welcome", (p) => log("Aceptado por el motor (jobs en cola:", p?.queued, ")"));

socket.on("job", async (job) => {
  const jobId = job?.jobId;
  if (!jobId) return;
  const messages = Array.isArray(job?.messages) ? job.messages : [];
  const credentials = job?.credentials || {};
  log(
    "Job", jobId, "| chat", job.chatId,
    "| mensajes:", messages.length,
    "| credenciales:", Object.keys(credentials).join(",") || "ninguna",
  );

  try {
    const body = {
      model: "local",
      stream: true,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        ...messages.map((m) => ({ role: m.role, content: m.content })),
      ],
    };
    const res = await fetch(`${LLM_URL}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`llama-server HTTP ${res.status} ${detail.slice(0, 200)}`);
    }

    // Streaming SSE → job:chunk
    let text = "";
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        try {
          const parsed = JSON.parse(data);
          const delta = parsed.choices?.[0]?.delta?.content || "";
          if (delta) {
            text += delta;
            socket.emit("job:chunk", { jobId, delta });
          }
        } catch {
          /* línea parcial */
        }
      }
    }

    socket.emit("job:done", { jobId, text });
    log("Job", jobId, "completado:", text.length, "caracteres");
  } catch (e) {
    log("Job", jobId, "falló:", e.message);
    socket.emit("job:error", { jobId, error: String(e.message || e) });
  }
});

// El proceso queda vivo mientras el workflow siga activo (socket.io reconecta solo)
setInterval(() => {
  if (!socket.connected) log("sin conexión… reintentando");
}, 30000);
