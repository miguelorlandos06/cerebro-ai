// Package api expone los endpoints HTTP del cerebro.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"cerebro-ai/render-server/internal/agent"
	"cerebro-ai/render-server/internal/hub"
	"cerebro-ai/render-server/internal/store"
)

// Config configura la API.
type Config struct {
	ClientToken string // token Bearer para clientes (opcional)
	HookToken   string // token para hooks de los runs
	MaxHistory  int    // mensajes de historial que se envían a la IA
	AgentTimeout int    // segundos máximos por tarea del agente
}

// API agrupa las dependencias de los handlers.
type API struct {
	Store *store.Store
	Hub   *hub.Hub
	Cfg   Config
}

// New crea la API.
func New(s *store.Store, h *hub.Hub, cfg Config) *API {
	if cfg.MaxHistory <= 0 {
		cfg.MaxHistory = 30
	}
	if cfg.AgentTimeout <= 0 {
		cfg.AgentTimeout = 480
	}
	return &API{Store: s, Hub: h, Cfg: cfg}
}

// Register monta todas las rutas en el mux.
func (a *API) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET /healthz", a.handleHealth)

	// hooks de los runs de GitHub Actions
	mux.HandleFunc("POST /api/v1/hooks/vm", a.guardHook(a.handleHookVM))
	mux.HandleFunc("POST /api/v1/hooks/ai", a.guardHook(a.handleHookAI))

	// API de clientes
	mux.Handle("POST /api/v1/sessions", a.guardClient(http.HandlerFunc(a.handleCreateSession)))
	mux.Handle("GET /api/v1/sessions", a.guardClient(http.HandlerFunc(a.handleListSessions)))
	mux.Handle("GET /api/v1/sessions/{id}", a.guardClient(http.HandlerFunc(a.handleGetSession)))
	mux.Handle("POST /api/v1/sessions/{id}/messages", a.guardClient(http.HandlerFunc(a.handlePostMessage)))
	mux.Handle("GET /api/v1/sessions/{id}/events", a.guardClient(http.HandlerFunc(a.handleSessionEvents)))
	mux.Handle("GET /api/v1/status", a.guardClient(http.HandlerFunc(a.handleStatus)))
	mux.Handle("GET /api/v1/events", a.guardClient(http.HandlerFunc(a.handleInfraEvents)))
}

// ---------- middleware ----------

func (a *API) guardClient(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.Cfg.ClientToken != "" {
			got := bearer(r)
			if got != a.Cfg.ClientToken {
				jsonErr(w, http.StatusUnauthorized, "token de cliente inválido")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *API) guardHook(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		got := r.Header.Get("X-Hook-Token")
		if a.Cfg.HookToken == "" || got != a.Cfg.HookToken {
			jsonErr(w, http.StatusUnauthorized, "hook no autorizado")
			return
		}
		next(w, r)
	}
}

func bearer(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if strings.HasPrefix(h, "Bearer ") {
		return strings.TrimSpace(strings.TrimPrefix(h, "Bearer "))
	}
	return r.Header.Get("X-Client-Token")
}

// ---------- helpers ----------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func jsonErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"error": msg})
}

func readBody(r *http.Request, dst any, limit int64) error {
	defer r.Body.Close()
	if limit <= 0 {
		limit = 1 << 20
	}
	b, err := io.ReadAll(io.LimitReader(r.Body, limit))
	if err != nil {
		return err
	}
	if len(b) == 0 {
		return errors.New("cuerpo vacío")
	}
	return json.Unmarshal(b, dst)
}

// ---------- health ----------

func (a *API) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "service": "cerebro", "time": time.Now().UTC().Format(time.RFC3339)})
}

// ---------- hooks ----------

type hookVMPayload struct {
	Event      string `json:"event"`
	RunID      int64  `json:"run_id"`
	SSHCommand string `json:"ssh_command"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	User       string `json:"user"`
	PrivateKey string `json:"private_key"`
	ExpiresAt  string `json:"expires_at"`
}

func (a *API) handleHookVM(w http.ResponseWriter, r *http.Request) {
	var p hookVMPayload
	if err := readBody(r, &p, 64<<10); err != nil {
		jsonErr(w, http.StatusBadRequest, "payload inválido: "+err.Error())
		return
	}
	payloadJSON, _ := json.Marshal(p)
	_ = a.Store.LogInfraEvent("vm:"+p.Event, string(payloadJSON))
	switch p.Event {
	case "up":
		if p.SSHCommand == "" {
			jsonErr(w, http.StatusBadRequest, "falta ssh_command")
			return
		}
		v := store.VMState{
			SSHCommand: p.SSHCommand,
			Host:       p.Host,
			Port:       p.Port,
			User:       p.User,
			PrivateKey: p.PrivateKey,
			RunID:      p.RunID,
			ExpiresAt:  p.ExpiresAt,
		}
		if err := a.Store.SetVMUp(v); err != nil {
			jsonErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		log.Printf("[infra] VM ARRIBA: %s (run %d)", p.Host, p.RunID)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case "down":
		if err := a.Store.SetVMDown(); err != nil {
			jsonErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		log.Printf("[infra] VM abajo")
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	default:
		jsonErr(w, http.StatusBadRequest, "event debe ser up|down")
	}
}

type hookAIPayload struct {
	Event string `json:"event"`
	RunID int64  `json:"run_id"`
	URL   string `json:"url"`
}

func (a *API) handleHookAI(w http.ResponseWriter, r *http.Request) {
	var p hookAIPayload
	if err := readBody(r, &p, 16<<10); err != nil {
		jsonErr(w, http.StatusBadRequest, "payload inválido: "+err.Error())
		return
	}
	payloadJSON, _ := json.Marshal(p)
	_ = a.Store.LogInfraEvent("ai:"+p.Event, string(payloadJSON))
	switch p.Event {
	case "up":
		if p.URL == "" || !strings.HasPrefix(p.URL, "http") {
			jsonErr(w, http.StatusBadRequest, "url inválida")
			return
		}
		if err := a.Store.SetAIUp(p.URL, p.RunID); err != nil {
			jsonErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		log.Printf("[infra] IA ARRIBA: %s (run %d)", p.URL, p.RunID)
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	case "down":
		if err := a.Store.SetAIDown(); err != nil {
			jsonErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		log.Printf("[infra] IA abajo")
		writeJSON(w, http.StatusOK, map[string]any{"ok": true})
	default:
		jsonErr(w, http.StatusBadRequest, "event debe ser up|down")
	}
}

// ---------- status ----------

func (a *API) handleStatus(w http.ResponseWriter, r *http.Request) {
	vm, err := a.Store.GetVM()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	ai, err := a.Store.GetAI()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	// el estado de la IA es público para el dashboard; la clave privada solo
	// se expone si hay token de cliente configurado (el dueño la pide).
	if a.Cfg.ClientToken == "" {
		vm.PrivateKey = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"vm": vm,
		"ai": ai,
		"server_time": time.Now().UTC().Format(time.RFC3339),
	})
}

func (a *API) handleInfraEvents(w http.ResponseWriter, r *http.Request) {
	evs, err := a.Store.ListInfraEvents(50)
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"events": evs})
}

// ---------- sesiones ----------

func (a *API) handleCreateSession(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Title string `json:"title"`
	}
	_ = readBody(r, &body, 4096) // cuerpo opcional
	ses, err := a.Store.CreateSession(body.Title)
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, ses)
}

func (a *API) handleListSessions(w http.ResponseWriter, r *http.Request) {
	list, err := a.Store.ListSessions()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if list == nil {
		list = []store.Session{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": list})
}

func (a *API) handleGetSession(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	ses, err := a.Store.GetSession(id)
	if err != nil {
		jsonErr(w, http.StatusNotFound, "sesión no encontrada")
		return
	}
	msgs, err := a.Store.ListMessages(id, 1000)
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if msgs == nil {
		msgs = []store.Message{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": ses, "messages": msgs})
}

type postMessageBody struct {
	Content string `json:"content"`
}

func (a *API) handlePostMessage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := a.Store.GetSession(id); err != nil {
		jsonErr(w, http.StatusNotFound, "sesión no encontrada")
		return
	}
	var body postMessageBody
	if err := readBody(r, &body, 512<<10); err != nil {
		jsonErr(w, http.StatusBadRequest, "cuerpo inválido: "+err.Error())
		return
	}
	content := strings.TrimSpace(body.Content)
	if content == "" {
		jsonErr(w, http.StatusBadRequest, "content no puede estar vacío")
		return
	}
	if len(content) > 200_000 {
		jsonErr(w, http.StatusBadRequest, "mensaje demasiado largo (máx 200000 caracteres)")
		return
	}

	// infraestructura requerida
	ai, err := a.Store.GetAI()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if !ai.Up || ai.URL == "" {
		jsonErr(w, http.StatusServiceUnavailable, "el run de la IA no está activo; ejecuta 'cliente.py start' para arrancarlo")
		return
	}
	vm, err := a.Store.GetVM()
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	if !a.Hub.TryBusy(id) {
		jsonErr(w, http.StatusConflict, "ya hay una tarea en curso en esta sesión; espera a que termine")
		return
	}

	userMsg, err := a.Store.AddMessage(id, "user", content)
	if err != nil {
		a.Hub.Release(id)
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}

	// historial previo (sin incluir el mensaje nuevo)
	prev, err := a.Store.ListMessages(id, a.Cfg.MaxHistory+1)
	if err != nil {
		a.Hub.Release(id)
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	var history []agent.HistoryMsg
	for _, m := range prev {
		if m.ID == userMsg.ID {
			continue
		}
		history = append(history, agent.HistoryMsg{Role: m.Role, Content: m.Content})
		if len(history) >= a.Cfg.MaxHistory {
			break
		}
	}

	// payload para el agente
	req := agent.Request{
		SessionID:  id,
		Message:    content,
		History:    history,
		MaxSeconds: a.Cfg.AgentTimeout,
	}
	if vm.Up && vm.Host != "" {
		req.VM = &agent.VMInfo{
			SSHCommand: vm.SSHCommand,
			Host:       vm.Host,
			Port:       vm.Port,
			User:       vm.User,
			PrivateKey: vm.PrivateKey,
		}
	}

	// la tarea del agente corre en background; el resultado llega por SSE
	go a.runAgent(id, ai.URL, req)

	writeJSON(w, http.StatusAccepted, map[string]any{
		"status":  "aceptado",
		"message": userMsg,
		"events":  "/api/v1/sessions/" + id + "/events",
	})
}

// runAgent ejecuta la llamada al agente IA y difunde su streaming por el hub.
func (a *API) runAgent(sessionID, aiURL string, req agent.Request) {
	defer a.Hub.Release(sessionID)
	client := agent.NewClient(aiURL, a.Cfg.HookToken)
	ctx := context.Background()

	start := time.Now()
	a.Hub.Publish(sessionID, "status", map[string]any{"state": "thinking", "detail": "el agente IA está trabajando..."})

	final, err := client.Run(ctx, req, func(se agent.StreamEvent) {
		switch se.Type {
		case "delta":
			a.Hub.Publish(sessionID, "delta", map[string]any{"content": se.Content})
		case "command":
			a.Hub.Publish(sessionID, "command", map[string]any{"command": se.Command})
		case "command_output":
			a.Hub.Publish(sessionID, "command_output", map[string]any{
				"command": se.Command, "output": se.Output, "exit_code": deref(se.ExitCode),
			})
		case "error":
			a.Hub.Publish(sessionID, "error", map[string]any{"message": se.Message})
		}
	})
	if err != nil {
		log.Printf("[agente] sesión %s error tras %s: %v", sessionID, time.Since(start).Round(time.Second), err)
		msg := err.Error()
		a.Hub.Publish(sessionID, "error", map[string]any{"message": msg})
		a.Hub.Publish(sessionID, "done", map[string]any{"content": final, "error": msg})
		return
	}
	if strings.TrimSpace(final) != "" {
		if _, err := a.Store.AddMessage(sessionID, "assistant", final); err != nil {
			log.Printf("[agente] error guardando respuesta: %v", err)
		}
	}
	a.Hub.Publish(sessionID, "done", map[string]any{
		"content":    final,
		"elapsed_s":  int(time.Since(start).Seconds()),
	})
	log.Printf("[agente] sesión %s completada en %s", sessionID, time.Since(start).Round(time.Second))
}

func deref(p *int) int {
	if p == nil {
		return -1
	}
	return *p
}

// ---------- SSE de sesión ----------

func (a *API) handleSessionEvents(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := a.Store.GetSession(id); err != nil {
		jsonErr(w, http.StatusNotFound, "sesión no encontrada")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		jsonErr(w, http.StatusInternalServerError, "streaming no soportado")
		return
	}
	var afterSeq int64
	if v := r.Header.Get("Last-Event-ID"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			afterSeq = n
		}
	} else if v := r.URL.Query().Get("since"); v != "" {
		if n, err := strconv.ParseInt(v, 10, 64); err == nil {
			afterSeq = n
		}
	}

	replay, ch, unsub := a.Hub.Subscribe(id, afterSeq)
	defer unsub()

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	// hello inicial para que el cliente sepa que está conectado
	fmt.Fprintf(w, "event: hello\ndata: {\"last_seq\": %d}\n\n", a.Hub.LastSeq(id))
	flusher.Flush()

	ping := time.NewTicker(15 * time.Second)
	defer ping.Stop()

	// replay de eventos perdidos (por si el cliente se reconecta)
	for _, ev := range replay {
		writeSSE(w, ev)
	}
	flusher.Flush()

	clientGone := r.Context().Done()
	for {
		select {
		case <-clientGone:
			return
		case <-ping.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		case ev := <-ch:
			writeSSE(w, ev)
			flusher.Flush()
			if ev.Type == "done" || ev.Type == "error" {
				// seguimos conectados: el cliente puede enviar otro mensaje
				// en la misma sesión sin reabrir el stream.
			}
		}
	}
}

func writeSSE(w io.Writer, ev hub.Event) {
	fmt.Fprintf(w, "id: %d\nevent: %s\ndata: %s\n\n", ev.Seq, ev.Type, ev.Marshal())
}
