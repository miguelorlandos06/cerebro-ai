// Package hub implementa el bus de eventos por sesión para reenviar
// el streaming de la IA a todos los clientes conectados (SSE).
package hub

import (
	"encoding/json"
	"sync"
)

// Event es un evento del flujo de una sesión.
type Event struct {
	Seq  int64          `json:"seq"`
	Type string         `json:"type"` // delta | command | command_output | done | error | status
	Data map[string]any `json:"data"`
}

// Hub mantiene el historial de eventos en memoria por sesión y reparte
// los eventos nuevos a los suscriptores.
type Hub struct {
	mu    sync.Mutex
	seqs  map[string]int64
	logs  map[string][]Event
	subs  map[string]map[chan Event]struct{}
	busy  map[string]bool
	limit int
}

// New crea un Hub nuevo.
func New() *Hub {
	return &Hub{
		seqs:  map[string]int64{},
		logs:  map[string][]Event{},
		subs:  map[string]map[chan Event]struct{}{},
		busy:  map[string]bool{},
		limit: 2000,
	}
}

// Publish añade un evento a la sesión y lo difunde a los suscriptores.
// Devuelve el evento con su número de secuencia asignado.
func (h *Hub) Publish(sessionID, typ string, data map[string]any) Event {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.seqs[sessionID]++
	ev := Event{Seq: h.seqs[sessionID], Type: typ, Data: data}
	if ev.Data == nil {
		ev.Data = map[string]any{}
	}
	log := append(h.logs[sessionID], ev)
	if len(log) > h.limit {
		log = log[len(log)-h.limit:]
	}
	h.logs[sessionID] = log
	for ch := range h.subs[sessionID] {
		// envío no bloqueante: el canal tiene buffer, si está lleno lo soltamos
		select {
		case ch <- ev:
		default:
		}
	}
	return ev
}

// Subscribe registra un canal para recibir los eventos de la sesión y
// devuelve los eventos con seq > afterSeq para replay.
func (h *Hub) Subscribe(sessionID string, afterSeq int64) ([]Event, chan Event, func()) {
	h.mu.Lock()
	defer h.mu.Unlock()
	ch := make(chan Event, 256)
	if h.subs[sessionID] == nil {
		h.subs[sessionID] = map[chan Event]struct{}{}
	}
	h.subs[sessionID][ch] = struct{}{}
	var replay []Event
	for _, ev := range h.logs[sessionID] {
		if ev.Seq > afterSeq {
			replay = append(replay, ev)
		}
	}
	unsub := func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		if m, ok := h.subs[sessionID]; ok {
			delete(m, ch)
			if len(m) == 0 {
				delete(h.subs, sessionID)
			}
		}
	}
	return replay, ch, unsub
}

// LastSeq devuelve el último número de secuencia conocido de la sesión.
func (h *Hub) LastSeq(sessionID string) int64 {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.seqs[sessionID]
}

// TryBusy marca la sesión como ocupada (agente trabajando). Devuelve false
// si ya había una tarea en curso.
func (h *Hub) TryBusy(sessionID string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.busy[sessionID] {
		return false
	}
	h.busy[sessionID] = true
	return true
}

// Release libera el estado de ocupado de la sesión.
func (h *Hub) Release(sessionID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.busy[sessionID] = false
}

// IsBusy informa si la sesión tiene una tarea en curso.
func (h *Hub) IsBusy(sessionID string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.busy[sessionID]
}

// Marshal serializa un evento a JSON compacto.
func (e Event) Marshal() string {
	b, _ := json.Marshal(e)
	return string(b)
}
