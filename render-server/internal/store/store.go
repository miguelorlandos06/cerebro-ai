// Package store implementa la capa de persistencia SQLite del cerebro.
package store

import (
        crand "crypto/rand"
        "database/sql"
        "fmt"
        "os"
        "path/filepath"
        "strings"
        "sync"
        "time"

        _ "modernc.org/sqlite"
)

// Session representa un chat entre el usuario y la IA.
type Session struct {
        ID        string `json:"id"`
        Title     string `json:"title"`
        CreatedAt string `json:"created_at"`
        UpdatedAt string `json:"updated_at"`
}

// Message es un mensaje dentro de una sesión.
type Message struct {
        ID        int64  `json:"id"`
        SessionID string `json:"session_id"`
        Role      string `json:"role"` // "user" | "assistant"
        Content   string `json:"content"`
        CreatedAt string `json:"created_at"`
}

// VMState es el estado actual de la máquina virtual (run con upterm).
type VMState struct {
        Up         bool   `json:"up"`
        SSHCommand string `json:"ssh_command,omitempty"`
        Host       string `json:"host,omitempty"`
        Port       int    `json:"port,omitempty"`
        User       string `json:"user,omitempty"`
        PrivateKey string `json:"private_key,omitempty"`
        RunID      int64  `json:"run_id,omitempty"`
        ExpiresAt  string `json:"expires_at,omitempty"`
        UpdatedAt  string `json:"updated_at,omitempty"`
}

// AIState es el estado actual del run del agente IA (túnel Cloudflare).
type AIState struct {
        Up        bool   `json:"up"`
        URL       string `json:"url,omitempty"`
        RunID     int64  `json:"run_id,omitempty"`
        UpdatedAt string `json:"updated_at,omitempty"`
}

// InfraEvent es un registro de auditoría de hooks recibidos.
type InfraEvent struct {
        ID        int64  `json:"id"`
        Kind      string `json:"kind"`
        Payload   string `json:"payload"`
        CreatedAt string `json:"created_at"`
}

// Store envuelve la base SQLite con acceso seguro para concurrencia.
type Store struct {
        db *sql.DB
        mu sync.Mutex // serializa escrituras
}

// Open abre (o crea) la base de datos en la ruta indicada.
func Open(path string) (*Store, error) {
        if dir := filepath.Dir(path); dir != "" && dir != "." {
                if err := os.MkdirAll(dir, 0o755); err != nil {
                        return nil, fmt.Errorf("crear directorio db: %w", err)
                }
        }
        dsn := "file:" + path + "?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)"
        db, err := sql.Open("sqlite", dsn)
        if err != nil {
                return nil, err
        }
        db.SetMaxOpenConns(1) // SQLite: una conexión escritora evita contención
        s := &Store{db: db}
        if err := s.migrate(); err != nil {
                return nil, err
        }
        return s, nil
}

func (s *Store) migrate() error {
        _, err := s.db.Exec(`
CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user','assistant')),
        content TEXT NOT NULL,
        created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);
CREATE TABLE IF NOT EXISTS vm_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        up INTEGER NOT NULL DEFAULT 0,
        ssh_command TEXT NOT NULL DEFAULT '',
        host TEXT NOT NULL DEFAULT '',
        port INTEGER NOT NULL DEFAULT 0,
        user TEXT NOT NULL DEFAULT '',
        private_key TEXT NOT NULL DEFAULT '',
        run_id INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO vm_state (id, up) VALUES (1, 0);
CREATE TABLE IF NOT EXISTS ai_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        up INTEGER NOT NULL DEFAULT 0,
        url TEXT NOT NULL DEFAULT '',
        run_id INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT ''
);
INSERT OR IGNORE INTO ai_state (id, up) VALUES (1, 0);
CREATE TABLE IF NOT EXISTS infra_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL
);
`)
        return err
}

// Close cierra la base de datos.
func (s *Store) Close() error { return s.db.Close() }

func nowRFC3339() string { return time.Now().UTC().Format(time.RFC3339) }

func newID() (string, error) {
        b := make([]byte, 16)
        if _, err := crand.Read(b); err != nil {
                return "", err
        }
        return fmt.Sprintf("%x", b), nil
}

// ---------- Sesiones ----------

// CreateSession crea un nuevo chat y lo devuelve.
func (s *Store) CreateSession(title string) (*Session, error) {
        id, err := newID()
        if err != nil {
                return nil, err
        }
        now := nowRFC3339()
        title = strings.TrimSpace(title)
        if title == "" {
                title = "Chat " + now[:16]
        }
        if _, err := s.db.Exec(
                `INSERT INTO sessions (id, title, created_at, updated_at) VALUES (?,?,?,?)`,
                id, title, now, now,
        ); err != nil {
                return nil, err
        }
        return &Session{ID: id, Title: title, CreatedAt: now, UpdatedAt: now}, nil
}

// GetSession devuelve una sesión por id.
func (s *Store) GetSession(id string) (*Session, error) {
        row := s.db.QueryRow(`SELECT id, title, created_at, updated_at FROM sessions WHERE id = ?`, id)
        var ses Session
        if err := row.Scan(&ses.ID, &ses.Title, &ses.CreatedAt, &ses.UpdatedAt); err != nil {
                return nil, err
        }
        return &ses, nil
}

// ListSessions devuelve todas las sesiones (más recientes primero).
func (s *Store) ListSessions() ([]Session, error) {
        rows, err := s.db.Query(`SELECT id, title, created_at, updated_at FROM sessions ORDER BY created_at DESC`)
        if err != nil {
                return nil, err
        }
        defer rows.Close()
        var out []Session
        for rows.Next() {
                var ses Session
                if err := rows.Scan(&ses.ID, &ses.Title, &ses.CreatedAt, &ses.UpdatedAt); err != nil {
                        return nil, err
                }
                out = append(out, ses)
        }
        return out, rows.Err()
}

// AddMessage añade un mensaje a una sesión.
func (s *Store) AddMessage(sessionID, role, content string) (*Message, error) {
        s.mu.Lock()
        defer s.mu.Unlock()
        now := nowRFC3339()
        res, err := s.db.Exec(
                `INSERT INTO messages (session_id, role, content, created_at) VALUES (?,?,?,?)`,
                sessionID, role, content, now,
        )
        if err != nil {
                return nil, err
        }
        id, _ := res.LastInsertId()
        if _, err := s.db.Exec(`UPDATE sessions SET updated_at = ? WHERE id = ?`, now, sessionID); err != nil {
                return nil, err
        }
        return &Message{ID: id, SessionID: sessionID, Role: role, Content: content, CreatedAt: now}, nil
}

// ListMessages devuelve los mensajes de una sesión (orden natural, últimos n).
func (s *Store) ListMessages(sessionID string, limit int) ([]Message, error) {
        if limit <= 0 {
                limit = 1000
        }
        rows, err := s.db.Query(
                `SELECT id, session_id, role, content, created_at FROM (
                        SELECT id, session_id, role, content, created_at FROM messages
                        WHERE session_id = ? ORDER BY id DESC LIMIT ?
                 ) ORDER BY id ASC`, sessionID, limit)
        if err != nil {
                return nil, err
        }
        defer rows.Close()
        var out []Message
        for rows.Next() {
                var m Message
                if err := rows.Scan(&m.ID, &m.SessionID, &m.Role, &m.Content, &m.CreatedAt); err != nil {
                        return nil, err
                }
                out = append(out, m)
        }
        return out, rows.Err()
}

// ---------- Estado de infraestructura ----------

// GetVM devuelve el estado actual de la VM.
func (s *Store) GetVM() (*VMState, error) {
        row := s.db.QueryRow(`SELECT up, ssh_command, host, port, user, private_key, run_id, expires_at, updated_at FROM vm_state WHERE id = 1`)
        var v VMState
        var up int
        if err := row.Scan(&up, &v.SSHCommand, &v.Host, &v.Port, &v.User, &v.PrivateKey, &v.RunID, &v.ExpiresAt, &v.UpdatedAt); err != nil {
                return nil, err
        }
        v.Up = up == 1
        return &v, nil
}

// SetVMUp registra una VM activa (hook "up" del run con upterm).
func (s *Store) SetVMUp(v VMState) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        now := nowRFC3339()
        v.UpdatedAt = now
        _, err := s.db.Exec(
                `UPDATE vm_state SET up=1, ssh_command=?, host=?, port=?, user=?, private_key=?, run_id=?, expires_at=?, updated_at=? WHERE id=1`,
                v.SSHCommand, v.Host, v.Port, v.User, v.PrivateKey, v.RunID, v.ExpiresAt, now,
        )
        return err
}

// SetVMDown marca la VM como caída, conservando el comando para referencia.
func (s *Store) SetVMDown() error {
        s.mu.Lock()
        defer s.mu.Unlock()
        _, err := s.db.Exec(`UPDATE vm_state SET up=0, updated_at=? WHERE id=1`, nowRFC3339())
        return err
}

// GetAI devuelve el estado actual del agente IA.
func (s *Store) GetAI() (*AIState, error) {
        row := s.db.QueryRow(`SELECT up, url, run_id, updated_at FROM ai_state WHERE id = 1`)
        var a AIState
        var up int
        if err := row.Scan(&up, &a.URL, &a.RunID, &a.UpdatedAt); err != nil {
                return nil, err
        }
        a.Up = up == 1
        return &a, nil
}

// SetAIUp registra un agente IA activo (hook "up" con URL del túnel).
func (s *Store) SetAIUp(url string, runID int64) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        _, err := s.db.Exec(`UPDATE ai_state SET up=1, url=?, run_id=?, updated_at=? WHERE id=1`, url, runID, nowRFC3339())
        return err
}

// SetAIDown marca el agente IA como caído.
func (s *Store) SetAIDown() error {
        s.mu.Lock()
        defer s.mu.Unlock()
        _, err := s.db.Exec(`UPDATE ai_state SET up=0, updated_at=? WHERE id=1`, nowRFC3339())
        return err
}

// LogInfraEvent guarda un evento de infraestructura para auditoría.
func (s *Store) LogInfraEvent(kind, payload string) error {
        s.mu.Lock()
        defer s.mu.Unlock()
        _, err := s.db.Exec(`INSERT INTO infra_events (kind, payload, created_at) VALUES (?,?,?)`, kind, payload, nowRFC3339())
        return err
}

// ListInfraEvents devuelve los últimos eventos de infraestructura.
func (s *Store) ListInfraEvents(limit int) ([]InfraEvent, error) {
        if limit <= 0 {
                limit = 50
        }
        rows, err := s.db.Query(`SELECT id, kind, payload, created_at FROM infra_events ORDER BY id DESC LIMIT ?`, limit)
        if err != nil {
                return nil, err
        }
        defer rows.Close()
        var out []InfraEvent
        for rows.Next() {
                var e InfraEvent
                if err := rows.Scan(&e.ID, &e.Kind, &e.Payload, &e.CreatedAt); err != nil {
                        return nil, err
                }
                out = append(out, e)
        }
        return out, rows.Err()
}
