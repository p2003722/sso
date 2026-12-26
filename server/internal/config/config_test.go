package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadServerHostDefaults(t *testing.T) {
	origDir, err := os.Getwd()
	if err != nil {
		t.Fatalf("获取当前工作目录失败: %v", err)
	}
	t.Cleanup(func() {
		if chdirErr := os.Chdir(origDir); chdirErr != nil {
			t.Errorf("恢复工作目录失败: %v", chdirErr)
		}
	})

	cases := []struct {
		name     string
		appEnv   string
		host     string
		signKey  string
		encKey   string
		wantHost string
	}{
		{
			name:     "开发环境未指定时默认绑定本机回环地址",
			appEnv:   "development",
			host:     "",
			wantHost: "127.0.0.1",
		},
		{
			name:     "生产环境未指定时保持全网卡监听",
			appEnv:   "production",
			host:     "",
			signKey:  "test-prod-sign-key",
			encKey:   "test-prod-encryption-key",
			wantHost: "",
		},
		{
			name:     "开发环境显式指定时优先采用配置值",
			appEnv:   "development",
			host:     "0.0.0.0",
			wantHost: "0.0.0.0",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tmpDir := t.TempDir()
			if err := os.Chdir(tmpDir); err != nil {
				t.Fatalf("切换临时目录失败: %v", err)
			}
			// LIFO 清理顺序：先切回原目录，再让 t.TempDir 删除临时目录（Windows 不允许删除当前工作目录）
			t.Cleanup(func() {
				if chdirErr := os.Chdir(origDir); chdirErr != nil {
					t.Errorf("恢复工作目录失败: %v", chdirErr)
				}
			})

			t.Setenv("APP_ENV", tc.appEnv)
			t.Setenv("SERVER_HOST", tc.host)
			t.Setenv("SERVER_PORT", "8080")
			t.Setenv("SSO_SIGN_KEY", tc.signKey)
			t.Setenv("ENCRYPTION_KEY", tc.encKey)
			t.Setenv("RSA_PRIVATE_KEY_PATH", filepath.Join(tmpDir, "jwt_rsa.pem"))
			t.Setenv("ADMIN_DEFAULT_PASSWORD", "admin123456")

			cfg, err := Load()
			if err != nil {
				t.Fatalf("加载配置失败: %v", err)
			}
			if cfg.ServerHost != tc.wantHost {
				t.Fatalf("期望 ServerHost=%q，实际为 %q", tc.wantHost, cfg.ServerHost)
			}
		})
	}
}
