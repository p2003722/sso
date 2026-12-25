package handler

import (
	"context"
	"crypto/hmac"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"sso-server/internal/config"
	"sso-server/internal/crypto"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"github.com/go-chi/chi/v5"
	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
)

func setupPayGateTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.AutoMigrate(&database.SystemSetting{}, &database.User{}); err != nil {
		t.Fatal(err)
	}
	return db
}

func withUser(r *http.Request, user *database.User) *http.Request {
	return r.WithContext(context.WithValue(r.Context(), middleware.UserContextKey, user))
}

func TestPayGateUserOrdersProxy(t *testing.T) {
	secret := "sso_paygate_shared_secret_32_bytes_plus_ok"
	var seenBuyerSub string
	var seenSigOK bool

	// 模拟 PayGate /api/internal/sso/* 服务并严格验证 HMAC-SHA256 签名
	mockPay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ts := r.Header.Get("X-Timestamp")
		nonce := r.Header.Get("X-Nonce")
		sig := r.Header.Get("X-Signature")
		expectedSig, _ := service.SignPayGateRequest(secret, ts, nonce, r.Method, r.URL.Path, r.URL.Query(), nil)
		seenSigOK = hmac.Equal([]byte(strings.ToLower(sig)), []byte(strings.ToLower(expectedSig)))
		if !seenSigOK {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"code":"SIGNATURE_MISMATCH","message":"签名失败"}}`))
			return
		}
		seenBuyerSub = r.URL.Query().Get("buyer_sub")
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api/internal/sso/orders":
			_, _ = w.Write([]byte(`{"items":[{"order_no":"PG123","merchant_order_no":"M1","app_id":"pa_1","app_name":"测试应用","subject":"年卡","amount":9900,"currency":"CNY","status":"pending","channel":null,"scene":"web","refunded_amount":0,"expire_at":"2026-12-25T17:00:00+08:00","paid_at":null,"closed_at":null,"created_at":"2026-12-25T16:30:00+08:00","can_continue_pay":true,"cashier_url":"http://pay.local/c/tok"}],"total":1,"page":1,"page_size":20}`))
		case r.URL.Path == "/api/internal/sso/orders/PG123":
			_, _ = w.Write([]byte(`{"order":{"order_no":"PG123","merchant_order_no":"M1","app_id":"pa_1","app_name":"测试应用","subject":"年卡","amount":9900,"currency":"CNY","status":"partially_refunded","channel":"wxpay_native","scene":"web","refunded_amount":1000,"expire_at":"2026-12-25T17:00:00+08:00","paid_at":"2026-12-25T16:31:00+08:00","closed_at":null,"created_at":"2026-12-25T16:30:00+08:00","can_continue_pay":false},"refunds":[{"refund_no":"RF1","amount":1000,"reason":"差价","status":"success","source":"api","created_at":"2026-12-25T16:35:00+08:00","succeeded_at":"2026-12-25T16:35:02+08:00"}]}`))
		case r.URL.Path == "/api/internal/sso/orders/REDIRECT":
			w.Header().Set("Location", "https://evil.example.com/steal")
			w.WriteHeader(http.StatusFound)
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"code":"ORDER_NOT_FOUND","message":"订单不存在"}}`))
		}
	}))
	defer mockPay.Close()

	db := setupPayGateTestDB(t)
	cfg := &config.Config{
		EncryptionKey: crypto.DeriveKey("test-encryption-key-for-paygate"),
		PayGate: config.PayGateConfig{
			Enabled:     false,
			BaseURL:     "",
			QuerySecret: "",
		},
	}
	pgSvc := service.NewPayGateService(db, cfg)
	pgHandler := NewPayGateHandler(pgSvc)

	r := chi.NewRouter()
	r.Get("/api/user/orders/status", pgHandler.GetOrderServiceStatus)
	r.Get("/api/user/orders", pgHandler.ListOrders)
	r.Get("/api/user/orders/{orderNo}", pgHandler.GetOrderDetail)

	user := &database.User{ID: "sso-user-001", Username: "alice"}

	// 1. 未登录返回 401
	req := httptest.NewRequest(http.MethodGet, "/api/user/orders", nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("未登录应返回 401，实际 %d", rec.Code)
	}

	// 2. 未配置时 status 返回 false，列表返回 503
	req = withUser(httptest.NewRequest(http.MethodGet, "/api/user/orders/status", nil), user)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"configured":false`) {
		t.Fatalf("未配置 status 响应异常: %d %s", rec.Code, rec.Body.String())
	}
	req = withUser(httptest.NewRequest(http.MethodGet, "/api/user/orders", nil), user)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("未配置列表应返回 503，实际 %d", rec.Code)
	}

	// 3. 写入加密系统设置热生效
	db.Create(&database.SystemSetting{Key: service.SettingPayGateEnabled, Value: "true"})
	db.Create(&database.SystemSetting{Key: service.SettingPayGateBaseURL, Value: mockPay.URL})
	db.Create(&database.SystemSetting{Key: service.SettingPayGateSecret, Value: service.EncryptSecretWithKey(cfg.EncryptionKey, secret)})

	// 4. 列表强制覆盖 buyer_sub 为会话用户 ID，防止客户端传参越权
	req = withUser(httptest.NewRequest(http.MethodGet, "/api/user/orders?buyer_sub=victim-user&page=1&page_size=20", nil), user)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("列表查询失败: %d %s", rec.Code, rec.Body.String())
	}
	if !seenSigOK || seenBuyerSub != user.ID {
		t.Fatalf("签名或归属用户覆盖失败: sigOK=%v buyer_sub=%q", seenSigOK, seenBuyerSub)
	}
	var listRes service.UserOrderListResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &listRes); err != nil || listRes.Total != 1 || len(listRes.Items) != 1 {
		t.Fatalf("列表解析异常: err=%v res=%+v", err, listRes)
	}

	// 5. 详情透传 refunds 与 404
	req = withUser(httptest.NewRequest(http.MethodGet, "/api/user/orders/PG123", nil), user)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"refund_no":"RF1"`) {
		t.Fatalf("详情响应异常: %d %s", rec.Code, rec.Body.String())
	}
	req = withUser(httptest.NewRequest(http.MethodGet, "/api/user/orders/NOT_EXIST", nil), user)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("上游 404 应透传，实际 %d", rec.Code)
	}

	// 6. 非法订单号返回 400
	req = withUser(httptest.NewRequest(http.MethodGet, "/api/user/orders/bad$order", nil), user)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("非法订单号应返回 400，实际 %d", rec.Code)
	}

	// 7. 上游返回 302 时拒绝跟随重定向并返回 502
	req = withUser(httptest.NewRequest(http.MethodGet, "/api/user/orders/REDIRECT", nil), user)
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadGateway {
		t.Fatalf("异常重定向应被阻断并返回 502，实际 %d", rec.Code)
	}

	// 8. AdminHandler 掩码脱敏验证
	ah := &AdminHandler{db: db, cfg: cfg}
	resMap := map[string]string{
		service.SettingPayGateSecret: service.EncryptSecretWithKey(cfg.EncryptionKey, secret),
	}
	ah.maskSensitiveSettings(resMap)
	if resMap[service.SettingPayGateSecret] == secret || !strings.Contains(resMap[service.SettingPayGateSecret], "****") {
		t.Fatalf("管理端设置未正确脱敏 paygate_query_secret: %q", resMap[service.SettingPayGateSecret])
	}
}
