package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"sso-server/internal/config"
	"sso-server/internal/database"
	"sso-server/internal/middleware"
	"sso-server/internal/service"

	"gorm.io/gorm"
)

// AIHandler 承载 AI 运维能力：
//   - GET  /api/admin/ai/report        规则化安全巡检报告（不依赖 LLM）
//   - POST /api/admin/ai/chat          对话式运维助手（LLM + function calling）
//   - POST /api/admin/ai/action        工具动作的二段确认执行（写操作）
//
// 安全约束：所有端点位于 /api/admin/* 下，经 Authenticate + AdminOnly 中间件；
// LLM 只产出「建议执行的动作」，真正的写操作必须由管理员在前端点击确认后
// 经 /ai/action 执行，且每次执行都记录审计（action 前缀 ai_assistant_）。
type AIHandler struct {
	aiops        *service.AIOpsService
	llm          *service.LLMService
	userService  *service.UserService
	tokenService *service.TokenService
	db           *gorm.DB
	cfg          *config.Config
}

func NewAIHandler(
	aiops *service.AIOpsService,
	llm *service.LLMService,
	userService *service.UserService,
	tokenService *service.TokenService,
	db *gorm.DB,
	cfg *config.Config,
) *AIHandler {
	return &AIHandler{aiops: aiops, llm: llm, userService: userService, tokenService: tokenService, db: db, cfg: cfg}
}

// Report handles GET /api/admin/ai/report?window=24
// 返回 Markdown 与结构化两种格式，前端可直接渲染，也可复制给 LLM。
func (h *AIHandler) Report(w http.ResponseWriter, r *http.Request) {
	window := 24
	if v := r.URL.Query().Get("window"); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 && n <= 720 {
			window = n
		}
	}
	report := h.aiops.Analyze(window)
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"report":   report,
		"markdown": report.RenderMarkdown(),
	})
}

// ---------- AI 助手对话 ----------

// chatRequest 是对话请求体。
type chatRequest struct {
	Message string `json:"message"`
	// History 可选：前端回传的对话历史（role/content），用于多轮上下文。
	History []service.ChatMessage `json:"history"`
}

// actionPattern 匹配助手回复中的待确认写操作指令（约定格式 [ACTION:{json}]）。
// 后端在 done 帧中剥离该指令并单独下发 action 字段，前端不再自行正则解析。
var actionPattern = regexp.MustCompile(`\[ACTION:(\{.*?\})\]`)

// SuggestedAction 是 LLM 建议的写操作（需管理员二段确认后经 /ai/action 执行）。
type SuggestedAction struct {
	Action   string `json:"action"`
	UserID   string `json:"user_id"`
	Username string `json:"username"`
	Label    string `json:"label"`
	ClientID string `json:"client_id,omitempty"`
}

// valid 校验动作类型与目标用户齐备。
func (a SuggestedAction) valid() bool {
	switch a.Action {
	case "disable_user", "enable_user", "revoke_user_sessions":
		return a.UserID != ""
	}
	return false
}

// aiToolSpecs 定义提供给 LLM 的只读工具集。
// 写操作（禁用用户等）不在这里直接暴露给 LLM 执行，而是让 LLM 产出
// "suggest_action"，由前端渲染确认卡片、用户点击后经 /ai/action 执行。
func aiToolSpecs() []service.ToolSpec {
	specs := []struct {
		name        string
		description string
		params      map[string]interface{}
	}{
		{
			name:        "search_users",
			description: "按关键字（用户名/邮箱/昵称）搜索用户，返回脱敏摘要（角色、是否活跃、是否锁定、是否开启2FA）",
			params: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"keyword": map[string]interface{}{"type": "string", "description": "搜索关键字，可为空表示列出最近用户"},
					"limit":   map[string]interface{}{"type": "integer", "description": "返回上限，默认20，最大50"},
				},
			},
		},
		{
			name:        "query_audit_logs",
			description: "查询审计日志，可按用户ID/用户名、action 或来源 IP 过滤，返回时间倒序的事件列表（含 user_id 与 username）",
			params: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"user_id":    map[string]interface{}{"type": "string", "description": "用户 ID 或用户名过滤（如 admin）"},
					"action":     map[string]interface{}{"type": "string", "description": "action过滤，如 login / social_login / session_auto_revoke / revoke_app_sessions / admin_revoke_app_sessions / agent_delegation_request"},
					"ip_address": map[string]interface{}{"type": "string", "description": "按来源 IP 过滤（如 10.20.0.1），支持前缀匹配"},
					"limit":      map[string]interface{}{"type": "integer", "description": "返回上限，默认30，最大100"},
				},
			},
		},
		{
			name:        "query_user_sessions",
			description: "按「网页门户会话 (portal)」与「各应用独立会话 (app)」双轨分组查询活跃会话分布及平台标签（已脱敏，不含令牌哈希）。user_id 支持 UUID 或用户名，也可单独传入 ip_address 排查全平台该 IP 的在线会话",
			params: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"user_id":    map[string]interface{}{"type": "string", "description": "目标用户 ID 或用户名（如 admin），与 ip_address 至少填一项"},
					"ip_address": map[string]interface{}{"type": "string", "description": "按 IP 地址过滤在线会话（如 10.20.0.1），支持单独传入以排查全平台该 IP 活跃会话"},
				},
			},
		},
		{
			name:        "get_security_report",
			description: "生成规则化安全巡检报告，包含健康评分、基础统计与异常发现（爆破、多IP登录、Agent委托异常、僵尸管理员等）",
			params: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"window_hours": map[string]interface{}{"type": "integer", "description": "分析窗口小时数，默认24"},
				},
			},
		},
		{
			name:        "get_platform_stats",
			description: "获取平台总体统计：用户总数、活跃用户、锁定账号、活动会话总数（含门户会话数与独立应用会话数拆分）、应用数量",
			params:      map[string]interface{}{"type": "object", "properties": map[string]interface{}{}},
		},
	}

	out := make([]service.ToolSpec, 0, len(specs))
	for _, sp := range specs {
		var t service.ToolSpec
		t.Type = "function"
		t.Function.Name = sp.name
		t.Function.Description = sp.description
		t.Function.Parameters = sp.params
		out = append(out, t)
	}
	return out
}

const aiSystemPrompt = `你是 SSO 统一身份认证系统的 AI 运维助手。你的职责是帮助管理员排查安全问题、分析审计日志、定位异常用户。

工作准则：
1. 你可以调用工具查询真实数据（用户、审计日志、用户双轨会话、安全报告、平台统计），基于事实回答，不要编造。
   系统采用「应用级独立 Session」双轨隔离架构：portal 为网页门户主会话（受全局上限约束），app 为绑定单个 client_id 的应用独立会话（按应用独立限额，与门户互不占额）。
   高效排查准则：排查某用户或指定 IP 是否在线时，直接传 ip_address（或直接传用户名作为 user_id）调用 query_user_sessions / query_audit_logs；不要以完全相同的参数重复调用同一工具，拿到足够数据后立即给出结论。
2. 对于写操作（禁用用户、启用用户、强退用户会话），你不能直接执行，但可以在回答中输出一个待确认动作指令，由管理员点击确认后执行。指令格式（单独一行，JSON 必须合法）：
   [ACTION:{"action":"disable_user","user_id":"<用户ID>","username":"<用户名>","label":"禁用用户 @xxx"}]
   若仅需强退某用户在指定应用下的独立会话（不伤及门户或其他应用），可在 revoke_user_sessions 中附加可选字段 "client_id"：
   [ACTION:{"action":"revoke_user_sessions","user_id":"<用户ID>","username":"<用户名>","client_id":"<应用ClientID>","label":"强退 @xxx 在指定应用的独立会话"}]
   action 仅支持三种：disable_user、enable_user、revoke_user_sessions。一次回答最多输出一个 ACTION 指令，且必须先在正文中说明理由。严禁对超级管理员账号（admin 或 admin@sso.local）建议任何写操作。
3. 涉及用户隐私时，邮箱/手机号已在数据层脱敏，你无需也不应尝试还原。
4. 回答用简体中文，条理清晰，先给结论再给依据。发现高危问题要突出提示。
5. 如果信息不足以判断，主动调用工具补充查询，或向管理员说明还需要什么信息。`

// Chat handles POST /api/admin/ai/chat
// 执行 LLM function-calling 循环：模型请求工具 → 本地执行 → 回填 → 直到产出最终回答。
// 响应为 SSE 流（text/event-stream），事件类型：
//   - reasoning：思考模型增量（DeepSeek/Qwen 的 reasoning_content）
//   - content：正文增量
//   - tool_start / tool_done：只读工具调用开始/结束
//   - done：结束帧，含完整 reply / reasoning / tool_trace / action（待确认写操作）
//   - error：错误帧
func (h *AIHandler) Chat(w http.ResponseWriter, r *http.Request) {
	admin := middleware.UserFromContext(r.Context())
	if admin == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}

	var req chatRequest
	if err := decodeJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}
	if strings.TrimSpace(req.Message) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "消息不能为空"})
		return
	}

	cfg := h.llm.LoadConfig()
	if !cfg.Enabled || cfg.APIKey == "" || cfg.Model == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "AI 助手未启用或未配置。请先在「系统设置 → AI 运维」中填写 LLM 端点、模型与 API Key 并启用。",
		})
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "当前服务不支持流式响应"})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no") // 禁用 Nginx 缓冲，保证逐帧下发
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	errClientGone := fmt.Errorf("客户端已断开")
	send := func(v interface{}) bool {
		b, err := json.Marshal(v)
		if err != nil {
			return false
		}
		if _, err := fmt.Fprintf(w, "data: %s\n\n", b); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}

	// 组装对话：system + 过滤后的历史（仅允许 user/assistant，防止客户端伪造 system/tool 角色注入）+ 本轮用户消息
	messages := []service.ChatMessage{{Role: "system", Content: aiSystemPrompt}}
	for _, m := range req.History {
		role := strings.ToLower(strings.TrimSpace(m.Role))
		if role != "user" && role != "assistant" {
			continue
		}
		messages = append(messages, service.ChatMessage{Role: role, Content: m.Content})
	}
	messages = append(messages, service.ChatMessage{Role: "user", Content: req.Message})

	tools := aiToolSpecs()

	// function-calling 循环，最多 8 轮，防止无限调用；并增加相同参数去重与思考链累加
	const maxToolRounds = 8
	var toolTrace []string
	var finalContent string
	var reasoningBuf strings.Builder
	seenCalls := make(map[string]bool)
	appendReasoning := func(chunk string) {
		if chunk == "" {
			return
		}
		if reasoningBuf.Len() > 0 {
			reasoningBuf.WriteString("\n\n")
		}
		reasoningBuf.WriteString(chunk)
	}
	onDelta := func(c, rc string) error {
		select {
		case <-r.Context().Done():
			return errClientGone
		default:
		}
		if rc != "" && !send(map[string]string{"type": "reasoning", "delta": rc}) {
			return errClientGone
		}
		if c != "" && !send(map[string]string{"type": "content", "delta": c}) {
			return errClientGone
		}
		return nil
	}

	exhausted := true
	for i := 0; i < maxToolRounds; i++ {
		content, reasoning, toolCalls, err := h.llm.ChatStreamWithToolChoice(cfg, messages, tools, "auto", onDelta)
		if err != nil {
			send(map[string]string{"type": "error", "error": "AI 服务调用失败：" + sanitizeError(err)})
			return
		}
		appendReasoning(reasoning)

		// 模型未请求工具 → 本轮即最终回答
		if len(toolCalls) == 0 {
			finalContent = content
			exhausted = false
			break
		}

		// 把 assistant 的工具调用请求加入上下文
		messages = append(messages, service.ChatMessage{Role: "assistant", Content: content, ToolCalls: toolCalls})

		// 逐个执行工具并回填结果（对完全相同的工具+规范化参数去重，防止模型反复空耗轮次）
		for _, tc := range toolCalls {
			toolTrace = append(toolTrace, tc.Function.Name)
			send(map[string]string{"type": "tool_start", "name": tc.Function.Name})

			callKey := tc.Function.Name + "|" + canonicalizeToolArgs(tc.Function.Arguments)
			var result interface{}
			if seenCalls[callKey] {
				result = map[string]string{
					"notice": "相同参数的查询已执行过，请直接基于上文结果分析或调整过滤条件",
				}
			} else {
				seenCalls[callKey] = true
				result = h.executeTool(tc.Function.Name, tc.Function.Arguments)
			}
			resultJSON, _ := json.Marshal(result)
			send(map[string]string{"type": "tool_done", "name": tc.Function.Name})
			messages = append(messages, service.ChatMessage{
				Role:       "tool",
				ToolCallID: tc.ID,
				Name:       tc.Function.Name,
				Content:    string(resultJSON),
			})
		}
		finalContent = content
	}

	// 触达工具调用轮次上限时，强制发起一轮禁用工具的收尾总结，确保管理员能看到基于已查数据的结论
	if exhausted {
		messages = append(messages, service.ChatMessage{
			Role:    "user",
			Content: "已达到本轮工具查询次数上限。请不要再调用任何工具，直接基于以上已查询到的所有真实数据给出清晰的中文结论与依据；如仍有未覆盖的信息缺口，简要说明即可。",
		})
		sumContent, sumReasoning, _, sumErr := h.llm.ChatStreamWithToolChoice(cfg, messages, tools, "none", onDelta)
		if sumErr != nil && strings.TrimSpace(sumContent) == "" {
			// 部分 OpenAI 兼容中转不接受 tool_choice:"none"，降级为完全不传 tools 再总结一次
			sumContent, sumReasoning, _, sumErr = h.llm.ChatStreamWithToolChoice(cfg, messages, nil, "", onDelta)
		}
		appendReasoning(sumReasoning)
		if sumErr == nil && strings.TrimSpace(sumContent) != "" {
			finalContent = sumContent
		} else if strings.TrimSpace(sumContent) != "" {
			finalContent = sumContent
		} else if strings.TrimSpace(finalContent) == "" {
			finalContent = "（已达到工具调用轮次上限，且自动汇总失败）建议您缩小问题范围（例如直接指定用户名或来源 IP）后重试。"
		}
	}
	finalReasoning := reasoningBuf.String()

	// 解析助手回复中的待确认动作指令（约定格式：[ACTION:json]），并从展示文本中剥离
	display := finalContent
	var action interface{}
	if m := actionPattern.FindStringSubmatch(finalContent); m != nil {
		display = strings.Replace(finalContent, m[0], "", 1)
		var act SuggestedAction
		if err := json.Unmarshal([]byte(m[1]), &act); err == nil && act.valid() && h.canProposeAction(admin, act) {
			action = act
		}
	}

	h.logAudit(admin.ID, "ai_assistant_chat", r, map[string]interface{}{
		"tools_used": toolTrace,
	})
	send(map[string]interface{}{
		"type":       "done",
		"reply":      strings.TrimSpace(display),
		"reasoning":  finalReasoning,
		"tool_trace": toolTrace,
		"action":     action,
	})
}

// executeTool 执行一个只读工具，返回可序列化的结果。
func (h *AIHandler) executeTool(name, argsJSON string) interface{} {
	var args map[string]interface{}
	if argsJSON != "" {
		_ = json.Unmarshal([]byte(argsJSON), &args)
	}
	strArg := func(k string) string {
		if v, ok := args[k].(string); ok {
			return v
		}
		return ""
	}
	intArg := func(k string, def int) int {
		switch v := args[k].(type) {
		case float64:
			return int(v)
		case string:
			if n, err := strconv.Atoi(v); err == nil {
				return n
			}
		}
		return def
	}

	switch name {
	case "search_users":
		return h.aiops.QueryUsers(strArg("keyword"), intArg("limit", 20))
	case "query_audit_logs":
		return h.aiops.QueryAuditLogsFiltered(strArg("user_id"), strArg("action"), strArg("ip_address"), intArg("limit", 30))
	case "query_user_sessions":
		return h.aiops.QuerySessions(strArg("user_id"), strArg("ip_address"))
	case "get_security_report":
		rep := h.aiops.Analyze(intArg("window_hours", 24))
		return map[string]interface{}{
			"health_score": rep.HealthScore,
			"stats":        rep.Stats,
			"findings":     rep.Findings,
			"markdown":     rep.RenderMarkdown(),
		}
	case "get_platform_stats":
		return h.platformStats()
	default:
		return map[string]string{"error": "未知工具: " + name}
	}
}

func (h *AIHandler) platformStats() map[string]interface{} {
	var totalUsers, activeUsers, lockedUsers, activeSessions, portalSessions, appSessions, totalApps int64
	now := time.Now()
	h.db.Model(&database.User{}).Count(&totalUsers)
	h.db.Model(&database.User{}).Where("is_active = ?", true).Count(&activeUsers)
	h.db.Model(&database.User{}).Where("locked_until IS NOT NULL AND locked_until > ?", now).Count(&lockedUsers)
	h.db.Model(&database.Session{}).Where("expires_at > ?", now).Count(&activeSessions)
	h.db.Model(&database.Session{}).Where("(session_type = ? OR session_type = '') AND expires_at > ?", service.SessionTypePortal, now).Count(&portalSessions)
	h.db.Model(&database.Session{}).Where("session_type = ? AND expires_at > ?", service.SessionTypeApp, now).Count(&appSessions)
	h.db.Model(&database.Application{}).Count(&totalApps)
	return map[string]interface{}{
		"total_users":     totalUsers,
		"active_users":    activeUsers,
		"locked_users":    lockedUsers,
		"active_sessions": activeSessions,
		"portal_sessions": portalSessions,
		"app_sessions":    appSessions,
		"total_apps":      totalApps,
	}
}

// ---------- 二段确认写操作 ----------

// Action handles POST /api/admin/ai/action
// 前端把 AI 建议的写操作经管理员确认后提交到这里执行。
// 目前支持：disable_user / enable_user / revoke_user_sessions。
func (h *AIHandler) Action(w http.ResponseWriter, r *http.Request) {
	admin := middleware.UserFromContext(r.Context())
	if admin == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "未授权"})
		return
	}
	var req struct {
		Action   string `json:"action"`
		UserID   string `json:"user_id"`
		Username string `json:"username"`
		ClientID string `json:"client_id"`
	}
	if err := decodeJSONBody(r, &req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "请求体无效"})
		return
	}
	if req.UserID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "缺少 user_id"})
		return
	}

	var target database.User
	if err := h.db.First(&target, "id = ?", req.UserID).Error; err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "用户不存在"})
		return
	}
	if !canOperateOnUser(admin, &target) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "无权操作超级管理员账号"})
		return
	}
	if req.Action == "disable_user" {
		if isSuperAdminUser(&target) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能禁用超级管理员账号"})
			return
		}
		if target.ID == admin.ID {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不能禁用您自己的账号"})
			return
		}
	}

	switch req.Action {
	case "disable_user", "enable_user":
		isActive := req.Action == "enable_user"
		// 统一走 UserService.SetUserStatus：禁用时同步清理会话、吊销 refresh token 并触发 SLO
		if err := h.userService.SetUserStatus(target.ID, isActive); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "操作失败"})
			return
		}
		label := "禁用"
		if isActive {
			label = "启用"
		}
		h.logAudit(admin.ID, "ai_assistant_"+req.Action, r, map[string]interface{}{
			"target_user_id":  target.ID,
			"target_username": target.Username,
		})
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "message": fmt.Sprintf("已%s用户", label)})

	case "revoke_user_sessions":
		// 与 RevokeUserSession / RevokeUserAppSessions 一致：物理删除会话并触发精准 Back-channel SLO；
		// 携带 client_id 时仅强退该用户在指定应用下的独立会话，不伤及门户或其他应用。
		cid := strings.TrimSpace(req.ClientID)
		var sessions []database.Session
		query := h.db.Where("user_id = ? AND expires_at > ?", target.ID, time.Now())
		if cid != "" {
			query = query.Where("session_type = ? AND client_id = ?", service.SessionTypeApp, cid)
		}
		if err := query.Find(&sessions).Error; err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "查询目标用户会话失败"})
			return
		}
		ids := make([]string, 0, len(sessions))
		for _, s := range sessions {
			ids = append(ids, s.ID)
		}
		if len(ids) > 0 {
			if h.tokenService != nil {
				h.tokenService.TriggerBackchannelLogout(ids)
			} else {
				_ = h.db.Model(&database.RefreshToken{}).Where("session_id IN ?", ids).Update("is_revoked", true).Error
			}
			if err := h.db.Where("id IN ?", ids).Delete(&database.Session{}).Error; err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "强退目标会话失败，请稍后重试"})
				return
			}
		}
		meta := map[string]interface{}{
			"target_user_id": target.ID,
			"count":          len(ids),
		}
		msg := fmt.Sprintf("已强退 %d 个会话", len(ids))
		if cid != "" {
			meta["client_id"] = cid
			meta["session_type"] = service.SessionTypeApp
			msg = fmt.Sprintf("已强退该应用的 %d 个独立会话", len(ids))
		}
		h.logAudit(admin.ID, "ai_assistant_revoke_sessions", r, meta)
		writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "message": msg})

	default:
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "不支持的动作: " + req.Action})
	}
}

// canProposeAction 过滤 AI 返回的待确认写操作建议，避免向管理员弹出越权或自锁确认框。
func (h *AIHandler) canProposeAction(admin *database.User, act SuggestedAction) bool {
	if admin == nil || act.UserID == "" {
		return false
	}
	var target database.User
	if err := h.db.First(&target, "id = ?", act.UserID).Error; err != nil {
		return false
	}
	if !canOperateOnUser(admin, &target) {
		return false
	}
	if act.Action == "disable_user" && (isSuperAdminUser(&target) || target.ID == admin.ID) {
		return false
	}
	return true
}

func (h *AIHandler) logAudit(userID, action string, r *http.Request, meta map[string]interface{}) {
	h.userService.LogAudit(userID, action, ExtractIP(r), r.UserAgent(), meta)
}

// canonicalizeToolArgs 将工具参数 JSON 规范序列化（键按字典序排列），用于重复调用去重。
func canonicalizeToolArgs(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "{}"
	}
	var obj interface{}
	if err := json.Unmarshal([]byte(trimmed), &obj); err != nil {
		return trimmed
	}
	b, err := json.Marshal(obj)
	if err != nil {
		return trimmed
	}
	return string(b)
}
