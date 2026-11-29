/**
 * Cerebro IA — Motor de chat (WebSocket)
 *
 * - Usuarios del navegador: se autentican con la cookie de sesión y se unen a la sala `user:<id>`.
 * - Runner (GitHub Actions / simulador): se autentican con RUNNER_TOKEN y reciben jobs de inferencia.
 * - Cola: la tabla Job se despacha de una en una al runner conectado; los chunks se retransmiten
 *   al usuario en tiempo real y la respuesta final se persiste como Message.
 *
 * Reutilizable: startEngine(io) sirve tanto para el mini-servicio standalone (puerto 3003)
 * como para el servidor de producción (Next.js + socket.io en un único proceso).
 */
import { Database } from "bun:sqlite";
import {
  createDecipheriv,
  createHmac,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import type { Server, Socket } from "socket.io";

// Ruta del SQLite: explícita (DB_PATH) o derivada de DATABASE_URL (file:…)
const DB_PATH =
  process.env.DB_PATH ||
  (process.env.DATABASE_URL || "").replace(/^file:/, "");
const AUTH_SECRET = process.env.AUTH_SECRET || "cerebro-dev-secret";
const ENCRYPTION_KEY =
  process.env.ENCRYPTION_KEY || "cerebro-dev-encryption-key";
const RUNNER_TOKEN = process.env.RUNNER_TOKEN || "cerebro-dev-runner";
const SESSION_COOKIE = "cerebro_session";
const WATCHDOG_MS = 10 * 60 * 1000; // 10 min máx por job
const PENDING_SIN_RUNNER_MS = 25 * 1000; // si no hay runner tras 25 s, error

interface SessionPayload {
  uid: string;
  email: string;
  name: string;
  exp: number;
}

interface MsgRow {
  role: string;
  content: string;
}

interface JobRow {
  id: string;
  chatId: string;
  userId: string;
  status: string;
  createdAt: string;
}

interface IntegrationRow {
  provider: string;
  tokenEnc: string;
  metaEnc: string | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function newId(): string {
  return randomUUID().replace(/-/g, "");
}

/** Cifrado AES-256-GCM idéntico a src/lib/secure.ts (mismo salt y parámetros) */
const KEY = scryptSync(ENCRYPTION_KEY, "cerebro-ia-salt", 32);
function decryptSecret(stored: string): string | null {
  try {
    const [ivb, tagb, datab] = stored.split(".");
    if (!ivb || !tagb || !datab) return null;
    const decipher = createDecipheriv("aes-256-gcm", KEY, Buffer.from(ivb, "base64"));
    decipher.setAuthTag(Buffer.from(tagb, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(datab, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

/** Verifica el token de sesión (HMAC-SHA256), igual que src/lib/auth.ts */
function verifyToken(token?: string | null): SessionPayload | null {
  if (!token) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", AUTH_SECRET).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function userFromCookie(cookieHeader?: string): SessionPayload | null {
  if (!cookieHeader) return null;
  const jar: Record<string, string> = {};
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) jar[k] = decodeURIComponent(v);
  }
  return verifyToken(jar[SESSION_COOKIE]);
}

export function startEngine(io: Server): void {
  if (!DB_PATH) throw new Error("DB_PATH no definido");
  const db = new Database(DB_PATH);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  console.log(`[engine] SQLite lista: ${DB_PATH}`);

  // Jobs huérfanos de una ejecución anterior → marcar error
  db.run(
    `UPDATE "Job" SET "status"='error', "error"='Reinicio del motor', "updatedAt"=? WHERE "status" IN ('running','pending')`,
    [nowIso()],
  );
  db.run(
    `INSERT OR REPLACE INTO "RunnerStatus" ("id","online","model","lastSeen") VALUES ('singleton',0,NULL,?)`,
    [nowIso()],
  );

  interface RunnerState {
    socket: Socket | null;
    model: string | null;
    since: number | null;
  }
  interface CurrentJob {
    jobId: string;
    chatId: string;
    userId: string;
    watchdog: ReturnType<typeof setTimeout> | null;
  }

  let runner: RunnerState = { socket: null, model: null, since: null };
  let current: CurrentJob | null = null;
  const buffers = new Map<string, string>();

  function runnerOnline(): boolean {
    return runner.socket !== null && runner.socket.connected;
  }

  function writeRunnerStatus(): void {
    try {
      db.run(
        `INSERT OR REPLACE INTO "RunnerStatus" ("id","online","model","lastSeen") VALUES ('singleton',?,?,?)`,
        [runnerOnline() ? 1 : 0, runner.model, nowIso()],
      );
    } catch (e) {
      console.error("[engine] error al escribir RunnerStatus:", e);
    }
  }

  function broadcastRunnerStatus(): void {
    io.emit("runner:status", { online: runnerOnline(), model: runner.model });
  }

  function failJob(jobId: string, chatId: string, userId: string, error: string): void {
    try {
      db.run(
        `UPDATE "Job" SET "status"='error', "error"=?, "updatedAt"=? WHERE "id"=? AND "status"='running'`,
        [error, nowIso(), jobId],
      );
    } catch (e) {
      console.error("[engine] failJob:", e);
    }
    buffers.delete(jobId);
    io.to(`user:${userId}`).emit("job:error", { jobId, chatId, error });
    if (current && current.jobId === jobId) {
      if (current.watchdog) clearTimeout(current.watchdog);
      current = null;
    }
  }

  function getCredentials(userId: string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    try {
      const rows = db
        .query<IntegrationRow, any>(
          `SELECT "provider","tokenEnc","metaEnc" FROM "Integration" WHERE "userId"=?`,
        )
        .all(userId) as IntegrationRow[];
      for (const r of rows) {
        const token = decryptSecret(r.tokenEnc) || "";
        let meta: Record<string, any> = {};
        if (r.metaEnc) {
          try {
            meta = JSON.parse(decryptSecret(r.metaEnc) || "{}");
          } catch {
            meta = {};
          }
        }
        if (meta.allow === false) continue; // el usuario desactivó que la IA la use
        if (r.provider === "github") {
          out.github = {
            token,
            username: meta.username ?? null,
            scopes: meta.scopes ?? { read: true, write: false, full: false },
            source: meta.source ?? "pat",
          };
        } else if (r.provider === "telegram") {
          out.telegram = {
            token,
            chatId: meta.chatId ?? null,
            username: meta.username ?? null,
          };
        }
      }
    } catch (e) {
      console.error("[engine] getCredentials:", e);
    }
    return out;
  }

  // ---------- conexiones ----------
  io.on("connection", (socket: Socket) => {
    const auth = (socket.handshake.auth || {}) as Record<string, unknown>;

    // Runner autenticado con token compartido (GitHub Actions / simulador / puente)
    if (typeof auth.runner === "string" && auth.runner === RUNNER_TOKEN) {
      if (runner.socket && runner.socket.id !== socket.id) {
        runner.socket.disconnect(true);
      }
      runner = { socket, model: runner.model, since: Date.now() };
      console.log(`[engine] Runner conectado (${socket.id})`);
      writeRunnerStatus();
      broadcastRunnerStatus();
      socket.emit("job:welcome", { queued: current !== null });

      socket.on("status", (s: { model?: string }) => {
        runner.model = (s && s.model) || null;
        writeRunnerStatus();
        broadcastRunnerStatus();
      });

      socket.on("job:chunk", (p: { jobId?: string; delta?: string }) => {
        if (!p || typeof p.jobId !== "string") return;
        if (!current || current.jobId !== p.jobId) return;
        const delta = typeof p.delta === "string" ? p.delta : "";
        buffers.set(p.jobId, (buffers.get(p.jobId) || "") + delta);
        io.to(`user:${current.userId}`).emit("job:chunk", {
          jobId: p.jobId,
          chatId: current.chatId,
          delta,
        });
      });

      socket.on("job:done", (p: { jobId?: string; text?: string }) => {
        if (!p || typeof p.jobId !== "string") return;
        if (!current || current.jobId !== p.jobId) return;
        if (current.watchdog) clearTimeout(current.watchdog);
        const jobId = p.jobId;
        const { chatId, userId } = current;
        const text =
          (typeof p.text === "string" && p.text) || buffers.get(jobId) || "";
        buffers.delete(jobId);
        current = null;
        const id = newId();
        const ts = nowIso();
        try {
          db.run(
            `INSERT INTO "Message" ("id","chatId","role","content","createdAt") VALUES (?,?,?,?,?)`,
            [id, chatId, "assistant", text || "(sin respuesta)", ts],
          );
          db.run(
            `UPDATE "Job" SET "status"='done', "updatedAt"=? WHERE "id"=?`,
            [ts, jobId],
          );
          db.run(`UPDATE "Chat" SET "updatedAt"=? WHERE "id"=?`, [ts, chatId]);
        } catch (e) {
          console.error("[engine] job:done:", e);
        }
        io.to(`user:${userId}`).emit("job:done", {
          jobId,
          chatId,
          message: { id, role: "assistant", content: text, createdAt: ts },
        });
      });

      socket.on("job:error", (p: { jobId?: string; error?: string }) => {
        if (!p || typeof p.jobId !== "string") return;
        if (!current || current.jobId !== p.jobId) return;
        failJob(p.jobId, current.chatId, current.userId, p.error || "Error del runner");
      });

      socket.on("disconnect", (reason: string) => {
        if (runner.socket === socket) {
          console.log(`[engine] Runner desconectado: ${reason}`);
          runner = { socket: null, model: null, since: null };
          writeRunnerStatus();
          broadcastRunnerStatus();
          if (current) {
            failJob(current.jobId, current.chatId, current.userId, "El runner se desconectó a mitad de la respuesta");
          }
        }
      });
      return;
    }

    // Cliente del navegador: autenticación por cookie de sesión
    const session = userFromCookie(socket.handshake.headers.cookie as string | undefined);
    if (!session) {
      socket.emit("auth:error", { error: "Sesión inválida" });
      socket.disconnect(true);
      return;
    }
    socket.join(`user:${session.uid}`);
    socket.emit("hello", { uid: session.uid, name: session.name });
    socket.emit("runner:status", { online: runnerOnline(), model: runner.model });

    socket.on("chat:listen", () => {
      socket.emit("runner:status", { online: runnerOnline(), model: runner.model });
    });
    socket.on("disconnect", () => {
      // nada que limpiar, la sala se libera sola
    });
  });

  // ---------- despachador de la cola ----------
  setInterval(() => {
    try {
      dispatch();
    } catch (e) {
      console.error("[engine] dispatcher:", e);
    }
  }, 400);

  function dispatch(): void {
    // Si no hay runner, marcar error en jobs que llevan demasiado tiempo esperando
    if (!runnerOnline()) {
      const cutoff = new Date(Date.now() - PENDING_SIN_RUNNER_MS).toISOString();
      const stale = db
        .query<JobRow, any>(
          `SELECT "id","chatId","userId" FROM "Job" WHERE "status"='pending' AND "createdAt" < ? LIMIT 5`,
        )
        .all(cutoff) as JobRow[];
      for (const j of stale) {
        db.run(
          `UPDATE "Job" SET "status"='error', "error"=?, "updatedAt"=? WHERE "id"=?`,
          ["No hay runner de IA conectado. Lanza el workflow ai.yml o el simulador.", nowIso(), j.id],
        );
        io.to(`user:${j.userId}`).emit("job:error", {
          jobId: j.id,
          chatId: j.chatId,
          error: "No hay runner de IA conectado. Lanza el workflow ai.yml (GitHub Actions) o el simulador local.",
        });
      }
      return;
    }
    if (current) return;

    const job = db
      .query<JobRow, any>(
        `SELECT "id","chatId","userId" FROM "Job" WHERE "status"='pending' ORDER BY rowid ASC LIMIT 1`,
      )
      .get() as JobRow | null;
    if (!job || !runner.socket) return;

    db.run(
      `UPDATE "Job" SET "status"='running', "updatedAt"=? WHERE "id"=?`,
      [nowIso(), job.id],
    );
    const messages = db
      .query<MsgRow, any>(
        `SELECT "role","content" FROM "Message" WHERE "chatId"=? ORDER BY rowid ASC`,
      )
      .all(job.chatId) as MsgRow[];
    const history = messages.slice(-40);
    const credentials = getCredentials(job.userId);

    current = {
      jobId: job.id,
      chatId: job.chatId,
      userId: job.userId,
      watchdog: null,
    };
    buffers.set(job.id, "");
    current.watchdog = setTimeout(() => {
      if (current && current.jobId === job.id) {
        failJob(job.id, job.chatId, job.userId, "Tiempo de espera agotado (el runner no respondió).");
      }
    }, WATCHDOG_MS);

    io.to(`user:${job.userId}`).emit("job:accepted", {
      jobId: job.id,
      chatId: job.chatId,
    });
    runner.socket.emit("job", {
      jobId: job.id,
      chatId: job.chatId,
      userId: job.userId,
      messages: history,
      credentials,
    });
    console.log(`[engine] Job ${job.id} enviado al runner (chat ${job.chatId})`);
  }

  // ---------- latido del estado del runner ----------
  setInterval(() => {
    try {
      writeRunnerStatus();
    } catch {
      /* noop */
    }
  }, 5000);

  console.log("[engine] Motor iniciado: dispatcher cada 400 ms, latido cada 5 s");
}
