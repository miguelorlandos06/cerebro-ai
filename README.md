# 🧠 Cerebro IA — Web de chat con IA sin claves de API

Versión web de **Cerebro IA**: registro/login, chat con streaming en vivo y
ajustes para vincular **GitHub** y **Telegram** (la IA puede usar tu cuenta con
los permisos que tú le des).

**Cero claves de IA**: el modelo (Qwen2.5-Coder 7B en GGUF) se descarga y se
sirve **dentro del runner de GitHub Actions** con `llama.cpp`, y ese runner se
conecta a esta web por **WebSocket persistente** para responder los chats.

```
Navegador ──HTTPS/WSS──► Web (Next.js 16 + Prisma/SQLite + motor socket.io)
                          ▲   Deploy: Render (Docker, render.yaml)
                          │
                          │ WebSocket persistente (RUNNER_TOKEN) + streaming de tokens
                          │
Runner GitHub Actions ────┘   .github/workflows/ai.yml
   · llama-server (llama.cpp) en 127.0.0.1:8080
   · ai-bridge/bridge.mjs conecta y atiende los jobs
   · Modelo: Qwen2.5-Coder-7B-Instruct Q4_K_M (~4.7 GB)
   · Runner: 15 GB RAM / 4 CPU / 87 GB disco
```

## Estructura del repositorio

| Ruta | Qué es |
|---|---|
| `src/` | Web Next.js 16 (login, chat, ajustes, API routes, motor cliente socket.io) |
| `prisma/` | Esquema Prisma: usuarios, chats, mensajes, jobs e integraciones |
| `mini-services/chat-engine/` | Motor socket.io (cola de jobs, watchdog, streaming) |
| `mini-services/runner-simulator/` | Simulador local del runner para desarrollar sin el modelo |
| `prod-server.ts` | Servidor único de producción: Next + motor en un proceso/puerto |
| `Dockerfile` / `render.yaml` | Imagen Bun y blueprint de Render (disco para SQLite) |
| `ai-bridge/` | Puente WebSocket que corre en el runner junto a llama-server |
| `.github/workflows/ai.yml` | Workflow que descarga llama.cpp + modelo y conecta el puente |

## 1) Desplegar la web en Render

1. En [render.com](https://render.com): **New → Blueprint** → selecciona este
   repositorio (Render lee `render.yaml`).
2. Rellena las variables que Render te pide al crear el Blueprint:
   - `RUNNER_TOKEN` → pega el valor del secret `CEREBRO_RUNNER_TOKEN` de GitHub
     (mismo valor en ambos lados).
   - `APP_URL` → la URL pública del servicio (`https://cerebro-ia-web.onrender.com`).
   - `GITHUB_CLIENT_ID/SECRET` y `TELEGRAM_BOT_NAME` son opcionales (OAuth /
     widget de Telegram).
3. Render construye la imagen Docker, monta el disco `/data` (SQLite
   persistente) y expone la web.

> **Plan gratuito de Render**: los discos persistentes requieren plan de pago.
> En el plan free, edita `render.yaml`: quita el bloque `disk` y cambia
> `DATABASE_URL` a `file:/tmp/cerebro.db` y `DB_PATH` a `/tmp/cerebro.db`
> (datos efímeros en cada deploy) — o pasa `dockerfilePath` a un Dockerfile
> propio con otra base de datos.

## 2) Conectar la IA (GitHub Actions)

1. En el repo → **Settings → Secrets and variables → Actions**, crea:
   - `CEREBRO_WEB_URL` → la URL pública de Render.
   - `CEREBRO_RUNNER_TOKEN` → el mismo valor que `RUNNER_TOKEN` en Render.
2. Pestaña **Actions** → workflow **IA** → *Run workflow* (o espera su
   programación: cada 2 h entre 8:00 y 22:00 UTC).
3. El run descarga el binario de `llama.cpp` y el modelo Q4_K_M, arranca
   `llama-server` en local y conecta el puente hasta el fin del run (máx. ~6 h).
4. En la web aparecerá **«IA en línea · Qwen2.5-Coder 7B Q4_K_M · llama.cpp»**
   y los chats responderán con streaming real del modelo.

> El workflow usa `concurrency` con `cancel-in-progress`: un run nuevo sustituye
> al anterior; el motor detecta el corte y avisa al usuario en el chat.

## 3) Integraciones

- **GitHub**: Ajustes → GitHub → pega un Personal Access Token (o usa OAuth si
  configuraste `GITHUB_CLIENT_ID/SECRET`). El token se valida contra
  `api.github.com`, se guarda cifrado y, según los alcances (leer / escribir /
  control total) y el interruptor «Permitir que la IA use mi cuenta», viaja
  dentro del job al runner para que el agente actúe en tu nombre.
- **Telegram**: pega el token del bot de @BotFather (se valida con `getMe`) y,
  opcionalmente, tu `chat_id`. El widget oficial de Login se activa con
  `TELEGRAM_BOT_NAME` (autoriza el dominio de la web con /setdomain).

## 4) Desarrollo local

```bash
bun install
cp .env.example .env          # rellena AUTH_SECRET, ENCRYPTION_KEY, RUNNER_TOKEN
bunx prisma db push           # crea el SQLite local
bun run dev                   # web en :3000
```

El motor (3003) y el simulador de runner se lanzan como hijos del dev server
vía `src/instrumentation.ts`; el simulador responde con el mismo protocolo del
puente real, así que toda la UI es probable sin descargar el modelo.
Desactívalo con `CEREBRO_SIMULATOR=0` si vas a conectar el workflow real.

## Seguridad

- Contraseñas con scrypt; sesiones en cookie `httpOnly` firmada HMAC-SHA256.
- Tokens de GitHub/Telegram cifrados en reposo con AES-256-GCM.
- Solo se envían al runner autenticado y solo si el usuario lo autorizó.
- El modelo nunca se expone: la web inicia las conexiones salientes y entre
  navegador y web todo va por HTTPS/WSS.

## Licencia

Ver [LICENSE](LICENSE).
