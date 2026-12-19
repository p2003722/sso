package service

import (
	"os"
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
