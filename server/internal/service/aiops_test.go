package service

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func setupAIOpsTestEnv(t *testing.T) (*AIOpsService, *gorm.DB) {
	t.Helper()
	dbFile := "./test_sso_aiops_" + uuid.New().String()[:8] + ".db"
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("无法开启测试数据库: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
		os.Remove(dbFile)
	})
	if err := db.AutoMigrate(
		&database.User{},
		&database.Application{},
		&database.Session{},
		&database.AuditLog{},
		&database.AgentDelegation{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}
	cfg := &config.Config{JWTExpiry: 15 * time.Minute}
	return NewAIOpsService(db, cfg), db
}

func TestAnalyze_EmptySystemIsHealthy(t *testing.T) {
	svc, _ := setupAIOpsTestEnv(t)
	report := svc.Analyze(24)
	if report.HealthScore != 100 {
		t.Fatalf("空系统健康分应为 100，实际 %d", report.HealthScore)
	}
	if len(report.Findings) != 0 {
		t.Fatalf("空系统不应有发现，实际 %d 条", len(report.Findings))
	}
	md := report.RenderMarkdown()
	if md == "" {
		t.Fatal("Markdown 报告不应为空")
	}
}

func TestAnalyze_DetectsLockedUsers(t *testing.T) {
	svc, db := setupAIOpsTestEnv(t)
	lockUntil := time.Now().Add(10 * time.Minute)
	for i := 0; i < 3; i++ {
		db.Create(&database.User{
			ID: uuid.New().String(), Username: "locked_user_" + string(rune('a'+i)),
			Email: "l" + string(rune('a'+i)) + "@x.com", IsActive: true,
			FailedLoginAttempts: 5, LockedUntil: &lockUntil,
		})
	}
	report := svc.Analyze(24)
	found := false
	for _, f := range report.Findings {
		if f.Rule == "brute_force_lockout" {
			found = true
		}
	}
	if !found {
		t.Fatal("应检测到爆破锁定发现")
	}
	if report.Stats.LockedUsers != 3 {
		t.Fatalf("锁定用户统计应为 3，实际 %d", report.Stats.LockedUsers)
	}
	if report.HealthScore >= 100 {
		t.Fatal("有发现时健康分应低于 100")
	}
}

func TestAnalyze_DetectsMultiIPLogin(t *testing.T) {
	svc, db := setupAIOpsTestEnv(t)
	uid := uuid.New().String()
	db.Create(&database.User{ID: uid, Username: "traveler", Email: "t@x.com", IsActive: true})
	for i := 0; i < 4; i++ {
		db.Create(&database.AuditLog{
			ID: uuid.New().String(), UserID: uid, Action: "login",
			IPAddress: "203.0.113." + string(rune('1'+i)),
			CreatedAt: time.Now().Add(-time.Duration(i) * time.Hour),
		})
	}
	report := svc.Analyze(24)
	found := false
	for _, f := range report.Findings {
		if f.Rule == "multi_ip_login" {
			found = true
		}
	}
	if !found {
		t.Fatal("应检测到多 IP 登录发现")
	}
}

func TestAnalyze_DetectsAgentDelegationDeniedSpike(t *testing.T) {
	svc, db := setupAIOpsTestEnv(t)
	for i := 0; i < 3; i++ {
		db.Create(&database.AgentDelegation{
			ID: uuid.New().String(), ClientID: "bad-agent", Action: "transfer_money",
			Status: "denied", ExpiresAt: time.Now().Add(time.Hour), CreatedAt: time.Now(),
		})
	}
	report := svc.Analyze(24)
	found := false
	for _, f := range report.Findings {
		if f.Rule == "agent_delegation_denied_spike" && f.Severity == "high" {
			found = true
		}
	}
	if !found {
		t.Fatal("应检测到高危 Agent 委托拒绝激增")
	}
}

func TestQueryUsers_MasksPII(t *testing.T) {
	svc, db := setupAIOpsTestEnv(t)
	db.Create(&database.User{
		ID: uuid.New().String(), Username: "pii_user",
		Email: "sensitive@example.com", Phone: "13812345678", IsActive: true,
	})
	users := svc.QueryUsers("pii_user", 10)
	if len(users) != 1 {
		t.Fatalf("应查到 1 个用户，实际 %d", len(users))
	}
	email, _ := users[0]["email"].(string)
	if email == "sensitive@example.com" {
		t.Fatal("邮箱应被脱敏，不应返回明文")
	}
}

func TestQueryAuditLogs_FilterByAction(t *testing.T) {
	svc, db := setupAIOpsTestEnv(t)
	uid := uuid.New().String()
	db.Create(&database.User{ID: uid, Username: "log_user", Email: "u@x.com"})
	db.Create(&database.AuditLog{ID: uuid.New().String(), UserID: uid, Action: "login", IPAddress: "1.2.3.4", CreatedAt: time.Now()})
	db.Create(&database.AuditLog{ID: uuid.New().String(), UserID: uid, Action: "logout", IPAddress: "1.2.3.4", CreatedAt: time.Now()})

	logs := svc.QueryAuditLogs(uid, "login", 10)
	if len(logs) != 1 {
		t.Fatalf("按 action 过滤应得 1 条，实际 %d", len(logs))
	}
	if logs[0]["action"] != "login" {
		t.Fatal("过滤结果 action 不符")
	}
}

func TestQueryUserSessions_SplitsPortalAndApp(t *testing.T) {
	svc, db := setupAIOpsTestEnv(t)
	uid := uuid.New().String()
	db.Create(&database.User{ID: uid, Username: "dual_user", Email: "d@example.com", IsActive: true})
	db.Create(&database.Application{
		ID:                    uuid.New().String(),
		Name:                  "示例独立应用",
		ClientID:              "client_app_demo",
		SessionMode:           SessionTypeApp,
		MaxAppSessionsPerUser: 3,
	})
	now := time.Now()
	db.Create(&database.Session{
		ID: uuid.New().String(), UserID: uid, SessionType: SessionTypePortal,
		TokenHash: "secret_hash_portal", IPAddress: "10.0.0.1", LastActiveIP: "10.0.0.1",
		UserAgent: "Chrome/130", ExpiresAt: now.Add(time.Hour), LastActiveAt: now,
	})
	db.Create(&database.Session{
		ID: uuid.New().String(), UserID: uid, SessionType: SessionTypeApp,
		ClientID: "client_app_demo", ClientPlatform: "android",
		TokenHash: "secret_hash_app_1", IPAddress: "10.0.0.2", LastActiveIP: "10.0.0.2",
		UserAgent: "DemoApp/1.0", ExpiresAt: now.Add(time.Hour), LastActiveAt: now,
	})
	db.Create(&database.Session{
		ID: uuid.New().String(), UserID: uid, SessionType: SessionTypeApp,
		ClientID: "client_app_demo", ClientPlatform: "ios",
		TokenHash: "secret_hash_app_2", IPAddress: "10.0.0.3", LastActiveIP: "10.0.0.3",
		UserAgent: "DemoApp/2.0", ExpiresAt: now.Add(time.Hour), LastActiveAt: now,
	})
	// 过期会话不应计入
	db.Create(&database.Session{
		ID: uuid.New().String(), UserID: uid, SessionType: SessionTypeApp,
		ClientID: "client_app_demo", ClientPlatform: "windows",
		TokenHash: "secret_hash_expired", IPAddress: "10.0.0.4", LastActiveIP: "10.0.0.4",
		UserAgent: "DemoApp/Old", ExpiresAt: now.Add(-time.Hour), LastActiveAt: now.Add(-2 * time.Hour),
	})

	report := svc.Analyze(24)
	if report.Stats.ActiveSessions != 3 || report.Stats.PortalSessions != 1 || report.Stats.AppSessions != 2 {
		t.Fatalf("巡检会话拆分统计错误: active=%d portal=%d app=%d",
			report.Stats.ActiveSessions, report.Stats.PortalSessions, report.Stats.AppSessions)
	}

	res := svc.QueryUserSessions(uid)
	if res["portal_count"] != 1 || res["app_count"] != 2 {
		t.Fatalf("QueryUserSessions 统计错误: %+v", res)
	}
	portalList, _ := res["portal_sessions"].([]map[string]interface{})
	if len(portalList) != 1 {
		t.Fatalf("期望 1 个门户会话，实际 %d", len(portalList))
	}
	if _, leaked := portalList[0]["token_hash"]; leaked {
		t.Fatal("QueryUserSessions 不应暴露 token_hash")
	}
}

func TestQuerySessions_ByUsernameAndIP(t *testing.T) {
	svc, db := setupAIOpsTestEnv(t)
	uid := uuid.New().String()
	db.Create(&database.User{ID: uid, Username: "admin", Email: "admin@example.com", IsActive: true})
	db.Create(&database.Application{
		ID:                    uuid.New().String(),
		Name:                  "测试应用",
		ClientID:              "client_x",
		SessionMode:           SessionTypeApp,
		MaxAppSessionsPerUser: 5,
	})
	now := time.Now()
	db.Create(&database.Session{
		ID: uuid.New().String(), UserID: uid, SessionType: SessionTypeApp,
		ClientID: "client_x", ClientPlatform: "web",
		TokenHash: "secret_hash_1", IPAddress: "10.20.0.1", LastActiveIP: "10.20.0.1",
		UserAgent: "Chrome/132", ExpiresAt: now.Add(time.Hour), LastActiveAt: now,
	})

	// 1. 按用户名查询应直接命中
	byName := svc.QuerySessions("ADMIN", "")
	if _, hasErr := byName["error"]; hasErr {
		t.Fatalf("按用户名查询不应报错: %+v", byName)
	}
	if byName["user_id"] != uid || byName["username"] != "admin" || byName["app_count"] != 1 {
		t.Fatalf("按用户名查询结果不符: %+v", byName)
	}

	// 2. 单独按 IP 跨用户查询应命中并返回 username 与 client_platform
	byIP := svc.QuerySessions("", "10.20.0.1")
	if byIP["app_count"] != 1 || byIP["ip_filter"] != "10.20.0.1" {
		t.Fatalf("按 IP 查询结果不符: %+v", byIP)
	}
	appGroupsRaw, _ := json.Marshal(byIP["app_groups"])
	if !strings.Contains(string(appGroupsRaw), `"username":"admin"`) ||
		!strings.Contains(string(appGroupsRaw), `"client_platform":"web"`) {
		t.Fatalf("按 IP 查询应携带 username 与 client_platform，实际: %s", string(appGroupsRaw))
	}

	// 3. 查询不存在的用户名应返回明确错误提示
	missing := svc.QuerySessions("ghost_user", "")
	if _, hasErr := missing["error"]; !hasErr {
		t.Fatalf("查询不存在的用户应返回明确 error，实际: %+v", missing)
	}
}

func TestQueryAuditLogsFiltered_ByIPAndReturnsUserID(t *testing.T) {
	svc, db := setupAIOpsTestEnv(t)
	uid := uuid.New().String()
	db.Create(&database.User{ID: uid, Username: "ops_user", Email: "ops@example.com"})
	db.Create(&database.AuditLog{ID: uuid.New().String(), UserID: uid, Action: "login", IPAddress: "10.20.0.1", CreatedAt: time.Now()})
	db.Create(&database.AuditLog{ID: uuid.New().String(), UserID: uid, Action: "login", IPAddress: "192.168.1.5", CreatedAt: time.Now()})

	logs := svc.QueryAuditLogsFiltered("", "", "10.20.0.1", 10)
	if len(logs) != 1 {
		t.Fatalf("按 IP 过滤期望 1 条，实际 %d", len(logs))
	}
	if logs[0]["user_id"] != uid || logs[0]["username"] != "ops_user" {
		t.Fatalf("日志记录应同时返回 user_id 与 username，实际 %+v", logs[0])
	}

	// 支持按用户名过滤
	byName := svc.QueryAuditLogsFiltered("ops_user", "login", "", 10)
	if len(byName) != 2 {
		t.Fatalf("按用户名过滤期望 2 条，实际 %d", len(byName))
	}
}
