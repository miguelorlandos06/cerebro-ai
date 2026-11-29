"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  BrainCircuit,
  Loader2,
  Menu,
  MessageSquarePlus,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useAppStore } from "@/store/app-store";
import { MarkdownMessage } from "./markdown-message";
import { ChatSidebar } from "./chat-sidebar";

const SUGERENCIAS = [
  "¿Qué puedes hacer?",
  "Explícame la arquitectura web ↔ runner",
  "Escríbeme una función fibonacci en Python",
];

/** Pantalla principal de chat. Cabecera: hamburguesa · título centrado · burbuja «+». */
export function ChatScreen() {
  const me = useAppStore((s) => s.me);
  const chats = useAppStore((s) => s.chats);
  const currentChatId = useAppStore((s) => s.currentChatId);
  const messages = useAppStore((s) => s.messages);
  const messagesLoading = useAppStore((s) => s.messagesLoading);
  const streaming = useAppStore((s) => s.streaming);
  const runner = useAppStore((s) => s.runner);
  const setSidebar = useAppStore((s) => s.setSidebar);
  const newChat = useAppStore((s) => s.newChat);
  const sendMessage = useAppStore((s) => s.sendMessage);

  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const title =
    chats.find((c) => c.id === currentChatId)?.title || "Nuevo Chat";
  const isStreamingHere = !!streaming && streaming.chatId === currentChatId;

  // Auto-scroll al pie cuando llegan mensajes/chunks (solo si el usuario ya estaba abajo)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, messagesLoading, streaming?.text, currentChatId]);

  function handleScroll() {
    const el = scrollRef.current;
    if (!el) return;
    stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  }

  function autoResize(el: HTMLTextAreaElement) {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 170)}px`;
  }

  function submit() {
    const text = draft.trim();
    if (!text || isStreamingHere) return;
    setDraft("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    void sendMessage(text);
  }

  return (
    <div className="flex h-dvh flex-col bg-background">
      <ChatSidebar />

      {/* ===== Cabecera: hamburguesa | título centrado | burbuja + ===== */}
      <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center border-b bg-background/90 px-3 backdrop-blur sm:px-4">
        <Button
          variant="ghost"
          className="h-11 w-11 shrink-0"
          size="icon"
          aria-label="Abrir menú de conversaciones"
          onClick={() => setSidebar(true)}
        >
          <Menu className="h-5 w-5" aria-hidden />
        </Button>

        <div className="flex min-w-0 flex-1 flex-col items-center justify-center">
          <span className="max-w-full truncate px-2 text-sm font-semibold sm:text-[15px]" title={title}>
            {title}
          </span>
          <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <span
              className={`h-1.5 w-1.5 rounded-full ${runner.online ? "bg-emerald-500" : "bg-zinc-400"}`}
              aria-hidden
            />
            {runner.online
              ? `IA en línea${runner.model ? ` · ${runner.model}` : ""}`
              : "IA sin conexión"}
          </span>
        </div>

        <Button
          variant="ghost"
          className="h-11 w-11 shrink-0"
          size="icon"
          aria-label="Iniciar un nuevo chat"
          title="Nuevo chat"
          onClick={() => void newChat()}
        >
          <MessageSquarePlus className="h-5 w-5 text-primary" aria-hidden />
        </Button>
      </header>

      {/* ===== Mensajes ===== */}
      <main
        ref={scrollRef}
        onScroll={handleScroll}
        className="cerebro-scroll flex-1 overflow-y-auto"
        aria-label="Mensajes de la conversación"
      >
        <div className="mx-auto w-full max-w-3xl px-3 py-4 sm:px-4">
          {messages.length === 0 && !streaming && !messagesLoading ? (
            <div className="flex flex-col items-center justify-center gap-4 py-16 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10">
                <BrainCircuit className="h-8 w-8 text-primary" aria-hidden />
              </div>
              <div>
                <h2 className="text-lg font-semibold">Hola, {me?.name?.split(" ")[0] || "bienvenido"}</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Chatea con tu IA servida por el runner de GitHub Actions (llama.cpp + Qwen2.5-Coder).
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {SUGERENCIAS.map((s) => (
                  <Button
                    key={s}
                    variant="outline"
                    size="sm"
                    className="h-auto min-h-9 gap-1.5 rounded-full px-3 py-1.5 text-xs"
                    onClick={() => {
                      setDraft(s);
                      inputRef.current?.focus();
                    }}
                  >
                    <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden />
                    {s}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}

          {messagesLoading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Cargando conversación…
            </div>
          ) : null}

          <div className="space-y-3">
            {messages.map((m) =>
              m.role === "user" ? (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm leading-relaxed text-primary-foreground shadow-sm sm:max-w-[75%]">
                    <p className="whitespace-pre-wrap break-words">{m.content}</p>
                  </div>
                </div>
              ) : (
                <div key={m.id} className="flex justify-start">
                  <div className="max-w-full rounded-2xl rounded-bl-md border bg-muted/60 px-4 py-2.5 sm:max-w-[85%]">
                    <MarkdownMessage content={m.content} />
                  </div>
                </div>
              ),
            )}

            {/* Burbuja de streaming */}
            {isStreamingHere && streaming ? (
              <div className="flex justify-start">
                <div className="max-w-full rounded-2xl rounded-bl-md border bg-muted/60 px-4 py-2.5 sm:max-w-[85%]">
                  {streaming.text ? (
                    <>
                      <MarkdownMessage content={streaming.text} />
                      <span className="cerebro-cursor" aria-hidden />
                    </>
                  ) : (
                    <span className="flex items-center gap-1.5 py-1 text-sm text-muted-foreground">
                      <span className="cerebro-dot" />
                      <span className="cerebro-dot [animation-delay:150ms]" />
                      <span className="cerebro-dot [animation-delay:300ms]" />
                      pensando…
                    </span>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </main>

      {/* ===== Entrada ===== */}
      <form
        className="shrink-0 border-t bg-background px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-3 sm:px-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="mx-auto flex w-full max-w-3xl items-end gap-2 rounded-2xl border bg-muted/40 p-2 focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/20">
          <Textarea
            ref={inputRef}
            value={draft}
            placeholder="Escribe tu mensaje… (Enter para enviar · Mayús+Enter nueva línea)"
            rows={1}
            className="max-h-[170px] min-h-[44px] flex-1 resize-none border-0 bg-transparent px-2 py-2.5 text-sm shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 dark:bg-transparent"
            onChange={(e) => {
              setDraft(e.target.value);
              autoResize(e.target);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            aria-label="Mensaje para la IA"
          />
          <Button
            type="submit"
            size="icon"
            className="h-11 w-11 shrink-0 rounded-xl"
            disabled={!draft.trim() || isStreamingHere}
            aria-label="Enviar mensaje"
          >
            {isStreamingHere ? (
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
            ) : (
              <ArrowUp className="h-5 w-5" aria-hidden />
            )}
          </Button>
        </div>
        <p className="mx-auto mt-1.5 hidden max-w-3xl text-center text-[11px] text-muted-foreground sm:block">
          Sin claves de API: la respuesta se genera en el runner de GitHub Actions y llega por WebSocket.
        </p>
      </form>
    </div>
  );
}
