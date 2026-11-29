// Package web embebe el dashboard del cerebro.
package web

import (
	"embed"
	"net/http"
)

//go:embed index.html
var files embed.FS

// Handler devuelve el handler del dashboard.
func Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" && r.URL.Path != "/index.html" {
			http.NotFound(w, r)
			return
		}
		data, err := files.ReadFile("index.html")
		if err != nil {
			http.Error(w, "dashboard no disponible", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(data)
	})
}
