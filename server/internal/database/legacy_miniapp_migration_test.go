package database

import (
	"testing"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func newMigrationTestDB(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open("file::memory:?cache=shared"), &gorm.Config{
		Logger: logger.Discard,
	})
	if err != nil {
		t.Fatalf("打开测试数据库失败: %v", err)
	}
	if err := db.AutoMigrate(&Application{}, &ApplicationMiniapp{}); err != nil {
		t.Fatalf("迁移失败: %v", err)
	}
	t.Cleanup(func() {
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})
	return db
}

func TestMigrateLegacyMiniAppCredentials(t *testing.T) {
	db := newMigrationTestDB(t)

	// 一个带旧单组凭据的应用 + 一个未配置的应用
	if err := db.Create(&Application{
		ID: "app_legacy", ClientID: "client_legacy", Name: "旧凭据应用",
		WechatMiniappAppID: "wx1111111111111111", WechatMiniappAppSecret: "ENC:fakecipher",
	}).Error; err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}
	if err := db.Create(&Application{ID: "app_empty", ClientID: "client_empty", Name: "空应用"}).Error; err != nil {
		t.Fatalf("创建应用失败: %v", err)
	}

	if err := MigrateLegacyMiniAppCredentials(db); err != nil {
		t.Fatalf("迁移失败: %v", err)
	}

	var rows []ApplicationMiniapp
	db.Where("app_id = ?", "app_legacy").Find(&rows)
	if len(rows) != 1 {
		t.Fatalf("期望迁入 1 条，实际 %d", len(rows))
	}
	if rows[0].WxAppID != "wx1111111111111111" || rows[0].WxSecret != "ENC:fakecipher" || rows[0].Remark != "默认" {
		t.Errorf("迁入内容错误: %+v", rows[0])
	}

	// 幂等：再跑一次不产生重复条目
	if err := MigrateLegacyMiniAppCredentials(db); err != nil {
		t.Fatalf("二次迁移失败: %v", err)
	}
	var count int64
	db.Model(&ApplicationMiniapp{}).Count(&count)
	if count != 1 {
		t.Errorf("二次迁移后期望仍为 1 条，实际 %d", count)
	}
}
