package service

import (
	"bytes"
	"compress/gzip"
	"testing"
)

// gzipBody 把明文压缩成 gzip 字节流，模拟返回压缩体的 LLM 中转。
func gzipBody(t *testing.T, plain string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	if _, err := zw.Write([]byte(plain)); err != nil {
		t.Fatalf("gzip 写入失败: %v", err)
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("gzip 关闭失败: %v", err)
	}
	return buf.Bytes()
}

// TestMaybeGunzip 验证响应体 gzip 嗅探解压：压缩体解压、明文原样、损坏压缩体不 panic。
func TestMaybeGunzip(t *testing.T) {
	plain := `{"choices":[{"message":{"content":"hello"}}]}`

	t.Run("gzip 体被解压", func(t *testing.T) {
		compressed := gzipBody(t, plain)
		// 前置断言：确实是 gzip 魔数开头
		if compressed[0] != 0x1f || compressed[1] != 0x8b {
			t.Fatal("测试数据不是 gzip 格式")
		}
		got := maybeGunzip(compressed)
		if string(got) != plain {
			t.Fatalf("解压结果不符：got %q want %q", got, plain)
		}
	})

	t.Run("明文 JSON 原样返回", func(t *testing.T) {
		got := maybeGunzip([]byte(plain))
		if string(got) != plain {
			t.Fatalf("明文不应被改动：got %q", got)
		}
	})

	t.Run("空 body 安全", func(t *testing.T) {
		if got := maybeGunzip(nil); len(got) != 0 {
			t.Fatalf("空 body 应返回空，got %q", got)
		}
	})

	t.Run("损坏 gzip 体回退原文不 panic", func(t *testing.T) {
		bad := []byte{0x1f, 0x8b, 0x00, 0x01, 0x02} // 魔数对但内容损坏
		got := maybeGunzip(bad)
		if !bytes.Equal(got, bad) {
			t.Fatalf("损坏 gzip 应回退原文，got %v", got)
		}
	})
}
