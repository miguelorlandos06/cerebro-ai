// Package agent implementa el cliente HTTP del cerebro hacia el run de la IA
// (expuesto a internet mediante Cloudflare Tunnel).
package agent

import (
        "bufio"
        "bytes"
        "context"
        "encoding/json"
        "errors"
        "fmt"
        "io"
        "net/http"
        "strings"
        "time"
)

// VMInfo describe cómo conectarse por SSH a la máquina virtual (upterm).
type VMInfo struct {
        SSHCommand string `json:"ssh_command,omitempty"`
        Host       string `json:"host,omitempty"`
        Port       int    `json:"port,omitempty"`
        User       string `json:"user,omitempty"`
        PrivateKey string `json:"private_key,omitempty"`
}

// HistoryMsg es un mensaje previo de la conversación.
type HistoryMsg struct {
        Role    string `json:"role"`
        Content string `json:"content"`
}

// Request es el payload que el cerebro envía al agente IA.
type Request struct {
        SessionID  string       `json:"session_id"`
        Message    string       `json:"message"`
        History    []HistoryMsg `json:"history,omitempty"`
        VM         *VMInfo      `json:"vm,omitempty"`
        MaxSeconds int          `json:"max_seconds,omitempty"`
}

// StreamEvent es un evento recibido del agente IA.
type StreamEvent struct {
        Type     string `json:"type"` // delta | command | command_output | done | error
        Content  string `json:"content,omitempty"`
        Command  string `json:"command,omitempty"`
        Output   string `json:"output,omitempty"`
        ExitCode *int   `json:"exit_code,omitempty"`
        Message  string `json:"message,omitempty"`
}

// Client es el cliente HTTP del agente IA.
type Client struct {
        BaseURL string
        Token   string
        HTTP    *http.Client
}

// NewClient crea un cliente del agente. baseURL es la URL pública del túnel.
func NewClient(baseURL, token string) *Client {
        return &Client{
                BaseURL: strings.TrimRight(baseURL, "/"),
                Token:   token,
                HTTP:    &http.Client{Timeout: 0},
        }
}

// Run ejecuta la petición contra el agente y va invocando onEvent por cada
// evento del streaming (SSE). Devuelve el texto final acumulado.
func (c *Client) Run(ctx context.Context, req Request, onEvent func(StreamEvent)) (string, error) {
        body, err := json.Marshal(req)
        if err != nil {
                return "", err
        }
        if req.MaxSeconds <= 0 {
                req.MaxSeconds = 480
                body, _ = json.Marshal(req)
        }
        ctx, cancel := context.WithTimeout(ctx, time.Duration(req.MaxSeconds)*time.Second)
        defer cancel()

        httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.BaseURL+"/v1/agent", bytes.NewReader(body))
        if err != nil {
                return "", err
        }
        httpReq.Header.Set("Content-Type", "application/json")
        httpReq.Header.Set("Accept", "text/event-stream")
        if c.Token != "" {
                httpReq.Header.Set("X-Hook-Token", c.Token)
        }

        resp, err := c.HTTP.Do(httpReq)
        if err != nil {
                return "", fmt.Errorf("conectando con el agente IA: %w", err)
        }
        defer resp.Body.Close()
        if resp.StatusCode != http.StatusOK {
                var buf bytes.Buffer
                buf.ReadFrom(io.LimitReader(resp.Body, 2048))
                return "", fmt.Errorf("agente IA respondió %d: %s", resp.StatusCode, strings.TrimSpace(buf.String()))
        }

        var final strings.Builder
        // parseo SSE: el tipo de evento va dentro del JSON de "data:"
        scanner := bufio.NewReader(resp.Body)
        for {
                line, err := scanner.ReadString('\n')
                if len(line) == 0 && err != nil {
                        if errors.Is(err, context.Canceled) || ctx.Err() != nil {
                                return final.String(), ctx.Err()
                        }
                        break
                }
                line = strings.TrimRight(line, "\r\n")
                if strings.HasPrefix(line, "data:") {
                        payload := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
                        if payload == "" {
                                continue
                        }
                        var se StreamEvent
                        if err := json.Unmarshal([]byte(payload), &se); err == nil && se.Type != "" {
                                if se.Type == "delta" {
                                        final.WriteString(se.Content)
                                }
                                if onEvent != nil {
                                        onEvent(se)
                                }
                                if se.Type == "error" {
                                        // el error del agente (p.ej. LLM caído) debe llegar al
                                        // usuario: se devuelve para que se publique done+error.
                                        msg := se.Message
                                        if msg == "" {
                                                msg = "error del agente IA"
                                        }
                                        return final.String(), errors.New(msg)
                                }
                                if se.Type == "done" {
                                        return final.String(), nil
                                }
                        }
                        continue
                }
                if err != nil {
                        if ctx.Err() != nil {
                                return final.String(), ctx.Err()
                        }
                        return final.String(), fmt.Errorf("leyendo stream del agente: %w", err)
                }
        }
        // el agente cerró el stream sin evento done
        if final.Len() > 0 {
                return final.String(), nil
        }
        return "", errors.New("el agente IA cerró el stream sin respuesta")
}
