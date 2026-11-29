// Cerebro: servidor web para Render que orquesta el clúster IA.
//
// Flujo:
//   - El run de la VM (GitHub Actions + upterm) registra el comando SSH vía /api/v1/hooks/vm
//   - El run de la IA (GitHub Actions + Cloudflare Tunnel) registra su URL vía /api/v1/hooks/ai
//   - El cliente (Termux / navegador) crea sesiones, envía mensajes y recibe el
//     streaming de la IA vía SSE, con ejecución de comandos en la VM vía SSH.
package main

import (
	"log"
	"net/http"
	"os"

	"cerebro-ai/render-server/internal/api"
	"cerebro-ai/render-server/internal/hub"
	"cerebro-ai/render-server/internal/store"
	"cerebro-ai/render-server/internal/web"
)

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// dbPath elige la ruta de SQLite: en Render con disco montado usamos /data.
func dbPath() string {
	if p := os.Getenv("DATABASE_PATH"); p != "" {
		return p
	}
	if st, err := os.Stat("/data"); err == nil && st.IsDir() {
		return "/data/cerebro.db"
	}
	return "cerebro.db"
}

func main() {
	port := envOr("PORT", "10000")

	st, err := store.Open(dbPath())
	if err != nil {
		log.Fatalf("abriendo SQLite: %v", err)
	}
	defer st.Close()
	log.Printf("SQLite listo en %s", dbPath())

	h := hub.New()

	cfg := api.Config{
		ClientToken:  os.Getenv("CLIENT_TOKEN"),
		HookToken:    os.Getenv("HOOK_TOKEN"),
		MaxHistory:   30,
		AgentTimeout: 480,
	}
	if v := os.Getenv("AGENT_TIMEOUT_SECONDS"); v != "" {
		cfg.AgentTimeout = atoiDefault(v, 480)
	}

	a := api.New(st, h, cfg)

	mux := http.NewServeMux()
	a.Register(mux)
	mux.Handle("/", web.Handler())

	handler := cors(a, mux)

	log.Printf("🧠 Cerebro escuchando en :%s (auth cliente: %v)", port, cfg.ClientToken != "")
	srv := &http.Server{
		Addr:    ":" + port,
		Handler: handler,
	}
	log.Fatal(srv.ListenAndServe())
}

// cors añade cabeceras CORS para permitir el dashboard y clientes externos.
func cors(a *api.API, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Hook-Token, X-Client-Token, Last-Event-ID")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func atoiDefault(s string, def int) int {
	n := 0
	for _, c := range s {
		if c < '0' || c > '9' {
			return def
		}
		n = n*10 + int(c-'0')
	}
	if n <= 0 {
		return def
	}
	return n
}
