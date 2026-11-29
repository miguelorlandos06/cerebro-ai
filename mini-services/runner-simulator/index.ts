/**
 * Simulador de runner de IA
 *
 * Se conecta al motor (puerto 3003) exactamente igual que lo haría el puente que corre
 * dentro del workflow ai.yml de GitHub Actions (mismo protocolo WebSocket + RUNNER_TOKEN).
 * Genera respuestas en streaming para probar el flujo completo sin descargar el modelo.
 */
import { io } from "socket.io-client";

const ENGINE_URL = process.env.ENGINE_URL || "http://localhost:3003";
const RUNNER_TOKEN = process.env.RUNNER_TOKEN || "cerebro-dev-runner";
const MODEL_NAME =
  process.env.MODEL_NAME || "Qwen2.5-Coder 7B · llama.cpp (simulado)";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function lastUserText(messages: { role: string; content: string }[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messages[i].content;
  }
  return "";
}

function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

/** Respuesta simulada con contexto, con markdown para lucir el renderizado */
function composeReply(userText: string, hasGithub: boolean, hasTelegram: boolean): string {
  const t = normalize(userText);

  if (/(^|\s)(hola|buenas|hey|saludos|que tal|holi)/.test(t)) {
    return [
      "¡Hola! Soy **Cerebro IA**, tu asistente de programación corriendo en un runner de GitHub Actions con `llama.cpp` + Qwen2.5-Coder — sin ninguna clave de API externa.",
      "",
      "Puedo ayudarte a:",
      "- Escribir y revisar **código**",
      "- Explicar conceptos y depurar errores",
      "- Trabajar con tu cuenta de **GitHub** e interactuar por **Telegram** si las vinculaste en Ajustes",
      "",
      "¿En qué te ayudo hoy?",
    ].join("\n");
  }

  if (/que puedes hacer|capacidades|funciones|que sabes hacer/.test(t)) {
    return [
      "### Capacidades actuales",
      "",
      "1. **Chat con streaming**: cada token llega por WebSocket desde el runner.",
      "2. **Ejecución sin API keys**: el modelo Qwen2.5-Coder (GGUF) se sirve con `llama-server` dentro del runner de GitHub Actions (15 GB RAM / 4 CPU / 87 GB disco).",
      "3. **Integraciones**:" + (hasGithub ? " GitHub **vinculado** ✅" : " GitHub (sin vincular)") + " · " + (hasTelegram ? "Telegram **vinculado** ✅" : "Telegram (sin vincular)"),
      "",
      "Ejemplo de bloque de código que puedo generar:",
      "",
      "```python",
      "def fibo(n: int):",
      "    a, b = 0, 1",
      "    for _ in range(n):",
      "        a, b = b, a + b",
      "    return a",
      "",
      "print([fibo(i) for i in range(10)])",
      "```",
      "",
      "Cuando el workflow `ai.yml` real está activo, estas respuestas salen del modelo de verdad; ahora mismo te habla el *simulador local*.",
    ].join("\n");
  }

  if (/github/.test(t)) {
    return [
      hasGithub
        ? "Tu cuenta de GitHub está **vinculada**. Con los alcances que autorizaste puedo: clonar y explorar repos, leer issues/PRs, hacer commits, abrir PRs o crear repos — siempre en tu nombre."
        : "Todavía no has vinculado tu cuenta de GitHub. Ve a **Ajustes → Integraciones → GitHub**, pega tu Personal Access Token (o usa OAuth) y activa los alcances que quieras permitirme (leer / escribir / control total).",
      "",
      "En el runner real, esas credenciales viajan cifradas junto al job y las uso solo dentro de la sesión de trabajo.",
    ].join("\n");
  }

  if (/telegram/.test(t)) {
    return [
      hasTelegram
        ? "Telegram está **vinculado**: puedo chatear contigo por el bot que registraste, enviándote respuestas y avisos."
        : "Para vincular Telegram ve a **Ajustes → Integraciones → Telegram** y guarda el token del bot de @BotFather; opcionalmente añade tu chat_id para que te escriba directamente.",
    ].join("\n");
  }

  if (/fibonacci|funcion|función|codigo|código|script|snippet/.test(t) || /python|javascript|typescript|java\b|c\+\+|bash/.test(t)) {
    return [
      "Claro. Aquí tienes una **función fibonacci en Python**, tal como la generaría el modelo real:",
      "",
      "```python",
      "def fibonacci(n: int) -> list[int]:",
      "    \"\"\"Devuelve los primeros n números de Fibonacci.\"\"\"",
      "    serie = [0, 1]",
      "    while len(serie) < n:",
      "        serie.append(serie[-1] + serie[-2])",
      "    return serie[:n]",
      "",
      "",
      "if __name__ == \"__main__\":",
      "    print(fibonacci(10))  # [0, 1, 1, 2, 3, 5, 8, 13, 21, 34]",
      "```",
      "",
      "En modo *runner real* (workflow `ai.yml`), esta respuesta la genera Qwen2.5-Coder con llama.cpp y llega por el mismo WebSocket con streaming token a token.",
    ].join("\n");
  }

  // Respuesta genérica contextual
  const resumen = userText.length > 140 ? userText.slice(0, 140) + "…" : userText;
  return [
    "Recibido: *" + resumen.replace(/\*/g, "") + "*",
    "",
    "Estoy corriendo como **simulador del runner** (el workflow `ai.yml` real con Qwen2.5-Coder no está conectado a esta demo). Cuando lo conectes, este mismo canal WebSocket entregará la respuesta del modelo real en streaming.",
    "",
    "Mientras tanto, dime si quieres:",
    "- un ejemplo de **código** en algún lenguaje",
    "- que explique cómo funciona la **arquitectura** (web ↔ runner vía WebSocket + cola de jobs)",
    "- probar las **integraciones** de GitHub y Telegram en Ajustes",
  ].join("\n");
}

const socket = io(ENGINE_URL, {
  path: "/",
  transports: ["websocket", "polling"],
  auth: { runner: RUNNER_TOKEN },
  reconnection: true,
  reconnectionDelay: 2000,
});

function announce() {
  socket.emit("status", { model: MODEL_NAME, online: true });
  console.log(`[simulador] conectado a ${ENGINE_URL} como runner, modelo: ${MODEL_NAME}`);
}

socket.on("connect", announce);
socket.on("reconnect", announce);

socket.on("job:welcome", (p: { queued: boolean }) => {
  console.log("[simulador] aceptado por el motor (jobs en cola:", p?.queued, ")");
});

socket.on("job", async (job: any) => {
  const jobId: string = job?.jobId;
  if (!jobId) return;
  const messages: { role: string; content: string }[] = Array.isArray(job?.messages) ? job.messages : [];
  const creds = (job?.credentials || {}) as { github?: unknown; telegram?: unknown };
  const reply = composeReply(
    lastUserText(messages),
    !!creds.github,
    !!creds.telegram,
  );

  console.log(`[simulador] job ${jobId}: respondiendo ${reply.length} caracteres en streaming`);

  // streaming: trozos de 2-6 caracteres para efecto de escritura
  let i = 0;
  while (i < reply.length) {
    const n = 2 + Math.floor(Math.random() * 5);
    const delta = reply.slice(i, i + n);
    i += n;
    socket.emit("job:chunk", { jobId, delta });
    await sleep(45);
  }
  socket.emit("job:done", { jobId, text: reply });
  console.log(`[simulador] job ${jobId} completado`);
});

socket.on("disconnect", (r: string) => {
  console.log("[simulador] desconectado:", r);
});

socket.on("connect_error", (e: Error) => {
  console.error("[simulador] error de conexión:", e.message);
});
