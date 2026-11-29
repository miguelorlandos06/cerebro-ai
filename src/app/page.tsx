"use client";

import { useEffect } from "react";
import { BrainCircuit } from "lucide-react";
import { useAppStore } from "@/store/app-store";
import { connectSocket, disconnectSocket } from "@/lib/client/cerebro-socket";
import { AuthScreen } from "@/components/cerebro/auth-screen";
import { ChatScreen } from "@/components/cerebro/chat-screen";
import { SettingsScreen } from "@/components/cerebro/settings-screen";

export default function Page() {
  const booted = useAppStore((s) => s.booted);
  const me = useAppStore((s) => s.me);
  const view = useAppStore((s) => s.view);
  const boot = useAppStore((s) => s.boot);

  // Carga inicial (sesión + config)
  useEffect(() => {
    void boot();
  }, [boot]);

  // El socket vive mientras haya sesión
  const meId = me?.id;
  useEffect(() => {
    if (meId) {
      connectSocket();
    } else {
      disconnectSocket();
    }
  }, [meId]);

  if (!booted) {
    return (
      <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background">
        <div className="flex h-14 w-14 animate-pulse items-center justify-center rounded-2xl bg-primary/10">
          <BrainCircuit className="h-7 w-7 text-primary" aria-hidden />
        </div>
        <p className="text-sm text-muted-foreground">Despertando a Cerebro IA…</p>
      </main>
    );
  }

  if (!me) return <AuthScreen />;
  if (view === "ajustes") return <SettingsScreen />;
  return <ChatScreen />;
}
