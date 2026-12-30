package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func TestAIChat_ForcesFinalSummaryAndDeduplicatesAndAccumulatesReasoning(t *testing.T) {
	var mu sync.Mutex
	callIdx := 0
	var sawToolChoiceNone bool
	var sawDuplicateNotice bool

	llmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		var req struct {
			ToolChoice string                   `json:"tool_choice"`
			Messages   []map[string]interface{} `json:"messages"`
		}
		_ = json.Unmarshal(body, &req)

		mu.Lock()
		callIdx++
		curCall := callIdx
		if req.ToolChoice == "none" {
			sawToolChoiceNone = true
		}
		for _, m := range req.Messages {
			if m["role"] == "tool" {
				if c, ok := m["content"].(string); ok && strings.Contains(c, "相同参数的查询已执行过") {
					sawDuplicateNotice = true
				}
			}
		}
		mu.Unlock()

		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)

		if curCall <= 8 {
			// 第 1、2 轮故意发完全相同的参数（测试键序无关去重），其余轮换不同参数消耗完 8 轮
			args := fmt.Sprintf(`{"ip_address":"10.20.0.%d"}`, curCall)
			if curCall == 2 {
				args = `{"ip_address":"10.20.0.1"}`
			}
			tcFrame := map[string]interface{}{
				"choices": []map[string]interface{}{
					{
						"delta": map[string]interface{}{
							"reasoning_content": fmt.Sprintf("第%d轮思考", curCall),
							"tool_calls": []map[string]interface{}{
								{
									"index": 0,
									"id":    fmt.Sprintf("call_%d", curCall),
									"type":  "function",
									"function": map[string]interface{}{
										"name":      "query_user_sessions",
										"arguments": args,
									},
								},
							},
						},
					},
				},
			}
			b, _ := json.Marshal(tcFrame)
			_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
			_, _ = fmt.Fprintf(w, "data: [DONE]\n\n")
			flusher.Flush()
			return
		}

		// 第 9 轮：强制收尾总结（tool_choice == "none"）
		sumFrame := map[string]interface{}{
			"choices": []map[string]interface{}{
				{
					"delta": map[string]interface{}{
						"reasoning_content": "收尾汇总思考",
						"content":           "结论：10.20.0.1 当前仍有 1 个活跃会话。",
					},
				},
			},
		}
		b, _ := json.Marshal(sumFrame)
		_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
		_, _ = fmt.Fprintf(w, "data: [DONE]\n\n")
		flusher.Flush()
	}))
	defer llmSrv.Close()

	dbFile := filepath.Join(t.TempDir(), "aiops_chat_test.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(
		&database.User{},
		&database.Application{},
		&database.Session{},
		&database.AuditLog{},
		&database.SystemSetting{},
		&database.AgentDelegation{},
	); err != nil {
		t.Fatalf("迁移测试表失败: %v", err)
	}

	admin := &database.User{
		ID:       "admin-id",
		Username: "admin",
		Email:    "admin@sso.local",
		Role:     "admin",
		IsActive: true,
	}
	db.Create(admin)
	db.Create(&database.Session{
		ID: "sess-1", UserID: admin.ID, SessionType: service.SessionTypePortal,
		TokenHash: "hash-1", IPAddress: "10.20.0.1", LastActiveIP: "10.20.0.1",
		ExpiresAt: time.Now().Add(time.Hour), LastActiveAt: time.Now(),
	})
	db.Create(&database.SystemSetting{Key: service.SettingLLMEnabled, Value: "true"})
	db.Create(&database.SystemSetting{Key: service.SettingLLMBaseURL, Value: llmSrv.URL})
	db.Create(&database.SystemSetting{Key: service.SettingLLMModel, Value: "mock-model"})
	db.Create(&database.SystemSetting{Key: service.SettingLLMAPIKey, Value: "mock-key"})

	cfg := &config.Config{JWTExpiry: 15 * time.Minute}
	ipSvc := service.NewIPService("", "")
	userSvc := service.NewUserService(db, ipSvc)
	aiopsSvc := service.NewAIOpsService(db, cfg)
	llmSvc := service.NewLLMService(db, nil)
	h := NewAIHandler(aiopsSvc, llmSvc, userSvc, nil, db, cfg)

	req := httptest.NewRequest(http.MethodPost, "/api/admin/ai/chat", strings.NewReader(`{"message":"确认 10.20.0.1 是否在线"}`))
	req.Header.Set("Content-Type", "application/json")
	req = req.WithContext(context.WithValue(req.Context(), middleware.UserContextKey, admin))
	w := httptest.NewRecorder()
	h.Chat(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("Chat 期望 200，实际 %d: %s", w.Code, w.Body.String())
	}
	respBody := w.Body.String()
	if !sawToolChoiceNone {
		t.Fatal("触达 8 轮上限后应发起 tool_choice=none 的强制收尾总结请求")
	}
	if !sawDuplicateNotice {
		t.Fatal("第 2 轮重复参数的工具调用应命中去重提示")
	}
	if !strings.Contains(respBody, "结论：10.20.0.1 当前仍有 1 个活跃会话。") {
		t.Fatalf("SSE 响应中应包含最终总结结论，实际: %s", respBody)
	}
	if strings.Contains(respBody, "已达到工具调用轮次上限") {
		t.Fatalf("收尾总结成功时不应再返回截断占位文案，实际: %s", respBody)
	}
	if !strings.Contains(respBody, "第1轮思考") || !strings.Contains(respBody, "收尾汇总思考") {
		t.Fatalf("应完整累加各轮思考过程，实际: %s", respBody)
	}
}
