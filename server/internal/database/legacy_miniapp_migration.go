package database

import (
	"log"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
)

// MigrateLegacyMiniAppCredentials 将 000020 时代应用上的单组小程序凭据字段
// （wechat_miniapp_app_id / _secret）幂等搬入 application_miniapps 子表（000021）：
// 应用旧字段非空且子表中尚无同 wx_app_id 条目时补一条（备注"默认"）。
// 旧列不清空，保留旧版二进制的回滚读路径；新代码只读子表。
// 放 Go 而非 SQL：uuid 与字符串拼接语法在 SQLite / MySQL 间不通用。
func MigrateLegacyMiniAppCredentials(db *gorm.DB) error {
	var apps []Application
	if err := db.Select("id", "wechat_miniapp_app_id", "wechat_miniapp_app_secret").
		Where("wechat_miniapp_app_id <> ''").Find(&apps).Error; err != nil {
		return err
	}
	for _, app := range apps {
		var count int64
		if err := db.Model(&ApplicationMiniapp{}).
			Where("app_id = ? AND wx_app_id = ?", app.ID, app.WechatMiniappAppID).
			Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			continue
		}
		now := time.Now()
		row := ApplicationMiniapp{
			ID:        uuid.NewString(),
			AppID:     app.ID,
			WxAppID:   app.WechatMiniappAppID,
			WxSecret:  app.WechatMiniappAppSecret,
			Remark:    "默认",
			CreatedAt: now,
			UpdatedAt: now,
		}
		if err := db.Create(&row).Error; err != nil {
			return err
		}
		log.Printf("[MIGRATE] 应用 %s 的旧单组小程序凭据已迁入子表 (wx_app_id=%s)", app.ID, app.WechatMiniappAppID)
	}
	return nil
}
