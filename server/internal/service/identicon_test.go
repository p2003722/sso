package service

import (
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestGenerateIdenticon(t *testing.T) {
	// GenerateIdenticon 使用相对路径 ./data/uploads 落盘，
	// 切换到临时目录执行，避免在源码树内留下测试副产物。
	t.Chdir(t.TempDir())

	// 测试用例 1：测试默认的单头像生成
	userID := "test-user-uuid"
	seed := "test_username"

	targetPath := filepath.Join("./data/uploads", "avatar_"+userID+".png")
	_ = os.Remove(targetPath)

	url, err := GenerateIdenticon(userID, seed)
	if err != nil {
		t.Fatalf("生成头像失败: %v", err)
	}

	expectedURL := "/uploads/avatar_" + userID + ".png"
	if url != expectedURL {
		t.Errorf("期望返回 URL %q，实际得到 %q", expectedURL, url)
	}

	if _, err := os.Stat(targetPath); os.IsNotExist(err) {
		t.Errorf("文件未找到: %s", targetPath)
	}

	// 测试用例 2：一次性生成 8 张不同种子的测试头像 (更换种子为 review_v2 批次，呈现全新生成的色差与款式)
	// 文件名对应为 avatar_style_test_0.png ~ avatar_style_test_7.png
	for idx := 0; idx < 8; idx++ {
		targetStyle := idx % 4
		var testSeed string
		var attempt int
		var styleIdx int
		var paletteIdx int

		// 碰撞寻找符合指定 style 的种子
		for {
			testSeed = fmt.Sprintf("salt_style_seed_review_v4_%d_try_%d", idx, attempt)
			hash := sha256.Sum256([]byte(testSeed))
			styleIdx = int(hash[0]) % 4
			paletteIdx = int(hash[1]) % 8
			if styleIdx == targetStyle {
				break
			}
			attempt++
		}

		fileName := filepath.Join("./data/uploads", fmt.Sprintf("avatar_style_test_%d.png", idx))
		_ = os.Remove(fileName)

		// 调用生成
		_, err := GenerateIdenticon(fmt.Sprintf("style_test_%d", idx), testSeed)
		if err != nil {
			t.Fatalf("生成第 %d 张测试头像失败: %v", idx, err)
		}
		t.Logf("成功生成第 %d 张全新盐系测试头像 (风格模板 %d, 基础调色板 %d, 尝试次数 %d)", idx, styleIdx, paletteIdx, attempt)
	}
}
