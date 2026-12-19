package service

import (
	"compress/gzip"
	"net/http"
	"net/http/httptest"
	"testing"
)

// sseServer 构造一个返回固定 SSE 帧序列的假 LLM 上游。
func sseServer(t *testing.T, frames string) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = w.Write([]byte(frames))
	}))
}

func streamCfg(srv *httptest.Server) LLMConfig {
	return LLMConfig{BaseURL: srv.URL, Model: "m", APIKey: "k", Enabled: true}
}

// TestChatStream_ContentAndReasoning 验证正文与思考增量按序回调、最终聚合正确。
func TestChatStream_ContentAndReasoning(t *testing.T) {
	frames := "" +
		"data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"让我想想\"}}]}\n\n" +
		"data: {\"choices\":[{\"delta\":{\"content\":\"你\"}}]}\n\n" +
		"data: {\"choices\":[{\"delta\":{\"content\":\"好\"}}]}\n\n" +
		"data: [DONE]\n\n"
	srv := sseServer(t, frames)
	defer srv.Close()

	var gotContent, gotReasoning string
	content, reasoning, tools, err := NewLLMService(nil, nil).ChatStream(
		streamCfg(srv), []ChatMessage{{Role: "user", Content: "hi"}}, nil,
		func(c, rc string) error {
			gotContent += c
			gotReasoning += rc
			return nil
		})
	if err != nil {
		t.Fatalf("ChatStream 失败: %v", err)
	}
	if content != "你好" || gotContent != "你好" {
		t.Fatalf("正文聚合错误: %q / 回调 %q", content, gotContent)
	}
	if reasoning != "让我想想" || gotReasoning != "让我想想" {
		t.Fatalf("思考聚合错误: %q / 回调 %q", reasoning, gotReasoning)
	}
	if len(tools) != 0 {
		t.Fatalf("不应有工具调用, got %d", len(tools))
	}
}

// TestChatStream_ParallelToolCalls 验证并行 tool_calls 按 index 分槽累积、arguments 分片拼接。
func TestChatStream_ParallelToolCalls(t *testing.T) {
	frames := "" +
		"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"a\",\"type\":\"function\",\"function\":{\"name\":\"search_users\",\"arguments\":\"\"}}]}}]}\n\n" +
		"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":1,\"id\":\"b\",\"type\":\"function\",\"function\":{\"name\":\"query_audit_logs\",\"arguments\":\"\"}}]}}]}\n\n" +
		"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\"{\\\"keyword\\\"\"}}]}}]}\n\n" +
		"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"function\":{\"arguments\":\":\\\"admin\\\"}\"}}]}}]}\n\n" +
		"data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":1,\"function\":{\"arguments\":\"{\\\"limit\\\":5}\"}}]}}]}\n\n" +
		"data: [DONE]\n\n"
	srv := sseServer(t, frames)
	defer srv.Close()

	_, _, tools, err := NewLLMService(nil, nil).ChatStream(
		streamCfg(srv), []ChatMessage{{Role: "user", Content: "hi"}}, nil,
		func(c, rc string) error { return nil })
	if err != nil {
		t.Fatalf("ChatStream 失败: %v", err)
	}
	if len(tools) != 2 {
		t.Fatalf("应有 2 个并行工具调用, got %d", len(tools))
	}
	if tools[0].ID != "a" || tools[0].Function.Name != "search_users" || tools[0].Function.Arguments != `{"keyword":"admin"}` {
		t.Fatalf("槽位0错误: %+v args=%q", tools[0], tools[0].Function.Arguments)
	}
	if tools[1].ID != "b" || tools[1].Function.Name != "query_audit_logs" || tools[1].Function.Arguments != `{"limit":5}` {
		t.Fatalf("槽位1错误: %+v args=%q", tools[1], tools[1].Function.Arguments)
	}
}

// TestChatStream_NonStreamFallback 验证上游忽略 stream:true 返回整包 JSON 时自动回退。
func TestChatStream_NonStreamFallback(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"整包回答","reasoning_content":"整包思考"}}]}`))
	}))
	defer srv.Close()

	content, reasoning, _, err := NewLLMService(nil, nil).ChatStream(
		streamCfg(srv), []ChatMessage{{Role: "user", Content: "hi"}}, nil,
		func(c, rc string) error { return nil })
	if err != nil {
		t.Fatalf("回退失败: %v", err)
	}
	if content != "整包回答" || reasoning != "整包思考" {
		t.Fatalf("回退解析错误: %q / %q", content, reasoning)
	}
}

// TestChatStream_GzipStream 验证 gzip 压缩的 SSE 流被嗅探解压后正常解析。
func TestChatStream_GzipStream(t *testing.T) {
	plain := "data: {\"choices\":[{\"delta\":{\"content\":\"压缩回答\"}}]}\n\ndata: [DONE]\n\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// 故意不带 Content-Encoding，模拟不规范中转
		w.Header().Set("Content-Type", "text/event-stream")
		zw := gzip.NewWriter(w)
		_, _ = zw.Write([]byte(plain))
		_ = zw.Close()
	}))
	defer srv.Close()

	content, _, _, err := NewLLMService(nil, nil).ChatStream(
		streamCfg(srv), []ChatMessage{{Role: "user", Content: "hi"}}, nil,
		func(c, rc string) error { return nil })
	if err != nil {
		t.Fatalf("gzip 流失败: %v", err)
	}
	if content != "压缩回答" {
		t.Fatalf("gzip 流解析错误: %q", content)
	}
}
