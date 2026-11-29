"use client";

import { create } from "zustand";

export interface Me {
  id: string;
  name: string;
  email: string;
}

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface Msg {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export interface RunnerState {
  online: boolean;
  model: string | null;
}

export interface GitHubIntegration {
  linked: boolean;
  username: string | null;
  verified: boolean;
  source: "pat" | "oauth";
  scopes: { read: boolean; write: boolean; full: boolean };
  allow: boolean;
  updatedAt: string;
}

export interface TelegramIntegration {
  linked: boolean;
  username: string | null;
  chatId: string | null;
  verified: boolean;
  allow: boolean;
  login: { id: string | null; username: string | null; firstName: string | null } | null;
  updatedAt: string;
}

export interface AppConfig {
  githubOAuth: boolean;
  telegramLogin: boolean;
  telegramBotName: string | null;
  engine: { path: string; port: number | null };
}

type View = "auth" | "chat" | "ajustes";

interface Streaming {
  chatId: string;
  jobId: string;
  text: string;
}

interface AppState {
  booted: boolean;
  me: Me | null;
  view: View;
  sidebarOpen: boolean;

  chats: ChatSummary[];
  chatsLoading: boolean;
  currentChatId: string | null;
  messages: Msg[];
  messagesLoading: boolean;

  streaming: Streaming | null;
  runner: RunnerState;
  socketConnected: boolean;

  config: AppConfig | null;
  integrations: { github: GitHubIntegration | null; telegram: TelegramIntegration | null };

  boot: () => Promise<void>;
  setView: (v: View) => void;
  setSidebar: (open: boolean) => void;
  setRunner: (r: RunnerState) => void;
  setSocketConnected: (b: boolean) => void;
  setStreaming: (s: Streaming | null) => void;
  appendChunkToStreaming: (jobId: string, delta: string) => void;
  appendMessage: (m: Msg) => void;

  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;

  loadChats: () => Promise<void>;
  openChat: (id: string) => Promise<void>;
  newChat: () => Promise<void>;
  sendMessage: (content: string) => Promise<void>;
  renameChat: (id: string, title: string) => Promise<void>;
  deleteChat: (id: string) => Promise<void>;

  loadConfig: () => Promise<void>;
  loadIntegrations: () => Promise<void>;
  saveGithubPat: (pat: string, scopes: GitHubIntegration["scopes"], allow: boolean) => Promise<string | null>;
  patchGithub: (data: { scopes?: GitHubIntegration["scopes"]; allow?: boolean }) => Promise<void>;
  unlinkGithub: () => Promise<void>;
  saveTelegram: (botToken: string, chatId: string | null, allow: boolean) => Promise<string | null>;
  patchTelegram: (data: { chatId?: string | null; allow?: boolean }) => Promise<void>;
  unlinkTelegram: () => Promise<void>;
}

async function api(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    credentials: "include",
  });
  return res;
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await api(path, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data?.error || `Error ${res.status}`);
  return data;
}

export const useAppStore = create<AppState>((set, get) => ({
  booted: false,
  me: null,
  view: "auth",
  sidebarOpen: false,

  chats: [],
  chatsLoading: false,
  currentChatId: null,
  messages: [],
  messagesLoading: false,

  streaming: null,
  runner: { online: false, model: null },
  socketConnected: false,

  config: null,
  integrations: { github: null, telegram: null },

  boot: async () => {
    try {
      await get().loadConfig();
    } catch {
      /* config por defecto */
    }
    // Parámetros de retorno de OAuth/Telegram en la URL
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.search);
      const integracion = p.get("integracion");
      if (integracion) {
        const ok = p.get("ok") === "1";
        const err = p.get("error");
        window.history.replaceState({}, "", "/");
        const { toast } = await import("sonner");
        if (ok) {
          toast.success(
            integracion === "github" ? "Cuenta de GitHub vinculada" : "Cuenta de Telegram vinculada",
          );
        } else if (err) {
          toast.error(`No se pudo completar la vinculación (${err})`);
        }
      }
    }
    try {
      const { user } = await apiJson<{ user: Me | null }>("/api/auth/me");
      if (user) {
        set({ me: user, view: "chat" });
        await get().loadChats();
      } else {
        set({ me: null, view: "auth" });
      }
    } catch {
      set({ me: null, view: "auth" });
    } finally {
      set({ booted: true });
    }
  },

  setView: (v) => set({ view: v }),
  setSidebar: (open) => set({ sidebarOpen: open }),
  setRunner: (r) => set({ runner: r }),
  setSocketConnected: (b) => set({ socketConnected: b }),
  setStreaming: (s) => set({ streaming: s }),

  appendChunkToStreaming: (jobId, delta) => {
    const s = get().streaming;
    if (!s || s.jobId !== jobId) return;
    set({ streaming: { ...s, text: s.text + delta } });
  },

  appendMessage: (m) => {
    set((st) => ({ messages: [...st.messages, m], streaming: null }));
  },

  login: async (email, password) => {
    const { user } = await apiJson<{ user: Me }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    set({ me: user, view: "chat" });
    await get().loadChats();
  },

  register: async (name, email, password) => {
    const { user } = await apiJson<{ user: Me }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password }),
    });
    set({ me: user, view: "chat" });
    await get().loadChats();
  },

  logout: async () => {
    await api("/api/auth/logout", { method: "POST" }).catch(() => null);
    set({
      me: null,
      view: "auth",
      chats: [],
      currentChatId: null,
      messages: [],
      streaming: null,
      integrations: { github: null, telegram: null },
    });
  },

  loadChats: async () => {
    set({ chatsLoading: true });
    try {
      const { chats } = await apiJson<{ chats: ChatSummary[] }>("/api/chats");
      set({ chats });
    } finally {
      set({ chatsLoading: false });
    }
  },

  openChat: async (id) => {
    set({ currentChatId: id, messagesLoading: true, sidebarOpen: false });
    try {
      const { chat } = await apiJson<{ chat: { id: string; title: string; messages: Msg[] } }>(
        `/api/chats/${id}`,
      );
      set({ messages: chat.messages, currentChatId: chat.id });
    } catch {
      set({ messages: [] });
    } finally {
      set({ messagesLoading: false });
    }
  },

  newChat: async () => {
    const { chat } = await apiJson<{ chat: ChatSummary }>("/api/chats", { method: "POST" });
    set((st) => ({
      chats: [chat, ...st.chats],
      currentChatId: chat.id,
      messages: [],
      streaming: null,
      sidebarOpen: false,
    }));
  },

  sendMessage: async (content) => {
    let chatId = get().currentChatId;
    const text = content.trim();
    if (!text) return;

    // Sin chat abierto → crear uno automáticamente con el primer mensaje
    if (!chatId) {
      try {
        const { chat } = await apiJson<{ chat: ChatSummary }>("/api/chats", { method: "POST" });
        chatId = chat.id;
        set((st) => ({ chats: [chat, ...st.chats], currentChatId: chat.id }));
      } catch (e) {
        const { toast } = await import("sonner");
        toast.error(e instanceof Error ? e.message : "No se pudo crear el chat");
        return;
      }
    }

    const optimistic: Msg = {
      id: `tmp-${Date.now()}`,
      role: "user",
      content: text,
      createdAt: new Date().toISOString(),
    };
    set((st) => ({ messages: [...st.messages, optimistic] }));
    try {
      const { message, chat } = await apiJson<{
        message: Msg;
        chat: { id: string; title: string };
      }>(`/api/chats/${chatId}/messages`, {
        method: "POST",
        body: JSON.stringify({ content }),
      });
      set((st) => ({
        messages: st.messages.map((m) => (m.id === optimistic.id ? message : m)),
        chats: st.chats.map((c) =>
          c.id === chat.id ? { ...c, title: chat.title, updatedAt: new Date().toISOString() } : c,
        ),
      }));
    } catch (e) {
      set((st) => ({ messages: st.messages.filter((m) => m.id !== optimistic.id) }));
      const { toast } = await import("sonner");
      toast.error(e instanceof Error ? e.message : "No se pudo enviar");
    }
  },

  renameChat: async (id, title) => {
    await apiJson(`/api/chats/${id}`, { method: "PATCH", body: JSON.stringify({ title }) });
    set((st) => ({ chats: st.chats.map((c) => (c.id === id ? { ...c, title } : c)) }));
  },

  deleteChat: async (id) => {
    await apiJson(`/api/chats/${id}`, { method: "DELETE" });
    set((st) => ({
      chats: st.chats.filter((c) => c.id !== id),
      currentChatId: st.currentChatId === id ? null : st.currentChatId,
      messages: st.currentChatId === id ? [] : st.messages,
    }));
  },

  loadConfig: async () => {
    const cfg = await apiJson<AppConfig>("/api/config");
    set({ config: cfg });
  },

  loadIntegrations: async () => {
    const data = await apiJson<{ github: GitHubIntegration | null; telegram: TelegramIntegration | null }>(
      "/api/integrations",
    );
    set({ integrations: data });
  },

  saveGithubPat: async (pat, scopes, allow) => {
    const data = await apiJson<{ github: GitHubIntegration; warning: string | null }>(
      "/api/integrations/github",
      { method: "PUT", body: JSON.stringify({ pat, scopes, allow }) },
    );
    set((st) => ({ integrations: { ...st.integrations, github: data.github } }));
    return data.warning;
  },

  patchGithub: async (data) => {
    const res = await apiJson<{ github: GitHubIntegration }>("/api/integrations/github", {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    set((st) => ({ integrations: { ...st.integrations, github: res.github } }));
  },

  unlinkGithub: async () => {
    await apiJson("/api/integrations/github", { method: "DELETE" });
    set((st) => ({ integrations: { ...st.integrations, github: null } }));
  },

  saveTelegram: async (botToken, chatId, allow) => {
    const data = await apiJson<{ telegram: TelegramIntegration; warning: string | null }>(
      "/api/integrations/telegram",
      { method: "PUT", body: JSON.stringify({ botToken, chatId, allow }) },
    );
    set((st) => ({ integrations: { ...st.integrations, telegram: data.telegram } }));
    return data.warning;
  },

  patchTelegram: async (data) => {
    const res = await apiJson<{ telegram: TelegramIntegration }>("/api/integrations/telegram", {
      method: "PATCH",
      body: JSON.stringify(data),
    });
    set((st) => ({ integrations: { ...st.integrations, telegram: res.telegram } }));
  },

  unlinkTelegram: async () => {
    await apiJson("/api/integrations/telegram", { method: "DELETE" });
    set((st) => ({ integrations: { ...st.integrations, telegram: null } }));
  },
}));
