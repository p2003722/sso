package service

import (
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
)

func setupAdminResetCodeTestEnv(t *testing.T) (*AuthService, *gorm.DB) {
	t.Helper()

	dbFile := filepath.Join(t.TempDir(), "test_admin_reset_code.db")
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("开启测试数据库失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, _ := db.DB(); sqlDB != nil {
			sqlDB.Close()
		}
	})

	if err := db.AutoMigrate(
		&database.User{},
		&database.Session{},
		&database.RefreshToken{},
		&database.PasswordResetToken{},
		&database.PasswordHistory{},
		&database.AuditLog{},
		&database.SystemSetting{},
	); err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	return NewAuthService(db, time.Hour, NewIPService("", "")), db
}

func seedResetCodeUser(t *testing.T, db *gorm.DB, username string, active bool) *database.User {
	t.Helper()

	oldHash, err := bcrypt.GenerateFromPassword([]byte("OldPass@2026"), bcrypt.MinCost)
	if err != nil {
		t.Fatalf("生成初始密码哈希失败: %v", err)
	}
	lockedUntil := time.Now().Add(15 * time.Minute)
	user := &database.User{
		ID:                          uuid.New().String(),
		Username:                    username,
		Email:                       username + "@sso.local",
		PasswordHash:                string(oldHash),
		DisplayName:                 username,
		Role:                        "user",
		IsActive:                    active,
		FailedLoginAttempts:         5,
		LockedUntil:                 &lockedUntil,
		PasswordResetTempToken:      "stale-temp-token",
	}
	if err := db.Create(user).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}
	if !active {
		if err := db.Model(user).Update("is_active", false).Error; err != nil {
			t.Fatalf("更新测试用户禁用状态失败: %v", err)
		}
		user.IsActive = false
	}
	return user
}

// TestAdminPasswordResetCode_GenerateAndConsume 验证生成格式、域隔离存储、宽容格式核销、解锁及清退全部旧会话。
func TestAdminPasswordResetCode_GenerateAndConsume(t *testing.T) {
	authSvc, db := setupAdminResetCodeTestEnv(t)
	user := seedResetCodeUser(t, db, "alice", true)

	// 预先存入一条历史会话，重设密码后应被自动清理
	sess := &database.Session{
		ID:        uuid.New().String(),
		UserID:    user.ID,
		TokenHash: hashToken("sess-1"),
		ExpiresAt: time.Now().Add(time.Hour),
	}
	if err := db.Create(sess).Error; err != nil {
		t.Fatalf("创建测试会话失败: %v", err)
	}

	code, expiresAt, err := authSvc.GenerateAdminPasswordResetCode(user.ID, 30*time.Minute)
	if err != nil {
		t.Fatalf("生成管理员重置码失败: %v", err)
	}
	if !regexp.MustCompile(`^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}(-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}){3}$`).MatchString(code) {
		t.Fatalf("生成的重置码格式不符合 4×4 无歧义字符规范: %s", code)
	}
	if time.Until(expiresAt) < 29*time.Minute {
		t.Fatalf("重置码过期时间异常: %v", expiresAt)
	}

	// 数据库仅存储域隔离哈希，绝不存储明文
	var record database.PasswordResetToken
	if err := db.Where("user_id = ? AND used = ?", user.ID, false).First(&record).Error; err != nil {
		t.Fatalf("查询重置凭证记录失败: %v", err)
	}
	cleanUpper := strings.ReplaceAll(code, "-", "")
	if strings.Contains(record.TokenHash, cleanUpper) || strings.Contains(record.TokenHash, code) {
		t.Fatalf("数据库中不应存储重置码明文")
	}

	// 域隔离：普通自助找回流程无法直接消费管理员重置码
	if err := authSvc.ResetPassword(code, "NewPass@2026!", ""); err == nil {
		t.Fatal("管理员重置码不应被普通 ResetPassword 令牌流程消费")
	}

	// 用户输入带首尾空格、小写且去掉连字符的重置码及对应用户名应能成功重置密码
	inputVariant := "  " + strings.ToLower(cleanUpper) + "\t"
	uid, err := authSvc.ResetPasswordWithAdminCode(user.Username, inputVariant, "NewPass@2026!")
	if err != nil {
		t.Fatalf("凭管理员重置码重置密码失败: %v", err)
	}
	if uid != user.ID {
		t.Fatalf("返回的用户 ID 不匹配，期望 %s，实为 %s", user.ID, uid)
	}

	// 验证新密码生效、锁定解除、临时找回字段清理
	var reloaded database.User
	if err := db.First(&reloaded, "id = ?", user.ID).Error; err != nil {
		t.Fatalf("重新查询用户失败: %v", err)
	}
	if err := bcrypt.CompareHashAndPassword([]byte(reloaded.PasswordHash), []byte("NewPass@2026!")); err != nil {
		t.Fatalf("新密码 bcrypt 校验失败: %v", err)
	}
	if reloaded.FailedLoginAttempts != 0 || reloaded.LockedUntil != nil || reloaded.PasswordResetTempToken != "" {
		t.Fatalf("重置后未正确清理锁定或临时找回字段: %+v", reloaded)
	}

	// 验证既有会话已全部销毁
	var activeSessCount int64
	db.Model(&database.Session{}).Where("user_id = ?", user.ID).Count(&activeSessCount)
	if activeSessCount != 0 {
		t.Fatalf("重设密码后应下线用户所有旧会话，当前剩余 %d 条", activeSessCount)
	}

	// 验证一次性消费：再次使用同一重置码必须失败
	if _, err := authSvc.ResetPasswordWithAdminCode(user.Username, code, "AnotherPass@2026!"); err == nil {
		t.Fatal("已使用过的重置码不应允许二次消费")
	}
}

// TestAdminPasswordResetCode_RegenerateAndExpiry 验证重新生成作废旧码及过期校验。
func TestAdminPasswordResetCode_RegenerateAndExpiry(t *testing.T) {
	authSvc, db := setupAdminResetCodeTestEnv(t)
	user := seedResetCodeUser(t, db, "bob", true)

	firstCode, _, err := authSvc.GenerateAdminPasswordResetCode(user.ID, 30*time.Minute)
	if err != nil {
		t.Fatalf("首次生成重置码失败: %v", err)
	}
	secondCode, _, err := authSvc.GenerateAdminPasswordResetCode(user.ID, 30*time.Minute)
	if err != nil {
		t.Fatalf("再次生成重置码失败: %v", err)
	}
	if firstCode == secondCode {
		t.Fatal("连续生成的重置码不应相同")
	}

	// 旧码已被作废
	if _, err := authSvc.ResetPasswordWithAdminCode(user.Username, firstCode, "NewPass@2026!"); err == nil {
		t.Fatal("重新生成后旧重置码应已自动作废")
	}

	// 将最新记录强制设为已过期，验证拒绝消费
	if err := db.Model(&database.PasswordResetToken{}).
		Where("user_id = ? AND used = ?", user.ID, false).
		Update("expires_at", time.Now().Add(-time.Minute)).Error; err != nil {
		t.Fatalf("更新过期时间失败: %v", err)
	}
	if _, err := authSvc.ResetPasswordWithAdminCode(user.Username, secondCode, "NewPass@2026!"); err == nil {
		t.Fatal("已过期的重置码不应允许使用")
	}
}

// TestAdminPasswordResetCode_HistoryAndStatusGuards 验证历史密码不误消耗重置码以及禁用/注销用户拦截。
func TestAdminPasswordResetCode_HistoryAndStatusGuards(t *testing.T) {
	authSvc, db := setupAdminResetCodeTestEnv(t)
	user := seedResetCodeUser(t, db, "carol", true)
	authSvc.SavePasswordHistory(user.ID, user.PasswordHash)

	code, _, err := authSvc.GenerateAdminPasswordResetCode(user.ID, 30*time.Minute)
	if err != nil {
		t.Fatalf("生成重置码失败: %v", err)
	}

	// 尝试重设为刚使用过的旧密码，应报错但不消耗该重置码
	if _, err := authSvc.ResetPasswordWithAdminCode(user.Username, code, "OldPass@2026"); err == nil {
		t.Fatal("命中历史密码时应拒绝重置")
	}
	if _, err := authSvc.ResetPasswordWithAdminCode(user.Username, code, "BrandNew@2026!"); err != nil {
		t.Fatalf("历史密码校验失败后换用新强密码应能成功使用原重置码，实错: %v", err)
	}

	// 禁用用户无法生成重置码
	disabledUser := seedResetCodeUser(t, db, "disabled_u", false)
	if _, _, err := authSvc.GenerateAdminPasswordResetCode(disabledUser.ID, 30*time.Minute); err == nil {
		t.Fatal("已禁用用户不应允许生成重置码")
	}

	// 注销冷静期用户无法生成重置码
	delTime := time.Now().Add(7 * 24 * time.Hour)
	deletingUser := seedResetCodeUser(t, db, "deleting_u", true)
	db.Model(deletingUser).Update("deletion_scheduled_at", &delTime)
	if _, _, err := authSvc.GenerateAdminPasswordResetCode(deletingUser.ID, 30*time.Minute); err == nil {
		t.Fatal("注销冷静期用户不应允许生成重置码")
	}

	// 过期时长越界拦截
	if _, _, err := authSvc.GenerateAdminPasswordResetCode(user.ID, 2*time.Minute); err == nil {
		t.Fatal("低于 5 分钟的有效期应被拒绝")
	}
	if _, _, err := authSvc.GenerateAdminPasswordResetCode(user.ID, 48*time.Hour); err == nil {
		t.Fatal("超过 24 小时的有效期应被拒绝")
	}
}

// TestAdminPasswordResetCode_AccountOwnershipVerification 验证账号归属核验、防枚举统一错误及连续 5 次输错自动作废。
func TestAdminPasswordResetCode_AccountOwnershipVerification(t *testing.T) {
	authSvc, db := setupAdminResetCodeTestEnv(t)

	// 1. 仅设用户名、未绑定邮箱和手机号的账号
	userOnlyName := seedResetCodeUser(t, db, "dave_only", true)
	db.Model(userOnlyName).Updates(map[string]interface{}{
		"email":        "",
		"phone":        "",
		"display_name": "Dave Display",
	})
	code1, _, err := authSvc.GenerateAdminPasswordResetCode(userOnlyName.ID, 30*time.Minute)
	if err != nil {
		t.Fatalf("为仅用户名账号生成重置码失败: %v", err)
	}

	// 空标识、他人用户名、昵称均必须拒绝
	if _, err := authSvc.ResetPasswordWithAdminCode("   ", code1, "NewPass@2026!"); err == nil {
		t.Fatal("未输入账号归属信息时应拒绝重置")
	}
	_, errWrongOwner := authSvc.ResetPasswordWithAdminCode("someone_else", code1, "NewPass@2026!")
	_, errInvalidCode := authSvc.ResetPasswordWithAdminCode("dave_only", "AAAA-BBBB-CCCC-DDDD", "NewPass@2026!")
	if errWrongOwner == nil || errInvalidCode == nil || errWrongOwner.Error() != errInvalidCode.Error() {
		t.Fatalf("归属不匹配与重置码无效应返回统一错误信息防枚举，得到 %v / %v", errWrongOwner, errInvalidCode)
	}
	if _, err := authSvc.ResetPasswordWithAdminCode("Dave Display", code1, "NewPass@2026!"); err == nil {
		t.Fatal("不应允许仅凭昵称通过账号归属核验")
	}

	// 大小写不敏感且带首尾空格的正确用户名可通过并完成重置
	if _, err := authSvc.ResetPasswordWithAdminCode("  DAVE_ONLY  ", code1, "NewPass@2026!"); err != nil {
		t.Fatalf("输入正确用户名（忽略大小写和空格）应成功重置，实错: %v", err)
	}

	// 2. 绑定了邮箱与手机号的账号：邮箱（忽略大小写）与手机号均可确认归属
	userBound := seedResetCodeUser(t, db, "erin_bound", true)
	db.Model(userBound).Updates(map[string]interface{}{
		"email": "erin@example.com",
		"phone": "13800008888",
	})
	codeEmail, _, err := authSvc.GenerateAdminPasswordResetCode(userBound.ID, 30*time.Minute)
	if err != nil {
		t.Fatalf("生成邮箱验证测试重置码失败: %v", err)
	}
	if _, err := authSvc.ResetPasswordWithAdminCode("ERIN@EXAMPLE.COM", codeEmail, "NewEmailPass@2026!"); err != nil {
		t.Fatalf("输入正确绑定邮箱（忽略大小写）应成功重置，实错: %v", err)
	}

	codePhone, _, err := authSvc.GenerateAdminPasswordResetCode(userBound.ID, 30*time.Minute)
	if err != nil {
		t.Fatalf("生成手机验证测试重置码失败: %v", err)
	}
	if _, err := authSvc.ResetPasswordWithAdminCode("13800008888", codePhone, "NewPhonePass@2026!"); err != nil {
		t.Fatalf("输入正确绑定手机号应成功重置，实错: %v", err)
	}

	// 3. 同一重置码连续输错 5 次账号归属后自动作废，第 6 次即便输入正确用户名也失败
	codeBrute, _, err := authSvc.GenerateAdminPasswordResetCode(userBound.ID, 30*time.Minute)
	if err != nil {
		t.Fatalf("生成防爆破测试重置码失败: %v", err)
	}
	for i := 0; i < adminResetCodeMaxAccountFails; i++ {
		if _, err := authSvc.ResetPasswordWithAdminCode("wrong_user", codeBrute, "NewPass@2026!"); err == nil {
			t.Fatalf("第 %d 次错误归属不应通过", i+1)
		}
	}
	if _, err := authSvc.ResetPasswordWithAdminCode("erin_bound", codeBrute, "FinalPass@2026!"); err == nil {
		t.Fatal("连续 5 次输错归属后重置码应已自动作废，不允许再使用")
	}
}
