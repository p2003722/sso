package service

import (
	"fmt"
	"strings"
	"time"

	"sso-server/internal/database"

	"github.com/google/uuid"
)

const (
	// SessionTypePortal 表示浏览器网页门户主会话（占用全局 max_user_sessions 额度）。
	SessionTypePortal = "portal"
	// SessionTypeApp 表示绑死单个 OIDC 应用的独立会话（不占门户额度，按应用独立限制）。
	SessionTypeApp = "app"
)

// SessionCreateOptions 描述创建会话时的双轨隔离与限流参数。
type SessionCreateOptions struct {
	SessionType    string // "portal"（默认）| "app"
	ClientID       string // app 会话必填
	ClientPlatform string // 可选：web / android / ios / windows / macos / linux / tv / miniapp
	MaxSessions    *int   // app 会话上限：nil=读取应用配置(默认5)，0=不限制，>0=具体上限
	TTLHours       int    // app 会话独立有效期（小时），<=0 沿用系统默认
}

func resolveSessionOptions(opts ...SessionCreateOptions) SessionCreateOptions {
	if len(opts) > 0 {
		opt := opts[0]
		if opt.SessionType == "" {
			opt.SessionType = SessionTypePortal
		}
		return opt
	}
	return SessionCreateOptions{SessionType: SessionTypePortal}
}

// NormalizeClientPlatform 标准化终端平台标签；未传入时从 User-Agent 粗略推断。
func NormalizeClientPlatform(raw, userAgent string) string {
	val := strings.ToLower(strings.TrimSpace(raw))
	if val != "" {
		var b strings.Builder
		for _, r := range val {
			if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
				b.WriteRune(r)
				if b.Len() >= 32 {
					break
				}
			}
		}
		if b.Len() > 0 {
			return b.String()
		}
	}

	ua := strings.ToLower(userAgent)
	switch {
	case strings.Contains(ua, "android tv"), strings.Contains(ua, "smart-tv"), strings.Contains(ua, "appletv"), strings.Contains(ua, "googletv"):
		return "tv"
	case strings.Contains(ua, "android"):
		return "android"
	case strings.Contains(ua, "iphone"), strings.Contains(ua, "ipad"), strings.Contains(ua, "ipod"), strings.Contains(ua, "ios"):
		return "ios"
	case strings.Contains(ua, "windows"):
		return "windows"
	case strings.Contains(ua, "mac os x"), strings.Contains(ua, "macintosh"), strings.Contains(ua, "macos"):
		return "macos"
	case strings.Contains(ua, "linux"):
		return "linux"
	case strings.Contains(ua, "micromessenger"):
		return "wechat"
	default:
		return "web"
	}
}

// SetOnSessionsRevoked 注入会话淘汰/注销后的 Back-channel SLO 回调（需在删库前触发）。
func (s *AuthService) SetOnSessionsRevoked(fn func([]string)) {
	s.onSessionsRevoked = fn
}

// CreateSessionWithOptions 按双轨策略创建会话（portal 或 app）。
func (s *AuthService) CreateSessionWithOptions(userID, ip, userAgent, deviceID string, opts SessionCreateOptions) (*database.Session, error) {
	return s.createSessionWithOptions(userID, ip, userAgent, deviceID, opts)
}

// CreateAppSession 为指定应用创建独立应用会话，自动套用该应用的并发上限与 TTL 配置。
func (s *AuthService) CreateAppSession(userID string, app *database.Application, ip, userAgent, deviceID, clientPlatform string) (*database.Session, error) {
	if app == nil || app.ClientID == "" {
		return nil, fmt.Errorf("应用信息缺失，无法创建独立会话")
	}
	maxApp := app.MaxAppSessionsPerUser
	return s.createSessionWithOptions(userID, ip, userAgent, deviceID, SessionCreateOptions{
		SessionType:    SessionTypeApp,
		ClientID:       app.ClientID,
		ClientPlatform: clientPlatform,
		MaxSessions:    &maxApp,
		TTLHours:       app.AppSessionTTLHours,
	})
}

func (s *AuthService) createSessionWithOptions(userID, ip, userAgent, deviceID string, opts SessionCreateOptions) (*database.Session, error) {
	now := time.Now()
	sessionType := strings.ToLower(strings.TrimSpace(opts.SessionType))
	if sessionType != SessionTypeApp {
		sessionType = SessionTypePortal
	}
	clientID := strings.TrimSpace(opts.ClientID)
	if sessionType == SessionTypeApp && clientID == "" {
		return nil, fmt.Errorf("创建应用独立会话必须指定 client_id")
	}
	if sessionType == SessionTypePortal {
		clientID = ""
	}
	platform := NormalizeClientPlatform(opts.ClientPlatform, userAgent)

	// 1. 按轨道独立执行并发上限与淘汰策略
	if sessionType == SessionTypePortal {
		maxSessions := database.GetSettingInt(s.db, "max_user_sessions", 10)
		var activeSessions []database.Session
		if err := s.db.Where("user_id = ? AND (session_type = ? OR session_type = '') AND expires_at > ?", userID, SessionTypePortal, now).
			Order("created_at ASC").Find(&activeSessions).Error; err == nil && maxSessions > 0 {
			numToDelete := len(activeSessions) - maxSessions + 1
			if numToDelete > 0 {
				var revokedIDs []string
				for i := 0; i < numToDelete && i < len(activeSessions); i++ {
					revokedIDs = append(revokedIDs, activeSessions[i].ID)
				}
				s.revokeEvictedSessions(revokedIDs)
				for i := 0; i < numToDelete && i < len(activeSessions); i++ {
					s.db.Delete(&database.Session{}, "id = ?", activeSessions[i].ID)
					s.LogAudit(userID, "session_auto_revoke", ip, userAgent, map[string]interface{}{
						"session_type":       SessionTypePortal,
						"revoked_session_id": activeSessions[i].ID,
						"revoked_session_ip": activeSessions[i].IPAddress,
					})
				}
			}
		}
	} else {
		maxAppSessions := 5
		if opts.MaxSessions != nil {
			maxAppSessions = *opts.MaxSessions
		} else {
			var app database.Application
			if err := s.db.Select("max_app_sessions_per_user").Where("client_id = ?", clientID).First(&app).Error; err == nil {
				maxAppSessions = app.MaxAppSessionsPerUser
			}
		}
		if maxAppSessions > 0 {
			var activeSessions []database.Session
			if err := s.db.Where("user_id = ? AND session_type = ? AND client_id = ? AND expires_at > ?", userID, SessionTypeApp, clientID, now).
				Order("last_active_at ASC, created_at ASC").Find(&activeSessions).Error; err == nil {
				numToDelete := len(activeSessions) - maxAppSessions + 1
				if numToDelete > 0 {
					var revokedIDs []string
					for i := 0; i < numToDelete && i < len(activeSessions); i++ {
						revokedIDs = append(revokedIDs, activeSessions[i].ID)
					}
					s.revokeEvictedSessions(revokedIDs)
					for i := 0; i < numToDelete && i < len(activeSessions); i++ {
						s.db.Delete(&database.Session{}, "id = ?", activeSessions[i].ID)
						s.LogAudit(userID, "session_auto_revoke", ip, userAgent, map[string]interface{}{
							"session_type":       SessionTypeApp,
							"client_id":          clientID,
							"revoked_session_id": activeSessions[i].ID,
							"revoked_session_ip": activeSessions[i].IPAddress,
						})
					}
				}
			}
		}
	}

	// 2. 确定有效期（app 可独立配置 TTLHours，<=0 沿用系统默认）
	expiry := s.GetSessionExpiry()
	if sessionType == SessionTypeApp {
		ttlHours := opts.TTLHours
		if ttlHours <= 0 {
			var app database.Application
			if err := s.db.Select("app_session_ttl_hours").Where("client_id = ?", clientID).First(&app).Error; err == nil && app.AppSessionTTLHours > 0 {
				ttlHours = app.AppSessionTTLHours
			}
		}
		if ttlHours > 0 {
			expiry = time.Duration(ttlHours) * time.Hour
		}
	}

	sessionToken := uuid.New().String()
	tokenHash := hashToken(sessionToken)

	session := &database.Session{
		ID:             uuid.New().String(),
		UserID:         userID,
		SessionType:    sessionType,
		ClientID:       clientID,
		ClientPlatform: platform,
		TokenHash:      tokenHash,
		IPAddress:      ip,
		LastActiveIP:   ip,
		UserAgent:      userAgent,
		DeviceID:       deviceID,
		ExpiresAt:      now.Add(expiry),
		LastActiveAt:   now,
	}

	if err := s.db.Create(session).Error; err != nil {
		return nil, fmt.Errorf("create session: %w", err)
	}

	ipHistory := &database.SessionIPHistory{
		ID:        uuid.New().String(),
		SessionID: session.ID,
		IPAddress: ip,
		Location:  s.ipService.Lookup(ip),
		CreatedAt: now,
	}
	if err := s.db.Create(ipHistory).Error; err != nil {
		fmt.Printf("[AUTH] Failed to create initial IP history for session %s: %v\n", session.ID, err)
	}

	// 暂存原始 token 以便 handler 写入对应作用域的 Cookie
	session.TokenHash = sessionToken
	return session, nil
}

// revokeEvictedSessions 在删除会话前吊销关联 refresh_token 并触发精准 SLO 推送。
func (s *AuthService) revokeEvictedSessions(sessionIDs []string) {
	if len(sessionIDs) == 0 {
		return
	}
	_ = s.db.Model(&database.RefreshToken{}).
		Where("session_id IN ?", sessionIDs).
		Update("is_revoked", true).Error
	if s.onSessionsRevoked != nil {
		s.onSessionsRevoked(sessionIDs)
	}
}

// ValidateAppSessionToken 校验独立应用授权流态 Cookie（sso_app_auth）的原始会话 token。
// 仅接受未过期、session_type='app' 且 client_id 匹配的会话，防止跨应用或与门户混淆。
func (s *AuthService) ValidateAppSessionToken(sessionToken, expectedClientID string) (*database.User, *database.Session, error) {
	if sessionToken == "" || expectedClientID == "" {
		return nil, nil, fmt.Errorf("invalid app auth token")
	}
	tokenHash := hashToken(sessionToken)
	var session database.Session
	err := s.db.Where("token_hash = ? AND session_type = ? AND client_id = ? AND expires_at > ?",
		tokenHash, SessionTypeApp, expectedClientID, time.Now()).First(&session).Error
	if err != nil {
		return nil, nil, fmt.Errorf("invalid or expired app session")
	}
	user, err := s.loadActiveUser(session.UserID)
	if err != nil {
		return nil, nil, err
	}
	return user, &session, nil
}
