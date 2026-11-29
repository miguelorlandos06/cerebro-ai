package api

import (
        "context"
        "encoding/json"
        "fmt"
        "io"
        "net/http"
        "net/http/httptest"
        "path/filepath"
        "strings"
        "sync"
        "testing"
        "time"

        "cerebro-ai/render-server/internal/hub"
        "cerebro-ai/render-server/internal/store"
)

const tokenHook = "hooksecreto123"
const tokenClient = "clientsecreto456"

// doPost ejecuta un POST JSON con cabeceras opcionales.
func doPost(t *testing.T, url string, headers map[string]string, payload any) *http.Response {
        t.Helper()
        b, _ := json.Marshal(payload)
        req, err := http.NewRequest("POST", url, strings.NewReader(string(b)))
        if err != nil {
                t.Fatal(err)
        }
        req.Header.Set("Content-Type", "application/json")
        for k, v := range headers {
                req.Header.Set(k, v)
        }
        resp, err := http.DefaultClient.Do(req)
        if err != nil {
                t.Fatal(err)
        }
        return resp
}

func clientAuth() map[string]string {
        return map[string]string{"Authorization": "Bearer " + tokenClient}
}

func hookAuth() map[string]string {
        return map[string]string{"X-Hook-Token": tokenHook}
}

func newTestAPI(t *testing.T) *API {
        t.Helper()
        dir := t.TempDir()
        st, err := store.Open(filepath.Join(dir, "test.db"))
        if err != nil {
                t.Fatal(err)
        }
        t.Cleanup(func() { st.Close() })
        h := hub.New()
        return New(st, h, Config{
                ClientToken: tokenClient, HookToken: tokenHook,
                MaxHistory: 20, AgentTimeout: 20,
        })
}

func newTestServer(t *testing.T, a *API) *httptest.Server {
        t.Helper()
        mux := http.NewServeMux()
        a.Register(mux)
        ts := httptest.NewServer(mux)
        t.Cleanup(ts.Close)
        return ts
}

// newSession crea una sesión y devuelve su id.
func newSession(t *testing.T, ts *httptest.Server) string {
        t.Helper()
        resp := doPost(t, ts.URL+"/api/v1/sessions", clientAuth(), map[string]any{"title": "test"})
        defer resp.Body.Close()
        if resp.StatusCode != 201 {
                body, _ := io.ReadAll(resp.Body)
                t.Fatalf("crear sesión: %d %s", resp.StatusCode, body)
        }
        var ses struct{ ID string `json:"id"` }
        json.NewDecoder(resp.Body).Decode(&ses)
        return ses.ID
}

// watcher lee el stream SSE de una sesión y acumula todo lo recibido.
// Cada wait() comprueba sobre el buffer acumulado (evita perder eventos
// que llegaron juntos en el mismo chunk TCP).
type watcher struct {
        mu  sync.Mutex
        buf string
        ch  chan string
        resp *http.Response
}

func watchSSE(t *testing.T, ts *httptest.Server, sessionID string) *watcher {
        t.Helper()
        w := &watcher{ch: make(chan string, 256)}
        req, _ := http.NewRequest("GET", ts.URL+"/api/v1/sessions/"+sessionID+"/events", nil)
        req.Header.Set("Authorization", "Bearer "+tokenClient)
        resp, err := http.DefaultClient.Do(req)
        if err != nil {
                t.Fatal(err)
        }
        w.resp = resp
        t.Cleanup(func() { resp.Body.Close() })
        go func() {
                defer close(w.ch)
                buf := make([]byte, 4096)
                for {
                        n, err := resp.Body.Read(buf)
                        if n > 0 {
                                w.mu.Lock()
                                w.buf += string(buf[:n])
                                w.mu.Unlock()
                        }
                        if err != nil {
                                return
                        }
                }
        }()
        return w
}

func (w *watcher) wait(t *testing.T, substr string) {
        t.Helper()
        w.mu.Lock()
        if strings.Contains(w.buf, substr) {
                w.mu.Unlock()
                return
        }
        w.mu.Unlock()
        deadline := time.After(6 * time.Second)
        for {
                select {
                case <-deadline:
                        w.mu.Lock()
                        defer w.mu.Unlock()
                        t.Fatalf("timeout esperando %q en:\n%.1200s", substr, w.buf)
                        return
                case <-time.After(50 * time.Millisecond):
                        w.mu.Lock()
                        if strings.Contains(w.buf, substr) {
                                w.mu.Unlock()
                                return
                        }
                        w.mu.Unlock()
                }
        }
}

// TestFlujoCompleto: hooks -> sesión -> mensaje -> streaming SSE -> persistencia.
func TestFlujoCompleto(t *testing.T) {
        a := newTestAPI(t)
        script := []string{
                `{"type":"command","command":"ls -la"}`,
                `{"type":"command_output","command":"ls -la","output":"total 0\n","exit_code":0}`,
                `{"type":"delta","content":"Hola, "}`,
                `{"type":"delta","content":"listo el directorio."}`,
                `{"type":"done","content":"Hola, listo el directorio."}`,
        }
        mockAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
                var req struct {
                        SessionID string          `json:"session_id"`
                        Message   string          `json:"message"`
                        VM        json.RawMessage `json:"vm"`
                }
                body, _ := io.ReadAll(r.Body)
                json.Unmarshal(body, &req)
                if req.SessionID == "" || req.Message == "" {
                        w.WriteHeader(400)
                        return
                }
                if r.Header.Get("X-Hook-Token") != tokenHook {
                        w.WriteHeader(401)
                        return
                }
                f := w.(http.Flusher)
                w.Header().Set("Content-Type", "text/event-stream")
                w.WriteHeader(200)
                for _, ev := range script {
                        fmt.Fprintf(w, "data: %s\n\n", ev)
                        f.Flush()
                }
        }))
        t.Cleanup(mockAI.Close)

        ts := newTestServer(t, a)

        // health
        if resp, err := http.Get(ts.URL + "/healthz"); err != nil || resp.StatusCode != 200 {
                t.Fatalf("health: %v %v", err, resp)
        }

        // hook VM con token malo -> 401
        resp := doPost(t, ts.URL+"/api/v1/hooks/vm", map[string]string{"X-Hook-Token": "mal"}, map[string]any{"event": "up"})
        if resp.StatusCode != 401 {
                t.Fatalf("hook mal token: %d", resp.StatusCode)
        }
        resp.Body.Close()

        // hook VM up
        vmUp := map[string]any{
                "event": "up", "ssh_command": "ssh abc@upterm.upterm.dev -p 443",
                "host": "upterm.upterm.dev", "port": 443, "user": "abc",
                "private_key": "-----BEGIN TEST-----", "run_id": 111,
        }
        resp = doPost(t, ts.URL+"/api/v1/hooks/vm", hookAuth(), vmUp)
        resp.Body.Close()
        if resp.StatusCode != 200 {
                t.Fatalf("hook vm up: %d", resp.StatusCode)
        }

        // status SIN auth: no expone private_key (401 igualmente, ya que hay token de cliente)
        req, _ := http.NewRequest("GET", ts.URL+"/api/v1/status", nil)
        respS, _ := http.DefaultClient.Do(req)
        if respS.StatusCode != 401 {
                t.Fatalf("status sin auth: %d", respS.StatusCode)
        }
        respS.Body.Close()
        // status CON auth: sí expone up + clave
        req.Header.Set("Authorization", "Bearer "+tokenClient)
        respS, _ = http.DefaultClient.Do(req)
        var st struct {
                VM struct {
                        Up         bool   `json:"up"`
                        SSHCommand string `json:"ssh_command"`
                        PrivateKey string `json:"private_key"`
                } `json:"vm"`
                AI struct {
                        Up bool `json:"up"`
                } `json:"ai"`
        }
        json.NewDecoder(respS.Body).Decode(&st)
        respS.Body.Close()
        if !st.VM.Up || st.VM.SSHCommand == "" || st.VM.PrivateKey == "" {
                t.Fatalf("status vm incorrecto: %+v", st)
        }
        if st.AI.Up {
                t.Fatal("la IA no debería estar up aún")
        }

        // sesión
        sessID := newSession(t, ts)

        // mensaje sin IA -> 503
        resp = doPost(t, ts.URL+"/api/v1/sessions/"+sessID+"/messages", clientAuth(), map[string]any{"content": "hola"})
        resp.Body.Close()
        if resp.StatusCode != 503 {
                t.Fatalf("esperaba 503 sin IA, got %d", resp.StatusCode)
        }

        // hook IA up
        resp = doPost(t, ts.URL+"/api/v1/hooks/ai", hookAuth(), map[string]any{"event": "up", "url": mockAI.URL, "run_id": 222})
        resp.Body.Close()
        if resp.StatusCode != 200 {
                t.Fatalf("hook ai up: %d", resp.StatusCode)
        }

        // abrir SSE antes de mandar el mensaje
        w := watchSSE(t, ts, sessID)
        w.wait(t, "event: hello")

        // mensaje -> 202
        resp = doPost(t, ts.URL+"/api/v1/sessions/"+sessID+"/messages", clientAuth(), map[string]any{"content": "haz un ls"})
        body, _ := io.ReadAll(resp.Body)
        resp.Body.Close()
        if resp.StatusCode != 202 {
                t.Fatalf("post message: %d %s", resp.StatusCode, body)
        }

        // streaming
        w.wait(t, `"command":"ls -la"`)
        w.wait(t, "Hola, ")
        w.wait(t, "listo el directorio.")
        w.wait(t, "event: done")

        // persistencia del mensaje assistant
        req2, _ := http.NewRequest("GET", ts.URL+"/api/v1/sessions/"+sessID, nil)
        req2.Header.Set("Authorization", "Bearer "+tokenClient)
        respD, _ := http.DefaultClient.Do(req2)
        var sesDet struct {
                Messages []struct {
                        Role    string `json:"role"`
                        Content string `json:"content"`
                } `json:"messages"`
        }
        json.NewDecoder(respD.Body).Decode(&sesDet)
        respD.Body.Close()
        if len(sesDet.Messages) != 2 {
                t.Fatalf("esperaba 2 mensajes, hay %d", len(sesDet.Messages))
        }
        if sesDet.Messages[1].Role != "assistant" || !strings.Contains(sesDet.Messages[1].Content, "listo el directorio") {
                t.Fatalf("assistant incorrecto: %+v", sesDet.Messages[1])
        }
}

func TestBusy(t *testing.T) {
        a := newTestAPI(t)
        slow := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
                time.Sleep(1500 * time.Millisecond)
                f := w.(http.Flusher)
                w.Header().Set("Content-Type", "text/event-stream")
                w.WriteHeader(200)
                fmt.Fprint(w, "data: {\"type\":\"delta\",\"content\":\"ok\"}\n\n")
                fmt.Fprint(w, "data: {\"type\":\"done\",\"content\":\"ok\"}\n\n")
                f.Flush()
        }))
        t.Cleanup(slow.Close)
        ts := newTestServer(t, a)

        doPost(t, ts.URL+"/api/v1/hooks/ai", hookAuth(), map[string]any{"event": "up", "url": slow.URL}).Body.Close()
        id := newSession(t, ts)

        r1 := doPost(t, ts.URL+"/api/v1/sessions/"+id+"/messages", clientAuth(), map[string]any{"content": "lento"})
        r1.Body.Close()
        if r1.StatusCode != 202 {
                t.Fatalf("m1: %d", r1.StatusCode)
        }
        r2 := doPost(t, ts.URL+"/api/v1/sessions/"+id+"/messages", clientAuth(), map[string]any{"content": "otro"})
        r2.Body.Close()
        if r2.StatusCode != 409 {
                t.Fatalf("esperaba 409 busy, got %d", r2.StatusCode)
        }
        time.Sleep(2200 * time.Millisecond)
        r3 := doPost(t, ts.URL+"/api/v1/sessions/"+id+"/messages", clientAuth(), map[string]any{"content": "de nuevo"})
        r3.Body.Close()
        if r3.StatusCode != 202 {
                t.Fatalf("m3 tras liberar: %d", r3.StatusCode)
        }
        time.Sleep(2200 * time.Millisecond)

        // IA caída -> 503
        doPost(t, ts.URL+"/api/v1/hooks/ai", hookAuth(), map[string]any{"event": "down"}).Body.Close()
        r4 := doPost(t, ts.URL+"/api/v1/sessions/"+id+"/messages", clientAuth(), map[string]any{"content": "x"})
        r4.Body.Close()
        if r4.StatusCode != 503 {
                t.Fatalf("esperaba 503, got %d", r4.StatusCode)
        }
}

func TestErrorYReplay(t *testing.T) {
        a := newTestAPI(t)
        mockAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
                w.Header().Set("Content-Type", "text/event-stream")
                w.WriteHeader(200)
                fmt.Fprint(w, "data: {\"type\":\"delta\",\"content\":\"parcial \"}\n\n")
                fmt.Fprint(w, "data: {\"type\":\"error\",\"message\":\"sin clave SSH\"}\n\n")
        }))
        t.Cleanup(mockAI.Close)
        ts := newTestServer(t, a)

        doPost(t, ts.URL+"/api/v1/hooks/ai", hookAuth(), map[string]any{"event": "up", "url": mockAI.URL, "run_id": 9}).Body.Close()
        id := newSession(t, ts)

        r := doPost(t, ts.URL+"/api/v1/sessions/"+id+"/messages", clientAuth(), map[string]any{"content": "test"})
        r.Body.Close()
        if r.StatusCode != 202 {
                t.Fatalf("post: %d", r.StatusCode)
        }
        time.Sleep(800 * time.Millisecond)

        // replay con ?since=0 — se corta a los 3 s (el stream SSE permanece abierto)
        ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
        defer cancel()
        req, _ := http.NewRequestWithContext(ctx, "GET", ts.URL+"/api/v1/sessions/"+id+"/events?since=0", nil)
        req.Header.Set("Authorization", "Bearer "+tokenClient)
        respS, err := http.DefaultClient.Do(req)
        if err != nil {
                t.Fatal(err)
        }
        body, _ := io.ReadAll(respS.Body)
        respS.Body.Close()
        s := string(body)
        if !strings.Contains(s, "parcial") {
                t.Fatalf("debería incluir el delta parcial: %s", s)
        }
        if !strings.Contains(s, "event: error") && !strings.Contains(s, "event: done") {
                t.Fatalf("debería incluir error/done: %s", s)
        }
}

func TestHooksYEventos(t *testing.T) {
        a := newTestAPI(t)
        ts := newTestServer(t, a)

        // payload inválido
        r := doPost(t, ts.URL+"/api/v1/hooks/vm", hookAuth(), map[string]any{"event": "torpe"})
        r.Body.Close()
        if r.StatusCode != 400 {
                t.Fatalf("event inválido: %d", r.StatusCode)
        }

        // up sin ssh_command
        r = doPost(t, ts.URL+"/api/v1/hooks/vm", hookAuth(), map[string]any{"event": "up"})
        r.Body.Close()
        if r.StatusCode != 400 {
                t.Fatalf("up sin ssh_command: %d", r.StatusCode)
        }

        // up + down + eventos de auditoría
        doPost(t, ts.URL+"/api/v1/hooks/vm", hookAuth(), map[string]any{"event": "up", "ssh_command": "ssh a@b"}).Body.Close()
        doPost(t, ts.URL+"/api/v1/hooks/vm", hookAuth(), map[string]any{"event": "down"}).Body.Close()
        req, _ := http.NewRequest("GET", ts.URL+"/api/v1/events", nil)
        req.Header.Set("Authorization", "Bearer "+tokenClient)
        resp, _ := http.DefaultClient.Do(req)
        var ev map[string]any
        json.NewDecoder(resp.Body).Decode(&ev)
        resp.Body.Close()
        evs := ev["events"].([]any)
        if len(evs) < 3 {
                t.Fatalf("esperaba >=3 eventos de auditoría, hay %d", len(evs))
        }
}
