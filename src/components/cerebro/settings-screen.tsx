"use client";

import { useEffect, useRef, useState } from "react";
import { useTheme } from "next-themes";
import {
  ArrowLeft,
  BadgeCheck,
  Github,
  KeyRound,
  Link2,
  Link2Off,
  Loader2,
  Monitor,
  Moon,
  Send,
  ShieldCheck,
  Sun,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useAppStore, type GitHubIntegration } from "@/store/app-store";

type Theme = "light" | "dark" | "system";

/** Pantalla de ajustes: perfil, vinculación de GitHub/Telegram y apariencia. */
export function SettingsScreen() {
  const me = useAppStore((s) => s.me);
  const setView = useAppStore((s) => s.setView);
  const logout = useAppStore((s) => s.logout);
  const config = useAppStore((s) => s.config);
  const integrations = useAppStore((s) => s.integrations);
  const loadIntegrations = useAppStore((s) => s.loadIntegrations);
  const saveGithubPat = useAppStore((s) => s.saveGithubPat);
  const patchGithub = useAppStore((s) => s.patchGithub);
  const unlinkGithub = useAppStore((s) => s.unlinkGithub);
  const saveTelegram = useAppStore((s) => s.saveTelegram);
  const patchTelegram = useAppStore((s) => s.patchTelegram);
  const unlinkTelegram = useAppStore((s) => s.unlinkTelegram);

  const gh = integrations.github;
  const tg = integrations.telegram;

  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => {
    void loadIntegrations().catch(() => toast.error("No se pudieron cargar las integraciones"));
  }, [loadIntegrations]);

  const [patInput, setPatInput] = useState("");
  const [patBusy, setPatBusy] = useState(false);
  const [scopes, setScopes] = useState<GitHubIntegration["scopes"]>({ read: true, write: false, full: false });

  useEffect(() => {
    if (gh?.scopes) setScopes(gh.scopes);
  }, [gh?.scopes, gh?.updatedAt]);

  const [botInput, setBotInput] = useState("");
  const [botBusy, setBotBusy] = useState(false);
  const [chatIdInput, setChatIdInput] = useState("");

  useEffect(() => {
    if (tg?.chatId) setChatIdInput(tg.chatId);
  }, [tg?.chatId, tg?.updatedAt]);

  const widgetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mounted || !config?.telegramLogin || !config.telegramBotName) return;
    const c = widgetRef.current;
    if (!c) return;
    c.innerHTML = "";
    const s = document.createElement("script");
    s.src = "https://telegram.org/js/telegram-widget.js?22";
    s.async = true;
    s.setAttribute("data-telegram-login", config.telegramBotName);
    s.setAttribute("data-size", "large");
    s.setAttribute("data-userpic", "false");
    s.setAttribute("data-auth-url", `${window.location.origin}/api/integrations/telegram/callback`);
    s.setAttribute("data-request-access", "write");
    c.appendChild(s);
  }, [mounted, config?.telegramLogin, config.telegramBotName]);

  const { theme, setTheme } = useTheme();

  function setScope(key: keyof typeof scopes, value: boolean) {
    const next = { ...scopes, [key]: value } as typeof scopes;
    if (key === "full" && value) {
      next.read = true;
      next.write = true;
    }
    if ((key === "write" || key === "full") && value) next.read = true;
    setScopes(next);
    void patchGithub({ scopes: next }).catch((e) =>
      toast.error(e instanceof Error ? e.message : "No se pudo actualizar"),
    );
  }

  async function guardarPat() {
    if (!patInput.trim() || patInput.trim().length < 10) {
      toast.error("Pega un token válido (ghp_… / github_pat_…)");
      return;
    }
    setPatBusy(true);
    try {
      const warning = await saveGithubPat(patInput.trim(), scopes, gh?.allow !== false);
      setPatInput("");
      if (warning) toast.warning("Token guardado", { description: warning });
      else toast.success("Cuenta de GitHub vinculada y verificada");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo vincular");
    } finally {
      setPatBusy(false);
    }
  }

  async function guardarTelegram() {
    if (!botInput.trim() || botInput.trim().length < 10) {
      toast.error("Pega el token del bot (formato 123456:ABC-…)");
      return;
    }
    setBotBusy(true);
    try {
      const warning = await saveTelegram(botInput.trim(), chatIdInput.trim() || null, tg?.allow !== false);
      setBotInput("");
      if (warning) toast.warning("Bot guardado", { description: warning });
      else toast.success("Bot de Telegram vinculado y verificado");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "No se pudo vincular");
    } finally {
      setBotBusy(false);
    }
  }

  const initials = (me?.name || "U")
    .split(" ")
    .map((p) => p[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  const temas: { v: Theme; icon: typeof Sun; label: string }[] = [
    { v: "light", icon: Sun, label: "Claro" },
    { v: "dark", icon: Moon, label: "Oscuro" },
    { v: "system", icon: Monitor, label: "Sistema" },
  ];

  return (
    <main className="flex h-dvh flex-col bg-muted/30">
      <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center border-b bg-background/90 px-3 backdrop-blur sm:px-4">
        <Button
          variant="ghost"
          className="h-11 w-11"
          size="icon"
          aria-label="Volver al chat"
          onClick={() => setView("chat")}
        >
          <ArrowLeft className="h-5 w-5" aria-hidden />
        </Button>
        <div className="flex-1 text-center">
          <span className="text-sm font-semibold sm:text-[15px]">Ajustes</span>
        </div>
        <span className="h-11 w-11 shrink-0" aria-hidden />
      </header>

      <div className="cerebro-scroll flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-2xl space-y-6 p-4 pb-10">
          {/* ===== Perfil ===== */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Perfil</CardTitle>
              <CardDescription>Tu cuenta de Cerebro IA</CardDescription>
            </CardHeader>
            <CardContent className="flex items-center gap-4">
              <Avatar className="h-12 w-12">
                <AvatarFallback className="bg-primary/15 font-semibold text-primary">
                  {initials}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{me?.name}</p>
                <p className="truncate text-sm text-muted-foreground">{me?.email}</p>
              </div>
              <Button variant="outline" className="gap-2" onClick={() => void logout()}>
                <Link2Off className="h-4 w-4" aria-hidden /> Salir
              </Button>
            </CardContent>
          </Card>

          {/* ===== GitHub ===== */}
          <Card>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent">
                  <Github className="h-4.5 w-4.5" aria-hidden />
                </span>
                GitHub
                {gh?.linked ? (
                  <Badge className="gap-1 bg-emerald-600/15 text-emerald-700 hover:bg-emerald-600/15 dark:text-emerald-400">
                    <BadgeCheck className="h-3 w-3" aria-hidden /> Vinculado
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-muted-foreground">
                    <Link2 className="h-3 w-3" aria-hidden /> Sin vincular
                  </Badge>
                )}
              </CardTitle>
              <CardDescription>
                Vincula tu cuenta para que la IA pueda usarla: clonar y explorar repos, hacer commits,
                abrir PRs o crear repos, según los alcances que autorices. El token viaja cifrado
                al runner solo dentro del job.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {gh?.linked ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
                    <span className="font-medium">
                      {gh.username ? `@${gh.username.replace(/^@/, "")}` : "Cuenta vinculada"}
                    </span>
                    {gh.verified ? (
                      <Badge variant="outline" className="gap-1 border-emerald-500/40 text-emerald-600 dark:text-emerald-400">
                        <ShieldCheck className="h-3 w-3" aria-hidden /> verificada
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="gap-1 border-amber-500/40 text-amber-600 dark:text-amber-400">
                        <TriangleAlert className="h-3 w-3" aria-hidden /> sin verificar
                      </Badge>
                    )}
                    <span className="ml-auto text-xs text-muted-foreground">
                      vía {gh.source === "oauth" ? "OAuth" : "token PAT"}
                    </span>
                  </div>

                  <div className="space-y-3 rounded-lg border p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium">Permitir que la IA use mi cuenta</p>
                        <p className="text-xs text-muted-foreground">
                          Si lo desactivas, el token se guarda pero no se envía al runner.
                        </p>
                      </div>
                      <Switch
                        checked={gh.allow}
                        onCheckedChange={(v) =>
                          void patchGithub({ allow: v }).catch(() => toast.error("No se pudo actualizar"))
                        }
                        aria-label="Permitir que la IA use mi cuenta de GitHub"
                      />
                    </div>

                    <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                      Alcances autorizados
                    </p>
                    <div className="space-y-2.5">
                      {(
                        [
                          ["read", "Leer repos", "Clonar, explorar código, leer issues y PRs"],
                          ["write", "Escribir", "Hacer commits, abrir PRs y crear repos"],
                          ["full", "Control total", "Todo lo que permita el token vinculado"],
                        ] as const
                      ).map(([key, label, desc]) => (
                        <div key={key} className="flex items-center justify-between gap-3">
                          <div>
                            <p className="text-sm font-medium">{label}</p>
                            <p className="text-xs text-muted-foreground">{desc}</p>
                          </div>
                          <Switch
                            checked={scopes[key]}
                            onCheckedChange={(v) => setScope(key, v)}
                            aria-label={label}
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="space-y-2">
                <Label htmlFor="gh-pat">
                  {gh?.linked ? "Reemplazar token (PAT)" : "Personal Access Token"}
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="gh-pat"
                    type="password"
                    autoComplete="off"
                    placeholder="ghp_… o github_pat_…"
                    value={patInput}
                    onChange={(e) => setPatInput(e.target.value)}
                  />
                  <Button className="shrink-0 gap-2" disabled={patBusy} onClick={() => void guardarPat()}>
                    {patBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" aria-hidden />}
                    Guardar y validar
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Genera el token en GitHub → Settings → Developer settings → Personal access tokens.
                  Se valida contra api.github.com y se guarda cifrado (AES-256-GCM).
                </p>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">Alternativa OAuth</p>
                <a href="/api/integrations/github/oauth" className="inline-block">
                  <Button
                    variant="outline"
                    className="gap-2"
                    disabled={!config?.githubOAuth}
                    aria-disabled={!config?.githubOAuth}
                    title={
                      config?.githubOAuth
                        ? "Conectar con OAuth de GitHub"
                        : "Requiere configurar GITHUB_CLIENT_ID y GITHUB_CLIENT_SECRET en el servidor"
                    }
                  >
                    <Github className="h-4 w-4" aria-hidden /> Conectar con OAuth
                  </Button>
                </a>
                {!config?.githubOAuth ? (
                  <p className="text-xs text-muted-foreground">
                    OAuth no está configurado en este servidor: configura <code>GITHUB_CLIENT_ID</code> y{" "}
                    <code>GITHUB_CLIENT_SECRET</code> (GitHub App u OAuth App) para habilitarlo. El
                    token PAT funciona siempre.
                  </p>
                ) : null}
              </div>

              {gh?.linked ? (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="outline" className="w-full gap-2 text-destructive hover:text-destructive">
                      <Link2Off className="h-4 w-4" aria-hidden /> Desvincular GitHub
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>¿Desvincular GitHub?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Se borrará el token cifrado de la base de datos y la IA dejará de recibir tus
                        credenciales. Podrás vincularla de nuevo cuando quieras.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancelar</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() =>
                          void unlinkGithub().then(() => toast.success("GitHub desvinculado"))
                        }
                      >
                        Desvincular
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : null}
            </CardContent>
          </Card>

          {/* ===== Telegram ===== */}
          <Card>
            <CardHeader>
              <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent">
                  <Send className="h-4.5 w-4.5" aria-hidden />
                </span>
                Telegram
                {tg?.linked ? (
                  <Badge className="gap-1 bg-emerald-600/15 text-emerald-700 hover:bg-emerald-600/15 dark:text-emerald-400">
                    <BadgeCheck className="h-3 w-3" aria-hidden /> Vinculado
                  </Badge>
                ) : (
                  <Badge variant="outline" className="text-muted-foreground">
                    <Link2 className="h-3 w-3" aria-hidden /> Sin vincular
                  </Badge>
                )}
              </CardTitle>
              <CardDescription>
                Vincula tu bot para que la IA pueda chatear contigo por Telegram (avisos, respuestas
                y acciones) usando el token de @BotFather.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {tg?.linked ? (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm">
                    <span className="font-medium">{tg.username || "Bot vinculado"}</span>
                    {tg.verified ? (
                      <Badge variant="outline" className="gap-1 border-emerald-500/40 text-emerald-600 dark:text-emerald-400">
                        <ShieldCheck className="h-3 w-3" aria-hidden /> verificado
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="gap-1 border-amber-500/40 text-amber-600 dark:text-amber-400">
                        <TriangleAlert className="h-3 w-3" aria-hidden /> sin verificar
                      </Badge>
                    )}
                    {tg.login?.username ? (
                      <Badge variant="outline" className="text-xs">
                        login: {tg.login.username}
                      </Badge>
                    ) : null}
                  </div>

                  <div className="flex items-center justify-between gap-3 rounded-lg border p-3">
                    <div>
                      <p className="text-sm font-medium">Permitir que la IA use Telegram</p>
                      <p className="text-xs text-muted-foreground">
                        Si lo desactivas, el token se guarda pero no se envía al runner.
                      </p>
                    </div>
                    <Switch
                      checked={tg.allow}
                      onCheckedChange={(v) =>
                        void patchTelegram({ allow: v }).catch(() => toast.error("No se pudo actualizar"))
                      }
                      aria-label="Permitir que la IA use Telegram"
                    />
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="tg-chatid">Chat ID para escribirte</Label>
                    <div className="flex gap-2">
                      <Input
                        id="tg-chatid"
                        inputMode="numeric"
                        placeholder="p. ej. 123456789"
                        value={chatIdInput}
                        onChange={(e) => setChatIdInput(e.target.value)}
                      />
                      <Button
                        variant="outline"
                        className="shrink-0"
                        onClick={() =>
                          void patchTelegram({ chatId: chatIdInput.trim() || null })
                            .then(() => toast.success("Chat ID actualizado"))
                            .catch(() => toast.error("No se pudo actualizar"))
                        }
                      >
                        Guardar
                      </Button>
                    </div>
                  </div>
                </div>
              ) : null}

              <div className="space-y-2">
                <Label htmlFor="tg-token">
                  {tg?.linked ? "Reemplazar token del bot" : "Token del bot (@BotFather)"}
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="tg-token"
                    type="password"
                    autoComplete="off"
                    placeholder="123456789:AAF…"
                    value={botInput}
                    onChange={(e) => setBotInput(e.target.value)}
                  />
                  <Button className="shrink-0 gap-2" disabled={botBusy} onClick={() => void guardarTelegram()}>
                    {botBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" aria-hidden />}
                    Guardar y validar
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Habla con @BotFather → /newbot, copia el token y pégalo aquí. Se valida con getMe y
                  se guarda cifrado (AES-256-GCM).
                </p>
              </div>

              <div className="space-y-2">
                <p className="text-sm font-medium">Login de Telegram (identidad)</p>
                {config?.telegramLogin && config.telegramBotName ? (
                  <div ref={widgetRef} className="min-h-[40px]" />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    El widget oficial de Login requiere configurar <code>TELEGRAM_BOT_NAME</code> en el
                    servidor (el mismo bot debe tener tu dominio autorizado en BotFather → /setdomain).
                    El token del bot funciona siempre.
                  </p>
                )}
              </div>

              {tg?.linked ? (
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button variant="outline" className="w-full gap-2 text-destructive hover:text-destructive">
                      <Link2Off className="h-4 w-4" aria-hidden /> Desvincular Telegram
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>¿Desvincular Telegram?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Se borrará el token cifrado del bot y la IA dejará de poder usar Telegram en tu nombre.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancelar</AlertDialogCancel>
                      <AlertDialogAction
                        onClick={() =>
                          void unlinkTelegram().then(() => toast.success("Telegram desvinculado"))
                        }
                      >
                        Desvincular
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              ) : null}
            </CardContent>
          </Card>

          {/* ===== Apariencia ===== */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Apariencia</CardTitle>
              <CardDescription>Tema claro u oscuro (teal en ambos)</CardDescription>
            </CardHeader>
            <CardContent>
              {mounted ? (
                <div className="grid grid-cols-3 gap-2" role="group" aria-label="Selección de tema">
                  {temas.map(({ v, icon: Icon, label }) => (
                    <Button
                      key={v}
                      variant={theme === v ? "default" : "outline"}
                      className="h-auto flex-col gap-1.5 py-3"
                      onClick={() => setTheme(v)}
                      aria-pressed={theme === v}
                    >
                      <Icon className="h-5 w-5" aria-hidden />
                      {label}
                    </Button>
                  ))}
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {temas.map(({ v, label }) => (
                    <Button key={v} variant="outline" className="py-3" disabled>
                      {label}
                    </Button>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </main>
  );
}
