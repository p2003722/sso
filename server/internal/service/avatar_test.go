package service

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"image/png"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"sso-server/internal/database"
	"sso-server/internal/provider"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

func makeTestPNG(t *testing.T, c color.RGBA, size int) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			img.SetRGBA(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("生成测试 PNG 失败: %v", err)
	}
	return buf.Bytes()
}

func setupAvatarTestEnv(t *testing.T, server *httptest.Server) (*AuthService, *gorm.DB, string) {
	t.Helper()

	tmpDir := t.TempDir()
	origDir := avatarUploadDir
	origClient := avatarHTTPClient
	avatarUploadDir = tmpDir
	if server != nil {
		avatarHTTPClient = server.Client()
	}
	t.Cleanup(func() {
		avatarUploadDir = origDir
		avatarHTTPClient = origClient
	})

	dbFile := filepath.Join(t.TempDir(), "test_avatar.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("开启测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			_ = sqlDB.Close()
		}
	})
	if err := db.AutoMigrate(
		&database.User{},
		&database.UserIdentity{},
		&database.TempSocialLogin{},
		&database.Session{},
		&database.AuditLog{},
		&database.SystemSetting{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	return NewAuthService(db, time.Hour, NewIPService("", "")), db, tmpDir
}

var uuidLocalAvatarPattern = regexp.MustCompile(`^/uploads/[0-9a-f-]{36}\.(jpg|png|gif|webp)$`)

func TestAvatarDownloadAndValidation(t *testing.T) {
	validPNG := makeTestPNG(t, color.RGBA{80, 140, 120, 255}, 32)
	oversized := make([]byte, maxAvatarBytes+16)
	copy(oversized, validPNG)

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ok.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(validPNG)
		case "/text.txt":
			w.Header().Set("Content-Type", "text/plain")
			_, _ = w.Write([]byte("not an image"))
		case "/huge.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(oversized)
		default:
			http.NotFound(w, r)
		}
	}))
	defer ts.Close()

	_, _, uploadDir := setupAvatarTestEnv(t, ts)

	// 1. 正常下载 PNG 并按 UUID 规范落盘
	localPath, err := DownloadAndSaveRemoteAvatar(ts.URL + "/ok.png")
	if err != nil {
		t.Fatalf("下载合法 PNG 头像失败: %v", err)
	}
	if !uuidLocalAvatarPattern.MatchString(localPath) {
		t.Fatalf("落盘路径不符合 /uploads/<uuid>.<ext> 规范: %s", localPath)
	}
	diskFile := filepath.Join(uploadDir, filepath.Base(localPath))
	savedBytes, err := os.ReadFile(diskFile)
	if err != nil || !bytes.Equal(savedBytes, validPNG) {
		t.Fatalf("落盘文件内容与原图不一致: err=%v", err)
	}

	// 2. 幂等复用本地自定义头像
	reused, err := DownloadAndSaveRemoteAvatar(localPath)
	if err != nil || reused != localPath {
		t.Fatalf("已有本地自定义头像应幂等复用，期望 %s，实得 %s (err=%v)", localPath, reused, err)
	}

	// 3. 非图片与超大文件必须被拒绝
	if _, err := DownloadAndSaveRemoteAvatar(ts.URL + "/text.txt"); err == nil {
		t.Fatal("非图片响应应被拒绝")
	}
	if _, err := DownloadAndSaveRemoteAvatar(ts.URL + "/huge.png"); err == nil {
		t.Fatal("超过 2MB 的头像应被拒绝")
	}
	if got := LocalizeSocialAvatar(ts.URL + "/text.txt"); got != "" {
		t.Fatalf("LocalizeSocialAvatar 失败时应返回空串，实得 %q", got)
	}

	// 4. 默认头像判定
	if !IsDefaultAvatarURL("") || !IsDefaultAvatarURL("data:image/svg+xml;base64,abc") || !IsDefaultAvatarURL("/uploads/avatar_123.png") || !IsDefaultAvatarURL("https://example.com/uploads/avatar_123.png") {
		t.Fatal("IsDefaultAvatarURL 未正确识别默认/占位头像")
	}
	if IsDefaultAvatarURL(localPath) {
		t.Fatalf("自定义 UUID 头像 %s 不应被判定为默认头像", localPath)
	}
}

func TestAvatarSSRFProtection(t *testing.T) {
	blockedIPs := []string{
		"127.0.0.1",
		"10.0.0.1",
		"172.16.0.1",
		"192.168.1.1",
		"169.254.169.254",
		"::1",
	}
	for _, s := range blockedIPs {
		if !isDisallowedAvatarIP(net.ParseIP(s)) {
			t.Fatalf("SSRF 防护未拦截内网/保留地址: %s", s)
		}
	}
	if isDisallowedAvatarIP(net.ParseIP("93.184.216.34")) {
		t.Fatal("公网合法地址不应被 SSRF 防护拦截")
	}

	// 使用默认安全客户端直接请求本地回环必须失败
	origDir := avatarUploadDir
	avatarUploadDir = t.TempDir()
	defer func() { avatarUploadDir = origDir }()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	if _, err := DownloadAndSaveRemoteAvatar(srv.URL); err == nil {
		t.Fatal("默认安全客户端应拦截指向回环地址的头像下载请求")
	}
}

func TestLocalizeSocialAvatarFlows(t *testing.T) {
	pngA := makeTestPNG(t, color.RGBA{90, 150, 130, 255}, 24)
	pngB := makeTestPNG(t, color.RGBA{200, 110, 90, 255}, 24)

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		if r.URL.Path == "/a.png" {
			_, _ = w.Write(pngA)
			return
		}
		if r.URL.Path == "/b.png" {
			_, _ = w.Write(pngB)
			return
		}
		http.NotFound(w, r)
	}))
	defer ts.Close()

	authSvc, db, uploadDir := setupAvatarTestEnv(t, ts)

	// 1. 微信自动建号：头像下载到本地，不存外链
	wxInfo := &provider.UserInfo{
		ProviderUserID: "wx_open_001",
		Name:           "示例微信用户",
		AvatarURL:      ts.URL + "/a.png",
	}
	wxUser, _, err := authSvc.SocialLogin("wechat_mp", wxInfo, "203.0.113.1", "test-ua", "dev-1")
	if err != nil {
		t.Fatalf("微信自动建号失败: %v", err)
	}
	if !uuidLocalAvatarPattern.MatchString(wxUser.AvatarURL) {
		t.Fatalf("微信自动建号用户头像应为本地 UUID 路径，实得 %s", wxUser.AvatarURL)
	}
	var wxIdent database.UserIdentity
	if err := db.Where("user_id = ? AND provider = ?", wxUser.ID, "wechat_mp").First(&wxIdent).Error; err != nil {
		t.Fatalf("查询微信身份记录失败: %v", err)
	}
	if wxIdent.ProviderAvatar != wxUser.AvatarURL || strings.HasPrefix(wxIdent.ProviderAvatar, "http") {
		t.Fatalf("user_identities.provider_avatar 应为本地路径且无外链，实得 %s", wxIdent.ProviderAvatar)
	}

	// 2. 已有默认头像用户绑定第三方：自动同步本地化头像
	defaultUser, err := authSvc.Register("alice@example.com", "StrongPass@2026", "alice_def")
	if err != nil {
		t.Fatalf("注册默认头像用户失败: %v", err)
	}
	if !IsDefaultAvatarURL(defaultUser.AvatarURL) {
		t.Fatalf("新建用户初始头像应为默认几何头像，实得 %s", defaultUser.AvatarURL)
	}
	ghInfo := &provider.UserInfo{
		ProviderUserID: "gh_001",
		Name:           "AliceGH",
		AvatarURL:      ts.URL + "/b.png",
	}
	linkedDef, _, err := authSvc.LinkSocialIdentity(defaultUser.ID, "github", ghInfo, "203.0.113.2", "test-ua", "dev-2")
	if err != nil {
		t.Fatalf("默认头像用户绑定 GitHub 失败: %v", err)
	}
	if !uuidLocalAvatarPattern.MatchString(linkedDef.AvatarURL) {
		t.Fatalf("默认头像用户绑定后应自动同步为本地化第三方头像，实得 %s", linkedDef.AvatarURL)
	}

	// 3. 已有自定义头像用户绑定第三方：绝不覆盖原自定义头像
	customDataURL := "data:image/png;base64," + base64.StdEncoding.EncodeToString(pngA)
	customUser, err := authSvc.RegisterWithProfile("bob@example.com", "StrongPass@2026", "bob_custom", "鲍勃昵称", customDataURL)
	if err != nil {
		t.Fatalf("带自定义头像注册失败: %v", err)
	}
	origCustomAvatar := customUser.AvatarURL
	if !uuidLocalAvatarPattern.MatchString(origCustomAvatar) || customUser.DisplayName != "鲍勃昵称" {
		t.Fatalf("自定义头像或昵称未正确保存: avatar=%s display=%s", customUser.AvatarURL, customUser.DisplayName)
	}
	ghInfo2 := &provider.UserInfo{
		ProviderUserID: "gh_002",
		Name:           "BobGH",
		AvatarURL:      ts.URL + "/b.png",
	}
	linkedCustom, _, err := authSvc.LinkSocialIdentity(customUser.ID, "github", ghInfo2, "203.0.113.3", "test-ua", "dev-3")
	if err != nil {
		t.Fatalf("自定义头像用户绑定 GitHub 失败: %v", err)
	}
	if linkedCustom.AvatarURL != origCustomAvatar {
		t.Fatalf("绑定第三方不应覆盖已有自定义头像：期望 %s，实得 %s", origCustomAvatar, linkedCustom.AvatarURL)
	}

	// 4. 第三方注册新账号：默认同步第三方头像+昵称；显式选择 default 保留几何头像；选择 custom 保留自选头像
	tempToken1, err := authSvc.CreateTempSocialLogin("github", &provider.UserInfo{
		ProviderUserID: "gh_new_1",
		Name:           "CarolGH",
		AvatarURL:      ts.URL + "/a.png",
	})
	if err != nil {
		t.Fatalf("创建临时社交登录失败: %v", err)
	}
	tempRec, err := authSvc.GetTempSocialLogin(tempToken1)
	if err != nil || !uuidLocalAvatarPattern.MatchString(tempRec.ProviderAvatar) {
		t.Fatalf("临时会话中的头像也应已完成本地化: %+v err=%v", tempRec, err)
	}
	newSocialUser, _, err := authSvc.BindSocialToNewUserWithAvatar(tempToken1, "carol_new", "", "StrongPass@2026", "carol@example.com", "social", "", "203.0.113.4", "ua", "d4")
	if err != nil {
		t.Fatalf("第三方注册默认头像模式失败: %v", err)
	}
	if newSocialUser.DisplayName != "CarolGH" || newSocialUser.AvatarURL != tempRec.ProviderAvatar {
		t.Fatalf("第三方注册应自动填充昵称并使用本地化第三方头像: %+v", newSocialUser)
	}

	tempToken2, err := authSvc.CreateTempSocialLogin("github", &provider.UserInfo{
		ProviderUserID: "gh_new_2",
		Name:           "DaveGH",
		AvatarURL:      ts.URL + "/b.png",
	})
	if err != nil {
		t.Fatalf("创建临时社交登录 2 失败: %v", err)
	}
	newDefaultUser, _, err := authSvc.BindSocialToNewUserWithAvatar(tempToken2, "dave_new", "自定义昵称", "StrongPass@2026", "dave@example.com", "default", "", "203.0.113.5", "ua", "d5")
	if err != nil {
		t.Fatalf("第三方注册默认几何头像模式失败: %v", err)
	}
	if !strings.HasPrefix(newDefaultUser.AvatarURL, "/uploads/avatar_") {
		t.Fatalf("显式选择 default 时应保留默认几何头像，实得 %s", newDefaultUser.AvatarURL)
	}

	tempToken3, err := authSvc.CreateTempSocialLogin("github", &provider.UserInfo{
		ProviderUserID: "gh_new_3",
		Name:           "EveGH",
		AvatarURL:      ts.URL + "/b.png",
	})
	if err != nil {
		t.Fatalf("创建临时社交登录 3 失败: %v", err)
	}
	newCustomUser, _, err := authSvc.BindSocialToNewUserWithAvatar(tempToken3, "eve_new", "Eve", "StrongPass@2026", "eve@example.com", "custom", customDataURL, "203.0.113.6", "ua", "d6")
	if err != nil {
		t.Fatalf("第三方注册自定义头像模式失败: %v", err)
	}
	if !uuidLocalAvatarPattern.MatchString(newCustomUser.AvatarURL) {
		t.Fatalf("显式选择 custom 时应保存本地 UUID 头像，实得 %s", newCustomUser.AvatarURL)
	}
	if _, err := os.Stat(filepath.Join(uploadDir, filepath.Base(newCustomUser.AvatarURL))); err != nil {
		t.Fatalf("自定义头像文件未落盘: %v", err)
	}

	// 5. 普通注册传入非法 avatar_data 时应拒绝且不建用户
	if _, err := authSvc.RegisterWithProfile("bad@example.com", "StrongPass@2026", "bad_user", "", "data:image/png;base64,not_valid!!!"); err == nil {
		t.Fatal("非法头像数据应被拒绝注册")
	}
	var count int64
	db.Model(&database.User{}).Where("id = ? OR username = ?", uuid.Nil.String(), "bad_user").Count(&count)
	if count != 0 {
		t.Fatal("头像校验失败后不应写入用户记录")
	}
}
