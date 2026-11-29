"use client";

import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import {
  BrainCircuit,
  Check,
  MessageSquare,
  Moon,
  Pencil,
  Settings,
  Sun,
  Trash2,
  LogOut,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { useAppStore } from "@/store/app-store";

/** Menú lateral (se abre con la hamburguesa): historial, estado IA, ajustes y sesión. */
export function ChatSidebar() {
  const open = useAppStore((s) => s.sidebarOpen);
  const setSidebar = useAppStore((s) => s.setSidebar);
  const me = useAppStore((s) => s.me);
  const chats = useAppStore((s) => s.chats);
  const chatsLoading = useAppStore((s) => s.chatsLoading);
  const currentChatId = useAppStore((s) => s.currentChatId);
  const runner = useAppStore((s) => s.runner);
  const socketConnected = useAppStore((s) => s.socketConnected);
  const openChat = useAppStore((s) => s.openChat);
  const newChat = useAppStore((s) => s.newChat);
  const renameChat = useAppStore((s) => s.renameChat);
  const deleteChat = useAppStore((s) => s.deleteChat);
  const setView = useAppStore((s) => s.setView);
  const logout = useAppStore((s) => s.logout);

  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");

  useEffect(() => setMounted(true), []);

  async function doRename(id: string) {
    const t = renameText.trim();
    if (!t || t.length < 1) return setRenaming(null);
    try {
      await renameChat(id, t.slice(0, 80));
      toast.success("Conversación renombrada");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo renombrar");
    } finally {
      setRenaming(null);
    }
  }

  async function doDelete(id: string) {
    try {
      await deleteChat(id);
      toast.success("Conversación eliminada");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo eliminar");
    }
  }

  const initials = (me?.name || "U")
    .split(" ")
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <Sheet open={open} onOpenChange={setSidebar}>
      <SheetContent side="left" className="flex w-[300px] flex-col gap-0 p-0 sm:w-[320px]">
        <SheetHeader className="border-b px-4 py-3">
          <SheetTitle className="flex items-center gap-2 text-base">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <BrainCircuit className="h-4.5 w-4.5" aria-hidden />
            </span>
            Cerebro IA
            {socketConnected ? (
              <Badge variant="outline" className="ml-auto border-primary/40 text-[10px] text-primary">
                socket listo
              </Badge>
            ) : null}
          </SheetTitle>
        </SheetHeader>

        {/* Historial de conversaciones */}
        <nav aria-label="Conversaciones" className="flex-1 overflow-hidden">
          <div className="flex h-full flex-col">
            <div className="flex items-center justify-between px-4 pt-3 pb-1">
              <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Conversaciones
              </span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => {
                  setSidebar(false);
                  void newChat();
                }}
              >
                + Nueva
              </Button>
            </div>

            <div className="cerebro-scroll flex-1 overflow-y-auto px-2 pb-2">
              {chatsLoading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Cargando…
                </div>
              ) : chats.length === 0 ? (
                <p className="px-2 py-6 text-center text-sm text-muted-foreground">
                  Aún no hay conversaciones.
                  <br />
                  Pulsa la burbuja con «+» para empezar.
                </p>
              ) : (
                <ul className="space-y-0.5">
                  {chats.map((c) => (
                    <li key={c.id} className="group relative">
                      {renaming === c.id ? (
                        <div className="flex items-center gap-1 rounded-md bg-accent px-2 py-1">
                          <Input
                            autoFocus
                            value={renameText}
                            onChange={(e) => setRenameText(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") void doRename(c.id);
                              if (e.key === "Escape") setRenaming(null);
                            }}
                            className="h-8 text-sm"
                            aria-label="Nuevo título"
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-7 w-7"
                            onClick={() => void doRename(c.id)}
                            aria-label="Guardar título"
                          >
                            <Check className="h-4 w-4" />
                          </Button>
                        </div>
                      ) : (
                        <div
                          className={`flex items-center rounded-md px-2 py-2 text-sm ${
                            c.id === currentChatId ? "bg-accent text-accent-foreground" : "hover:bg-accent/60"
                          }`}
                        >
                          <button
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                            onClick={() => void openChat(c.id)}
                          >
                            <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                            <span className="truncate">{c.title}</span>
                          </button>
                          <span className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7"
                              aria-label="Renombrar"
                              onClick={() => {
                                setRenaming(c.id);
                                setRenameText(c.title === "Nuevo Chat" ? "" : c.title);
                              }}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-7 w-7 text-destructive/80 hover:text-destructive"
                              aria-label="Eliminar"
                              onClick={() => void doDelete(c.id)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </span>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </nav>

        {/* Pie: estado IA, tema, ajustes y usuario */}
        <div className="border-t p-3">
          <div className="mb-2 flex items-center gap-2 rounded-md bg-muted/60 px-2.5 py-2 text-xs">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${runner.online ? "bg-emerald-500" : "bg-zinc-400"}`}
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate text-muted-foreground" title={runner.model || undefined}>
              {runner.online ? `IA en línea · ${runner.model || "runner"}` : "IA sin conexión (workflow ai.yml parado)"}
            </span>
          </div>

          <Button
            variant="outline"
            className="mb-2 w-full justify-start gap-2"
            onClick={() => {
              setSidebar(false);
              setView("ajustes");
            }}
          >
            <Settings className="h-4 w-4" aria-hidden /> Ajustes
          </Button>

          {mounted ? (
            <Button
              variant="outline"
              className="mb-2 w-full justify-start gap-2"
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
              aria-label="Cambiar tema claro/oscuro"
            >
              {theme === "dark" ? <Sun className="h-4 w-4" aria-hidden /> : <Moon className="h-4 w-4" aria-hidden />}
              {theme === "dark" ? "Tema claro" : "Tema oscuro"}
            </Button>
          ) : null}

          <div className="flex items-center gap-2 rounded-md px-1 py-1">
            <Avatar className="h-9 w-9">
              <AvatarFallback className="bg-primary/15 text-xs font-semibold text-primary">
                {initials}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{me?.name}</p>
              <p className="truncate text-xs text-muted-foreground">{me?.email}</p>
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 shrink-0 text-destructive/80 hover:text-destructive"
              aria-label="Cerrar sesión"
              onClick={() => {
                setSidebar(false);
                void logout();
              }}
            >
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
