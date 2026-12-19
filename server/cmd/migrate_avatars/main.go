package main

import (
	"log"
	"os"
	"strings"

	"github.com/joho/godotenv"
	"sso-server/internal/database"
	"sso-server/internal/service"
)

func main() {
	log.Println("=== 开始用户头像批量迁移与重刷工具 ===")

	// 1. 加载环境变量
	if err := godotenv.Load(); err != nil {
		log.Println("未找到 .env 文件，使用系统环境变量或默认值")
	}

	dbPath := os.Getenv("DATABASE_PATH")
	if dbPath == "" {
		dbPath = "./data/sso.db"
	}
	log.Printf("正在连接数据库: %s\n", dbPath)

	// 2. 连接数据库
	db, err := database.New(dbPath)
	if err != nil {
		log.Fatalf("连接数据库失败: %v\n", err)
	}

	// 3. 获取所有用户
	var users []database.User
	if err := db.Find(&users).Error; err != nil {
		log.Fatalf("查询用户失败: %v\n", err)
	}
	log.Printf("查询到总计 %d 个用户，开始进行头像检查...\n", len(users))

	updatedCount := 0
	skippedCount := 0

	for _, user := range users {
		// 判定规则：
		// 1. 头像为空
		// 2. 头像是系统默认分配的 identicon 头像（匹配 /uploads/avatar_ 前缀）
		isDefaultAvatar := user.AvatarURL == "" || strings.HasPrefix(user.AvatarURL, "/uploads/avatar_")

		if !isDefaultAvatar {
			log.Printf("用户 %s (ID: %s) 已设置自定义头像: %s，已跳过。\n", user.Username, user.ID, user.AvatarURL)
			skippedCount++
			continue
		}

		// 重新调用最新版 GenerateIdenticon 为其生成平滑抗锯齿的 Boring Avatars (几何抽象人脸) PNG
		newAvatarURL, err := service.GenerateIdenticon(user.ID, user.Username)
		if err != nil {
			log.Printf("ERROR: 为用户 %s (ID: %s) 生成头像失败: %v\n", user.Username, user.ID, err)
			continue
		}

		// 如果原 avatar_url 为空，或者我们需要在数据库显式修正 avatar_url 地址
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

	// 确认最终本地的物理文件结构
	uploadDir := "./data/uploads"
	files, err := os.ReadDir(uploadDir)
	if err == nil {
		log.Printf("当前已保存头像文件数量 (路径 %s): %d\n", uploadDir, len(files))
	}
}
