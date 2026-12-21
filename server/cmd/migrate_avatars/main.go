package main

import (
	"errors"
	"flag"
	"log"
	"os"
	"strings"

	"github.com/joho/godotenv"
	"gorm.io/gorm"
	"sso-server/internal/database"
	"sso-server/internal/service"
)

func main() {
	localizeExternal := flag.Bool("localize-external", false, "将存量外部 HTTP(S) 头像下载到本地，并将失效占位图重建为默认几何头像")
	flag.Parse()

	log.Println("=== 开始用户头像批量迁移与重刷工具 ===")

	if err := godotenv.Load(); err != nil {
		log.Println("未找到 .env 文件，使用系统环境变量或默认值")
	}

	dbPath := os.Getenv("DATABASE_PATH")
	if dbPath == "" {
		dbPath = "./data/sso.db"
	}
	log.Printf("正在连接数据库: %s\n", dbPath)

	db, err := database.New(dbPath)
	if err != nil {
		log.Fatalf("连接数据库失败: %v\n", err)
	}

	if *localizeExternal {
		runLocalizeExternal(db)
		return
	}

	runRefreshDefaults(db)
}

func runLocalizeExternal(db *gorm.DB) {
	urlCache := make(map[string]string)

	var users []database.User
	if err := db.Find(&users).Error; err != nil {
		log.Fatalf("查询用户失败: %v\n", err)
	}
	log.Printf("开始扫描 %d 个用户的外链头像...\n", len(users))

	savedCount := 0
	normalizedLocalCount := 0
	fallbackIdenticonCount := 0
	skippedUserCount := 0

	for _, user := range users {
		rawURL := strings.TrimSpace(user.AvatarURL)
		if !service.IsExternalHTTPURL(rawURL) {
			skippedUserCount++
			continue
		}

		// 若本身是指向本站且磁盘已存在的 /uploads/<file>，直接归一为相对路径
		if localPath, ok := service.ExtractLocalUploadPath(rawURL); ok {
			if err := db.Model(&user).Update("avatar_url", localPath).Error; err != nil {
				log.Printf("ERROR: 归一用户 %s 头像失败: %v\n", user.Username, err)
				continue
			}
			urlCache[rawURL] = localPath
			normalizedLocalCount++
			log.Printf("用户 %s (ID: %s) 本站绝对 URL 已归一为: %s\n", user.Username, user.ID, localPath)
			continue
		}

		if cached, ok := urlCache[rawURL]; ok && cached != "" {
			if err := db.Model(&user).Update("avatar_url", cached).Error; err != nil {
				log.Printf("ERROR: 更新用户 %s 缓存头像失败: %v\n", user.Username, err)
				continue
			}
			savedCount++
			log.Printf("用户 %s (ID: %s) 复用已本地化头像: %s\n", user.Username, user.ID, cached)
			continue
		}

		localPath, err := service.DownloadAndSaveRemoteAvatar(rawURL)
		if err != nil || localPath == "" {
			reason := "下载失败"
			if errors.Is(err, service.ErrAvatarPlaceholderImage) {
				reason = "命中微信失效占位灰图"
			}
			fallbackURL, genErr := service.GenerateIdenticon(user.ID, user.Username)
			if genErr != nil {
				log.Printf("ERROR: 用户 %s (ID: %s) %s，且生成默认头像失败: %v\n", user.Username, user.ID, reason, genErr)
				continue
			}
			if err := db.Model(&user).Update("avatar_url", fallbackURL).Error; err != nil {
				log.Printf("ERROR: 更新用户 %s 默认头像失败: %v\n", user.Username, err)
				continue
			}
			fallbackIdenticonCount++
			log.Printf("用户 %s (ID: %s) %s (%v)，已重建默认几何头像: %s\n", user.Username, user.ID, reason, err, fallbackURL)
			continue
		}

		if err := db.Model(&user).Update("avatar_url", localPath).Error; err != nil {
			log.Printf("ERROR: 更新用户 %s 本地化头像失败: %v\n", user.Username, err)
			continue
		}
		urlCache[rawURL] = localPath
		savedCount++
		log.Printf("用户 %s (ID: %s) 外链头像已抢救至本地: %s\n", user.Username, user.ID, localPath)
	}

	var identities []database.UserIdentity
	if err := db.Find(&identities).Error; err != nil {
		log.Fatalf("查询第三方身份记录失败: %v\n", err)
	}
	log.Printf("开始扫描 %d 条第三方身份记录的外链头像...\n", len(identities))

	identLocalizedCount := 0
	identNormalizedCount := 0
	identClearedCount := 0

	for _, ident := range identities {
		rawURL := strings.TrimSpace(ident.ProviderAvatar)
		if !service.IsExternalHTTPURL(rawURL) {
			continue
		}

		if cached, ok := urlCache[rawURL]; ok && cached != "" {
			if err := db.Model(&ident).Update("provider_avatar", cached).Error; err != nil {
				log.Printf("ERROR: 更新身份 %s 缓存头像失败: %v\n", ident.ID, err)
				continue
			}
			identLocalizedCount++
			continue
		}

		if localPath, ok := service.ExtractLocalUploadPath(rawURL); ok {
			if err := db.Model(&ident).Update("provider_avatar", localPath).Error; err != nil {
				log.Printf("ERROR: 归一身份 %s 头像失败: %v\n", ident.ID, err)
				continue
			}
			urlCache[rawURL] = localPath
			identNormalizedCount++
			continue
		}

		localPath, err := service.DownloadAndSaveRemoteAvatar(rawURL)
		if err != nil || localPath == "" {
			if err := db.Model(&ident).Update("provider_avatar", "").Error; err != nil {
				log.Printf("ERROR: 清理失效身份 %s 外链头像失败: %v\n", ident.ID, err)
				continue
			}
			identClearedCount++
			continue
		}
		if err := db.Model(&ident).Update("provider_avatar", localPath).Error; err != nil {
			log.Printf("ERROR: 更新身份 %s 本地化头像失败: %v\n", ident.ID, err)
			continue
		}
		urlCache[rawURL] = localPath
		identLocalizedCount++
	}

	log.Printf("=== 外链头像本地化迁移完成 ===\n")
	log.Printf("用户表：抢救到本地=%d，本站归一=%d，失效重建默认头像=%d，无需处理=%d\n",
		savedCount, normalizedLocalCount, fallbackIdenticonCount, skippedUserCount)
	log.Printf("身份表：本地化=%d，本站归一=%d，失效清空=%d\n",
		identLocalizedCount, identNormalizedCount, identClearedCount)

	if files, err := os.ReadDir("./data/uploads"); err == nil {
		log.Printf("当前本地上传目录文件总数: %d\n", len(files))
	}
}

func runRefreshDefaults(db *gorm.DB) {
	var users []database.User
	if err := db.Find(&users).Error; err != nil {
		log.Fatalf("查询用户失败: %v\n", err)
	}
	log.Printf("查询到总计 %d 个用户，开始进行默认头像检查...\n", len(users))

	updatedCount := 0
	skippedCount := 0

	for _, user := range users {
		if !service.IsDefaultAvatarURL(user.AvatarURL) {
			log.Printf("用户 %s (ID: %s) 已设置自定义头像: %s，已跳过。\n", user.Username, user.ID, user.AvatarURL)
			skippedCount++
			continue
		}

		newAvatarURL, err := service.GenerateIdenticon(user.ID, user.Username)
		if err != nil {
			log.Printf("ERROR: 为用户 %s (ID: %s) 生成头像失败: %v\n", user.Username, user.ID, err)
			continue
		}

		if user.AvatarURL != newAvatarURL {
			if err := db.Model(&user).Update("avatar_url", newAvatarURL).Error; err != nil {
				log.Printf("ERROR: 更新用户 %s (ID: %s) 数据库头像链接失败: %v\n", user.Username, user.ID, err)
				continue
			}
			log.Printf("用户 %s (ID: %s) 头像链接更新为: %s\n", user.Username, user.ID, newAvatarURL)
		} else {
			log.Printf("用户 %s (ID: %s) 默认头像物理文件已覆盖并热刷新为几何人脸 PNG。\n", user.Username, user.ID)
		}
		updatedCount++
	}

	log.Printf("=== 头像迁移完成！重刷/更新用户: %d，跳过自定义头像用户: %d ===\n", updatedCount, skippedCount)

	uploadDir := "./data/uploads"
	if files, err := os.ReadDir(uploadDir); err == nil {
		log.Printf("当前已保存头像文件数量 (路径 %s): %d\n", uploadDir, len(files))
	}
}
