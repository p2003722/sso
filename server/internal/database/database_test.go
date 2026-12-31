package database

import (
	"context"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestNewSQLiteAppliesPerConnectionPragmasAndHandlesConcurrency(t *testing.T) {
	dbPath := filepath.Join(t.TempDir(), "sso_pragma.db")
	gdb, err := New(dbPath)
	if err != nil {
		t.Fatalf("打开 SQLite 失败: %v", err)
	}
	sqlDB, err := GetSQLDB(gdb)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	if err := gdb.AutoMigrate(&SystemSetting{}); err != nil {
		t.Fatalf("迁移 SystemSetting 失败: %v", err)
	}

	// 1. 并发获取 6 条独立连接，校验每条连接的 busy_timeout / foreign_keys / journal_mode
	const connCount = 6
	conns := make([]interface{ Close() error }, 0, connCount)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for i := 0; i < connCount; i++ {
		conn, err := sqlDB.Conn(ctx)
		if err != nil {
			t.Fatalf("获取第 %d 条连接失败: %v", i, err)
		}
		conns = append(conns, conn)

		var busyTimeout int
		if err := conn.QueryRowContext(ctx, "PRAGMA busy_timeout").Scan(&busyTimeout); err != nil {
			t.Fatalf("读取 busy_timeout 失败: %v", err)
		}
		if busyTimeout != 5000 {
			t.Fatalf("第 %d 条连接 busy_timeout 期望 5000，实际 %d", i, busyTimeout)
		}

		var fk int
		if err := conn.QueryRowContext(ctx, "PRAGMA foreign_keys").Scan(&fk); err != nil {
			t.Fatalf("读取 foreign_keys 失败: %v", err)
		}
		if fk != 1 {
			t.Fatalf("第 %d 条连接 foreign_keys 期望 1，实际 %d", i, fk)
		}

		var jm string
		if err := conn.QueryRowContext(ctx, "PRAGMA journal_mode").Scan(&jm); err != nil {
			t.Fatalf("读取 journal_mode 失败: %v", err)
		}
		if !strings.EqualFold(jm, "wal") {
			t.Fatalf("第 %d 条连接 journal_mode 期望 wal，实际 %q", i, jm)
		}
	}
	for _, c := range conns {
		_ = c.Close()
	}

	// 2. 8 协程短时并发读写压测，验证 busy_timeout 生效且无 SQLITE_BUSY 报错
	var wg sync.WaitGroup
	errCh := make(chan error, 8)
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(gid int) {
			defer wg.Done()
			for i := 0; i < 20; i++ {
				key := fmt.Sprintf("k_%d_%d", gid, i)
				row := SystemSetting{Key: key, Value: "ok", UpdatedAt: time.Now()}
				if err := gdb.Create(&row).Error; err != nil {
					errCh <- fmt.Errorf("并发写入 %s 失败: %w", key, err)
					return
				}
				var got SystemSetting
				if err := gdb.Where("key = ?", key).First(&got).Error; err != nil {
					errCh <- fmt.Errorf("并发读取 %s 失败: %w", key, err)
					return
				}
			}
		}(g)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}
}
