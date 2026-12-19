package service

import (
	"os"
	"testing"
	"time"

	"sso-server/internal/database"

	"github.com/glebarez/sqlite"
	"github.com/google/uuid"
	"gorm.io/gorm"
)

// TestUserActiveAnd2FA 解耦测试
func TestUserActiveAnd2FA(t *testing.T) {
	// 1. 初始化测试数据库（使用临时 SQLite 文件以确保完全隔离）
	dbFile := "./test_sso_active_2fa.db"
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("无法开启测试数据库: %v", err)
	}
	defer func() {
		sqlDB, _ := db.DB()
		if sqlDB != nil {
			sqlDB.Close()
		}
		os.Remove(dbFile)
	}()

	// 执行表迁移
	err = db.AutoMigrate(&database.User{}, &database.Session{}, &database.AuditLog{})
	if err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	// 2. 初始化相关服务
	userService := NewUserService(db, nil)
	ipService := NewIPService("", "")
	authService := NewAuthService(db, 24*time.Hour, ipService)

	// 3. 创建测试用户
	userID1 := uuid.New().String()
	testUser1 := &database.User{
		ID:                   userID1,
		Username:             "active_user1",
		Email:                "user1@sso.local",
		TwoFactorEnabled:     true,
		TwoFactorSecret:      "SOME_SECRET_KEY",
		TwoFactorBackupCodes: `["code1","code2"]`,
		IsActive:             true,
	}
	if err := db.Create(testUser1).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	// 4. 测试活跃时间查询逻辑
	// A. 没有任何记录时的空活跃时间
	times, err := userService.GetLastActiveTimes([]string{userID1})
	if err != nil {
		t.Errorf("查询活跃时间失败: %v", err)
	}
	if len(times) != 0 {
		t.Errorf("断言失败：在没有任何会话或日志时，活跃时间映射应当为空")
	}

	// B. 仅有 audit_logs 审计日志时的活跃时间
	logTime := time.Now().Add(-10 * time.Minute).Truncate(time.Second)
	auditLog := &database.AuditLog{
		ID:        uuid.New().String(),
		UserID:    userID1,
		Action:    "login",
		CreatedAt: logTime,
	}
	if err := db.Create(auditLog).Error; err != nil {
		t.Fatalf("创建测试审计日志失败: %v", err)
	}
	times, err = userService.GetLastActiveTimes([]string{userID1})
	if err != nil {
		t.Errorf("查询活跃时间失败: %v", err)
	}
	if t1, exists := times[userID1]; !exists || !t1.Equal(logTime) {
		t.Errorf("断言失败：当只有审计日志时，活跃时间 (%v) 应当与审计日志时间 (%v) 一致", t1, logTime)
	}

	// C. 同时存在 sessions 活跃时间与审计日志时间（session 的时间更晚）
	sessTime := time.Now().Add(-5 * time.Minute).Truncate(time.Second)
	session := &database.Session{
		ID:           uuid.New().String(),
		UserID:       userID1,
		LastActiveAt: sessTime,
		CreatedAt:    time.Now().Add(-1 * time.Hour),
		ExpiresAt:    time.Now().Add(24 * time.Hour),
	}
	if err := db.Create(session).Error; err != nil {
		t.Fatalf("创建测试会话失败: %v", err)
	}
	times, err = userService.GetLastActiveTimes([]string{userID1})
	if err != nil {
		t.Errorf("查询活跃时间失败: %v", err)
	}
	if t2, exists := times[userID1]; !exists || !t2.Equal(sessTime) {
		t.Errorf("断言失败：当 Session 活跃时间更晚时，活跃时间 (%v) 应当更新为 Session 时间 (%v)", t2, sessTime)
	}

	// D. 审计日志新增了更晚的记录，期望活跃时间采用审计日志的时间（最新最晚者）
	newerLogTime := time.Now().Truncate(time.Second)
	auditLogNew := &database.AuditLog{
		ID:        uuid.New().String(),
		UserID:    userID1,
		Action:    "update_profile",
		CreatedAt: newerLogTime,
	}
	if err := db.Create(auditLogNew).Error; err != nil {
		t.Fatalf("创建测试最新审计日志失败: %v", err)
	}
	times, err = userService.GetLastActiveTimes([]string{userID1})
	if err != nil {
		t.Errorf("查询活跃时间失败: %v", err)
	}
	if t3, exists := times[userID1]; !exists || !t3.Equal(newerLogTime) {
		t.Errorf("断言失败：当审计日志产生更晚的时间时，活跃时间 (%v) 应当取审计日志的最新时间 (%v)", t3, newerLogTime)
	}

	// 5. 测试 2FA 禁用与 TOTP 解绑的独立性
	// A. 管理员禁用两步验证：两步验证开关关闭，但 TOTP 密钥及备份码不应被清除
	err = authService.AdminDisableTwoFactor(userID1)
	if err != nil {
		t.Errorf("管理员禁用两步验证失败: %v", err)
	}
	var uUpdated database.User
	if err := db.First(&uUpdated, "id = ?", userID1).Error; err != nil {
		t.Fatalf("获取更新后用户失败: %v", err)
	}
	if uUpdated.TwoFactorEnabled {
		t.Errorf("断言失败：禁用两步验证后，TwoFactorEnabled 必须为 false")
	}
	if uUpdated.TwoFactorSecret != "SOME_SECRET_KEY" || uUpdated.TwoFactorBackupCodes != `["code1","code2"]` {
		t.Errorf("断言失败：禁用两步验证时，TOTP 密钥与备份码必须予以保留，不能删除")
	}

	// B. 解绑 TOTP：TOTP 密钥及备份码被清除，两步验证开关（即便之前为开启，这里测试其为 false 不被改变；或者将其置为 true 进行解绑测试，保证不受影响）
	// 先将 2FA 设为启用状态
	if err := db.Model(&uUpdated).Update("two_factor_enabled", true).Error; err != nil {
		t.Fatalf("重置两步验证启用状态失败: %v", err)
	}
	_, err = userService.UnbindTOTP(userID1)
	if err != nil {
		t.Errorf("解绑 TOTP 失败: %v", err)
	}
	if err := db.First(&uUpdated, "id = ?", userID1).Error; err != nil {
		t.Fatalf("再次获取更新后用户失败: %v", err)
	}
	if uUpdated.TwoFactorSecret != "" || uUpdated.TwoFactorBackupCodes != "" {
		t.Errorf("断言失败：解绑 TOTP 后，TwoFactorSecret 和 TwoFactorBackupCodes 应当已被清空")
	}
	if !uUpdated.TwoFactorEnabled {
		t.Errorf("断言失败：解绑 TOTP 应该与 2FA 开关解耦，不应对其强制重置为 false")
	}
}

// TestIsCommonDeviceAndLocation_IntranetIP 验证内网地址默认可信
func TestIsCommonDeviceAndLocation_IntranetIP(t *testing.T) {
	dbFile := "./test_sso_intranet_ip.db"
	db, err := gorm.Open(sqlite.Open(dbFile), &gorm.Config{})
	if err != nil {
		t.Fatalf("无法开启测试数据库: %v", err)
	}
	defer func() {
		sqlDB, _ := db.DB()
		if sqlDB != nil {
			sqlDB.Close()
		}
		os.Remove(dbFile)
	}()

	err = db.AutoMigrate(&database.User{}, &database.AuditLog{})
	if err != nil {
		t.Fatalf("自动迁移失败: %v", err)
	}

	ipService := NewIPService("", "")
	authService := NewAuthService(db, 24*time.Hour, ipService)

	userID := uuid.New().String()
	testUser := &database.User{
		ID:       userID,
		Username: "intranet_user",
		IsActive: true,
	}
	if err := db.Create(testUser).Error; err != nil {
		t.Fatalf("创建测试用户失败: %v", err)
	}

	// 插入异地（非内网）的历史成功登录审计日志，以避免 len(logs) == 0 直接返回 true 的空冷启动分支
	// 这样可以确保它走入真正的设备和位置判断分支
	for i := 0; i < 5; i++ {
		log := &database.AuditLog{
			ID:        uuid.New().String(),
			UserID:    userID,
			Action:    "login",
			Location:  "北京市", // 假设之前是在北京市（公网）
			Metadata:  `{"device_id": "other_device"}`,
			CreatedAt: time.Now().Add(-1 * time.Hour),
		}
		if err := db.Create(log).Error; err != nil {
			t.Fatalf("创建历史审计日志失败: %v", err)
		}
	}

	// 1. 如果当前登录 IP 是内网 IP，比如 10.0.1.5，预期直接返回 true (不管设备ID是否匹配，也不管历史次数)
	isCommon1 := authService.IsCommonDeviceAndLocation(userID, "10.0.1.5", "Mozilla/Test", "new_device")
	if !isCommon1 {
		t.Errorf("断言失败：内网 IP 10.0.1.5 应该被直接判定为可信，无需满足登录次数 and 常驻位置限制")
	}

	// 2. 另外一个内网 IP 192.168.1.100，预期直接返回 true
	isCommon2 := authService.IsCommonDeviceAndLocation(userID, "192.168.1.100", "Mozilla/Test", "new_device")
	if !isCommon2 {
		t.Errorf("断言失败：内网 IP 192.168.1.100 应该被直接判定为可信")
	}

	// 3. 另外一个内网 IP 172.16.50.2，预期直接返回 true
	isCommon3 := authService.IsCommonDeviceAndLocation(userID, "172.16.50.2", "Mozilla/Test", "new_device")
	if !isCommon3 {
		t.Errorf("断言失败：内网 IP 172.16.50.2 应该被直接判定为可信")
	}

	// 4. 回环地址 127.0.0.1，预期直接返回 true
	isCommon4 := authService.IsCommonDeviceAndLocation(userID, "127.0.0.1", "Mozilla/Test", "new_device")
	if !isCommon4 {
		t.Errorf("断言失败：回环地址 127.0.0.1 应该被直接判定为可信")
	}

	// 5. 如果是外网 IP，且之前没有在这个 IP/这个设备登录过足够次数，应当返回 false
	isCommonOuter := authService.IsCommonDeviceAndLocation(userID, "8.8.8.8", "Mozilla/Test", "new_device")
	if isCommonOuter {
		t.Errorf("断言失败：未授权且次数不足的外网 IP 8.8.8.8 应当返回 false")
	}
}
