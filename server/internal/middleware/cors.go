package middleware

import (
	"net/http"
	"strings"
)

// CORSMiddleware handles Cross-Origin Resource Sharing headers.
// It accepts the frontend URL plus additional configurable origins.
func CORSMiddleware(frontendURLFunc func() string, additionalOriginsFunc func() []string, isDev bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			origin := r.Header.Get("Origin")
			frontendURL := frontendURLFunc()
			additionalOrigins := additionalOriginsFunc()

			allowedOrigin := frontendURL
			if origin != "" {
				allowed := origin == frontendURL
				if !allowed {
					for _, o := range additionalOrigins {
						if o == origin {
							allowed = true
							break
						}
					}
				}
				if !allowed && isDev {
					allowed = isLocalhostOrigin(origin)
				}
				if allowed {
					allowedOrigin = origin
				}
			}

			w.Header().Set("Access-Control-Allow-Origin", allowedOrigin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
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
	for _, prefix := range []string{
		"http://localhost:",
		"http://localhost",
		"http://127.0.0.1:",
		"http://127.0.0.1",
		"https://localhost:",
		"https://localhost",
	} {
		if strings.HasPrefix(origin, prefix) {
			return true
		}
	}
	return false
}
