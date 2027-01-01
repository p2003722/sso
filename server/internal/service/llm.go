package service

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"sso-server/internal/database"

	"gorm.io/gorm"
)

// LLM 配置的系统设置键。API Key 以 ENC: 前缀密文存储，管理端只回传掩码。
const (
	SettingLLMBaseURL = "llm_base_url"
	SettingLLMModel   = "llm_model"
	SettingLLMAPIKey  = "llm_api_key"
	SettingLLMEnabled = "llm_enabled"
)

// LLMConfig 是运行时 LLM 连接配置。
type LLMConfig struct {
	BaseURL string // OpenAI 兼容端点，如 https://api.openai.com/v1
	Model   string
	APIKey  string
	Enabled bool
}

// LLMService 封装与 OpenAI 兼容大模型的对话调用（支持 function calling）。
// 仅使用 Go 标准库 net/http，不引入第三方 SDK，与项目零重依赖风格一致。
type LLMService struct {
	db     *gorm.DB
	encKey []byte // 与全局 ENCRYPTION_KEY 一致，用于 API Key 的 ENC: 解密
}

func NewLLMService(db *gorm.DB, encKey []byte) *LLMService {
	return &LLMService{db: db, encKey: encKey}
}

// LoadConfig 从系统设置读取并解密 LLM 配置。
func (s *LLMService) LoadConfig() LLMConfig {
	cfg := LLMConfig{
		BaseURL: database.GetSetting(s.db, SettingLLMBaseURL, "https://api.openai.com/v1"),
		Model:   database.GetSetting(s.db, SettingLLMModel, ""),
		Enabled: database.GetSetting(s.db, SettingLLMEnabled, "false") == "true",
	}
	cfg.APIKey = DecryptSecretWithKey(s.encKey, database.GetSetting(s.db, SettingLLMAPIKey, ""))
	return cfg
}

// ChatMessage 是对话消息。
type ChatMessage struct {
	Role       string       `json:"role"` // system / user / assistant / tool
	Content    string       `json:"content"`
	Name       string       `json:"name,omitempty"`
	ToolCalls  []ToolCall   `json:"tool_calls,omitempty"`
	ToolCallID string       `json:"tool_call_id,omitempty"`
}

// ToolCall 是模型请求的工具调用。
type ToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// ToolSpec 是提供给模型的工具定义（OpenAI function calling schema）。
type ToolSpec struct {
	Type     string `json:"type"`
	Function struct {
		Name        string                 `json:"name"`
		Description string                 `json:"description"`
		Parameters  map[string]interface{} `json:"parameters"`
	} `json:"function"`
}

// maybeGunzip 在 body 以 gzip 魔数开头时解压，否则原样返回。
func maybeGunzip(body []byte) []byte {
	if len(body) >= 2 && body[0] == 0x1f && body[1] == 0x8b {
		if zr, err := gzip.NewReader(bytes.NewReader(body)); err == nil {
			defer zr.Close()
			if out, err := io.ReadAll(io.LimitReader(zr, 8<<20)); err == nil {
				return out
			}
		}
	}
	return body
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n] + "…"
}

// streamChunk 是 OpenAI 兼容流式响应的单个 data 帧（只取需要的字段）。
type streamChunk struct {
	Choices []struct {
		Delta struct {
			Content      string           `json:"content"`
			Reasoning    string           `json:"reasoning_content"` // DeepSeek / Qwen 等思考模型
			ReasoningAlt string           `json:"reasoning"`         // 部分中转的别名
			ToolCalls    []streamToolCall `json:"tool_calls"`
		} `json:"delta"`
	} `json:"choices"`
}

// streamToolCall 是流式 tool_calls 增量帧，index 标识并行调用槽位。
type streamToolCall struct {
	Index    int    `json:"index"`
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// ChatStream 以流式（SSE）向 LLM 发送一轮对话。
// 每收到增量即回调 onDelta(content, reasoning)；tool_calls 按 index 累积，
// 轮次结束时连同完整文本/思考内容一起返回。
// 若上游不支持流式（首帧不是 data: 帧），自动回退为整包解析并一次性回调。
func (s *LLMService) ChatStream(
	cfg LLMConfig,
	messages []ChatMessage,
	tools []ToolSpec,
	onDelta func(content, reasoning string) error,
) (content string, reasoning string, toolCalls []ToolCall, err error) {
	return s.ChatStreamWithToolChoice(cfg, messages, tools, "auto", onDelta)
}

// ChatStreamWithToolChoice 以流式（SSE）向 LLM 发送一轮对话，并允许显式指定 tool_choice（如 "auto" / "none"）。
// 当 len(tools) == 0 时不向请求体写入 tools 与 tool_choice，供不支持 tool_choice:"none" 的代理降级总结使用。
func (s *LLMService) ChatStreamWithToolChoice(
	cfg LLMConfig,
	messages []ChatMessage,
	tools []ToolSpec,
	toolChoice string,
	onDelta func(content, reasoning string) error,
) (content string, reasoning string, toolCalls []ToolCall, err error) {
	return s.ChatStreamWithContext(context.Background(), cfg, messages, tools, toolChoice, onDelta)
}

// ChatStreamWithContext 支持外部 context 取消信号的流式 LLM 调用。
func (s *LLMService) ChatStreamWithContext(
	ctx context.Context,
	cfg LLMConfig,
	messages []ChatMessage,
	tools []ToolSpec,
	toolChoice string,
	onDelta func(content, reasoning string) error,
) (content string, reasoning string, toolCalls []ToolCall, err error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if cfg.BaseURL == "" || cfg.Model == "" || cfg.APIKey == "" {
		return "", "", nil, fmt.Errorf("LLM 未正确配置（缺少 base_url / model / api_key）")
	}

	reqBody := map[string]interface{}{
		"model":    cfg.Model,
		"messages": messages,
		"stream":   true,
	}
	if len(tools) > 0 {
		reqBody["tools"] = tools
		if strings.TrimSpace(toolChoice) == "" {
			toolChoice = "auto"
		}
		reqBody["tool_choice"] = toolChoice
	}

	payload, err := json.Marshal(reqBody)
	if err != nil {
		return "", "", nil, fmt.Errorf("构造 LLM 请求失败：%w", err)
	}

	url := strings.TrimRight(cfg.BaseURL, "/") + "/chat/completions"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return "", "", nil, fmt.Errorf("构造 LLM 请求失败：%w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	req.Header.Set("Accept", "text/event-stream")

	client := &http.Client{Timeout: 120 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", "", nil, fmt.Errorf("LLM 服务连接失败（网络或超时）：%v", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		return "", "", nil, fmt.Errorf("LLM 服务返回 %d：%s", resp.StatusCode, truncate(string(maybeGunzip(body)), 300))
	}

	// gzip 嗅探与解压总量上限（16MB），防恶意 gzip 炸弹打爆内存
	br := bufio.NewReader(io.LimitReader(resp.Body, 16<<20))
	var reader io.Reader = br
	if peek, perr := br.Peek(2); perr == nil && peek[0] == 0x1f && peek[1] == 0x8b {
		zr, zerr := gzip.NewReader(br)
		if zerr != nil {
			return "", "", nil, fmt.Errorf("解压 LLM 响应失败：%v", zerr)
		}
		defer zr.Close()
		reader = io.LimitReader(zr, 16<<20)
	}

	lineReader := bufio.NewReader(reader)
	firstFrame := true
	for {
		rawLine, rerr := lineReader.ReadString('\n')
		if rerr != nil && rawLine == "" {
			if rerr == io.EOF {
				break
			}
			return content, reasoning, toolCalls, fmt.Errorf("读取 LLM 流中断：%v", rerr)
		}
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, ":") {
			if rerr != nil {
				break
			}
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			// 首帧就不是 SSE → 上游忽略了 stream:true，回退整包解析
			if firstFrame {
				rest, _ := io.ReadAll(io.LimitReader(io.MultiReader(strings.NewReader(rawLine), lineReader), 8<<20))
				return s.parseNonStreamFallback(rest, onDelta)
			}
			if rerr != nil {
				break
			}
			continue
		}
		firstFrame = false
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			break
		}
		var chunk streamChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			if rerr != nil {
				break
			}
			continue // 跳过心跳/注释等非法帧
		}
		if len(chunk.Choices) == 0 {
			if rerr != nil {
				break
			}
			continue
		}
		delta := chunk.Choices[0].Delta
		rc := delta.Reasoning
		if rc == "" {
			rc = delta.ReasoningAlt
		}
		if delta.Content != "" || rc != "" {
			content += delta.Content
			reasoning += rc
			if err := onDelta(delta.Content, rc); err != nil {
				return content, reasoning, toolCalls, err
			}
		}
		// tool_calls 增量按 index 分槽累积（校验索引上下界防负数 panic 与超大 index OOM）
		for _, tc := range delta.ToolCalls {
			if tc.Index < 0 || tc.Index >= 64 {
				continue
			}
			for len(toolCalls) <= tc.Index {
				toolCalls = append(toolCalls, ToolCall{})
			}
			slot := &toolCalls[tc.Index]
			if tc.ID != "" {
				slot.ID = tc.ID
			}
			if tc.Type != "" {
				slot.Type = tc.Type
			}
			if tc.Function.Name != "" {
				slot.Function.Name = tc.Function.Name
			}
			slot.Function.Arguments += tc.Function.Arguments
		}
		if rerr != nil {
			break
		}
	}
	return content, reasoning, toolCalls, nil
}

// parseNonStreamFallback 处理上游不支持流式时返回的整包 JSON。
func (s *LLMService) parseNonStreamFallback(body []byte, onDelta func(content, reasoning string) error) (string, string, []ToolCall, error) {
	body = maybeGunzip(body)
	var parsed struct {
		Choices []struct {
			Message struct {
				Content   string     `json:"content"`
				Reasoning string     `json:"reasoning_content"`
				ToolCalls []ToolCall `json:"tool_calls"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil {
		return "", "", nil, fmt.Errorf("解析 LLM 响应失败（非预期格式）：%s", truncate(strings.TrimSpace(string(body)), 200))
	}
	if len(parsed.Choices) == 0 {
		return "", "", nil, fmt.Errorf("LLM 响应中没有任何候选回复（choices 为空）")
	}
	msg := parsed.Choices[0].Message
	if err := onDelta(msg.Content, msg.Reasoning); err != nil {
		return msg.Content, msg.Reasoning, msg.ToolCalls, err
	}
	return msg.Content, msg.Reasoning, msg.ToolCalls, nil
}

