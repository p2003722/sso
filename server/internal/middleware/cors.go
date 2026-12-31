package middleware

import (
	"net/http"
	"net/url"
	"strings"
)

// CORSMiddleware handles Cross-Origin Resource Sharing headers.
// It accepts the frontend URL plus additional configurable origins.
func CORSMiddleware(frontendURLFunc func() string, additionalOriginsFunc func() []string, isDev bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := strings.TrimSpace(r.Header.Get("Origin"))
			frontendURL := strings.TrimRight(frontendURLFunc(), "/")
			additionalOrigins := additionalOriginsFunc()

			w.Header().Add("Vary", "Origin")

			originAllowed := false
			if origin != "" {
				originAllowed = origin == frontendURL
				if !originAllowed {
					for _, o := range additionalOrigins {
						if strings.TrimRight(strings.TrimSpace(o), "/") == origin {
							originAllowed = true
							break
						}
					}
				}
				if !originAllowed && isDev {
					originAllowed = isLocalhostOrigin(origin)
				}
			}

			if originAllowed {
				w.Header().Set("Access-Control-Allow-Origin", origin)
				w.Header().Set("Access-Control-Allow-Credentials", "true")
			}
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS, PATCH")
			w.Header().Set("Access-Control-Allow-Headers", "Accept, Authorization, Content-Type, X-Requested-With, X-Timestamp, X-Nonce, X-Signature, X-Body-Hash")
			w.Header().Set("Access-Control-Max-Age", "86400")

			// Handle preflight requests
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

func isLocalhostOrigin(origin string) bool {
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "localhost" || host == "127.0.0.1"
}
