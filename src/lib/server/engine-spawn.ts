/**
 * Cerebro IA — arranque de servicios del motor
 *
 * Next.js ejecuta register() al iniciar el servidor. Aquí lanzamos el motor de
 * chat (socket.io, puerto 3003) y el simulador de runner como procesos HIJOS
 * del servidor Next.js, de modo que vivan y mueran con él (en este sandbox solo
 * sobreviven los procesos del árbol del dev server).
 *
 * - Idempotente: si el puerto 3003 ya está ocupado (p. ej. dev.sh ya arrancó el
 *   mini-servicio), no se vuelve a lanzar.
 * - En producción con servidor único (CEREBRO_CUSTOM_SERVER=1) el motor corre
 *   integrado en el propio proceso y aquí no se lanza nada.
 * - El simulador solo se lanza en desarrollo (CEREBRO_SIMULATOR=0 lo apaga).
 */
import { spawn, type ChildProcess } from "child_process";
import net from "net";
import fs from "fs";
import path from "path";

const ENGINE_PORT = 3003;

const engineChildren: ChildProcess[] = [];

function isPortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    s.once("connect", () => {
      s.destroy();
      resolve(true);
    });
    s.once("error", () => resolve(false));
    setTimeout(() => {
      s.destroy();
      resolve(false);
    }, 800);
  });
}

async function waitForPort(port: number, attempts: number, delayMs: number): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    if (await isPortOpen(port)) return true;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

export async function spawnEngineServices(): Promise<void> {
  if (process.env.CEREBRO_CUSTOM_SERVER === "1") return; // motor integrado en el proceso
  if (process.env.CEREBRO_ENGINE_EXTERNAL === "1") return; // lo gestiona dev.sh/mini-services

  if (await isPortOpen(ENGINE_PORT)) {
    console.log("[cerebro] motor ya escuchando en", ENGINE_PORT, "— no se lanza otro");
    return;
  }

  const dbPath = (process.env.DATABASE_URL || "").replace(/^file:/, "");
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    DB_PATH: dbPath,
    PORT: String(ENGINE_PORT),
  };

  const engineDir = path.join(process.cwd(), "mini-services", "chat-engine");
  const engineLog = fs.openSync(path.join(engineDir, "engine.log"), "a");
  const engineArgs = process.env.NODE_ENV === "production" ? ["index.ts"] : ["--hot", "index.ts"];
  const engine = spawn("bun", engineArgs, {
    cwd: engineDir,
    env: baseEnv,
    stdio: ["ignore", engineLog, engineLog],
  });
  engine.on("exit", (code, signal) => {
    console.log(`[cerebro] motor salió (code=${code} signal=${signal})`);
  });
  engineChildren.push(engine);
  console.log(`[cerebro] motor lanzado como hijo del servidor (pid ${engine.pid})`);

  // Simulador de runner solo en desarrollo
  if (process.env.NODE_ENV !== "production" && process.env.CEREBRO_SIMULATOR !== "0") {
    const ok = await waitForPort(ENGINE_PORT, 40, 250); // hasta 10 s
    if (!ok) {
      console.log("[cerebro] el motor no abrió el puerto; no se lanza el simulador");
      return;
    }
    const simDir = path.join(process.cwd(), "mini-services", "runner-simulator");
    const simLog = fs.openSync(path.join(simDir, "simulator.log"), "a");
    const sim = spawn("bun", ["--hot", "index.ts"], {
      cwd: simDir,
      env: {
        ...baseEnv,
        ENGINE_URL: `http://localhost:${ENGINE_PORT}`,
        MODEL_NAME: baseEnv.MODEL_NAME || "Qwen2.5-Coder 7B · llama.cpp (simulado)",
      },
      stdio: ["ignore", simLog, simLog],
    });
    sim.on("exit", (code, signal) => {
      console.log(`[cerebro] simulador salió (code=${code} signal=${signal})`);
    });
    engineChildren.push(sim);
    console.log(`[cerebro] simulador de runner lanzado (pid ${sim.pid})`);
  }
}

export function getEngineChildren(): ChildProcess[] {
  return engineChildren;
}
