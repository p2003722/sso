package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/service"

	"gorm.io/gorm"
)

func newTestMiniAppFlow(db *gorm.DB, cfg *config.Config, oauthService *service.OAuthService) *miniAppFlow {
	ipService := service.NewIPService("", "")
	authService := service.NewAuthService(db, cfg.SessionExpiry, ipService)
	tokenService := service.NewTokenService(db, cfg)
	return &miniAppFlow{
		db:           db,
		authService:  authService,
		oauthService: oauthService,
		tokenService: tokenService,
		cfg:          cfg,
	}
}

func newTestMiniappApp(t *testing.T, oauthService *service.OAuthService) *database.Application {
	t.Helper()
	app, _, err := oauthService.CreateApplication("测试小程序", []string{"http://localhost/cb"}, []string{"openid", "profile"}, true, "", "", "", false, false, "miniapp", false)
	if err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}
	return app
}

// seedIdentity 写入一条指定键控的历史身份记录。
// 测试库是共享内存 DSN，跨用例残留，故键值带用例级后缀防唯一约束冲突。
func seedIdentity(t *testing.T, db *gorm.DB, suffix, providerUserID string) {
	t.Helper()
	user := &database.User{ID: "u_" + suffix, Username: "car_friend_" + suffix, IsActive: true}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建用户失败: %v", err)
	}
	identity := &database.UserIdentity{
		ID:             "id_" + suffix,
		UserID:         user.ID,
		Provider:       miniappProvider,
		ProviderUserID: providerUserID,
	}
	if err := db.Create(identity).Error; err != nil {
		t.Fatalf("创建身份记录失败: %v", err)
	}
}

// unionid 是唯一身份标识：拿不到 unionid（小程序未绑开放平台）必须明确报错，
// 不得建号、不得签发令牌、不得静默降级 openid。
func TestMiniAppFlow_MissingUnionIDRejected(t *testing.T) {
	db, cfg, _, oauthService := setupFullTestDB(t)
	app := newTestMiniappApp(t, oauthService)

	flow := newTestMiniAppFlow(db, cfg, oauthService)
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/miniapp/login", nil)

	var before int64
	db.Model(&database.UserIdentity{}).Count(&before)
	flow.resolve(w, r, app, miniAppIdentity{Nickname: "车友"}, miniAppResolveOptions{})

	if w.Code != http.StatusBadRequest {
		t.Errorf("缺少 unionid 应返回 400，实为 %d: %s", w.Code, w.Body.String())
	}
	// 测试库跨用例共享，用前后差值判断本用例是否创建了身份记录
	var after int64
	db.Model(&database.UserIdentity{}).Count(&after)
	if after != before {
		t.Errorf("缺少 unionid 时不得创建任何身份记录，新增 %d 条", after-before)
	}
}

// unionid 键控的记录正常匹配并进入三态机（已注册 → registered:true）
func TestMiniAppFlow_UnionIDKeyedIdentityMatches(t *testing.T) {
	db, cfg, _, oauthService := setupFullTestDB(t)
	app := newTestMiniappApp(t, oauthService)
	seedIdentity(t, db, "match", "union_match")

	flow := newTestMiniAppFlow(db, cfg, oauthService)
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/miniapp/login", nil)

	flow.resolve(w, r, app, miniAppIdentity{UnionID: "union_match"}, miniAppResolveOptions{})

	if !strings.Contains(w.Body.String(), `"registered":true`) {
		t.Errorf("unionid 键控记录应匹配为已注册，实际响应: %s", w.Body.String())
	}
}

// 历史 openid 键控记录不再匹配（unionid 是唯一标识）：走未注册绑定态，键控保持原样
func TestMiniAppFlow_LegacyOpenIDRecordNotMatched(t *testing.T) {
	db, cfg, _, oauthService := setupFullTestDB(t)
	app := newTestMiniappApp(t, oauthService)
	seedIdentity(t, db, "legacy", "openid_legacy")

	flow := newTestMiniAppFlow(db, cfg, oauthService)
	w := httptest.NewRecorder()
	r := httptest.NewRequest(http.MethodPost, "/api/miniapp/login", nil)

	flow.resolve(w, r, app, miniAppIdentity{UnionID: "union_new"}, miniAppResolveOptions{})

	body := w.Body.String()
	if !strings.Contains(body, `"registered":false`) || !strings.Contains(body, "bind_url") {
		t.Errorf("openid 老记录不应命中，应输出绑定态，实际响应: %s", body)
	}
	var got database.UserIdentity
	if err := db.First(&got, "id = ?", "id_legacy").Error; err != nil {
		t.Fatalf("查询身份记录失败: %v", err)
	}
	if got.ProviderUserID != "openid_legacy" {
		t.Errorf("openid 老记录键控不应被改动，实为 %s", got.ProviderUserID)
	}
}
